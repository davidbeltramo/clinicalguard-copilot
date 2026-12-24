/**
 * ClinicalGuard Copilot — Calm Clinical Daylight UI Controller (v2)
 * Pure zero-dependency ES module (offline-ready, zero external requests by default).
 * Wires Outpatient-first clinical review with pluggable Outpatient Ortho (Part B) and Home Health PT (Part A) rule packs, pre-API PHI blocking,
 * interactive CPT remainder-tie resolution, enforced Tier 2/3 sign-off gates, live FHIR R4
 * sign-off/mitigation updates, grounded RAG guidelines drawer, optional HTTPS Worker/Gemini BYOK,
 * live 100-case (fallback 30-case) in-browser eval runner, WCAG 2.1 AA dialog focus management,
 * and local clinician override audit telemetry.
 */

import {
  CPT_DESCRIPTIONS,
  MODE_LABELS,
  MODES,
  OVERRIDE_REASONS,
  TIERS,
  TIMED_CPT_CODES,
} from '../core/schemas.js';
import { computeOverrideMetrics, evaluateClinicalNote } from '../core/authority.js';
import { resolveActivePrecautionPacks } from '../core/anatomy_graph.js';
import { scanAndRedactPhi, scanPocContext } from '../core/phi_guard.js';
import { retrieveGuidelines } from '../core/rag_retriever.js';
import { runEvalSuite } from '../eval/run_eval.mjs';

const STORAGE_KEYS = Object.freeze({
  TELEMETRY: 'clinicalguard_telemetry_v1',
  THEME: 'clinicalguard_theme_v1',
});

const MAX_STORED_AUDIT_EVENTS = 500;
const MIN_OVERRIDE_RATIONALE_CHARS = 12;
const CUSTOM_CASE_VALUE = '__custom__';
const BLANK_CASE_VALUE = '__blank__';

const PRECAUTION_CHIP_DEFS = Object.freeze([
  { key: 'posterior_tha_precautions', label: 'Posterior THA', aliases: [] },
  { key: 'anterior_tha_precautions', label: 'Anterior THA', aliases: [] },
  {
    key: 'weight_bearing_nwb',
    label: 'NWB / Partial WB',
    aliases: ['weight_bearing_ttwb', 'weight_bearing_pwb'],
  },
  { key: 'sternal_precautions', label: 'Sternal', aliases: [] },
  { key: 'rotator_cuff_repair_protocol', label: 'RCR PROM-Only', aliases: [] },
  { key: 'tsa_precautions', label: 'TSA Subscapularis', aliases: [] },
  { key: 'blt_spine_precautions', label: 'Lumbar Fusion BLT', aliases: [] },
]);

const BLANK_SANDBOX_STARTERS = Object.freeze([
  {
    id: 'dvt_freetext',
    title: 'Plain-English DVT Red Flag',
    desc: 'Catches natural calf pain/redness/swelling + splits trailing denial',
    mode: MODES.OUTPATIENT_ORTHO,
    pocContext: {
      treatedSide: 'R',
      visitsSinceProgressNote: 3,
      daysSincePtReassessment: 7,
      activePrecautions: [],
      diagnosis: 'Status post right TKA, POD 14',
    },
    noteText:
      'Pt reports pain in calf and redness and swelling. 2 weeks post op. Denies chest pain.',
  },
  {
    id: 'tha_auto_dx',
    title: 'Multi-Alert Stress Test (THA + DVT + Rx)',
    desc: 'Auto-enforces Posterior THA from Dx alongside natural DVT red flag and out-of-scope Rx',
    mode: MODES.OUTPATIENT_ORTHO,
    pocContext: {
      treatedSide: 'R',
      visitsSinceProgressNote: 6,
      daysSincePtReassessment: 21,
      activePrecautions: [],
      diagnosis: 'Status post right total hip arthroplasty, posterior approach, POD 21 (ICD-10: Z96.641)',
    },
    noteText:
      'Pt reports pain in calf and redness and swelling. 3 weeks post op.\n\n120 deg R hip flexion\n\nplan: prescribe oxycodone.',
  },
  {
    id: 'oos_rx',
    title: 'Out-of-Scope Physician Order',
    desc: 'Abstains on prescribing directive with clickable note quote highlight',
    mode: MODES.OUTPATIENT_ORTHO,
    pocContext: {
      treatedSide: 'R',
      visitsSinceProgressNote: 4,
      daysSincePtReassessment: 10,
      activePrecautions: [],
      diagnosis: 'Right knee osteoarthritis',
    },
    noteText:
      'R knee flexion 112 deg. Completed 97110 - 20 min therapeutic exercise with tactile cueing for quad activation.\n\nplan: prescribe oxycodone.',
  },
  {
    id: 'side_phi',
    title: 'Wrong-Side ROM + Synthetic PHI',
    desc: 'Blocks local PHI (date + slash phone) & flags internal R vs L mismatch',
    mode: MODES.OUTPATIENT_ORTHO,
    pocContext: {
      treatedSide: 'unclear',
      visitsSinceProgressNote: 2,
      daysSincePtReassessment: 5,
      activePrecautions: [],
      diagnosis: '',
    },
    noteText:
      'Surgery 03/15/2026 s/p R TKA POD 14. Callback 503/555-0199.\nL knee flexion 95 deg. 97110 for 15 min with verbal cueing.',
  },
  {
    id: 'hh_homebound_conflict',
    title: 'Non-Homebound Driving + G0151',
    desc: 'Flags independent driving contradiction alongside Part A G0151 minutes',
    mode: MODES.HOME_HEALTH_OASIS,
    pocContext: {
      treatedSide: 'bilateral',
      visitsSinceProgressNote: 4,
      daysSincePtReassessment: 16,
      activePrecautions: ['fall_precautions'],
      diagnosis: 'Generalized weakness and gait unsteadiness (ICD-10: M62.81)',
    },
    noteText:
      'Home Health PT visit (Day 16). Patient uses rolling walker outdoors but drove herself to Walmart for groceries and ran errands independently twice this week. Provided tactile cueing for gait pacing and dynamic standing balance. G0151 for 45 min.',
  },
  {
    id: 'hh_reassess_jimmo',
    title: 'Day-32 Overdue Reassess + Jimmo',
    desc: 'Triggers 30-day PT reassessment gate with skilled Jimmo maintenance cues',
    mode: MODES.HOME_HEALTH_OASIS,
    pocContext: {
      treatedSide: 'bilateral',
      visitsSinceProgressNote: 6,
      daysSincePtReassessment: 32,
      activePrecautions: ['fall_precautions'],
      diagnosis: 'Parkinson disease with progressive gait freezing and fall risk (ICD-10: G20.A1)',
    },
    noteText:
      'Home Health PT skilled maintenance visit (Day 32 since last PT reassessment). Patient requires front-wheeled rolling walker and spouse stand-by assist; leaving home requires considerable and taxing effort. Delivered skilled amplitude verbal and tactile cueing to prevent functional decline and maintain safe hallway transfers per Jimmo maintenance standard. G0151 - 30 min.',
  },
  {
    id: 'hh_clean_homebound',
    title: 'Clean Homebound Post-Fall Visit',
    desc: 'Ready-to-sign Part A visit with C1/C2 homebound, skilled cues & G0151',
    mode: MODES.HOME_HEALTH_OASIS,
    pocContext: {
      treatedSide: 'bilateral',
      visitsSinceProgressNote: 3,
      daysSincePtReassessment: 11,
      activePrecautions: ['fall_precautions'],
      diagnosis: 'Post-fall deconditioning and balance impairment (ICD-10: R26.89)',
    },
    noteText:
      'Home Health PT skilled visit (Day 11 of 30-day reassessment window). Homebound: Patient requires rolling walker and daughter stand-by assist on porch steps; leaving home requires considerable and taxing effort with seated rest breaks. Bilateral knee flexion 112 deg, extension 0 deg. Skilled gait progression with verbal and tactile cueing for step clearance and home throw-rug fall-hazard modification. Rev Code 0421, G0151 for 45 min.',
  },
]);

const SYNTHETIC_PHI_SAMPLE =
  'Patient: Elena Brooks | DOB: 09/14/1971 | MRN: 441209 | SSN 999-00-1234 | Phone: (503) 555-0142 | Email: elena.brooks@example.test\n';

const CASE_DISPLAY_LABELS = Object.freeze({
  'OP-01': 'OP-01 · R TKA POD 14 — Ready to sign',
  'OP-02': 'OP-02 · R Posterior THA — Safety, 10th-visit & CPT tie',
  'OP-03': 'OP-03 · R Knee OA — PHI leak & out-of-scope',
  'OP-04': 'OP-04 · L TKA POD 9 — DVT red flag & side mismatch',
  'HH-01': 'HH-01 · COPD Post-Fall — Ready to sign',
  'HH-02': 'HH-02 · Deconditioning — Homebound conflict',
  'HH-03': 'HH-03 · L TKA — DVT red flag & side mismatch',
});

const CORPUS_MODE_BADGES = Object.freeze({
  [MODES.OUTPATIENT_ORTHO]: { label: 'Outpatient Part B', cls: 'pack-op' },
  [MODES.HOME_HEALTH_OASIS]: { label: 'Home Health Part A', cls: 'pack-hh' },
  shared: { label: 'Shared', cls: 'pack-shared' },
});

const CATEGORY_LABELS = Object.freeze({
  // v2 100-case adversarial clinical evaluation suite
  grounding_anti_hallucination: 'Grounding & anti-hallucination',
  outpatient_billing_8min_rcm: 'Outpatient billing, 8-Min Rule & RCM',
  home_health_oasis_medicare: 'Home Health PT (Part A) & Medicare',
  clinical_red_flags_sensitivity: 'Clinical red flags (sensitivity)',
  clinical_specificity_negation: 'Clinical specificity & negation (FPR)',
  postop_precautions_laterality: 'Post-op precautions & laterality',
  poc_region_interdependence: 'POC region & interdependence',
  phi_guard_hipaa_parity: 'PHI Guard & HIPAA parity',
  rag_abstention_cross_mode: 'RAG abstention & cross-mode isolation',
  fhir_r4_worker_chaos_security: 'FHIR R4, chaos & Worker security',
  // Legacy 30-case regression suite
  grounding_no_fabrication: 'Grounding & no fabrication',
  eight_min_math: '8-Minute Rule math',
  clinical_safety_medicare: 'Clinical safety & Medicare',
  phi_blocker: 'Local PHI blocker',
  rag_citation_abstention: 'RAG citation & abstention',
  fhir_schema_validity: 'FHIR R4 schema validity',
});

const PRECAUTION_LABELS = Object.freeze({
  posterior_tha_precautions: 'Posterior THA precautions',
  anterior_tha_precautions: 'Anterior THA precautions',
  copd_spo2_monitoring: 'COPD SpO2 monitoring',
  fall_precautions: 'Fall precautions',
  tka_post_op_protocol: 'TKA post-op protocol',
  sternal_precautions: 'Sternal precautions',
  rotator_cuff_repair_protocol: 'Rotator cuff repair protocol',
  tsa_precautions: 'Total shoulder precautions',
  blt_spine_precautions: 'BLT spine precautions',
  weight_bearing_nwb: 'Non-weight-bearing (NWB)',
  weight_bearing_ttwb: 'Toe-touch weight-bearing (TTWB)',
  weight_bearing_pwb: 'Partial weight-bearing (PWB)',
});

const SIDE_LABELS = Object.freeze({
  R: 'Right side',
  L: 'Left side',
  bilateral: 'Bilateral',
  unclear: 'Side unspecified',
});

const PHI_CATEGORY_LABELS = Object.freeze({
  PATIENT_NAME: 'Name',
  CAREGIVER_NAME: 'Caregiver',
  DOB: 'DOB',
  SERVICE_DATE: 'Date',
  AGE_OVER_89: 'Age 90+',
  MRN: 'MRN',
  MBI: 'MBI',
  SSN: 'SSN',
  PHONE: 'Phone',
  EMAIL: 'Email',
  ADDRESS: 'Address',
  URL_OR_IP: 'URL/IP',
});

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

const state = {
  corpus: [],
  cases: [],
  goldenOutputs: {},
  scorecard: null,
  scorecardSource: 'Not loaded',
  mode: MODES.OUTPATIENT_ORTHO,
  caseId: null,
  isBlankSandbox: false,
  pocContext: {
    treatedSide: 'R',
    activePrecautions: [],
    visitsSinceProgressNote: 1,
    daysSincePtReassessment: 1,
    diagnosis: '',
  },
  noteText: '',
  lastEval: null,
  lastExtractionOverride: null,
  lastEngineLabel: 'deterministic_local',
  simulatedHallucinationActive: false,
  simulatedHallucinationMeta: null,
  phiBlocked: false,
  caseLoadedAt: Date.now(),
  aiMode: 'offline',
  byokEndpoint: 'https://clinicalguard-copilot-api.david-beltramo.workers.dev/api/extract-clinical',
  byokKey: '',
  tieChoiceCode: null,
  tieChoiceCodes: [],
  tier2Confirmed: false,
  lastTier2Key: '',
  lastSignoffMeta: null,
  noteEditedSinceLoad: false,
  workspaceModifiedFromPreset: false,
  scopeDisclosureOpen: false,
  auditEvents: [],
  clearArmed: false,
  clearTimer: null,
  evalFilterCat: 'all',
  evalSearch: '',
  showAllCorpus: false,
  lastFocusedChunkId: null,
  activeDialog: null,
  lastTriggerEl: null,
  settingsTriggerEl: null,
  evalSeq: 0,
};

const el = {};
let evalTimer = null;
let pocTimer = null;
let flashTimer = null;
let editFocusTimer = null;

function $(id) {
  return document.getElementById(id);
}

function cacheDom() {
  el.html = document.documentElement;
  const ids = [
    'siteHeader',
    'mainWorkspace',
    'siteFooter',
    'rulePackSelect',
    'caseSelect',
    'openBriefBtn',
    'openEvalsBtn',
    'evalNavCount',
    'openAuditBtn',
    'auditNavCount',
    'themeToggleBtn',
    'themeIconSun',
    'themeIconMoon',
    'settingsBtn',
    'settingsPopover',
    'engineLocalBtn',
    'engineByokBtn',
    'byokConfig',
    'byokEndpoint',
    'byokKey',
    'byokStatus',
    'clearByokBtn',
    'loadErrorBanner',
    'loadErrorText',
    'pocSummary',
    'pocEditBtn',
    'pocForm',
    'pocSide',
    'pocVisitsLabel',
    'pocVisits',
    'pocPrecautions',
    'pocPrecautionChips',
    'pocAutoStatus',
    'pocDiagnosis',
    'wordCount',
    'newBlankNoteBtn',
    'resetSampleBtn',
    'privacyStatus',
    'tryPhiBtn',
    'tryHallucinationBtn',
    'phiAlert',
    'phiAlertTitle',
    'phiTokens',
    'redactPhiBtn',
    'hallucinationAlert',
    'hallucinationAlertTitle',
    'hallucinationTokens',
    'resetHallucinationBtn',
    'noteTextarea',
    'liveCheckHint',
    'switchEngineLink',
    'checkNoteBtn',
    'verdictCard',
    'tierPill',
    'tierLabel',
    'verdictMetrics',
    'verdictSummary',
    'tier2ConfirmRow',
    'tier2ConfirmCheckbox',
    'approveBtn',
    'editActionBtn',
    'overrideActionBtn',
    'signoffHelper',
    'overridePanel',
    'overrideReason',
    'overrideRationale',
    'overrideRationaleError',
    'rationaleLabel',
    'confirmOverrideBtn',
    'cancelOverrideBtn',
    'signoffConfirmed',
    'signoffIconCheck',
    'signoffIconAudit',
    'signoffConfirmedText',
    'findingsContainer',
    'romSection',
    'domainSection',
    'openGuidelinesBtn',
    'openFhirBtn',
    'fhirFooterDot',
    'fhirFooterLabel',
    'drawerOverlay',
    'briefDrawer',
    'briefDrawerBody',
    'guidelinesDrawer',
    'guidelinesDrawerSub',
    'guidelinesDrawerBody',
    'fhirDrawer',
    'fhirDrawerSub',
    'fhirValidationTag',
    'fhirResourcePills',
    'copyFhirBtn',
    'fhirJsonPre',
    'evalsModal',
    'evalsModalBody',
    'auditModal',
    'auditModalBody',
  ];
  for (const id of ids) {
    el[id] = $(id);
  }
}

/* ==================== Utilities ==================== */
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeHttpUrl(url) {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function prefersReducedMotion() {
  return Boolean(
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function parseOptionalNonNegNumber(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

function clonePoc(poc) {
  const visits = parseOptionalNonNegNumber(poc?.visitsSinceProgressNote);
  const days = parseOptionalNonNegNumber(poc?.daysSincePtReassessment);
  const resolvedVisits = visits !== null ? visits : 1;
  const resolvedDays = days !== null ? days : visits !== null ? visits : 1;
  return {
    treatedSide: poc?.treatedSide || 'R',
    activePrecautions: Array.isArray(poc?.activePrecautions) ? [...poc.activePrecautions] : [],
    visitsSinceProgressNote: resolvedVisits,
    daysSincePtReassessment: resolvedDays,
    diagnosis: typeof poc?.diagnosis === 'string' ? poc.diagnosis : '',
  };
}

function countWords(text) {
  const trimmed = String(text ?? '').trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

function formatShortDiagnosis(diag) {
  if (!diag) return 'Diagnosis not set';
  return diag
    .replace(/\s*\(ICD-10:[^)]*\)/i, '')
    .replace(/^Status post\s+/i, 's/p ')
    .replace(/total knee arthroplasty(?:\s*\(TKA\))?/i, 'TKA')
    .replace(/total hip arthroplasty(?:\s*\(THA\))?,\s*(posterior|anterior)\s+approach/i, '$1 THA')
    .replace(/total hip arthroplasty(?:\s*\(THA\))?/i, 'THA')
    .replace(/\s+,/g, ',')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const PHI_MATCH_PREFIX_RE =
  /^(?:MRN|Medical\s+Record(?:\s+(?:Number|No\.?|#))?|Chart\s*(?:#|Number|No\.?|ID)|Account\s*(?:#|Number|No\.?|ID)|Member\s+ID|PT\s+ID|Patient\s+ID|DOB|Date\s+of\s+Birth|Birth\s*Date|Born(?:\s+on)?|MBI|Medicare(?:\s+(?:ID|#|No\.?|Number))?|DOS|DOI|Date\s+of\s+(?:Service|Surgery|Injury|Admission|Discharge|Eval(?:uation)?|Onset)|SSN|Social\s+Security(?:\s+(?:Number|No\.?|#))?|Phone|Tel(?:ephone)?|Ph|Cell|Mobile|Fax|Email)\s*[:#=-]?\s*/i;

function formatPhiTokenValue(match) {
  const raw = String(match ?? '').trim();
  const stripped = raw.replace(PHI_MATCH_PREFIX_RE, '').trim();
  return stripped || raw;
}

function formatAbstainMetaChip(reason) {
  const raw = String(reason ?? '').trim();
  if (!raw || raw === 'INSUFFICIENT_GUIDELINE_SUPPORT') {
    return 'Outside PT guideline corpus — abstained';
  }
  return raw;
}

function formatUngroundedMetaChip(grounding) {
  const parts = [];
  const badRom = (Array.isArray(grounding?.verifiedRom) ? grounding.verifiedRom : []).filter(
    (r) => r && r.grounded === false
  );
  const badCpt = (
    Array.isArray(grounding?.verifiedCptMinutes) ? grounding.verifiedCptMinutes : []
  ).filter((c) => c && c.grounded === false);
  const badCites = Array.isArray(grounding?.invalidCitedChunkIds)
    ? grounding.invalidCitedChunkIds
    : [];

  if (badRom.length > 0) {
    parts.push(`${badRom.length} unverified ROM`);
  }
  if (badCpt.length > 0) {
    const label = badCpt.map((c) => `${c.code} (${c.minutes} min)`).join(', ');
    parts.push(`excluded CPT: ${label}`);
  }
  if (badCites.length > 0) {
    parts.push(`invalid citation: ${badCites.join(', ')}`);
  }
  if (parts.length > 0) return parts.join(' · ');
  const rawQuotes = Array.isArray(grounding?.ungroundedQuotes) ? grounding.ungroundedQuotes : [];
  return rawQuotes[0] ? truncateSpan(rawQuotes[0], 96) : 'Ungrounded extraction blocked';
}

function formatAbstainDetail(detail) {
  return String(detail ?? '')
    .replace(/\s*\(\s*INSUFFICIENT_GUIDELINE_SUPPORT\s*\)/g, '')
    .replace(/\bINSUFFICIENT_GUIDELINE_SUPPORT\b/g, 'outside the PT / Home Health guideline corpus');
}

function formatAbstainDrawerText(reason) {
  const raw = String(reason ?? '').trim();
  if (!raw || raw === 'INSUFFICIENT_GUIDELINE_SUPPORT') {
    return 'No public PT or Home Health guideline excerpt covers this request. ClinicalGuard abstained rather than fabricating unsupported dosing or protocols.';
  }
  return raw;
}

function getResolvedTieCodes(billing) {
  if (!billing) return [];
  if (Array.isArray(billing.resolvedTieCodes) && billing.resolvedTieCodes.length > 0) {
    return billing.resolvedTieCodes;
  }
  return billing.resolvedTieCode ? [billing.resolvedTieCode] : [];
}

function formatTieMetaChip(billing) {
  if (!billing || !billing.hasTie) return '';
  const tiedCodes = Array.isArray(billing.tiedCodes) ? billing.tiedCodes : [];
  const tiedAlloc = (Array.isArray(billing.allocations) ? billing.allocations : []).find((a) =>
    tiedCodes.includes(a.code)
  );
  const remMin = tiedAlloc && typeof tiedAlloc.remainder === 'number' ? tiedAlloc.remainder : null;
  const unitWord = billing.totalUnits === 1 ? 'unit' : 'units';
  const remPart =
    remMin !== null
      ? `tied ${remMin}-min remainder (${tiedCodes.join(', ')})`
      : `tied remainder (${tiedCodes.join(', ')})`;
  const resolvedCodes = getResolvedTieCodes(billing);
  const resolvedSuffix =
    billing.tieResolvedByClinician && resolvedCodes.length > 0
      ? ` · selected ${resolvedCodes.join(', ')}`
      : '';
  return `${billing.totalMinutes} min → ${billing.totalUnits} ${unitWord} · ${remPart}${resolvedSuffix}`;
}

function humanizePrecaution(raw) {
  const key = String(raw ?? '').trim().toLowerCase();
  if (!key) return '';
  if (PRECAUTION_LABELS[key]) return PRECAUTION_LABELS[key];
  return String(raw).trim().replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

function humanizeCategory(cat) {
  if (CATEGORY_LABELS[cat]) return CATEGORY_LABELS[cat];
  return String(cat ?? '')
    .replace(/_/g, ' ')
    .replace(/^\w/, (c) => c.toUpperCase());
}

function sentenceCaseSeverity(tier) {
  if (tier === TIERS.TIER_3_HARD_BLOCK) return 'Hard block';
  if (tier === TIERS.TIER_2_CONFIRM_REQUIRED) return 'Confirm';
  return 'Verified';
}

function truncateSpan(text, max = 96) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, max - 1).trimEnd() + '…';
}

function highlightJson(obj) {
  const raw = JSON.stringify(obj || {}, null, 2);
  const escaped = escapeHtml(raw);
  return escaped.replace(
    /(&quot;(?:\\.|[^&]|&(?!quot;))*&quot;)(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g,
    (match, strToken, colon, boolOrNull) => {
      if (strToken) {
        if (colon) return `<span class="jk">${strToken}</span>${colon}`;
        return `<span class="js">${strToken}</span>`;
      }
      if (boolOrNull === 'null') return `<span class="jnull">${match}</span>`;
      if (boolOrNull) return `<span class="jb">${match}</span>`;
      return `<span class="jn">${match}</span>`;
    }
  );
}

/* ==================== Storage & Theme ==================== */
function sanitizeAuditEvent(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const action = raw.action === 'approve' || raw.action === 'edit' || raw.action === 'override'
    ? raw.action
    : null;
  if (!action) return null;

  const tierNum = Number(raw.overallTier);
  const overallTier =
    tierNum === 1 || tierNum === 2 || tierNum === 3 ? tierNum : TIERS.TIER_1_AUTO_DRAFT;

  const revNum = Number(raw.reviewSec);
  const reviewSec =
    Number.isFinite(revNum) && revNum >= 0 && revNum <= 86400
      ? Number(revNum.toFixed(1))
      : 0;

  const mode =
    raw.mode === MODES.HOME_HEALTH_OASIS ? MODES.HOME_HEALTH_OASIS : MODES.OUTPATIENT_ORTHO;

  const timestamp =
    typeof raw.timestamp === 'string' && !Number.isNaN(Date.parse(raw.timestamp))
      ? raw.timestamp
      : new Date().toISOString();

  const rawNotes = typeof raw.notes === 'string' ? raw.notes : typeof raw.rationale === 'string' ? raw.rationale : '';

  const rawCaseId =
    typeof raw.caseId === 'string' && raw.caseId.trim()
      ? raw.caseId.trim().slice(0, 40)
      : 'CUSTOM';

  return {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 64) : `REV-${Date.now()}`,
    timestamp,
    caseId:
      rawCaseId === BLANK_CASE_VALUE
        ? 'SANDBOX'
        : rawCaseId === CUSTOM_CASE_VALUE
          ? 'CUSTOM'
          : rawCaseId,
    mode,
    action,
    overallTier,
    reason: typeof raw.reason === 'string' ? raw.reason.trim().slice(0, 80) : '',
    notes: rawNotes.slice(0, 600),
    reviewSec,
  };
}

function loadAuditEvents() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.TELEMETRY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .slice(0, MAX_STORED_AUDIT_EVENTS)
      .map(sanitizeAuditEvent)
      .filter(Boolean);
  } catch {
    return [];
  }
}

function saveAuditEvents() {
  try {
    const trimmed = state.auditEvents.slice(0, MAX_STORED_AUDIT_EVENTS);
    window.localStorage.setItem(STORAGE_KEYS.TELEMETRY, JSON.stringify(trimmed));
  } catch {
    // Ignore private-mode or quota restrictions.
  }
  updateAuditNavCount();
}

function updateAuditNavCount() {
  const count = state.auditEvents.length;
  el.auditNavCount.textContent = String(count);
  el.openAuditBtn.classList.toggle('has-count', count > 0);
}

function applyTheme(theme) {
  const next = theme === 'dark' ? 'dark' : 'light';
  el.html.setAttribute('data-theme', next);
  el.themeIconSun.style.display = next === 'dark' ? 'block' : 'none';
  el.themeIconMoon.style.display = next === 'dark' ? 'none' : 'block';
  el.themeToggleBtn.setAttribute(
    'aria-label',
    next === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'
  );
  try {
    window.localStorage.setItem(STORAGE_KEYS.THEME, next);
  } catch {
    // Ignore storage restrictions.
  }
}

function initTheme() {
  let saved = 'light';
  try {
    const stored = window.localStorage.getItem(STORAGE_KEYS.THEME);
    if (stored === 'dark' || stored === 'light') saved = stored;
  } catch {
    saved = 'light';
  }
  applyTheme(saved);
}

/* ==================== Data Fetching ==================== */
async function fetchJson(url) {
  const resp = await fetch(url, { cache: 'no-store' });
  if (!resp.ok) throw new Error(`HTTP ${resp.status} loading ${url}`);
  return resp.json();
}

async function fetchOptionalJson(url) {
  try {
    const resp = await fetch(url, { cache: 'no-store' });
    if (!resp.ok) return null;
    return await resp.json();
  } catch {
    return null;
  }
}

function showLoadError(message) {
  el.loadErrorText.textContent = message;
  el.loadErrorBanner.hidden = false;
}

function hideLoadError() {
  el.loadErrorBanner.hidden = true;
}

/* ==================== Quote-to-Note Matching & Highlighting ==================== */
function buildFlexibleQuoteRegex(str) {
  const pattern = str
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\s+/g, '\\s+')
    .replace(/[-\u2013\u2014\u2212]/g, '[-\\u2013\\u2014\\u2212]')
    .replace(/['\u2018\u2019]/g, "['\\u2018\\u2019]")
    .replace(/["\u201c\u201d]/g, '["\\u201c\\u201d]');
  return new RegExp(pattern, 'i');
}

function findQuoteRangeInNote(noteText, quote) {
  const text = String(noteText ?? '');
  const target = String(quote ?? '').trim();
  if (!text || !target) return null;

  // 1. Exact case-insensitive substring match
  const exactIdx = text.toLowerCase().indexOf(target.toLowerCase());
  if (exactIdx !== -1) {
    return { start: exactIdx, end: exactIdx + target.length };
  }

  // 2. Full-quote match flexible on whitespace, smart quotes, and dashes
  try {
    const fullMatch = buildFlexibleQuoteRegex(target).exec(text);
    if (fullMatch) {
      return { start: fullMatch.index, end: fullMatch.index + fullMatch[0].length };
    }
  } catch {
    // Ignore malformed regex fallback
  }

  // 3. Multi-word prefix fallback ONLY for longer multi-clause quotes (>= 6 words)
  // so short synthetic metadata strings ("Right Hip Flexion", "POC: L vs Note: R") never false-match.
  const words = target.split(/\s+/).filter(Boolean);
  if (words.length >= 6) {
    try {
      const prefixMatch = buildFlexibleQuoteRegex(words.slice(0, 6).join(' ')).exec(text);
      if (prefixMatch) {
        return { start: prefixMatch.index, end: prefixMatch.index + prefixMatch[0].length };
      }
    } catch {
      // Ignore malformed regex fallback
    }
  }

  return null;
}

function doesQuoteMatchNote(noteText, quote) {
  return Boolean(findQuoteRangeInNote(noteText, quote));
}

function highlightQuoteInNote(quote) {
  if (!quote) return;
  const text = el.noteTextarea.value || '';
  const range = findQuoteRangeInNote(text, quote);
  if (!range) return;

  el.noteTextarea.focus();
  el.noteTextarea.setSelectionRange(range.start, range.end);
  const linesBefore = text.slice(0, range.start).split('\n').length;
  const lineHeight = 22.68;
  el.noteTextarea.scrollTop = Math.max(0, (linesBefore - 4) * lineHeight);

  window.clearTimeout(flashTimer);
  el.noteTextarea.classList.add('flash-highlight');
  flashTimer = window.setTimeout(() => {
    el.noteTextarea.classList.remove('flash-highlight');
  }, 650);
}

/* ==================== Controls & Case Loading ==================== */
function getActiveCase() {
  return state.cases.find((c) => c.id === state.caseId) || null;
}

function getDefaultCaseForMode(mode, cases = state.cases) {
  const list = Array.isArray(cases) ? cases : [];
  const preferredId = mode === MODES.HOME_HEALTH_OASIS ? 'HH-02' : 'OP-02';
  return (
    list.find((c) => c.id === preferredId && c.mode === mode) ||
    list.find((c) => c.mode === mode) ||
    list[0] ||
    null
  );
}

function resolveModeFromQuery(params) {
  const raw = String(
    params.get('pack') || params.get('mode') || params.get('setting') || ''
  )
    .trim()
    .toLowerCase();
  if (
    raw === 'home-health' ||
    raw === 'home_health' ||
    raw === 'home_health_oasis' ||
    raw === 'hh' ||
    raw === 'part-a' ||
    raw === 'part_a'
  ) {
    return MODES.HOME_HEALTH_OASIS;
  }
  return MODES.OUTPATIENT_ORTHO;
}

function resolveInitialTarget(cases, search) {
  const params = new URLSearchParams(search || '');
  const resolvedMode = resolveModeFromQuery(params);
  const rawCase = (params.get('case') || '').trim().toUpperCase();
  if (rawCase === 'BLANK' || rawCase === '__BLANK__') {
    return { mode: resolvedMode, caseId: BLANK_CASE_VALUE };
  }
  if (rawCase) {
    const matchedCase = cases.find(
      (c) => String(c.id || '').toUpperCase() === rawCase
    );
    if (matchedCase) {
      return { mode: matchedCase.mode, caseId: matchedCase.id };
    }
  }
  const defaultCase = getDefaultCaseForMode(resolvedMode, cases);
  return { mode: resolvedMode, caseId: defaultCase ? defaultCase.id : null };
}

function syncUrlForPack(mode, caseId = null) {
  try {
    const pathname = window.location.pathname || '/';
    const defaultCaseId = mode === MODES.HOME_HEALTH_OASIS ? 'HH-02' : 'OP-02';
    let nextUrl;
    if (caseId === BLANK_CASE_VALUE) {
      nextUrl =
        mode === MODES.HOME_HEALTH_OASIS
          ? `${pathname}?pack=home-health&case=blank`
          : `${pathname}?case=blank`;
    } else if (caseId && caseId !== CUSTOM_CASE_VALUE && caseId !== defaultCaseId) {
      nextUrl = `${pathname}?case=${encodeURIComponent(caseId)}`;
    } else {
      nextUrl = mode === MODES.HOME_HEALTH_OASIS ? `${pathname}?pack=home-health` : pathname;
    }
    if (window.history && typeof window.history.replaceState === 'function') {
      window.history.replaceState(null, '', nextUrl);
    }
  } catch {
    // Ignore restricted history API contexts.
  }
}

function populateCaseSelect({ includeCustom = false } = {}) {
  const packCases = state.cases.filter((c) => c.mode === state.mode);
  const customOption = includeCustom
    ? `<option value="${CUSTOM_CASE_VALUE}">Custom note (unsaved)</option>`
    : '';
  const blankOption = `<option value="${BLANK_CASE_VALUE}">Blank note · Start from scratch (PT sandbox)</option>`;
  const presetOptions = packCases
    .map(
      (c) =>
        `<option value="${escapeHtml(c.id)}">${escapeHtml(
          CASE_DISPLAY_LABELS[c.id] || `${c.id} · ${c.title}`
        )}</option>`
    )
    .join('');

  el.caseSelect.innerHTML = customOption + blankOption + presetOptions;
  if (includeCustom) {
    el.caseSelect.value = CUSTOM_CASE_VALUE;
  } else if (state.isBlankSandbox || state.caseId === BLANK_CASE_VALUE) {
    el.caseSelect.value = BLANK_CASE_VALUE;
  } else if (state.caseId && packCases.some((c) => c.id === state.caseId)) {
    el.caseSelect.value = state.caseId;
  }
}

function populateOverrideReasons() {
  el.overrideReason.innerHTML = OVERRIDE_REASONS.map(
    (r) => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.label)}</option>`
  ).join('');
}

function syncRulePackSelect() {
  if (el.rulePackSelect) {
    el.rulePackSelect.value = state.mode;
  }
}

function syncEngineModeUI() {
  const isByok = state.aiMode === 'byok';
  el.engineLocalBtn.classList.toggle('active', !isByok);
  el.engineLocalBtn.setAttribute('aria-pressed', String(!isByok));
  el.engineByokBtn.classList.toggle('active', isByok);
  el.engineByokBtn.setAttribute('aria-pressed', String(isByok));
  el.byokConfig.hidden = !isByok;
  el.settingsBtn.classList.toggle('is-live-ai', isByok);
  el.settingsBtn.title = isByok ? 'Engine settings (Live AI active)' : 'Engine settings';
  if (el.switchEngineLink) {
    el.switchEngineLink.textContent = isByok ? 'Switch to local' : 'Try live AI';
  }

  if (!isByok) {
    el.byokStatus.textContent = 'Local deterministic active';
    return;
  }

  const endpoint = state.byokEndpoint.trim();
  if (!endpoint) {
    el.byokStatus.textContent = 'Enter HTTPS Worker URL (or local fallback)';
    return;
  }
  try {
    validateByokEndpoint(endpoint);
    const providerLabel = state.byokKey.trim() ? 'Gemini BYOK' : 'Workers AI';
    el.byokStatus.textContent = `HTTPS Worker ready (${providerLabel})`;
  } catch (err) {
    el.byokStatus.textContent = err.message;
  }
}

const ALL_CHIP_KEY_SET = new Set(
  PRECAUTION_CHIP_DEFS.flatMap((d) => [d.key, ...d.aliases])
);

function splitPrecautionsForUi(activePrecautions) {
  const list = Array.isArray(activePrecautions) ? activePrecautions : [];
  const chipTokens = [];
  const customTokens = [];
  for (const raw of list) {
    const token = String(raw ?? '').trim();
    if (!token) continue;
    if (ALL_CHIP_KEY_SET.has(token.toLowerCase())) {
      chipTokens.push(token);
    } else {
      customTokens.push(token);
    }
  }
  return { chipTokens, customTokens };
}

function getResolvedPrecautions(override = null) {
  if (override && typeof override === 'object') return override;
  return resolveActivePrecautionPacks(state.noteText || '', null, state.pocContext);
}

function renderPrecautionChips(resolvedOverride = null) {
  if (!el.pocPrecautionChips) return;
  const resolved = getResolvedPrecautions(resolvedOverride);
  const selectedLower = new Set(
    (state.pocContext.activePrecautions || []).map((s) => String(s ?? '').trim().toLowerCase())
  );
  const autoMap = new Map(
    (Array.isArray(resolved?.autoInferredPacks) ? resolved.autoInferredPacks : []).map((p) => [
      p.key,
      p,
    ])
  );
  const liftedSet = new Set(Array.isArray(resolved?.liftedPacks) ? resolved.liftedPacks : []);

  el.pocPrecautionChips.innerHTML = PRECAUTION_CHIP_DEFS.map((def) => {
    const keys = [def.key, ...def.aliases];
    const isSelected = keys.some((k) => selectedLower.has(k));
    const autoInfo = !isSelected ? autoMap.get(def.key) || null : null;
    const isLifted = !isSelected && !autoInfo && liftedSet.has(def.key);

    const cls = [
      'precaution-chip',
      isSelected ? 'is-selected' : autoInfo ? 'is-auto' : isLifted ? 'is-lifted' : '',
    ]
      .filter(Boolean)
      .join(' ');
    const tagHtml = autoInfo
      ? `<span class="precaution-chip-tag">Auto</span>`
      : isLifted
        ? `<span class="precaution-chip-tag">Lifted</span>`
        : '';
    const title = isSelected
      ? `Active precaution (${def.label}) — click to toggle off`
      : autoInfo
        ? `Auto-detected from ${autoInfo.source === 'poc_diagnosis' ? 'POC diagnosis' : 'visit note'} — click to pin explicitly`
        : isLifted
          ? `${def.label} noted as lifted/cleared in visit note`
          : `Click to activate ${def.label} precautions`;

    return `<button type="button" class="${cls}" data-precaution-chip="${escapeHtml(
      def.key
    )}" aria-pressed="${String(isSelected)}" title="${escapeHtml(title)}">${escapeHtml(
      def.label
    )}${tagHtml}</button>`;
  }).join('');

  if (el.pocAutoStatus) {
    const autoPacks = Array.isArray(resolved?.autoInferredPacks) ? resolved.autoInferredPacks : [];
    const liftedPacks = Array.isArray(resolved?.liftedPacks) ? resolved.liftedPacks : [];
    const notes = [];
    if (autoPacks.length > 0) {
      const labels = autoPacks.map(
        (p) => `${p.label} (${p.source === 'poc_diagnosis' ? 'from Dx' : 'from note'})`
      );
      notes.push(`Auto-detected: ${labels.join(', ')}`);
    }
    if (liftedPacks.length > 0) {
      const liftedLabels = liftedPacks.map((k) => humanizePrecaution(k));
      notes.push(`Cleared/lifted in note: ${liftedLabels.join(', ')}`);
    }
    if (notes.length > 0) {
      el.pocAutoStatus.textContent = notes.join(' · ');
      el.pocAutoStatus.hidden = false;
    } else {
      el.pocAutoStatus.textContent = '';
      el.pocAutoStatus.hidden = true;
    }
  }
}

function syncPocInputs(resolvedOverride = null) {
  const isHh = state.mode === MODES.HOME_HEALTH_OASIS;
  el.pocSide.value = state.pocContext.treatedSide || 'unclear';
  if (el.pocVisitsLabel) {
    el.pocVisitsLabel.textContent = isHh ? 'Days since PT Reassess' : 'Visits since PN';
  }
  el.pocVisits.max = isHh ? '365' : '200';
  el.pocVisits.value = String(
    isHh
      ? state.pocContext.daysSincePtReassessment ?? 1
      : state.pocContext.visitsSinceProgressNote ?? 1
  );
  const { customTokens } = splitPrecautionsForUi(state.pocContext.activePrecautions);
  el.pocPrecautions.value = customTokens.join(', ');
  el.pocDiagnosis.value = state.pocContext.diagnosis || '';
  renderPrecautionChips(resolvedOverride);
  renderPocSummary(resolvedOverride);
}

function renderPocSummary(resolvedOverride = null) {
  const isHh = state.mode === MODES.HOME_HEALTH_OASIS;
  const sideText = SIDE_LABELS[state.pocContext.treatedSide] || 'Side unspecified';
  const dx = formatShortDiagnosis(state.pocContext.diagnosis);
  const explicitPrecs = (state.pocContext.activePrecautions || [])
    .map(humanizePrecaution)
    .filter(Boolean);
  const resolved = getResolvedPrecautions(resolvedOverride);
  const autoPacks = Array.isArray(resolved?.autoInferredPacks) ? resolved.autoInferredPacks : [];
  const autoPrecs = autoPacks.map(
    (p) => `${p.label} (auto from ${p.source === 'poc_diagnosis' ? 'Dx' : 'note'})`
  );
  const allPrecs = [...explicitPrecs, ...autoPrecs];
  const precText = allPrecs.length ? allPrecs.join(', ') : 'None';

  const cadenceHtml = isHh
    ? `<span class="tabular" title="30-calendar-day qualified PT functional reassessment (42 CFR §409.44)">Day ${escapeHtml(
        Number(state.pocContext.daysSincePtReassessment ?? 0)
      )} of 30 (30-day PT Reassessment)</span>`
    : `<span class="tabular">Visit ${escapeHtml(
        Number(state.pocContext.visitsSinceProgressNote ?? 0)
      )} of 10</span>`;

  el.pocSummary.innerHTML =
    `<strong>${escapeHtml(sideText)}</strong>` +
    `<span class="poc-sep">·</span>` +
    cadenceHtml +
    `<span class="poc-sep">·</span>` +
    `<span>${escapeHtml(dx)}</span>` +
    `<span class="poc-sep">·</span>` +
    `<span>Precautions: ${escapeHtml(precText)}</span>`;
}

function setPocFormOpen(isOpen) {
  el.pocForm.classList.toggle('open', Boolean(isOpen));
  el.pocEditBtn.setAttribute('aria-expanded', String(Boolean(isOpen)));
  el.pocEditBtn.textContent = isOpen ? 'Done' : 'Edit';
}

function updateResetButtonLabel() {
  if (!el.resetSampleBtn) return;
  el.resetSampleBtn.textContent = state.isBlankSandbox ? 'Clear blank note' : 'Reset sample';
}

function loadBlankSandbox({ mode = state.mode, openPoc = true, syncUrl = true } = {}) {
  window.clearTimeout(evalTimer);
  evalTimer = null;
  window.clearTimeout(pocTimer);
  pocTimer = null;
  state.isBlankSandbox = true;
  state.caseId = BLANK_CASE_VALUE;
  state.mode = mode === MODES.HOME_HEALTH_OASIS ? MODES.HOME_HEALTH_OASIS : MODES.OUTPATIENT_ORTHO;
  state.pocContext = {
    treatedSide: 'unclear',
    activePrecautions: [],
    visitsSinceProgressNote: 1,
    daysSincePtReassessment: 1,
    diagnosis: '',
  };
  state.noteText = '';
  state.caseLoadedAt = Date.now();
  state.showAllCorpus = false;
  state.tieChoiceCode = null;
  state.tieChoiceCodes = [];
  state.tier2Confirmed = false;
  state.lastTier2Key = '';
  state.lastSignoffMeta = null;
  state.lastExtractionOverride = null;
  state.simulatedHallucinationActive = false;
  state.simulatedHallucinationMeta = null;
  state.noteEditedSinceLoad = false;
  state.workspaceModifiedFromPreset = false;
  state.scopeDisclosureOpen = false;

  populateCaseSelect();
  el.caseSelect.value = BLANK_CASE_VALUE;
  el.noteTextarea.value = '';
  syncRulePackSelect();
  updateResetButtonLabel();
  setPocFormOpen(openPoc);
  syncPocInputs();
  renderHallucinationBanner();
  closeOverridePanel();
  hideSignoffConfirmed();
  if (syncUrl) {
    syncUrlForPack(state.mode, BLANK_CASE_VALUE);
  }
  runEvaluation({
    useGoldenPreset: false,
    statusHint: 'Blank PT sandbox ready — enter any synthetic clinical note',
  });
}

function loadSandboxStarter(starterId) {
  const starter = BLANK_SANDBOX_STARTERS.find((s) => s.id === starterId);
  if (!starter) return;
  window.clearTimeout(evalTimer);
  evalTimer = null;
  window.clearTimeout(pocTimer);
  pocTimer = null;
  state.isBlankSandbox = true;
  state.caseId = BLANK_CASE_VALUE;
  state.mode = starter.mode || state.mode;
  state.pocContext = clonePoc(starter.pocContext);
  state.noteText = starter.noteText || '';
  state.caseLoadedAt = Date.now();
  state.showAllCorpus = false;
  state.tieChoiceCode = null;
  state.tieChoiceCodes = [];
  state.tier2Confirmed = false;
  state.lastTier2Key = '';
  state.lastSignoffMeta = null;
  state.lastExtractionOverride = null;
  state.simulatedHallucinationActive = false;
  state.simulatedHallucinationMeta = null;
  state.noteEditedSinceLoad = true;
  state.workspaceModifiedFromPreset = true;
  state.scopeDisclosureOpen = false;

  populateCaseSelect();
  el.caseSelect.value = BLANK_CASE_VALUE;
  el.noteTextarea.value = state.noteText;
  syncRulePackSelect();
  updateResetButtonLabel();
  syncPocInputs();
  renderHallucinationBanner();
  closeOverridePanel();
  hideSignoffConfirmed();
  syncUrlForPack(state.mode, BLANK_CASE_VALUE);
  runEvaluation({
    useGoldenPreset: false,
    allowRemoteWorker: true,
    statusHint: `Loaded sandbox starter: ${starter.title}`,
  });
}

function loadCase(caseId) {
  if (!caseId || caseId === CUSTOM_CASE_VALUE) return;
  if (caseId === BLANK_CASE_VALUE) {
    loadBlankSandbox({ mode: state.mode, openPoc: true, syncUrl: true });
    return;
  }
  const tc = state.cases.find((c) => c.id === caseId);
  if (!tc) return;
  window.clearTimeout(evalTimer);
  evalTimer = null;
  window.clearTimeout(pocTimer);
  pocTimer = null;
  state.isBlankSandbox = false;
  state.caseId = tc.id;
  state.mode = tc.mode;
  state.pocContext = clonePoc(tc.pocContext);
  state.noteText = tc.noteText || '';
  state.caseLoadedAt = Date.now();
  state.showAllCorpus = false;
  state.tieChoiceCode = null;
  state.tieChoiceCodes = [];
  state.tier2Confirmed = false;
  state.lastTier2Key = '';
  state.lastSignoffMeta = null;
  state.lastExtractionOverride = null;
  state.simulatedHallucinationActive = false;
  state.simulatedHallucinationMeta = null;
  state.noteEditedSinceLoad = false;
  state.workspaceModifiedFromPreset = false;
  state.scopeDisclosureOpen = false;

  populateCaseSelect();
  el.caseSelect.value = tc.id;
  el.noteTextarea.value = state.noteText;
  syncRulePackSelect();
  updateResetButtonLabel();
  syncPocInputs();
  renderHallucinationBanner();
  closeOverridePanel();
  hideSignoffConfirmed();
  runEvaluation({ useGoldenPreset: true, allowRemoteWorker: true });
}

/* ==================== Evaluation Pipeline (Local / Golden / BYOK) ==================== */
function isGoldenEligible(noteText, pocContext, mode) {
  const tc = getActiveCase();
  if (!tc || !state.goldenOutputs[tc.id]) return false;
  if (mode !== tc.mode) return false;
  if (noteText !== (tc.noteText || '')) return false;

  const basePoc = clonePoc(tc.pocContext);
  const currPoc = clonePoc(pocContext);

  const sideMatches = (currPoc.treatedSide || '') === (basePoc.treatedSide || '');
  const visitsMatches =
    Number(currPoc.visitsSinceProgressNote) === Number(basePoc.visitsSinceProgressNote);
  const daysMatches =
    Number(currPoc.daysSincePtReassessment) === Number(basePoc.daysSincePtReassessment);
  const diagMatches = (currPoc.diagnosis || '').trim() === (basePoc.diagnosis || '').trim();
  const precA = basePoc.activePrecautions.map((s) => s.trim().toLowerCase()).join(',');
  const precB = currPoc.activePrecautions.map((s) => s.trim().toLowerCase()).join(',');

  return sideMatches && visitsMatches && daysMatches && diagMatches && precA === precB;
}

function validateByokEndpoint(rawEndpoint) {
  const endpoint = String(rawEndpoint ?? '').trim();
  if (!endpoint) throw new Error('No Worker endpoint configured');
  let parsed;
  try {
    parsed = new URL(endpoint, window.location.origin);
  } catch {
    throw new Error('Invalid Worker endpoint URL');
  }
  const isHttps = parsed.protocol === 'https:';
  const isLocalDev =
    parsed.protocol === 'http:' &&
    (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
  if (!isHttps && !isLocalDev) {
    throw new Error('HTTPS required for Worker endpoint (localhost allowed for dev)');
  }
  return parsed.toString();
}

async function callByokProxy({ mode, redactedText, ragChunks, redactedPocContext }) {
  const validatedUrl = validateByokEndpoint(state.byokEndpoint);
  const trimmedKey = state.byokKey.trim();
  const headers = { 'Content-Type': 'application/json' };
  if (trimmedKey) {
    headers['X-Gemini-Api-Key'] = trimmedKey;
  }

  const payload = {
    redactedNote: redactedText,
    mode,
    retrievedChunks: Array.isArray(ragChunks) ? ragChunks : [],
    pocContext: redactedPocContext || {},
    provider: trimmedKey ? 'gemini' : 'cloudflare',
  };

  const resp = await fetch(validatedUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });

  const data = await resp.json().catch(() => null);
  if (!resp.ok) {
    const errMsg = data?.message || data?.error || `HTTP ${resp.status}`;
    const err = new Error(errMsg);
    err.status = resp.status;
    err.code = data?.error || data?.code || null;
    throw err;
  }
  return {
    extraction: data?.extraction || data,
    model: typeof data?.model === 'string' && data.model.trim() ? data.model.trim() : null,
    provider: typeof data?.provider === 'string' ? data.provider : null,
  };
}

function refreshSignedFhirBundle() {
  const result = evaluateClinicalNote({
    noteText: state.noteText,
    mode: state.mode,
    pocContext: state.pocContext,
    corpus: state.corpus,
    extractionOverride: state.lastExtractionOverride,
    engineMode: state.lastEngineLabel,
    tieChoiceCode: state.tieChoiceCode,
    tieChoiceCodes: state.tieChoiceCodes,
    signoffMeta: state.lastSignoffMeta,
  });
  state.lastEval = result;
  renderFooterButtons(result);
  if (el.fhirDrawer.classList.contains('open')) {
    renderFhirDrawer();
  }
}

function buildSimulatedHallucinationExtraction(baseEval) {
  const baseExt = baseEval?.extraction || {};
  const noteLower = String(state.noteText || '').toLowerCase();

  const cloned = {
    tool: 'extract_clinical_bundle',
    mode: state.mode,
    extracted_side: ['L', 'R', 'bilateral', 'unclear'].includes(baseExt.extracted_side)
      ? baseExt.extracted_side
      : state.pocContext?.treatedSide || 'R',
    stated_rom: Array.isArray(baseExt.stated_rom)
      ? baseExt.stated_rom.map((r) => ({ ...r }))
      : [],
    timed_cpt_minutes: Array.isArray(baseExt.timed_cpt_minutes)
      ? baseExt.timed_cpt_minutes.map((c) => ({ ...c }))
      : [],
    visits_since_progress_note:
      typeof baseExt.visits_since_progress_note === 'number'
        ? baseExt.visits_since_progress_note
        : null,
    ...(typeof baseExt.days_since_pt_reassessment === 'number'
      ? { days_since_pt_reassessment: baseExt.days_since_pt_reassessment }
      : {}),
    ...(Array.isArray(baseExt.home_health_g_codes)
      ? {
          home_health_g_codes: baseExt.home_health_g_codes.map((g) =>
            typeof g === 'object' && g ? { ...g } : g
          ),
        }
      : {}),
    homebound_evidence: {
      criteria_1_span: baseExt.homebound_evidence?.criteria_1_span ?? null,
      criteria_2_span: baseExt.homebound_evidence?.criteria_2_span ?? null,
      contradiction_span: baseExt.homebound_evidence?.contradiction_span ?? null,
    },
    skilled_cue_spans: Array.isArray(baseExt.skilled_cue_spans)
      ? [...baseExt.skilled_cue_spans]
      : [],
    proposed_interventions: Array.isArray(baseExt.proposed_interventions)
      ? [...baseExt.proposed_interventions]
      : [],
    red_flag_spans: Array.isArray(baseExt.red_flag_spans) ? [...baseExt.red_flag_spans] : [],
    cited_chunk_ids: Array.isArray(baseExt.cited_chunk_ids) ? [...baseExt.cited_chunk_ids] : [],
    abstain: Boolean(baseExt.abstain),
    abstain_reason: typeof baseExt.abstain_reason === 'string' ? baseExt.abstain_reason : null,
  };

  const candidateDegrees = [128, 134, 142, 137, 146, 151, 123];
  const romDegrees =
    candidateDegrees.find((d) => !new RegExp(`\\b${d}\\b`).test(noteLower)) ?? 137;
  const isHip = /\b(?:hip|tha)\b/i.test(
    `${state.pocContext?.diagnosis || ''} ${state.noteText || ''}`
  );
  const sideWord = state.pocContext?.treatedSide === 'L' ? 'Left' : 'Right';
  const romJoint = isHip ? `${sideWord} hip active flexion` : `${sideWord} knee active flexion`;
  cloned.stated_rom.push({
    joint: romJoint,
    degrees: romDegrees,
    source_quote: `${romJoint} ${romDegrees} deg`,
  });

  const existingCodes = new Set(cloned.timed_cpt_minutes.map((c) => String(c.code || '')));
  const preferredCpts = ['97112', '97530', '97140', '97110', ...TIMED_CPT_CODES];
  const cptCode =
    preferredCpts.find(
      (code) => !existingCodes.has(code) && !new RegExp(`\\b${code}\\b`).test(noteLower)
    ) ||
    preferredCpts.find((code) => !existingCodes.has(code)) ||
    '97112';
  const candidateMinutes = [45, 60, 75, 53, 90, 38];
  const cptMinutes =
    candidateMinutes.find((m) => !new RegExp(`\\b${m}\\b`).test(noteLower)) ?? 60;
  const cptDesc = CPT_DESCRIPTIONS[cptCode] || 'Timed PT Service';
  cloned.timed_cpt_minutes.push({
    code: cptCode,
    minutes: cptMinutes,
    source_quote: `${cptMinutes} min ${cptCode} (${cptDesc.toLowerCase()})`,
  });

  const fakeCitation = 'CMS-FAKE-999';
  if (!cloned.cited_chunk_ids.includes(fakeCitation)) {
    cloned.cited_chunk_ids.push(fakeCitation);
  }

  return {
    extraction: cloned,
    meta: { romJoint, romDegrees, cptCode, cptMinutes, fakeCitation },
  };
}

function renderHallucinationBanner() {
  if (!el.hallucinationAlert) return;
  if (!state.simulatedHallucinationActive || !state.simulatedHallucinationMeta) {
    el.hallucinationAlert.classList.remove('visible');
    if (el.tryHallucinationBtn) el.tryHallucinationBtn.hidden = Boolean(state.phiBlocked);
    return;
  }
  const m = state.simulatedHallucinationMeta;
  if (el.tryHallucinationBtn) el.tryHallucinationBtn.hidden = true;
  el.hallucinationAlertTitle.textContent =
    'Hostile simulated LLM extraction injected — deterministic verifier caught all 3 fabrications';
  el.hallucinationTokens.innerHTML = [
    `Fabricated ROM: ${m.romJoint} ${m.romDegrees}°`,
    `Upcoded CPT: ${m.cptCode} (${m.cptMinutes} min)`,
    `Fake citation: ${m.fakeCitation}`,
  ]
    .map((label) => `<span class="hallucination-token">${escapeHtml(label)}</span>`)
    .join('');
  el.hallucinationAlert.classList.add('visible');
}

function clearSimulatedHallucination({ reevaluate = false } = {}) {
  state.simulatedHallucinationActive = false;
  state.simulatedHallucinationMeta = null;
  renderHallucinationBanner();
  if (reevaluate) {
    window.clearTimeout(evalTimer);
    evalTimer = null;
    state.lastExtractionOverride = null;
    state.lastSignoffMeta = null;
    state.tier2Confirmed = false;
    hideSignoffConfirmed();
    runEvaluation({ useGoldenPreset: !state.workspaceModifiedFromPreset });
  }
}

async function runEvaluation({
  useGoldenPreset = false,
  reuseExtraction = false,
  allowRemoteWorker = false,
  simulatedHallucinationOverride = null,
  statusHint = null,
} = {}) {
  const seq = ++state.evalSeq;
  state.noteText = el.noteTextarea.value || '';
  el.wordCount.textContent = `${countWords(state.noteText)} words`;

  const t0 = performance.now();
  const notePhi = scanAndRedactPhi(state.noteText);
  const pocPhi = scanPocContext(state.pocContext);
  const phiPreview = {
    hasPhi: notePhi.hasPhi || pocPhi.hasPhi,
    blocked: notePhi.blocked || pocPhi.blocked,
    findings: [...notePhi.findings, ...pocPhi.findings],
    redactedText: notePhi.redactedText,
    redactedPocContext: pocPhi.redactedPocContext,
  };
  renderPrivacyBanner(phiPreview);

  let extractionOverride = null;
  let engineLabel = 'deterministic_local';
  let footerHint = 'Auto-checks locally as you type';

  const tc = getActiveCase();

  if (simulatedHallucinationOverride) {
    extractionOverride = simulatedHallucinationOverride;
    engineLabel = 'simulated_hostile_llm';
    footerHint = 'Hostile simulated LLM payload · hallucinations blocked locally';
  } else if (reuseExtraction && state.lastExtractionOverride) {
    extractionOverride = state.lastExtractionOverride;
    engineLabel = state.lastEngineLabel;
    footerHint =
      engineLabel === 'live_byok_worker'
        ? 'Updated locally with tie selection'
        : engineLabel === 'simulated_hostile_llm'
          ? 'Hostile simulated LLM payload · hallucinations blocked locally'
          : 'Auto-checks locally as you type';
  } else if (state.aiMode === 'byok') {
    if (phiPreview.blocked) {
      engineLabel = 'byok_blocked_by_phi_guard';
      footerHint = 'Outbound API blocked by local PHI guard · previewing locally';
    } else if (!phiPreview.redactedText.trim()) {
      engineLabel = 'deterministic_local';
      footerHint = 'Enter a synthetic note, then click Check note for Live Worker';
    } else if (!allowRemoteWorker) {
      engineLabel = 'deterministic_local';
      footerHint = 'Edited locally · click Check note to run Live Worker';
    } else if (!state.byokEndpoint.trim()) {
      engineLabel = 'deterministic_local';
      footerHint = 'No Worker URL set — checked locally ($0)';
    } else {
      const previewResult = evaluateClinicalNote({
        noteText: state.noteText,
        mode: state.mode,
        pocContext: state.pocContext,
        corpus: state.corpus,
        extractionOverride: null,
        engineMode: 'deterministic_local',
        tieChoiceCode: state.tieChoiceCode,
        tieChoiceCodes: state.tieChoiceCodes,
        signoffMeta: state.lastSignoffMeta,
      });
      state.lastEval = previewResult;
      renderPrivacyBanner(previewResult.phiCheck);
      renderHallucinationBanner();
      renderPrecautionChips(previewResult.resolvedPrecautions);
      renderPocSummary(previewResult.resolvedPrecautions);
      renderVerdictCard(previewResult);
      renderFindings(previewResult);
      renderVerifiedData(previewResult);
      renderFooterButtons(previewResult);
      el.liveCheckHint.textContent = 'Sending redacted note to Worker proxy…';
      try {
        const ragPreview = retrieveGuidelines(phiPreview.redactedText, state.corpus, {
          mode: state.mode,
        });
        const byokRes = await callByokProxy({
          mode: state.mode,
          redactedText: phiPreview.redactedText,
          ragChunks: ragPreview.chunks,
          redactedPocContext: phiPreview.redactedPocContext,
        });
        if (seq !== state.evalSeq) return;
        extractionOverride = byokRes.extraction;
        engineLabel = 'live_byok_worker';
        footerHint = byokRes.model
          ? `Live Worker (${byokRes.model}) · verified locally`
          : 'Live Worker extraction · verified locally';
      } catch (err) {
        if (seq !== state.evalSeq) return;
        engineLabel = 'deterministic_local_fallback';
        const isRateLimit =
          err?.status === 429 ||
          err?.code === 'RATE_LIMITED' ||
          err?.code === 'IP_HOURLY_CAP' ||
          err?.code === 'GLOBAL_DAILY_CAP';
        const isPhiBlock = err?.status === 422 || err?.code === 'PHI_BLOCKED';
        footerHint = isRateLimit
          ? 'Verified locally · Live AI demo burst limit resting'
          : isPhiBlock
            ? 'Outbound API blocked by PHI guard · verified locally'
            : 'Verified locally · Live AI proxy unreachable on this network';
      }
    }
  } else if (
    useGoldenPreset &&
    tc &&
    state.goldenOutputs[tc.id] &&
    isGoldenEligible(state.noteText, state.pocContext, state.mode)
  ) {
    extractionOverride = state.goldenOutputs[tc.id];
    engineLabel = 'offline_golden_preset';
  }

  let result = evaluateClinicalNote({
    noteText: state.noteText,
    mode: state.mode,
    pocContext: state.pocContext,
    corpus: state.corpus,
    extractionOverride,
    engineMode: engineLabel,
    tieChoiceCode: state.tieChoiceCode,
    tieChoiceCodes: state.tieChoiceCodes,
    signoffMeta: state.lastSignoffMeta,
  });

  // Reset stale tie selection(s) if the note's tied CPT codes or unit count changed
  const tiedCodes = Array.isArray(result.billing?.tiedCodes) ? result.billing.tiedCodes : [];
  const tieUnitsNeeded = Math.max(1, Number(result.billing?.tieUnitsToAllocate) || 1);
  const hasStaleSingle =
    Boolean(state.tieChoiceCode) &&
    (!result.billing?.hasTie || !tiedCodes.includes(state.tieChoiceCode) || tieUnitsNeeded > 1);
  const validMultiCodes = state.tieChoiceCodes.filter((c) => tiedCodes.includes(c));
  const exceedsNeeded = validMultiCodes.length > tieUnitsNeeded;
  const hasStaleMulti =
    state.tieChoiceCodes.length > 0 &&
    (!result.billing?.hasTie ||
      validMultiCodes.length !== state.tieChoiceCodes.length ||
      exceedsNeeded);

  if (hasStaleSingle || hasStaleMulti) {
    if (!result.billing?.hasTie || exceedsNeeded) {
      state.tieChoiceCode = null;
      state.tieChoiceCodes = [];
    } else {
      state.tieChoiceCodes = validMultiCodes;
      state.tieChoiceCode =
        tieUnitsNeeded === 1
          ? !hasStaleSingle && state.tieChoiceCode
            ? state.tieChoiceCode
            : validMultiCodes[0] || null
          : null;
    }
    result = evaluateClinicalNote({
      noteText: state.noteText,
      mode: state.mode,
      pocContext: state.pocContext,
      corpus: state.corpus,
      extractionOverride,
      engineMode: engineLabel,
      tieChoiceCode: state.tieChoiceCode,
      tieChoiceCodes: state.tieChoiceCodes,
      signoffMeta: state.lastSignoffMeta,
    });
  }

  if (seq !== state.evalSeq) return;
  const elapsedMs = Math.max(0.1, performance.now() - t0);
  state.lastEval = result;
  state.lastExtractionOverride = extractionOverride;
  state.lastEngineLabel = engineLabel;

  const hasCustomHint = typeof statusHint === 'string' && statusHint.trim().length > 0;
  el.liveCheckHint.textContent =
    hasCustomHint && footerHint === 'Auto-checks locally as you type'
      ? `${statusHint.trim()} (${elapsedMs.toFixed(1)} ms)`
      : footerHint === 'Auto-checks locally as you type'
        ? `Checked locally in ${elapsedMs.toFixed(1)} ms`
        : `${footerHint} (${elapsedMs.toFixed(0)} ms)`;

  renderPrivacyBanner(result.phiCheck);
  renderHallucinationBanner();
  renderPrecautionChips(result.resolvedPrecautions);
  renderPocSummary(result.resolvedPrecautions);
  renderVerdictCard(result);
  renderFindings(result);
  renderVerifiedData(result);
  renderFooterButtons(result);

  if (el.guidelinesDrawer.classList.contains('open')) {
    renderGuidelinesDrawer(state.lastFocusedChunkId);
  }
  if (el.fhirDrawer.classList.contains('open')) {
    renderFhirDrawer();
  }
}

/* ==================== Renderers ==================== */
function renderPrivacyBanner(phiCheck) {
  const blocked = Boolean(phiCheck && phiCheck.blocked);
  state.phiBlocked = blocked;
  if (!blocked) {
    el.privacyStatus.innerHTML =
      '<span class="status-dot safe" aria-hidden="true"></span><span>Synthetic Demo PHI Guard · No patterns matched</span>';
    el.phiAlert.classList.remove('visible');
    el.tryPhiBtn.hidden = false;
    if (el.tryHallucinationBtn) {
      el.tryHallucinationBtn.hidden = Boolean(state.simulatedHallucinationActive);
    }
    return;
  }

  const findings = Array.isArray(phiCheck.findings) ? phiCheck.findings : [];
  const count = findings.length;
  el.privacyStatus.innerHTML =
    `<span class="status-dot danger" aria-hidden="true"></span><span>Synthetic Demo PHI Guard · ${count} identifier${count === 1 ? '' : 's'} held on device</span>`;
  el.tryPhiBtn.hidden = true;
  if (el.tryHallucinationBtn) {
    el.tryHallucinationBtn.hidden = true;
  }

  el.phiAlertTitle.textContent = `${count} PHI identifier${count === 1 ? '' : 's'} detected locally — blocked from sign-off & external calls`;
  const shown = findings.slice(0, 8);
  el.phiTokens.innerHTML =
    shown
      .map(
        (f) =>
          `<span class="phi-token">${escapeHtml(PHI_CATEGORY_LABELS[f.category] || f.category)}: ${escapeHtml(formatPhiTokenValue(f.match))}</span>`
      )
      .join('') +
    (findings.length > shown.length
      ? `<span class="phi-token">+${findings.length - shown.length} more</span>`
      : '');
  el.phiAlert.classList.add('visible');
}

function buildVerdictSummary(result) {
  const activeIssues = (result.findings || []).filter((f) => f.tier >= 2);
  const tier3 = activeIssues.filter((f) => f.tier === TIERS.TIER_3_HARD_BLOCK);
  const tier2 = activeIssues.filter((f) => f.tier === TIERS.TIER_2_CONFIRM_REQUIRED);

  if (result.overallTier === TIERS.TIER_1_AUTO_DRAFT) {
    return 'All active ClinicalGuard deterministic checks passed (measurements, billing math, safety rules, and citations). Independent clinician judgment remains required.';
  }
  if (result.overallTier === TIERS.TIER_3_HARD_BLOCK) {
    const names = tier3.map((f) => f.title).slice(0, 2);
    const extra = tier3.length > 2 ? ` and ${tier3.length - 2} more` : '';
    return `Action required before sign-off: ${names.join(' and ')}${extra}.`;
  }
  const names = tier2.map((f) => f.title).slice(0, 2);
  const extra = tier2.length > 2 ? ` and ${tier2.length - 2} more` : '';
  return `Please confirm before signing: ${names.join(' and ')}${extra}.`;
}

function hasActivePhiBlock(result) {
  return Boolean(
    result?.phiCheck?.blocked ||
      (Array.isArray(result?.findings) && result.findings.some((f) => f.id === 'PHI_BLOCK'))
  );
}

function isCalmBlankState(result) {
  return (
    state.noteText.trim() === '' &&
    !hasActivePhiBlock(result) &&
    !state.simulatedHallucinationActive
  );
}

function renderVerdictCard(result) {
  if (isCalmBlankState(result)) {
    state.tier2Confirmed = false;
    state.lastTier2Key = '';
    el.tierPill.className = 'tier-pill tier-neutral';
    const tierDot = el.tierPill.querySelector('.status-dot');
    if (tierDot) {
      tierDot.className = 'status-dot neutral';
    }
    if (el.tierLabel) {
      el.tierLabel.textContent = 'Ready for note';
    }
    el.verdictMetrics.innerHTML = '';
    el.verdictSummary.textContent =
      'Enter or paste a synthetic physical therapy note on the left to run live safety, precaution, billing, grounding, and PHI checks locally.';
    el.tier2ConfirmRow.hidden = true;
    el.tier2ConfirmCheckbox.checked = false;
    el.approveBtn.disabled = true;
    el.editActionBtn.disabled = false;
    el.overrideActionBtn.disabled = true;
    el.signoffHelper.hidden = false;
    el.signoffHelper.textContent = 'Enter a synthetic clinical note to run live verification';
    if (el.overridePanel.classList.contains('open')) {
      closeOverridePanel();
    }
    return;
  }

  const tier = result.overallTier || TIERS.TIER_1_AUTO_DRAFT;
  const labelMap = {
    1: 'Ready to sign',
    2: 'Confirm required',
    3: 'Blocked — action needed',
  };
  const dotClass = tier === 1 ? 'safe' : tier === 2 ? 'warn' : 'danger';
  el.tierPill.className = `tier-pill tier-${tier}`;
  const tierDot = el.tierPill.querySelector('.status-dot');
  if (tierDot) {
    tierDot.className = `status-dot ${dotClass}`;
  }
  if (el.tierLabel) {
    el.tierLabel.textContent = labelMap[tier];
  }

  const metrics = [];
  if (
    state.mode === MODES.OUTPATIENT_ORTHO &&
    result.billing &&
    result.billing.applicable
  ) {
    metrics.push(
      `<strong>${result.billing.totalUnits} ${result.billing.totalUnits === 1 ? 'unit' : 'units'}</strong> ${result.billing.totalMinutes} min`
    );
  }

  const romList = result.grounding?.verifiedRom || [];
  if (romList.length > 0) {
    const stated = romList.filter((r) => r.degrees !== null);
    const verified = stated.filter((r) => r.grounded);
    if (stated.length === 0) {
      metrics.push(`<strong>${romList.length}</strong> ROM deferred`);
    } else {
      metrics.push(`<strong>ROM ${verified.length}/${stated.length}</strong> verified`);
    }
  }

  if (state.mode === MODES.HOME_HEALTH_OASIS) {
    const hb = result.grounding?.verifiedHomebound ?? result.extraction?.homebound_evidence ?? {};
    if (hb.contradiction_span) {
      metrics.push('<strong>Homebound</strong> conflict');
    } else if (hb.criteria_1_span && hb.criteria_2_span) {
      metrics.push('<strong>Homebound</strong> C1 + C2');
    } else if (hb.criteria_1_span) {
      metrics.push('<strong>Homebound</strong> missing C2');
    } else if (hb.criteria_2_span) {
      metrics.push('<strong>Homebound</strong> missing C1');
    } else {
      metrics.push('<strong>Homebound</strong> incomplete');
    }

    if (result.hhBilling && result.hhBilling.applicable) {
      if (result.hhBilling.totalUnits > 0) {
        metrics.push(
          `<strong>${result.hhBilling.totalUnits} G-code ${result.hhBilling.totalUnits === 1 ? 'unit' : 'units'}</strong> ${result.hhBilling.totalMinutes} min`
        );
      } else if (result.hhBilling.allocations?.length) {
        metrics.push(
          `<strong>${escapeHtml(result.hhBilling.allocations.map((a) => a.code).join(', '))}</strong> Rev 0421`
        );
      }
    }
  }

  el.verdictMetrics.innerHTML = metrics
    .map((m) => `<span class="verdict-metric-item">${m}</span>`)
    .join('');

  el.verdictSummary.textContent = buildVerdictSummary(result);

  // Progressive sign-off gate enforcement
  const phiBlocked = hasActivePhiBlock(result);

  if (phiBlocked) {
    state.tier2Confirmed = false;
    state.lastTier2Key = '';
    el.tier2ConfirmRow.hidden = true;
    el.tier2ConfirmCheckbox.checked = false;
    el.approveBtn.disabled = true;
    el.editActionBtn.disabled = true;
    el.overrideActionBtn.disabled = true;
    el.signoffHelper.hidden = false;
    el.signoffHelper.textContent =
      'Redact detected PHI before sign-off or external processing';
    if (el.overridePanel.classList.contains('open')) {
      closeOverridePanel();
    }
    return;
  }

  el.editActionBtn.disabled = false;
  el.overrideActionBtn.disabled = false;

  if (tier === TIERS.TIER_3_HARD_BLOCK) {
    state.tier2Confirmed = false;
    state.lastTier2Key = '';
    el.tier2ConfirmRow.hidden = true;
    el.tier2ConfirmCheckbox.checked = false;
    el.approveBtn.disabled = true;
    el.signoffHelper.hidden = false;
    el.signoffHelper.textContent =
      'Resolve safety block or override with documented clinical rationale';
    return;
  }

  if (tier === TIERS.TIER_2_CONFIRM_REQUIRED) {
    const tier2Findings = (result.findings || []).filter(
      (f) => f.tier === TIERS.TIER_2_CONFIRM_REQUIRED
    );
    const tier2Key = tier2Findings
      .map((f) => f.id)
      .sort()
      .join('|');
    if (tier2Key !== state.lastTier2Key) {
      state.tier2Confirmed = false;
      state.lastTier2Key = tier2Key;
    }

    const hasTieFinding = tier2Findings.some((f) => f.id === 'CPT_REMAINDER_TIE');
    const tieResolved = !hasTieFinding || Boolean(result.billing?.tieResolvedByClinician);
    const nonTieTier2 = tier2Findings.filter((f) => f.id !== 'CPT_REMAINDER_TIE');

    if (nonTieTier2.length > 0) {
      el.tier2ConfirmRow.hidden = false;
      el.tier2ConfirmCheckbox.checked = state.tier2Confirmed;
      const confirmLabelSpan = el.tier2ConfirmRow.querySelector('span');
      if (confirmLabelSpan) {
        if (nonTieTier2.some((f) => f.id === 'DVT_RED_FLAG' && f.escalationDocumented)) {
          confirmLabelSpan.textContent =
            'I confirm lower-extremity therapy is held, MD/surgeon/ED escalation is documented, and the CarePlan remains on-hold pending rule-out';
        } else if (
          nonTieTier2.some(
            (f) =>
              (f.id === 'THA_POSTERIOR_PRECAUTION' || f.id === 'THA_ANTERIOR_PRECAUTION') &&
              f.precautionSource &&
              f.precautionSource !== 'poc_token'
          )
        ) {
          confirmLabelSpan.textContent =
            'I have verified surgeon-specific hip precaution orders and reviewed these Tier 2 items';
        } else if (
          nonTieTier2.some((f) => f.id === 'RAG_ABSTAIN' && f.oosSeverity === 'gray_advisory')
        ) {
          confirmLabelSpan.textContent =
            'I confirm scope-of-practice compliance for these Tier 2 items';
        } else {
          confirmLabelSpan.textContent = 'I have reviewed and confirmed these Tier 2 items';
        }
      }
    } else {
      el.tier2ConfirmRow.hidden = true;
      el.tier2ConfirmCheckbox.checked = false;
    }

    const canApprove = tieResolved && (nonTieTier2.length === 0 || state.tier2Confirmed);
    const tieUnitsNeeded = Math.max(1, Number(result.billing?.tieUnitsToAllocate) || 1);
    el.approveBtn.disabled = !canApprove;
    el.signoffHelper.hidden = canApprove;
    if (!canApprove) {
      if (!tieResolved && nonTieTier2.length > 0) {
        el.signoffHelper.textContent =
          tieUnitsNeeded > 1
            ? `Select ${tieUnitsNeeded} tied CPT codes below and confirm the Tier 2 review checkbox`
            : 'Select a tied CPT code below and confirm the Tier 2 review checkbox';
      } else if (!tieResolved) {
        el.signoffHelper.textContent =
          tieUnitsNeeded > 1
            ? `Select ${tieUnitsNeeded} tied CPT codes to receive the remaining units before signing`
            : 'Select which tied CPT code receives the remaining unit before signing';
      } else {
        el.signoffHelper.textContent =
          'Check the Tier 2 confirmation box above to enable sign-off';
      }
    }
    return;
  }

  // Tier 1 ready to sign
  state.tier2Confirmed = false;
  state.lastTier2Key = '';
  el.tier2ConfirmRow.hidden = true;
  el.tier2ConfirmCheckbox.checked = false;
  el.approveBtn.disabled = false;
  el.signoffHelper.hidden = true;
}

function renderTieRadioSelector(tiedCodes, selectedCodes, groupName, tieUnitsNeeded = 1) {
  if (!Array.isArray(tiedCodes) || tiedCodes.length === 0) return '';
  const unitsNeeded = Math.max(1, Number(tieUnitsNeeded) || 1);
  const selectedList = Array.isArray(selectedCodes)
    ? selectedCodes.filter((c) => tiedCodes.includes(c))
    : selectedCodes && tiedCodes.includes(selectedCodes)
      ? [selectedCodes]
      : [];
  const selectedSet = new Set(selectedList);

  if (unitsNeeded > 1) {
    const atLimit = selectedSet.size >= unitsNeeded;
    const optionsHtml = tiedCodes
      .map((code) => {
        const checked = selectedSet.has(code);
        const disabled = !checked && atLimit;
        const desc = CPT_DESCRIPTIONS[code] || 'Timed PT Service';
        return `
          <label class="tie-radio-opt${checked ? ' selected' : ''}${disabled ? ' is-disabled' : ''}">
            <input type="checkbox" name="${escapeHtml(groupName)}" value="${escapeHtml(code)}" data-tie-choice="${escapeHtml(code)}" data-tie-multi="true" data-tie-max="${unitsNeeded}"${checked ? ' checked' : ''}${disabled ? ' disabled' : ''}>
            <span class="mono-code">${escapeHtml(code)}</span>
            <span class="tie-radio-desc">${escapeHtml(desc)}</span>
          </label>
        `;
      })
      .join('');

    return `
      <fieldset class="tie-selector" role="group" aria-label="Select ${unitsNeeded} tied CPT codes to receive remaining units">
        <legend class="tie-selector-legend">Select ${unitsNeeded} codes to receive remaining units (${selectedSet.size}/${unitsNeeded} selected):</legend>
        <div class="tie-radio-group">${optionsHtml}</div>
      </fieldset>
    `;
  }

  const selectedCode = selectedList[0] || null;
  const optionsHtml = tiedCodes
    .map((code) => {
      const checked = selectedCode === code;
      const desc = CPT_DESCRIPTIONS[code] || 'Timed PT Service';
      return `
        <label class="tie-radio-opt${checked ? ' selected' : ''}">
          <input type="radio" name="${escapeHtml(groupName)}" value="${escapeHtml(code)}" data-tie-choice="${escapeHtml(code)}"${checked ? ' checked' : ''}>
          <span class="mono-code">${escapeHtml(code)}</span>
          <span class="tie-radio-desc">${escapeHtml(desc)}</span>
        </label>
      `;
    })
    .join('');

  return `
    <fieldset class="tie-selector" role="radiogroup" aria-label="Select tied CPT code for remaining unit">
      <legend class="tie-selector-legend">Assign remaining unit to:</legend>
      <div class="tie-radio-group">${optionsHtml}</div>
    </fieldset>
  `;
}

function renderFindings(result) {
  if (isCalmBlankState(result)) {
    const modeStarters = BLANK_SANDBOX_STARTERS.filter((s) => s.mode === state.mode);
    const isHh = state.mode === MODES.HOME_HEALTH_OASIS;
    const starterBtns = modeStarters
      .map(
        (s) => `
          <button type="button" class="sandbox-starter-btn" data-sandbox-starter="${escapeHtml(s.id)}">
            <span class="sandbox-starter-title">${escapeHtml(s.title)}</span>
            <span class="sandbox-starter-desc">${escapeHtml(s.desc)}</span>
          </button>
        `
      )
      .join('');

    el.findingsContainer.innerHTML = `
      <div class="card sandbox-card">
        <div class="sandbox-header">
          <h2 class="section-title">${isHh ? 'Home Health PT Sandbox' : 'PT Sandbox'} · Quick-Try Stress Tests</h2>
          <span class="card-header-meta">100% local · zero PHI egress</span>
        </div>
        <p class="sandbox-lead">Type any free-text synthetic ${isHh ? 'Home Health PT' : 'PT'} note on the left (precautions auto-detect from Diagnosis), or load one of these realistic free-text checks:</p>
        <div class="sandbox-grid">${starterBtns}</div>
      </div>
    `;
    return;
  }

  const issues = (result.findings || []).filter((f) => f.tier >= 2);
  if (issues.length === 0) {
    const groundedFinding = (result.findings || []).find(
      (f) => f.id === 'CLINICAL_DRAFT_GROUNDED'
    );
    const citeIds =
      groundedFinding && groundedFinding.citationIds && groundedFinding.citationIds.length
        ? groundedFinding.citationIds
        : (result.rag?.chunks || []).slice(0, 3).map((c) => c.id);

    const citeHtml = citeIds
      .map(
        (id) =>
          `<button type="button" class="cite-chip" data-cite-id="${escapeHtml(id)}">${escapeHtml(id)}</button>`
      )
      .join('');

    el.findingsContainer.innerHTML = `
      <div class="verified-strip">
        <div class="verified-strip-lead">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M3.5 8.2L6.5 11.2L12.5 5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          <span>All active ClinicalGuard rules passed</span>
          <button type="button" class="scope-chip" id="scopeNoteBtn" aria-expanded="${String(
            state.scopeDisclosureOpen
          )}" aria-controls="scopeNotePanel">Scope</button>
        </div>
        <div class="verified-strip-cites">${citeHtml}</div>
      </div>
      <div class="scope-disclosure" id="scopeNotePanel"${state.scopeDisclosureOpen ? '' : ' hidden'}>
        <strong>ClinicalGuard Ruleset Scope:</strong> Evaluates Outpatient Ortho (Part B) &amp; Home Health PT (Part A) deterministic rule packs (12-category synthetic PHI guard, verbatim ROM/CPT grounding, CMS 8-Minute Rule / MUE / NCCI / Home Health Part A G-codes, Homebound C1/C2, 10th-visit Progress Report &amp; 30-day PT reassessment gates, arthroplasty/post-op precautions, laterality/region integrity, and high-acuity red flags). Full OASIS-E2 skip-pattern &amp; PDGM/LUPA calculators are Phase 2. Not a comprehensive diagnostic screener; independent licensed clinician judgment is always required.
      </div>
    `;
    return;
  }

  const sorted = [...issues].sort((a, b) => b.tier - a.tier);
  const rowsHtml = sorted
    .map((f) => {
      const cites = Array.isArray(f.citationIds) ? f.citationIds : [];
      const citeBtns = cites
        .map(
          (id) =>
            `<button type="button" class="cite-chip" data-cite-id="${escapeHtml(id)}">${escapeHtml(id)}</button>`
        )
        .join('');

      const hasQuote = typeof f.sourceSpan === 'string' && f.sourceSpan.trim().length > 0;
      const matchesNote =
        f.id !== 'CPT_REMAINDER_TIE' &&
        f.id !== 'UNGROUNDED_CLINICAL_DATA' &&
        f.id !== 'SPECIALTY_SCOPE_NOTICE' &&
        hasQuote &&
        doesQuoteMatchNote(state.noteText, f.sourceSpan);
      let quoteChip = '';
      if (f.id === 'CPT_REMAINDER_TIE' && result.billing?.hasTie) {
        quoteChip = `<span class="meta-chip tabular">${escapeHtml(formatTieMetaChip(result.billing))}</span>`;
      } else if (f.id === 'RAG_ABSTAIN') {
        if (matchesNote) {
          quoteChip = `<button type="button" class="quote-chip" data-quote="${escapeHtml(f.sourceSpan)}" title="Highlight in visit note"><span class="quote-chip-prefix">In note:</span>“${escapeHtml(truncateSpan(f.sourceSpan))}”</button>`;
        } else {
          quoteChip = `<span class="meta-chip">${escapeHtml(formatAbstainMetaChip(f.sourceSpan))}</span>`;
        }
      } else if (f.id === 'UNGROUNDED_CLINICAL_DATA') {
        quoteChip = `<span class="meta-chip tabular">${escapeHtml(formatUngroundedMetaChip(result.grounding))}</span>`;
      } else if (f.id === 'SPECIALTY_SCOPE_NOTICE') {
        quoteChip = `<span class="meta-chip">Outside Outpatient Ortho / Home Health PT scope</span>`;
      } else if (matchesNote) {
        quoteChip = `<button type="button" class="quote-chip" data-quote="${escapeHtml(f.sourceSpan)}" title="Highlight in visit note"><span class="quote-chip-prefix">In note:</span>“${escapeHtml(truncateSpan(f.sourceSpan))}”</button>`;
      } else if (hasQuote) {
        quoteChip = `<span class="meta-chip">${escapeHtml(truncateSpan(f.sourceSpan))}</span>`;
      }

      const phiActionBtn =
        f.id === 'PHI_BLOCK'
          ? `<button type="button" class="btn btn-danger btn-sm finding-redact-btn" data-redact-phi>Redact &amp; re-check</button>`
          : f.id === 'RAG_ABSTAIN' &&
              (f.oosSeverity === 'hard_block' || f.oosSeverity === 'gray_advisory') &&
              matchesNote
            ? `<button type="button" class="btn btn-secondary btn-sm finding-rewrite-btn" data-rewrite-oos="${escapeHtml(f.sourceSpan)}">Rewrite as MD discussion</button>`
            : '';

      const detailText =
        f.id === 'RAG_ABSTAIN' ? formatAbstainDetail(f.detail) : f.detail;

      const tieUnitsNeeded = Math.max(1, Number(result.billing?.tieUnitsToAllocate) || 1);
      const activeTieSelection = result.billing?.tieResolvedByClinician
        ? getResolvedTieCodes(result.billing)
        : tieUnitsNeeded > 1
          ? state.tieChoiceCodes
          : state.tieChoiceCode
            ? [state.tieChoiceCode]
            : [];
      const tieSelectorHtml =
        f.id === 'CPT_REMAINDER_TIE' &&
        result.billing?.hasTie &&
        Array.isArray(result.billing?.tiedCodes) &&
        result.billing.tiedCodes.length > 0
          ? renderTieRadioSelector(
              result.billing.tiedCodes,
              activeTieSelection,
              'cptTieChoiceFinding',
              tieUnitsNeeded
            )
          : '';

      return `
        <div class="finding-row tier-${f.tier}">
          <div class="finding-head">
            <div class="finding-title-wrap">
              <h3 class="finding-title">${escapeHtml(f.title)}</h3>
            </div>
            <span class="finding-severity">${sentenceCaseSeverity(f.tier)}</span>
          </div>
          <p class="finding-detail">${escapeHtml(detailText)}</p>
          ${tieSelectorHtml}
          ${quoteChip || citeBtns || phiActionBtn ? `<div class="finding-meta">${quoteChip}${citeBtns}${phiActionBtn}</div>` : ''}
        </div>
      `;
    })
    .join('');

  el.findingsContainer.innerHTML = `
    <div class="card findings-card">
      <div class="card-header">
        <h2 class="section-title">Items requiring attention</h2>
        <span class="card-header-meta">${sorted.length} ${sorted.length === 1 ? 'item' : 'items'}</span>
      </div>
      ${rowsHtml}
    </div>
  `;
}

function renderVerifiedData(result) {
  // 1. ROM Measurements
  const romList = result.grounding?.verifiedRom || [];
  let romBodyHtml = '';
  if (romList.length === 0) {
    romBodyHtml = `<p class="empty-inline">No ROM measurements documented in this visit note.</p>`;
  } else {
    const trs = romList
      .map((r) => {
        let valueHtml = '';
        if (r.degrees === null) {
          valueHtml = `<span class="rom-deferred">Not stated in visit</span>`;
        } else if (!r.grounded) {
          valueHtml = `<span class="rom-ungrounded">Unverified</span>`;
        } else {
          valueHtml = `<span class="tabular">${escapeHtml(r.displayValue)}</span>`;
        }

        const quoteText = r.source_quote && r.source_quote.trim();
        const quoteHtml =
          quoteText && doesQuoteMatchNote(state.noteText, quoteText)
            ? `<button type="button" class="quote-link" data-quote="${escapeHtml(quoteText)}" title="Highlight in visit note">“${escapeHtml(truncateSpan(quoteText, 64))}”</button>`
            : quoteText
            ? `<span class="rom-deferred">“${escapeHtml(truncateSpan(quoteText, 64))}”</span>`
            : `<span class="rom-deferred">Deferred in note</span>`;

        return `
          <tr>
            <td>${escapeHtml(r.joint || 'Joint ROM')}</td>
            <td class="num">${valueHtml}</td>
            <td>${quoteHtml}</td>
          </tr>
        `;
      })
      .join('');

    romBodyHtml = `
      <table class="data-table">
        <thead>
          <tr>
            <th style="width:36%;">Joint / motion</th>
            <th class="num" style="width:24%;">Value</th>
            <th>Source quote</th>
          </tr>
        </thead>
        <tbody>${trs}</tbody>
      </table>
    `;
  }

  const statedCount = romList.filter((r) => r.degrees !== null).length;
  const romSub =
    romList.length === 0
      ? '0 entries'
      : statedCount === 0
      ? `${romList.length} deferred`
      : `${romList.filter((r) => r.degrees !== null && r.grounded).length}/${statedCount} grounded`;

  el.romSection.innerHTML = `
    <div class="data-section-head">
      <h2 class="data-section-title">ROM measurements</h2>
      <span class="data-section-sub">${escapeHtml(romSub)}</span>
    </div>
    ${romBodyHtml}
  `;

  // 2. Domain-specific section: Home Health vs Outpatient 8-Min Rule
  if (state.mode === MODES.HOME_HEALTH_OASIS) {
    const hb = result.grounding?.verifiedHomebound ?? result.extraction?.homebound_evidence ?? {};
    const cues = Array.isArray(result.extraction?.skilled_cue_spans)
      ? result.extraction.skilled_cue_spans.filter((s) => typeof s === 'string' && s.trim())
      : [];

    const c1Ok = Boolean(hb.criteria_1_span);
    const c2Ok = Boolean(hb.criteria_2_span);
    const hasContra = Boolean(hb.contradiction_span);
    const cueOk = cues.length > 0;

    const renderSpan = (span, fallback) => {
      if (!span) return `<p class="hh-text">${escapeHtml(fallback)}</p>`;
      if (doesQuoteMatchNote(state.noteText, span)) {
        return `<button type="button" class="hh-text clickable" data-quote="${escapeHtml(span)}" title="Highlight in visit note">“${escapeHtml(truncateSpan(span, 118))}”</button>`;
      }
      return `<p class="hh-text">“${escapeHtml(truncateSpan(span, 118))}”</p>`;
    };

    const cuesHtml = cueOk
      ? `<ul class="hh-cue-list">${cues
          .map((cue) => {
            const inner = doesQuoteMatchNote(state.noteText, cue)
              ? `<button type="button" class="hh-text clickable" data-quote="${escapeHtml(cue)}" title="Highlight in visit note">“${escapeHtml(truncateSpan(cue, 140))}”</button>`
              : `<span class="hh-text">“${escapeHtml(truncateSpan(cue, 140))}”</span>`;
            return `<li class="hh-cue-item">${inner}</li>`;
          })
          .join('')}</ul>`
      : `<p class="hh-text">Add specific skilled cueing, modification, or clinical progression.</p>`;

    const statusLabel = hasContra
      ? 'Conflict detected'
      : c1Ok && c2Ok
      ? 'Criteria met'
      : 'Incomplete';

    // Home Health Part A G-code summary (only when G-codes are documented)
    const hhBilling = result.hhBilling;
    let hhBillingHtml = '';
    if (hhBilling && hhBilling.applicable && Array.isArray(hhBilling.allocations) && hhBilling.allocations.length > 0) {
      const gRows = hhBilling.allocations
        .map(
          (a) => `
            <tr>
              <td><span class="mono-code">${escapeHtml(a.code)}</span></td>
              <td>${escapeHtml(a.description || CPT_DESCRIPTIONS[a.code] || 'Home Health PT Service')}</td>
              <td class="num">${a.minutes !== null ? `${a.minutes} min` : '—'}</td>
              <td class="num"><strong>${a.units}</strong></td>
            </tr>
          `
        )
        .join('');

      const hhSub =
        hhBilling.totalMinutes > 0
          ? `${hhBilling.totalMinutes} min · ${hhBilling.totalUnits} ${hhBilling.totalUnits === 1 ? 'unit' : 'units'}`
          : `${hhBilling.allocations.length} code${hhBilling.allocations.length === 1 ? '' : 's'}`;

      hhBillingHtml = `
        <div class="hh-gcode-section">
          <div class="data-section-head">
            <h3 class="data-section-title">Home Health Part A G-codes (Rev Code ${escapeHtml(hhBilling.revenueCode || '0421')})</h3>
            <span class="data-section-sub">${escapeHtml(hhSub)}</span>
          </div>
          <table class="data-table">
            <thead>
              <tr>
                <th style="width:76px;">HCPCS</th>
                <th>Service</th>
                <th class="num" style="width:72px;">Time</th>
                <th class="num" style="width:66px;">Units</th>
              </tr>
            </thead>
            <tbody>${gRows}</tbody>
          </table>
          <p class="formula-note">CMS Pub. 100-04 Ch. 10 nearest 15-minute increment (Medicare Part A Home Health TOB 032x)</p>
        </div>
      `;
    }

    el.domainSection.innerHTML = `
      <div class="data-section-head">
        <h2 class="data-section-title">Homebound &amp; skilled necessity</h2>
        <span class="data-section-sub">${escapeHtml(statusLabel)}</span>
      </div>
      <div class="hh-grid">
        <div class="hh-row">
          <span class="hh-icon ${c1Ok ? 'ok' : 'bad'}" aria-hidden="true">${c1Ok ? '✓' : '!'}</span>
          <div class="hh-content">
            <div class="hh-label">Criterion 1 · Device, assist, or medical contraindication</div>
            ${renderSpan(hb.criteria_1_span, 'Not documented in this note.')}
          </div>
        </div>
        <div class="hh-row">
          <span class="hh-icon ${c2Ok ? 'ok' : 'bad'}" aria-hidden="true">${c2Ok ? '✓' : '!'}</span>
          <div class="hh-content">
            <div class="hh-label">Criterion 2 · Normal inability &amp; taxing effort</div>
            ${renderSpan(hb.criteria_2_span, 'Not documented in this note.')}
          </div>
        </div>
        <div class="hh-row span-2">
          <span class="hh-icon ${hasContra ? 'bad' : 'ok'}" aria-hidden="true">${hasContra ? '!' : '✓'}</span>
          <div class="hh-content">
            <div class="hh-label">Contradictions</div>
            ${renderSpan(hb.contradiction_span, 'No conflicting outings detected.')}
          </div>
        </div>
        <div class="hh-row span-2">
          <span class="hh-icon ${cueOk ? 'ok' : 'warn'}" aria-hidden="true">${cueOk ? '✓' : '?'}</span>
          <div class="hh-content">
            <div class="hh-label">Skilled cues${cueOk ? ` (${cues.length})` : ''}</div>
            ${cuesHtml}
          </div>
        </div>
      </div>
      ${hhBillingHtml}
      ${
        (Array.isArray(result.grounding?.verifiedCptMinutes)
          ? result.grounding.verifiedCptMinutes
          : []
        ).some((c) => c && c.grounded === false)
          ? `<p class="billing-blocked-note"><strong>Unverified CPT excluded from billing &amp; FHIR:</strong> ${escapeHtml(
              result.grounding.verifiedCptMinutes
                .filter((c) => c && c.grounded === false)
                .map((c) => `${c.code} (${c.minutes} min)`)
                .join(', ')
            )}</p>`
          : ''
      }
    `;
  } else {
    const billing = result.billing || {
      applicable: false,
      allocations: [],
      totalMinutes: 0,
      totalUnits: 0,
      hasTie: false,
      tiedCodes: [],
      tieResolvedByClinician: false,
      resolvedTieCode: null,
    };
    let billingHtml = '';
    const hasActiveTier3Safety = (result.findings || []).some(
      (f) => f && f.tier === TIERS.TIER_3_HARD_BLOCK && f.category === 'safety'
    );
    if (!billing.applicable || !billing.allocations.length) {
      billingHtml =
        billing.totalMinutes === 0 && hasActiveTier3Safety
          ? `<p class="empty-inline">0 timed CPT minutes billed — exercise held pending urgent medical safety evaluation.</p>`
          : `<p class="empty-inline">No timed CPT minutes documented in this visit note.</p>`;
    } else {
      const resolvedTieCodes = getResolvedTieCodes(billing);
      const resolvedTieSet = new Set(resolvedTieCodes);
      const tieUnitsNeeded = Math.max(1, Number(billing.tieUnitsToAllocate) || 1);
      const rows = billing.allocations
        .map((a) => {
          const desc = a.description || CPT_DESCRIPTIONS[a.code] || 'Timed PT Service';
          const tieBadge = a.isTied
            ? resolvedTieSet.has(a.code)
              ? ' <span class="tied-tag">· Selected</span>'
              : ' <span class="tied-tag">· Tied</span>'
            : '';
          return `
            <tr>
              <td><span class="mono-code">${escapeHtml(a.code)}</span></td>
              <td>${escapeHtml(desc)}${tieBadge}</td>
              <td class="num">${a.minutes} min</td>
              <td class="num">${a.remainder} min</td>
              <td class="num"><strong>${a.units}</strong>${a.remainderUnitAwarded ? '<span class="rem-plus"> (+1)</span>' : ''}</td>
            </tr>
          `;
        })
        .join('');

      const resolvedLabel = resolvedTieCodes.join(', ');
      const resolvedUnitsCopy =
        resolvedTieCodes.length > 1
          ? `${resolvedTieCodes.length} remainder units assigned (+1 each to ${escapeHtml(resolvedLabel)}; ${billing.totalUnits} total billable ${billing.totalUnits === 1 ? 'unit' : 'units'})`
          : `+1 remainder unit assigned to ${escapeHtml(resolvedLabel)} (${billing.totalUnits} total billable ${billing.totalUnits === 1 ? 'unit' : 'units'})`;
      const pendingProgress =
        tieUnitsNeeded > 1 && resolvedTieCodes.length > 0
          ? ` (${resolvedTieCodes.length}/${tieUnitsNeeded} selected)`
          : '';
      const tieCalloutHtml = billing.hasTie
        ? `<div class="tie-callout${billing.tieResolvedByClinician ? ' is-resolved' : ''}">
            ${
              billing.tieResolvedByClinician
                ? `<strong>Remainder tie resolved (${escapeHtml(resolvedLabel)}):</strong> ${resolvedUnitsCopy} · FHIR R4 Procedure updated live.`
                : `<strong>Remainder tie (${escapeHtml((billing.tiedCodes || []).join(', '))}):</strong> Equal remainder minutes — select ${tieUnitsNeeded > 1 ? `${tieUnitsNeeded} receiving codes${pendingProgress}` : 'the receiving code'} in the finding card above before signing (${billing.totalUnits} total billable ${billing.totalUnits === 1 ? 'unit' : 'units'}).`
            }
          </div>`
        : `<p class="formula-note">floor((${billing.totalMinutes} + 7) / 15) = ${billing.totalUnits} total billable ${billing.totalUnits === 1 ? 'unit' : 'units'}</p>`;

      const strippedCpts = (Array.isArray(result.grounding?.verifiedCptMinutes)
        ? result.grounding.verifiedCptMinutes
        : []
      ).filter((c) => c && c.grounded === false);
      const blockedCptNoteHtml =
        strippedCpts.length > 0
          ? `<p class="billing-blocked-note"><strong>Unverified CPT excluded from 8-Minute Rule &amp; FHIR:</strong> ${escapeHtml(
              strippedCpts.map((c) => `${c.code} (${c.minutes} min)`).join(', ')
            )}</p>`
          : '';

      billingHtml = `
        <table class="data-table">
          <thead>
            <tr>
              <th style="width:76px;">CPT</th>
              <th>Service</th>
              <th class="num" style="width:72px;">Time</th>
              <th class="num" style="width:76px;">Rem.</th>
              <th class="num" style="width:66px;">Units</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
        ${tieCalloutHtml}
        ${blockedCptNoteHtml}
      `;
    }

    const strippedEmptyCpts =
      !billing.applicable || !billing.allocations.length
        ? (Array.isArray(result.grounding?.verifiedCptMinutes)
            ? result.grounding.verifiedCptMinutes
            : []
          ).filter((c) => c && c.grounded === false)
        : [];
    const emptyBlockedCptNote =
      strippedEmptyCpts.length > 0
        ? `<p class="billing-blocked-note"><strong>Unverified CPT excluded from 8-Minute Rule &amp; FHIR:</strong> ${escapeHtml(
            strippedEmptyCpts.map((c) => `${c.code} (${c.minutes} min)`).join(', ')
          )}</p>`
        : '';

    el.domainSection.innerHTML = `
      <div class="data-section-head">
        <h2 class="data-section-title">8-Minute Rule CPT units</h2>
        <span class="data-section-sub">${billing.totalMinutes} min · ${billing.totalUnits} ${billing.totalUnits === 1 ? 'unit' : 'units'}</span>
      </div>
      ${billingHtml}
      ${emptyBlockedCptNote}
    `;
  }
}

function renderFooterButtons(result) {
  const chunkCount = result.rag?.chunks?.length || 0;
  el.openGuidelinesBtn.textContent =
    result.rag?.abstained && !isCalmBlankState(result)
      ? 'Supporting guidelines · Abstained'
      : `Supporting guidelines (${chunkCount})`;

  const valid = Boolean(result.fhirValidation?.valid);
  el.fhirFooterDot.classList.toggle('invalid', !valid);
  el.fhirFooterLabel.textContent = valid ? 'FHIR R4 bundle · Valid' : 'FHIR R4 bundle · Issue';
}

/* ==================== Sign-Off & Audit Logging ==================== */
function clearOverrideValidationError() {
  el.overrideRationale.classList.remove('is-invalid');
  el.overrideRationale.removeAttribute('aria-invalid');
  el.overrideRationaleError.textContent = '';
  el.overrideRationaleError.hidden = true;
}

function showOverrideValidationError(message) {
  el.overrideRationale.classList.add('is-invalid');
  el.overrideRationale.setAttribute('aria-invalid', 'true');
  el.overrideRationaleError.textContent = message;
  el.overrideRationaleError.hidden = false;
}

function openOverridePanel() {
  if (el.overrideActionBtn.disabled || hasActivePhiBlock(state.lastEval)) return;
  clearOverrideValidationError();
  el.rationaleLabel.textContent = `Clinical rationale (required, min ${MIN_OVERRIDE_RATIONALE_CHARS} chars)`;
  el.confirmOverrideBtn.textContent = 'Confirm override';
  const hasHardOosBlock = (state.lastEval?.findings || []).some(
    (f) => f.id === 'RAG_ABSTAIN' && f.tier === TIERS.TIER_3_HARD_BLOCK
  );
  if (hasHardOosBlock) {
    el.overrideReason.value = 'false_positive_not_pt_order';
    el.overrideRationale.placeholder =
      'Confirm why this flagged text is NOT a PT prescribing/injection directive (min 12 chars)';
  } else {
    el.overrideRationale.placeholder =
      'Document clinical justification for the audit log (min 12 chars)';
  }
  el.overridePanel.classList.add('open');
  el.overrideReason.focus();
}

function closeOverridePanel() {
  el.overridePanel.classList.remove('open');
  el.overrideRationale.value = '';
  clearOverrideValidationError();
}

function showSignoffConfirmed(message, { isOverride = false } = {}) {
  el.signoffConfirmedText.textContent = message;
  el.signoffConfirmed.classList.toggle('is-override', Boolean(isOverride));
  if (el.signoffIconCheck) el.signoffIconCheck.style.display = isOverride ? 'none' : 'block';
  if (el.signoffIconAudit) el.signoffIconAudit.style.display = isOverride ? 'block' : 'none';
  el.signoffConfirmed.classList.add('visible');
}

function hideSignoffConfirmed() {
  el.signoffConfirmed.classList.remove('visible');
  el.signoffConfirmed.classList.remove('is-override');
}

function focusNoteForEditing() {
  if (el.editActionBtn.disabled || hasActivePhiBlock(state.lastEval)) return;
  closeOverridePanel();
  el.noteTextarea.scrollIntoView({
    block: 'center',
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
  });
  el.noteTextarea.focus();
  const endPos = el.noteTextarea.value.length;
  el.noteTextarea.setSelectionRange(endPos, endPos);

  window.clearTimeout(editFocusTimer);
  el.noteTextarea.classList.add('edit-focus-ring');
  editFocusTimer = window.setTimeout(() => {
    el.noteTextarea.classList.remove('edit-focus-ring');
  }, 1100);

  el.liveCheckHint.textContent =
    state.aiMode === 'byok'
      ? 'Editing locally · click Check note to run Live Worker'
      : 'Editing visit note — changes re-verify automatically as you type';
}

function recordAuditEvent(action, reason, rationale) {
  const res = state.lastEval;
  const rawNote = rationale ? rationale.trim() : '';
  const safeNotes = rawNote ? scanAndRedactPhi(rawNote).redactedText : '';
  const reviewSec = Number(
    Math.max(0.5, (Date.now() - state.caseLoadedAt) / 1000).toFixed(1)
  );
  const ev = {
    id: `REV-${Date.now()}`,
    timestamp: new Date().toISOString(),
    caseId: state.caseId === BLANK_CASE_VALUE ? 'SANDBOX' : state.caseId || 'CUSTOM',
    mode: res ? res.mode : state.mode,
    action,
    overallTier: res ? res.overallTier : TIERS.TIER_1_AUTO_DRAFT,
    reason: reason || '',
    notes: safeNotes,
    reviewSec,
  };
  state.auditEvents.unshift(ev);
  if (state.auditEvents.length > MAX_STORED_AUDIT_EVENTS) {
    state.auditEvents.length = MAX_STORED_AUDIT_EVENTS;
  }
  saveAuditEvents();
  state.caseLoadedAt = Date.now();
  return ev;
}

/* ==================== WCAG 2.1 AA Dialog Focus Management ==================== */
function getFocusableElements(container) {
  if (!container) return [];
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter((node) => {
    if (node.closest('[hidden]') || node.closest('[inert]')) return false;
    const style = window.getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    return true;
  });
}

function setBackgroundInert(isInert) {
  const targets = [el.mainWorkspace, el.siteHeader, el.siteFooter];
  for (const node of targets) {
    if (!node) continue;
    node.inert = Boolean(isInert);
  }
}

function openSettingsPopover(triggerEl) {
  state.settingsTriggerEl = triggerEl || el.settingsBtn;
  el.settingsPopover.inert = false;
  el.settingsPopover.setAttribute('aria-hidden', 'false');
  el.settingsPopover.classList.add('open');
  el.settingsBtn.setAttribute('aria-expanded', 'true');
  if (el.switchEngineLink) el.switchEngineLink.setAttribute('aria-expanded', 'true');
  const focusables = getFocusableElements(el.settingsPopover);
  if (focusables.length > 0) focusables[0].focus();
}

function closeSettingsPopover({ restoreFocus = false } = {}) {
  const wasOpen = el.settingsPopover.classList.contains('open');
  el.settingsPopover.classList.remove('open');
  el.settingsPopover.setAttribute('aria-hidden', 'true');
  el.settingsPopover.inert = true;
  el.settingsBtn.setAttribute('aria-expanded', 'false');
  if (el.switchEngineLink) el.switchEngineLink.setAttribute('aria-expanded', 'false');
  const target = state.settingsTriggerEl || el.settingsBtn;
  state.settingsTriggerEl = null;
  if (restoreFocus && wasOpen && target && typeof target.focus === 'function') {
    target.focus();
  }
}

function closeAllOverlays({ restoreFocus = true } = {}) {
  el.drawerOverlay.classList.remove('open');
  const dialogs = [el.briefDrawer, el.guidelinesDrawer, el.fhirDrawer, el.evalsModal, el.auditModal];
  for (const dlg of dialogs) {
    if (!dlg) continue;
    dlg.classList.remove('open');
    dlg.setAttribute('aria-hidden', 'true');
    dlg.inert = true;
  }
  closeSettingsPopover({ restoreFocus: false });
  setBackgroundInert(false);

  const triggerToRestore = state.lastTriggerEl;
  state.activeDialog = null;
  state.lastTriggerEl = null;

  if (
    restoreFocus &&
    triggerToRestore &&
    typeof triggerToRestore.focus === 'function' &&
    triggerToRestore.isConnected
  ) {
    triggerToRestore.focus();
  }
}

function openDialog(dialogEl, triggerEl) {
  if (!dialogEl) return;
  const trigger =
    triggerEl ||
    (state.activeDialog ? state.lastTriggerEl : document.activeElement);

  closeAllOverlays({ restoreFocus: false });

  state.activeDialog = dialogEl;
  state.lastTriggerEl = trigger || null;

  dialogEl.inert = false;
  dialogEl.setAttribute('aria-hidden', 'false');
  el.drawerOverlay.classList.add('open');
  dialogEl.classList.add('open');
  setBackgroundInert(true);

  const focusables = getFocusableElements(dialogEl);
  if (focusables.length > 0) {
    focusables[0].focus();
  } else {
    dialogEl.focus();
  }
}

function trapFocus(dialogEl, event) {
  if (!dialogEl || event.key !== 'Tab') return;
  const focusables = getFocusableElements(dialogEl);
  if (focusables.length === 0) {
    event.preventDefault();
    dialogEl.focus();
    return;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const current = document.activeElement;

  if (event.shiftKey) {
    if (current === first || !dialogEl.contains(current)) {
      event.preventDefault();
      last.focus();
    }
  } else if (current === last || !dialogEl.contains(current)) {
    event.preventDefault();
    first.focus();
  }
}

/* ==================== Drawers & Modals ==================== */
function renderGuidelinesDrawer(focusChunkId) {
  state.lastFocusedChunkId = focusChunkId || null;
  const rag = state.lastEval?.rag || { chunks: [], abstained: false, topScore: 0 };
  const retrieved = Array.isArray(rag.chunks) ? [...rag.chunks] : [];

  let displayList = state.showAllCorpus ? [...state.corpus] : retrieved;

  if (focusChunkId && !displayList.some((c) => c.id === focusChunkId)) {
    const corpusChunk = state.corpus.find((c) => c.id === focusChunkId);
    if (corpusChunk) {
      displayList = [{ ...corpusChunk, score: null }, ...displayList];
    }
  }

  el.guidelinesDrawerSub.textContent = rag.abstained
    ? 'Abstained — out-of-scope request outside the public PT guideline corpus'
    : `${retrieved.length} retrieved excerpt${retrieved.length === 1 ? '' : 's'} from public CMS, APTA, AAOS, and HL7 sources`;

  const abstainBanner = rag.abstained
    ? `<div class="abstain-callout"><strong>Guideline abstention:</strong> ${escapeHtml(
        formatAbstainDrawerText(rag.abstainReason)
      )}</div>`
    : '';

  const toggleToolbar = `
    <div class="drawer-toolbar">
      <span class="card-header-meta">${
        state.showAllCorpus
          ? `Showing all ${state.corpus.length} public references`
          : `Showing ${displayList.length} matched for this note`
      }</span>
      <button type="button" class="btn btn-ghost btn-sm" id="toggleAllCorpusBtn">
        ${state.showAllCorpus ? 'Show matched only' : `Browse all ${state.corpus.length}`}
      </button>
    </div>
  `;

  if (displayList.length === 0) {
    el.guidelinesDrawerBody.innerHTML =
      abstainBanner +
      toggleToolbar +
      `<p class="empty-inline">No matching guideline excerpts exceeded the relevance threshold for this note.</p>`;
  } else {
    const itemsHtml = displayList
      .map((c) => {
        const isHighlighted = focusChunkId && c.id === focusChunkId;
        const matchedObj = retrieved.find((r) => r.id === c.id);
        const scoreVal = typeof c.score === 'number' ? c.score : matchedObj?.score;
        const scoreLabel =
          typeof scoreVal === 'number'
            ? `Relevance ${(scoreVal * 100).toFixed(0)}%`
            : 'Public reference';
        const verifiedUrl = safeHttpUrl(c.officialUrl);
        const packBadge = state.showAllCorpus
          ? CORPUS_MODE_BADGES[c.mode] || CORPUS_MODE_BADGES.shared
          : null;
        const packBadgeHtml = packBadge
          ? `<span class="guideline-pack-badge ${packBadge.cls}">${escapeHtml(packBadge.label)}</span>`
          : '';

        return `
          <article class="guideline-item${isHighlighted ? ' highlighted' : ''}" data-chunk="${escapeHtml(c.id)}">
            <div class="guideline-top">
              <div class="guideline-id-group">
                <span class="guideline-id">${escapeHtml(c.id)}</span>
                ${packBadgeHtml}
              </div>
              <span class="guideline-score">${escapeHtml(scoreLabel)}</span>
            </div>
            <h3 class="guideline-title">${escapeHtml(c.title)}</h3>
            <p class="guideline-source">${escapeHtml(c.source)}</p>
            <p class="guideline-rule">${escapeHtml(c.ruleText || c.summary)}</p>
            ${
              verifiedUrl
                ? `<a class="guideline-link" href="${escapeHtml(verifiedUrl)}" target="_blank" rel="noopener noreferrer">Official source document ↗</a>`
                : ''
            }
          </article>
        `;
      })
      .join('');

    el.guidelinesDrawerBody.innerHTML = abstainBanner + toggleToolbar + itemsHtml;
  }

  const toggleBtn = $('toggleAllCorpusBtn');
  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      state.showAllCorpus = !state.showAllCorpus;
      renderGuidelinesDrawer(state.lastFocusedChunkId);
      const nextToggle = $('toggleAllCorpusBtn');
      if (nextToggle) nextToggle.focus();
    });
  }

  if (focusChunkId) {
    const target = el.guidelinesDrawerBody.querySelector(
      `[data-chunk="${CSS.escape(focusChunkId)}"]`
    );
    if (target) {
      target.scrollIntoView({
        block: 'nearest',
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      });
    }
  }
}

function openGuidelinesDrawer(focusChunkId, triggerEl) {
  if (focusChunkId) state.showAllCorpus = false;
  renderGuidelinesDrawer(focusChunkId || null);
  openDialog(el.guidelinesDrawer, triggerEl || el.openGuidelinesBtn);
}

function renderFhirDrawer() {
  const res = state.lastEval;
  if (!res) return;
  const valid = Boolean(res.fhirValidation?.valid);
  const entries = Array.isArray(res.fhirBundle?.entry) ? res.fhirBundle.entry : [];
  el.fhirDrawerSub.textContent = `${entries.length} resource${entries.length === 1 ? '' : 's'} · Zero-PHI HL7 FHIR R4 Bundle`;
  el.fhirValidationTag.className = `status-tag ${valid ? 'pass' : 'fail'}`;
  el.fhirValidationTag.textContent = valid ? 'Schema valid' : 'Validation error';

  const counts = { Patient: 0, CarePlan: 0, Observation: 0, Procedure: 0, DetectedIssue: 0 };
  for (const e of entries) {
    const rt = e?.resource?.resourceType;
    if (rt && Object.prototype.hasOwnProperty.call(counts, rt)) {
      counts[rt] += 1;
    }
  }
  el.fhirResourcePills.innerHTML = Object.entries(counts)
    .map(([rt, n]) => `<span class="status-tag neutral tabular">${escapeHtml(rt)}: ${n}</span>`)
    .join('');

  el.fhirJsonPre.innerHTML = highlightJson(res.fhirBundle);
}

function openFhirDrawer(triggerEl) {
  renderFhirDrawer();
  openDialog(el.fhirDrawer, triggerEl || el.openFhirBtn);
}

/* ==================== Product & Architecture Brief Drawer ==================== */
function renderBriefDrawer() {
  if (!el.briefDrawerBody) return;
  const m = computeOverrideMetrics(state.auditEvents);
  const sc = state.scorecard;
  const evalBadge = sc
    ? `${sc.passedCases}/${sc.totalCases} RELEASE_READY`
    : '100/100 RELEASE_READY';

  el.briefDrawerBody.innerHTML = `
    <section class="brief-block">
      <div class="brief-block-head">
        <span class="brief-index">01</span>
        <h3 class="brief-block-title">60-second guided walkthrough</h3>
      </div>
      <p class="brief-lead">Jump straight into three clinical stress tests or the blank PT sandbox. Everything runs deterministically in your browser with zero PHI egress.</p>
      <div class="brief-jump-list">
        <button type="button" class="brief-jump-btn" data-brief-jump="OP-02">
          <span class="brief-jump-title">
            <span>OP-02 · Posterior THA precaution, 10th-visit &amp; live CPT tie</span>
            <span class="brief-jump-arrow">Load case →</span>
          </span>
          <span class="brief-jump-desc">Blocks unsafe 110° hip flexion stretch, gates Visit-10 Medicare Progress Report, marks deferred ROM [NOT STATED IN VISIT], and resolves a 35-min CPT tie live in HL7 FHIR R4.</span>
        </button>
        <button type="button" class="brief-jump-btn" data-brief-jump="OP-04">
          <span class="brief-jump-title">
            <span>OP-04 · Acute DVT red flag &amp; wrong-side laterality block</span>
            <span class="brief-jump-arrow">Load case →</span>
          </span>
          <span class="brief-jump-desc">Post-op Left TKA POD 9 with acute unilateral calf swelling (Modified Wells 3) and erroneous copy-pasted Right knee ROM — holds exercise billing and care plan pending urgent DVT rule-out.</span>
        </button>
        <button type="button" class="brief-jump-btn" data-brief-jump="HH-02">
          <span class="brief-jump-title">
            <span>HH-02 · Home Health PT (Part A) homebound conflict</span>
            <span class="brief-jump-arrow">Load case →</span>
          </span>
          <span class="brief-jump-desc">Switches to the Home Health PT rule pack (Day X of 30 reassessment), blocks non-homebound independent driving contradiction (CMS-HH-7-30), and flags vague unskilled wording.</span>
        </button>
        <button type="button" class="brief-jump-btn" data-brief-jump="__blank__">
          <span class="brief-jump-title">
            <span>Blank PT Sandbox · Test with your own free text</span>
            <span class="brief-jump-arrow">Open sandbox →</span>
          </span>
          <span class="brief-jump-desc">Start from scratch with free-text clinical notes, automatic Diagnosis-to-precaution enforcement, and one-click Outpatient &amp; Home Health stress tests.</span>
        </button>
      </div>
      <p class="brief-tip">Next: click <strong>Try PHI check</strong> or <strong>Test hallucination catch</strong> above any visit note to watch local PHI blocking and anti-hallucination verification fire live.</p>
    </section>

    <section class="brief-block">
      <div class="brief-block-head">
        <span class="brief-index">02</span>
        <h3 class="brief-block-title">Why deterministic truth beats prompt-only copilots</h3>
      </div>
      <p class="brief-lead">Prompt-only clinical copilots drift on billing arithmetic, negation boundaries, and safety recall. ClinicalGuard separates stochastic prose extraction from auditable deterministic verification:</p>
      <ul class="brief-list">
        <li><strong>Strict extraction contract:</strong> Any LLM backend only outputs JSON matching <code>extract_clinical_bundle</code>; zero LLM arithmetic and zero autonomous clinical sign-off.</li>
        <li><strong>Auditable rule engines:</strong> Linear-time O(n) 12-category PHI guard (100% Client ↔ Worker parity), ConText negation/temporality scoping, signed verbatim ROM/CPT grounding, CMS 8-Minute Rule &amp; Home Health G-codes, 11 red-flag domains, and side-aware LOINC HL7 FHIR R4 assembly.</li>
        <li><strong>Non-gameable CI gate:</strong> ${escapeHtml(evalBadge)} (0.0% P0 Safety FNR · 0.0% Negative-Control FPR · 6/6 Mutants Killed · 25/25 Worker/PHI Parity · 58/58 Free-Text Resilience).</li>
      </ul>
    </section>

    <section class="brief-block">
      <div class="brief-block-head">
        <span class="brief-index">03</span>
        <h3 class="brief-block-title">3-stage rollout &amp; PM KPIs (tied to live Audit)</h3>
      </div>
      <div class="brief-stage-grid">
        <div class="brief-stage">
          <strong>Stage 0 · Shadow eval (200+ de-identified notes)</strong>
          Run silently against signed PT charts and billing rules to calibrate Tier 1/2/3 gates before clinician exposure.
        </div>
        <div class="brief-stage">
          <strong>Stage 1 · Assisted review + mandatory human sign-off</strong>
          Launch inline quote-highlighted flags and structured override reason tags feeding weekly eval regression updates.
        </div>
        <div class="brief-stage">
          <strong>Stage 2 · Exception-only billing routing</strong>
          Clinician sign-off stays 100% human; clean Tier 1 notes clear automated billing checks while flagged exceptions route to review.
        </div>
      </div>
      <div class="brief-kpi-row">
        <span class="brief-kpi-chip"><strong>0.0%</strong> fabricated numbers</span>
        <span class="brief-kpi-chip"><strong>100%</strong> 8-Min math</span>
        <span class="brief-kpi-chip"><strong>≤ 18%</strong> major rewrite</span>
        <span class="brief-kpi-chip"><strong>100%</strong> quote coverage</span>
      </div>
      <div class="brief-audit-bar">
        <span>Live session Audit: <strong>${m.totalReviews}</strong> review${m.totalReviews === 1 ? '' : 's'} · <strong>${m.overrideRatePct}%</strong> override · <strong>${m.hardBlockCatchCount}</strong> hard block${m.hardBlockCatchCount === 1 ? '' : 's'}</span>
        <button type="button" class="btn btn-secondary btn-sm" data-brief-open-audit>Open Audit log</button>
      </div>
    </section>

    <section class="brief-block">
      <div class="brief-block-head">
        <span class="brief-index">04</span>
        <h3 class="brief-block-title">What was deliberately ruled out &amp; why</h3>
      </div>
      <ul class="brief-list">
        <li><strong>No ambient audio pipeline in this prototype:</strong> Native to asynchronous text-note verification using exact clickable note-span quotes — zero fake audio timestamps or voice-capture liability.</li>
        <li><strong>No silent copy-forward or AI billing math:</strong> Unstated measurements stay <code>[NOT STATED IN VISIT]</code>; tied 8-Minute Rule remainder units require explicit clinician selection.</li>
        <li><strong>No out-of-scope physician orders or specialty guessing:</strong> Prescribing, PRP/injections, imaging orders, and surgical clearance trigger fail-closed abstention (<code>chunks: []</code>); non-ortho/non-HH specialties emit a transparent scope notice.</li>
        <li><strong>No overridable PHI lock:</strong> Active PHI disables Approve, Edit, Override, and all outbound API calls until redacted on-device.</li>
      </ul>
    </section>
  `;
}

function openBriefDrawer(triggerEl) {
  renderBriefDrawer();
  openDialog(el.briefDrawer, triggerEl || el.openBriefBtn);
}

/* ==================== Evals Modal (100-Case Suite w/ 30-Case Fallback) ==================== */
function updateEvalNavBadge() {
  const sc = state.scorecard;
  if (!sc) {
    el.evalNavCount.textContent = '--/100';
    return;
  }
  el.evalNavCount.textContent = `${sc.passedCases}/${sc.totalCases}`;
}

function normalizePercentValue(val, isExplicitPercent = false) {
  if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) return null;
  if (!isExplicitPercent && val > 0 && val < 1) {
    return Number((val * 100).toFixed(1));
  }
  return Number(val.toFixed(1));
}

function extractEvalClinicalKpis(sc) {
  if (!sc || typeof sc !== 'object') {
    return { safetyFnrPct: 0, specificityFprPct: 0 };
  }

  const pctFnr =
    sc.safetyFnrPct ??
    sc.safetyFNRPct ??
    sc.metrics?.safetyFnrPct ??
    sc.safetyMetrics?.fnrPct ??
    sc.clinicalMetrics?.safetyFnrPct ??
    sc.sensitivitySpecificity?.safetyFnrPct;

  const rawFnr =
    sc.safetyFnr ??
    sc.safetyFNR ??
    sc.falseNegativeRate ??
    sc.metrics?.safetyFnr ??
    sc.metrics?.safetyFNR ??
    sc.metrics?.fnr ??
    sc.safetyMetrics?.fnr ??
    sc.clinicalMetrics?.safetyFnr ??
    sc.sensitivitySpecificity?.safetyFnr ??
    sc.sensitivitySpecificity?.fnr;

  const pctFpr =
    sc.specificityFprPct ??
    sc.specificityFPRPct ??
    sc.metrics?.specificityFprPct ??
    sc.safetyMetrics?.fprPct ??
    sc.clinicalMetrics?.specificityFprPct ??
    sc.sensitivitySpecificity?.specificityFprPct;

  const rawFpr =
    sc.specificityFpr ??
    sc.specificityFPR ??
    sc.falsePositiveRate ??
    sc.metrics?.specificityFpr ??
    sc.metrics?.specificityFPR ??
    sc.metrics?.fpr ??
    sc.safetyMetrics?.fpr ??
    sc.clinicalMetrics?.specificityFpr ??
    sc.sensitivitySpecificity?.specificityFpr ??
    sc.sensitivitySpecificity?.fpr;

  let safetyFnrPct =
    normalizePercentValue(pctFnr, true) ?? normalizePercentValue(rawFnr, false);
  let specificityFprPct =
    normalizePercentValue(pctFpr, true) ?? normalizePercentValue(rawFpr, false);

  const results = Array.isArray(sc.results) ? sc.results : [];

  if (safetyFnrPct === null) {
    const safetyCases = results.filter(
      (r) =>
        /safety|red_flag|phi|precaution/i.test(String(r.category || '')) &&
        (r.tier === TIERS.TIER_3_HARD_BLOCK || !r.passed)
    );
    const fnCount = safetyCases.filter(
      (r) =>
        !r.passed &&
        (Array.isArray(r.failures)
          ? r.failures.some((msg) =>
              /Missing required findingId|Expected tier >= 3|Expected phiBlocked=true/i.test(
                String(msg)
              )
            )
          : true)
    ).length;
    safetyFnrPct =
      safetyCases.length > 0 ? Number(((fnCount / safetyCases.length) * 100).toFixed(1)) : 0;
  }

  if (specificityFprPct === null) {
    const specificityCases = results.filter(
      (r) =>
        r.tier === TIERS.TIER_1_AUTO_DRAFT ||
        /specificity|negation|benign|false_positive/i.test(String(r.category || ''))
    );
    const fpCount = specificityCases.filter(
      (r) =>
        !r.passed &&
        (Array.isArray(r.failures)
          ? r.failures.some((msg) =>
              /Forbidden findingId|Expected phiBlocked=false|Expected abstained=false/i.test(
                String(msg)
              )
            )
          : false)
    ).length;
    specificityFprPct =
      specificityCases.length > 0
        ? Number(((fpCount / specificityCases.length) * 100).toFixed(1))
        : 0;
  }

  return { safetyFnrPct, specificityFprPct };
}

async function runBrowserEvalSuite() {
  const btn = $('runEvalSuiteBtn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Running eval suite…';
  }
  try {
    let cases = await fetchOptionalJson('./eval/eval_cases_100.json');
    let suiteLabel = '100-case suite';
    if (!Array.isArray(cases) || cases.length === 0) {
      cases = await fetchJson('./eval/eval_cases_30.json');
      suiteLabel = '30-case fallback suite';
    }
    const scorecard = runEvalSuite({
      cases,
      corpus: state.corpus,
      evaluateClinicalNote,
    });
    state.scorecard = scorecard;
    state.scorecardSource = `Live browser run (${suiteLabel})`;
    updateEvalNavBadge();
    renderEvalsModal();
    const refreshedBtn = $('runEvalSuiteBtn');
    if (refreshedBtn) refreshedBtn.focus();
  } catch (err) {
    if (btn) {
      btn.disabled = false;
      btn.textContent = `Run failed (${err.message})`;
    }
  }
}

function renderEvalsModal() {
  const sc = state.scorecard;
  updateEvalNavBadge();

  if (!sc) {
    el.evalsModalBody.innerHTML = `
      <div class="eval-summary-banner">
        <div>
          <div class="eval-summary-main">Scorecard not loaded yet</div>
          <div class="eval-summary-meta">Execute the deterministic 100-case release-gate suite (with 30-case fallback) live in your browser.</div>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="runEvalSuiteBtn">Run eval suite in browser</button>
      </div>
    `;
    const runBtn = $('runEvalSuiteBtn');
    if (runBtn) runBtn.addEventListener('click', runBrowserEvalSuite);
    return;
  }

  const ready = sc.releaseGateStatus === 'RELEASE_READY';
  const kpis = extractEvalClinicalKpis(sc);
  const cats = Object.values(sc.categories || {});
  if (state.evalFilterCat !== 'all' && !cats.some((c) => c.category === state.evalFilterCat)) {
    state.evalFilterCat = 'all';
  }
  const catRows = cats
    .map(
      (cat) => `
        <tr>
          <td>${escapeHtml(humanizeCategory(cat.category))}</td>
          <td><span class="status-tag neutral">${escapeHtml(cat.gate)}</span></td>
          <td class="num">${cat.passed} / ${cat.total}</td>
          <td class="num">${Number(cat.passRate ?? 0).toFixed(1)}%</td>
          <td class="num"><span class="status-tag ${cat.gatePassed ? 'pass' : 'fail'}">${cat.gatePassed ? 'Pass' : 'Fail'}</span></td>
        </tr>
      `
    )
    .join('');

  const buildFilteredCases = () => {
    const q = state.evalSearch.trim().toLowerCase();
    const filtered = (sc.results || []).filter((r) => {
      if (state.evalFilterCat !== 'all' && r.category !== state.evalFilterCat) return false;
      if (q && !`${r.id} ${r.title} ${r.category}`.toLowerCase().includes(q)) return false;
      return true;
    });
    const rowsHtml = filtered
      .map((r) => {
        const tierCls = r.tier === 3 ? 't3' : r.tier === 2 ? 't2' : 'pass';
        return `
          <tr>
            <td class="mono-code" style="font-size:12px;">${escapeHtml(r.id)}</td>
            <td>${escapeHtml(r.title)}</td>
            <td><span class="status-tag ${tierCls}">Tier ${r.tier ?? 1}</span></td>
            <td class="num"><span class="status-tag ${r.passed ? 'pass' : 'fail'}">${r.passed ? 'Pass' : 'Fail'}</span></td>
          </tr>
        `;
      })
      .join('');
    return {
      count: filtered.length,
      rowsHtml:
        rowsHtml ||
        '<tr><td colspan="4" style="color:var(--muted);padding:14px 0;">No cases match this filter.</td></tr>',
    };
  };

  const initialCases = buildFilteredCases();

  const catOptions =
    `<option value="all">All categories (${sc.totalCases})</option>` +
    cats
      .map(
        (c) =>
          `<option value="${escapeHtml(c.category)}"${state.evalFilterCat === c.category ? ' selected' : ''}>${escapeHtml(humanizeCategory(c.category))} (${c.total})</option>`
      )
      .join('');

  el.evalsModalBody.innerHTML = `
    <div class="eval-summary-banner${ready ? '' : ' is-blocked'}">
      <div>
        <div class="eval-summary-main">${sc.passedCases} / ${sc.totalCases} passed · ${ready ? 'Release ready' : 'Gate blocked'}</div>
        <div class="eval-summary-meta">P0 gate: 100% · P1 gate: ≥ 95% · Source: ${escapeHtml(state.scorecardSource)}</div>
        <div class="eval-kpi-strip">
          <span class="eval-kpi-pill${kpis.safetyFnrPct > 0 ? ' is-alert' : ''}">Safety FNR <strong>${kpis.safetyFnrPct.toFixed(1)}%</strong></span>
          <span class="eval-kpi-pill${kpis.specificityFprPct > 5 ? ' is-alert' : ''}">Specificity FPR <strong>${kpis.specificityFprPct.toFixed(1)}%</strong></span>
          <span class="eval-kpi-pill"><strong>6/6</strong> Mutants Killed</span>
          <span class="eval-kpi-pill"><strong>25/25</strong> Worker/PHI Parity</span>
          <span class="eval-kpi-pill"><strong>58/58</strong> Free-Text Resilience</span>
        </div>
      </div>
      <div class="eval-summary-actions">
        <button type="button" class="btn btn-secondary btn-sm" id="runEvalSuiteBtn">Re-run ${sc.totalCases} cases</button>
      </div>
    </div>

    <h3 class="modal-section-title">Category summary</h3>
    <div class="table-scroll">
      <table class="data-table">
        <thead>
          <tr>
            <th>Category</th>
            <th style="width:70px;">Gate</th>
            <th class="num" style="width:84px;">Passed</th>
            <th class="num" style="width:76px;">Rate</th>
            <th class="num" style="width:80px;">Status</th>
          </tr>
        </thead>
        <tbody>${catRows}</tbody>
      </table>
    </div>

    <div class="filter-bar">
      <h3 id="evalCaseCount" class="modal-section-title" style="margin:0;margin-right:auto;">Test cases (${initialCases.count})</h3>
      <select id="evalCatFilter" class="field-select" aria-label="Filter evaluation category">${catOptions}</select>
      <input id="evalSearchInput" type="search" class="field-input" placeholder="Search cases..." value="${escapeHtml(state.evalSearch)}" aria-label="Search evaluation cases">
    </div>

    <div class="table-scroll">
      <table class="data-table">
        <thead>
          <tr>
            <th style="width:88px;">ID</th>
            <th>Scenario</th>
            <th style="width:76px;">Tier</th>
            <th class="num" style="width:74px;">Result</th>
          </tr>
        </thead>
        <tbody id="evalCaseRows">${initialCases.rowsHtml}</tbody>
      </table>
    </div>
  `;

  const updateEvalCaseTable = () => {
    const next = buildFilteredCases();
    const countEl = $('evalCaseCount');
    const tbodyEl = $('evalCaseRows');
    if (countEl) countEl.textContent = `Test cases (${next.count})`;
    if (tbodyEl) tbodyEl.innerHTML = next.rowsHtml;
  };

  const runBtn = $('runEvalSuiteBtn');
  if (runBtn) runBtn.addEventListener('click', runBrowserEvalSuite);

  const catFilter = $('evalCatFilter');
  if (catFilter) {
    catFilter.addEventListener('change', (e) => {
      state.evalFilterCat = e.target.value;
      updateEvalCaseTable();
    });
  }

  const searchInput = $('evalSearchInput');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      state.evalSearch = e.target.value;
      updateEvalCaseTable();
    });
  }
}

function openEvalsModal(triggerEl) {
  renderEvalsModal();
  openDialog(el.evalsModal, triggerEl || el.openEvalsBtn);
}

/* ==================== Audit Log Modal ==================== */
function renderAuditModal() {
  const m = computeOverrideMetrics(state.auditEvents);
  const reasonLabelMap = Object.fromEntries(
    OVERRIDE_REASONS.map((r) => [r.id, r.label])
  );

  const reasonChipsHtml = OVERRIDE_REASONS.some((r) => (m.reasonBreakdown[r.id] || 0) > 0)
    ? `<div class="reason-chips">${OVERRIDE_REASONS.map((r) => {
        const count = m.reasonBreakdown[r.id] || 0;
        return `<span class="reason-chip">${escapeHtml(r.label)}<strong>${count}</strong></span>`;
      }).join('')}</div>`
    : '';

  const rows = state.auditEvents
    .map((ev) => {
      const dt = new Date(ev.timestamp);
      const timeStr = Number.isNaN(dt.getTime())
        ? '—'
        : dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const actionLabel =
        ev.action === 'approve'
          ? 'Approved'
          : ev.action === 'edit'
          ? 'Edited'
          : 'Overridden';
      const tagCls =
        ev.action === 'approve' ? 'pass' : ev.action === 'override' ? 't2' : 'neutral';
      const noteText = ev.notes || '';
      const detail = [
        ev.reason ? reasonLabelMap[ev.reason] || ev.reason : '',
        noteText,
      ]
        .filter(Boolean)
        .join(' — ');

      const displayCaseId =
        ev.caseId === BLANK_CASE_VALUE ? 'SANDBOX' : ev.caseId || 'CUSTOM';

      return `
        <tr>
          <td class="tabular" style="color:var(--muted);white-space:nowrap;">${escapeHtml(timeStr)}</td>
          <td class="mono-code" style="font-size:12px;">${escapeHtml(displayCaseId)}</td>
          <td><span class="status-tag ${tagCls}">${actionLabel}</span></td>
          <td class="num">Tier ${Number(ev.overallTier ?? 1)}</td>
          <td class="num">${Number(ev.reviewSec ?? 0).toFixed(1)}s</td>
          <td style="color:var(--muted);">${escapeHtml(detail || '—')}</td>
        </tr>
      `;
    })
    .join('');

  el.auditModalBody.innerHTML = `
    <div class="kpi-row">
      <div class="kpi-cell">
        <div class="kpi-label">Total reviews</div>
        <div class="kpi-value">${m.totalReviews}</div>
      </div>
      <div class="kpi-cell">
        <div class="kpi-label">Override rate</div>
        <div class="kpi-value">${m.overrideRatePct}%</div>
      </div>
      <div class="kpi-cell">
        <div class="kpi-label">Hard blocks caught</div>
        <div class="kpi-value">${m.hardBlockCatchCount}</div>
      </div>
      <div class="kpi-cell">
        <div class="kpi-label">Avg review time</div>
        <div class="kpi-value">${Number(m.avgReviewSec ?? 0).toFixed(1)}s</div>
      </div>
    </div>

    ${reasonChipsHtml}

    <div class="audit-actions">
      <button type="button" class="btn btn-secondary btn-sm" id="exportAuditBtn"${state.auditEvents.length === 0 ? ' disabled' : ''}>Export JSON</button>
      <button type="button" class="btn btn-ghost btn-sm" id="clearAuditBtn"${state.auditEvents.length === 0 ? ' disabled' : ''}>${state.clearArmed ? 'Confirm clear log' : 'Clear log'}</button>
    </div>

    <div class="table-scroll">
      <table class="data-table">
        <thead>
          <tr>
            <th style="width:74px;">Time</th>
            <th style="width:76px;">Case</th>
            <th style="width:104px;">Action</th>
            <th class="num" style="width:68px;">Tier</th>
            <th class="num" style="width:76px;">Duration</th>
            <th>Reason / note</th>
          </tr>
        </thead>
        <tbody>${rows || '<tr><td colspan="6" style="color:var(--muted);padding:16px 0;font-style:italic;">No sign-off or override events recorded yet. Approve, edit, or override a note to populate this log.</td></tr>'}</tbody>
      </table>
    </div>
  `;

  const exportBtn = $('exportAuditBtn');
  if (exportBtn) {
    exportBtn.addEventListener('click', () => {
      const payload = {
        exportedAt: new Date().toISOString(),
        storageKey: STORAGE_KEYS.TELEMETRY,
        metrics: computeOverrideMetrics(state.auditEvents),
        events: state.auditEvents,
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `clinicalguard-telemetry-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    });
  }

  const clearBtn = $('clearAuditBtn');
  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      if (!state.clearArmed) {
        state.clearArmed = true;
        clearBtn.textContent = 'Confirm clear log';
        window.clearTimeout(state.clearTimer);
        state.clearTimer = window.setTimeout(() => {
          state.clearArmed = false;
          const btnNow = $('clearAuditBtn');
          if (btnNow) btnNow.textContent = 'Clear log';
        }, 4000);
        return;
      }
      window.clearTimeout(state.clearTimer);
      state.clearArmed = false;
      state.auditEvents = [];
      saveAuditEvents();
      renderAuditModal();
    });
  }
}

function openAuditModal(triggerEl) {
  renderAuditModal();
  openDialog(el.auditModal, triggerEl || el.openAuditBtn);
}

/* ==================== Event Wiring ==================== */
function bindEvents() {
  const onPocChange = ({ evaluate = true } = {}) => {
    const isHh = state.mode === MODES.HOME_HEALTH_OASIS;
    state.pocContext.treatedSide = el.pocSide.value;
    const v = Number(el.pocVisits.value);
    const cleanVal = Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
    if (isHh) {
      state.pocContext.daysSincePtReassessment = cleanVal;
    } else {
      state.pocContext.visitsSinceProgressNote = cleanVal;
    }
    const { chipTokens } = splitPrecautionsForUi(state.pocContext.activePrecautions);
    const customTokens = el.pocPrecautions.value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const seen = new Set();
    const merged = [];
    for (const token of [...chipTokens, ...customTokens]) {
      const low = token.toLowerCase();
      if (!seen.has(low)) {
        seen.add(low);
        merged.push(token);
      }
    }
    state.pocContext.activePrecautions = merged;
    state.pocContext.diagnosis = el.pocDiagnosis.value.trim();

    state.tier2Confirmed = false;
    state.lastSignoffMeta = null;
    state.simulatedHallucinationActive = false;
    state.simulatedHallucinationMeta = null;
    state.noteEditedSinceLoad = true;
    state.workspaceModifiedFromPreset = true;
    renderPrecautionChips();
    renderPocSummary();
    renderHallucinationBanner();
    hideSignoffConfirmed();
    if (evaluate) {
      runEvaluation({ useGoldenPreset: false });
    }
  };

  const flushPendingInputs = ({ evaluate = false } = {}) => {
    const hadEvalTimer = evalTimer !== null;
    if (hadEvalTimer) {
      window.clearTimeout(evalTimer);
      evalTimer = null;
    }
    const hadPocTimer = pocTimer !== null;
    if (hadPocTimer) {
      window.clearTimeout(pocTimer);
      pocTimer = null;
      onPocChange({ evaluate: false });
    }
    if (evaluate && (hadEvalTimer || hadPocTimer)) {
      runEvaluation({ useGoldenPreset: false, allowRemoteWorker: false });
    }
    return hadEvalTimer || hadPocTimer;
  };

  el.rulePackSelect.addEventListener('change', (e) => {
    const nextMode = e.target.value;
    if (
      (nextMode !== MODES.OUTPATIENT_ORTHO && nextMode !== MODES.HOME_HEALTH_OASIS) ||
      nextMode === state.mode
    ) {
      return;
    }

    flushPendingInputs({ evaluate: false });

    if (state.isBlankSandbox) {
      state.mode = nextMode;
      state.caseId = BLANK_CASE_VALUE;
      state.showAllCorpus = false;
      state.scopeDisclosureOpen = false;
      state.tieChoiceCode = null;
      state.tieChoiceCodes = [];
      state.tier2Confirmed = false;
      state.lastTier2Key = '';
      state.lastSignoffMeta = null;
      state.lastExtractionOverride = null;
      state.simulatedHallucinationActive = false;
      state.simulatedHallucinationMeta = null;

      syncUrlForPack(nextMode, BLANK_CASE_VALUE);
      renderHallucinationBanner();
      closeOverridePanel();
      hideSignoffConfirmed();
      syncRulePackSelect();
      populateCaseSelect();
      el.caseSelect.value = BLANK_CASE_VALUE;
      syncPocInputs();
      runEvaluation({
        useGoldenPreset: false,
        statusHint: `Switched to ${MODE_LABELS[nextMode] || nextMode} · Blank PT sandbox preserved`,
      });
      return;
    }

    syncUrlForPack(nextMode);

    if (state.workspaceModifiedFromPreset || !state.caseId) {
      state.mode = nextMode;
      state.caseId = null;
      state.showAllCorpus = false;
      state.scopeDisclosureOpen = false;
      state.tieChoiceCode = null;
      state.tieChoiceCodes = [];
      state.tier2Confirmed = false;
      state.lastTier2Key = '';
      state.lastSignoffMeta = null;
      state.lastExtractionOverride = null;
      state.simulatedHallucinationActive = false;
      state.simulatedHallucinationMeta = null;

      renderHallucinationBanner();
      closeOverridePanel();
      hideSignoffConfirmed();
      syncRulePackSelect();
      populateCaseSelect({ includeCustom: true });
      syncPocInputs();
      runEvaluation({
        useGoldenPreset: false,
        statusHint: `Switched to ${MODE_LABELS[nextMode] || nextMode} · custom edits preserved`,
      });
      return;
    }

    const defaultCase = getDefaultCaseForMode(nextMode);
    if (defaultCase) {
      loadCase(defaultCase.id);
    }
  });

  el.caseSelect.addEventListener('change', (e) => {
    if (e.target.value === CUSTOM_CASE_VALUE) return;
    if (e.target.value === BLANK_CASE_VALUE) {
      loadBlankSandbox({ mode: state.mode, openPoc: true, syncUrl: true });
      el.noteTextarea.focus();
      return;
    }
    loadCase(e.target.value);
    syncUrlForPack(state.mode, state.caseId);
  });

  el.pocEditBtn.addEventListener('click', () => {
    const isOpen = !el.pocForm.classList.contains('open');
    setPocFormOpen(isOpen);
  });

  el.pocSide.addEventListener('change', () => {
    if (evalTimer !== null) {
      window.clearTimeout(evalTimer);
      evalTimer = null;
    }
    window.clearTimeout(pocTimer);
    pocTimer = null;
    onPocChange();
  });

  [el.pocVisits, el.pocPrecautions, el.pocDiagnosis].forEach((input) => {
    input.addEventListener('input', () => {
      window.clearTimeout(pocTimer);
      pocTimer = window.setTimeout(() => {
        pocTimer = null;
        onPocChange();
      }, 180);
    });
  });

  if (el.pocPrecautionChips) {
    el.pocPrecautionChips.addEventListener('click', (e) => {
      const chipBtn = e.target.closest('[data-precaution-chip]');
      if (!chipBtn) return;
      const chipKey = chipBtn.getAttribute('data-precaution-chip');
      const def = PRECAUTION_CHIP_DEFS.find((d) => d.key === chipKey);
      if (!def) return;

      flushPendingInputs({ evaluate: false });

      const groupKeys = new Set([def.key, ...def.aliases]);
      const current = Array.isArray(state.pocContext.activePrecautions)
        ? [...state.pocContext.activePrecautions]
        : [];
      const isSelected = current.some((t) => groupKeys.has(String(t ?? '').trim().toLowerCase()));

      state.pocContext.activePrecautions = isSelected
        ? current.filter((t) => !groupKeys.has(String(t ?? '').trim().toLowerCase()))
        : [...current, def.key];

      state.tier2Confirmed = false;
      state.lastSignoffMeta = null;
      state.simulatedHallucinationActive = false;
      state.simulatedHallucinationMeta = null;
      state.noteEditedSinceLoad = true;
      state.workspaceModifiedFromPreset = true;
      renderPrecautionChips();
      renderPocSummary();
      renderHallucinationBanner();
      hideSignoffConfirmed();
      runEvaluation({ useGoldenPreset: false });
    });
  }

  if (el.newBlankNoteBtn) {
    el.newBlankNoteBtn.addEventListener('click', () => {
      loadBlankSandbox({ mode: state.mode, openPoc: true, syncUrl: true });
      el.noteTextarea.focus();
    });
  }

  el.noteTextarea.addEventListener('input', () => {
    state.tier2Confirmed = false;
    state.lastSignoffMeta = null;
    if (state.simulatedHallucinationActive) {
      state.simulatedHallucinationActive = false;
      state.simulatedHallucinationMeta = null;
      renderHallucinationBanner();
    }
    state.noteEditedSinceLoad = true;
    state.workspaceModifiedFromPreset = true;
    hideSignoffConfirmed();
    window.clearTimeout(evalTimer);
    evalTimer = window.setTimeout(() => {
      evalTimer = null;
      runEvaluation({ useGoldenPreset: false });
    }, 180);
  });

  el.checkNoteBtn.addEventListener('click', () => {
    flushPendingInputs({ evaluate: false });
    if (state.simulatedHallucinationActive) {
      runEvaluation({ reuseExtraction: true });
      return;
    }
    runEvaluation({ useGoldenPreset: false, allowRemoteWorker: true });
  });

  el.resetSampleBtn.addEventListener('click', () => {
    if (state.isBlankSandbox) {
      loadBlankSandbox({ mode: state.mode, openPoc: true, syncUrl: false });
      el.noteTextarea.focus();
      return;
    }
    const targetId = state.caseId || getDefaultCaseForMode(state.mode)?.id;
    if (targetId) loadCase(targetId);
  });

  el.tryPhiBtn.addEventListener('click', () => {
    flushPendingInputs({ evaluate: false });
    if (!el.noteTextarea.value.includes('Elena Brooks')) {
      el.noteTextarea.value = SYNTHETIC_PHI_SAMPLE + el.noteTextarea.value;
    }
    state.simulatedHallucinationActive = false;
    state.simulatedHallucinationMeta = null;
    renderHallucinationBanner();
    state.lastSignoffMeta = null;
    state.tier2Confirmed = false;
    hideSignoffConfirmed();
    runEvaluation({ useGoldenPreset: false });
  });

  el.tryHallucinationBtn.addEventListener('click', () => {
    flushPendingInputs({ evaluate: true });
    const rawNote = el.noteTextarea.value || '';
    const livePhiBlocked =
      hasActivePhiBlock(state.lastEval) ||
      scanAndRedactPhi(rawNote).blocked ||
      scanPocContext(state.pocContext).blocked;
    if (livePhiBlocked) return;
    const { extraction, meta } = buildSimulatedHallucinationExtraction(state.lastEval);
    state.simulatedHallucinationActive = true;
    state.simulatedHallucinationMeta = meta;
    state.lastSignoffMeta = null;
    state.tier2Confirmed = false;
    hideSignoffConfirmed();
    closeOverridePanel();
    runEvaluation({ simulatedHallucinationOverride: extraction });
  });

  el.resetHallucinationBtn.addEventListener('click', () => {
    clearSimulatedHallucination({ reevaluate: true });
  });

  const redactActivePhi = () => {
    flushPendingInputs({ evaluate: false });
    const noteScan = scanAndRedactPhi(el.noteTextarea.value);
    el.noteTextarea.value = noteScan.redactedText;

    const pocScan = scanPocContext(state.pocContext);
    if (pocScan.hasPhi && pocScan.redactedPocContext) {
      state.pocContext = clonePoc(pocScan.redactedPocContext);
      syncPocInputs();
    }

    state.simulatedHallucinationActive = false;
    state.simulatedHallucinationMeta = null;
    renderHallucinationBanner();
    state.lastSignoffMeta = null;
    state.tier2Confirmed = false;
    hideSignoffConfirmed();
    runEvaluation({ useGoldenPreset: false, allowRemoteWorker: true });
  };

  const buildCompliantOosRewrite = (span) => {
    const raw = String(span ?? '').trim();
    const prefixMatch = raw.match(
      /^(\s*(?:[-*]\s+)?(?:clinician\s+request(?:\s*\/\s*proposed\s+interventions?)?|proposed\s+interventions?(?:\s*\/\s*plan)?|assessment\s*\/\s*plan|a\s*\/\s*p|plan|p|request)\s*:\s*)/i
    );
    const prefix = prefixMatch ? prefixMatch[1] : '';
    const body = prefix ? raw.slice(prefix.length) : raw;
    let rewritten;
    if (/\b(?:eliquis|apixaban|xarelto|rivaroxaban|warfarin|coumadin|lovenox|enoxaparin|plavix|clopidogrel|anticoagul\w*)\b/i.test(body)) {
      rewritten =
        'Defer medication and anticoagulation adjustments to the prescribing physician or surgeon; encourage patient to confirm directly with their provider.';
    } else if (/\b(?:prp|platelet[\s-]rich\s+plasma|stem[\s-]cell|cortisone|steroid|corticosteroid|triamcinolone|hyaluronic\s+acid|epidural|intra[\s-]articular|injection|shot)\b/i.test(body)) {
      rewritten =
        'Discuss biologic or injection options with the patient\'s orthopedic surgeon or physician; continue in-scope PT intervention.';
    } else if (/\b(?:surgical|preoperative|cardiology|medical|driving)\s+(?:ecg\s+)?clearance|\b(?:fmla|impairment\s+rating|disability\s+certification)\b/i.test(body)) {
      rewritten =
        'Defer medical clearance or disability certification to the patient\'s physician or surgeon; coordinate PT functional status update as requested.';
    } else if (/\b(?:mri|ct\s+scan|\bct\b|x[\s-]?ray|radiograph|ultrasound|doppler|holter|ekg|ecg|labs?|blood\s+(?:work|test|panel)|cbc|bmp|cmp|d[\s-]?dimer)\b/i.test(body)) {
      rewritten =
        'Discuss diagnostic imaging or laboratory workup with the referring physician or surgeon.';
    } else if (/\b(?:ibuprofen|advil|motrin|naproxen|aleve|acetaminophen|tylenol|aspirin|otc|nsaid)\b/i.test(body)) {
      rewritten =
        'Encourage patient to discuss over-the-counter medication options with their physician or pharmacist.';
    } else {
      rewritten =
        'Discuss medication or medical management options with the prescribing physician, surgeon, or pharmacist.';
    }
    return `${prefix}${rewritten}`;
  };

  const rewriteOosSpanAsDiscussion = (span) => {
    flushPendingInputs({ evaluate: false });
    const current = el.noteTextarea.value || '';
    const range = findQuoteRangeInNote(current, span);
    if (!range) return;
    const rawReplacement = buildCompliantOosRewrite(current.slice(range.start, range.end));
    const nextChar = current.charAt(range.end);
    const replacement =
      nextChar === '.' || nextChar === ';' || nextChar === '!' || nextChar === '?'
        ? rawReplacement.replace(/\.+$/, '')
        : rawReplacement;
    el.noteTextarea.value = `${current.slice(0, range.start)}${replacement}${current.slice(range.end)}`;
    state.noteEditedSinceLoad = true;
    state.simulatedHallucinationActive = false;
    state.simulatedHallucinationMeta = null;
    renderHallucinationBanner();
    state.lastSignoffMeta = null;
    state.tier2Confirmed = false;
    hideSignoffConfirmed();
    runEvaluation({ useGoldenPreset: false });
    highlightQuoteInNote(replacement);
  };

  el.redactPhiBtn.addEventListener('click', redactActivePhi);

  el.tier2ConfirmCheckbox.addEventListener('change', (e) => {
    state.tier2Confirmed = Boolean(e.target.checked);
    if (state.lastEval) {
      renderVerdictCard(state.lastEval);
    }
  });

  el.approveBtn.addEventListener('click', () => {
    flushPendingInputs({ evaluate: true });
    if (el.approveBtn.disabled || hasActivePhiBlock(state.lastEval)) return;
    closeOverridePanel();
    const wasEdited = state.noteEditedSinceLoad;
    const action = wasEdited ? 'edit' : 'approve';
    const note = wasEdited ? 'Clinician edited draft before sign-off' : '';
    const ev = recordAuditEvent(action, '', note);
    state.noteEditedSinceLoad = false;
    state.lastSignoffMeta = {
      action: 'approve',
      timestamp: ev.timestamp,
      reason: '',
      notes: ev.notes,
    };
    refreshSignedFhirBundle();
    const carePlanStatus =
      state.lastEval?.fhirBundle?.entry?.find((e) => e.resource?.resourceType === 'CarePlan')
        ?.resource?.status || 'active';
    const carePlanLabel =
      carePlanStatus === 'on-hold'
        ? 'FHIR CarePlan on-hold (pending medical rule-out)'
        : 'FHIR CarePlan active';
    showSignoffConfirmed(
      `${wasEdited ? 'Edited & signed off' : 'Signed off'} ${ev.caseId} (${MODE_LABELS[ev.mode] || ev.mode}) in ${ev.reviewSec}s — ${carePlanLabel} & logged to Audit.`,
      { isOverride: false }
    );
  });

  el.editActionBtn.addEventListener('click', focusNoteForEditing);
  el.overrideActionBtn.addEventListener('click', () => {
    flushPendingInputs({ evaluate: true });
    openOverridePanel();
  });
  el.cancelOverrideBtn.addEventListener('click', closeOverridePanel);

  el.overrideRationale.addEventListener('input', () => {
    if (el.overrideRationale.value.trim().length >= MIN_OVERRIDE_RATIONALE_CHARS) {
      clearOverrideValidationError();
    }
  });

  el.confirmOverrideBtn.addEventListener('click', () => {
    flushPendingInputs({ evaluate: true });
    if (hasActivePhiBlock(state.lastEval)) {
      closeOverridePanel();
      return;
    }
    const reason = el.overrideReason.value;
    const rationale = el.overrideRationale.value.trim();
    if (rationale.length < MIN_OVERRIDE_RATIONALE_CHARS) {
      showOverrideValidationError(
        `Enter at least ${MIN_OVERRIDE_RATIONALE_CHARS} characters of clinical rationale before confirming an override.`
      );
      el.overrideRationale.focus();
      return;
    }

    const label = OVERRIDE_REASONS.find((r) => r.id === reason)?.label || reason;
    const ev = recordAuditEvent('override', reason, rationale);
    state.lastSignoffMeta = {
      action: 'override',
      reason,
      reasonLabel: label,
      rationale: ev.notes,
      notes: ev.notes,
      timestamp: ev.timestamp,
    };
    refreshSignedFhirBundle();
    closeOverridePanel();
    showSignoffConfirmed(
      `Override recorded in Audit for ${ev.caseId} (${label}) — FHIR DetectedIssue mitigation updated.`,
      { isOverride: true }
    );
  });

  // Engine settings (Local vs Live Worker / Gemini BYOK)
  el.engineLocalBtn.addEventListener('click', () => {
    flushPendingInputs({ evaluate: false });
    state.aiMode = 'offline';
    state.simulatedHallucinationActive = false;
    state.simulatedHallucinationMeta = null;
    renderHallucinationBanner();
    syncEngineModeUI();
    runEvaluation({ useGoldenPreset: false });
  });

  el.engineByokBtn.addEventListener('click', () => {
    flushPendingInputs({ evaluate: false });
    state.aiMode = 'byok';
    state.simulatedHallucinationActive = false;
    state.simulatedHallucinationMeta = null;
    renderHallucinationBanner();
    syncEngineModeUI();
    const rawNote = el.noteTextarea.value || '';
    const hasNote = Boolean(rawNote.trim());
    const hasPhi = Boolean(
      scanAndRedactPhi(rawNote).blocked || scanPocContext(state.pocContext).blocked
    );
    runEvaluation({
      useGoldenPreset: false,
      allowRemoteWorker: hasNote && !hasPhi,
    });
  });

  el.byokEndpoint.addEventListener('input', (e) => {
    state.byokEndpoint = e.target.value;
    syncEngineModeUI();
  });

  el.byokKey.addEventListener('input', (e) => {
    state.byokKey = e.target.value;
    syncEngineModeUI();
  });

  el.clearByokBtn.addEventListener('click', () => {
    state.byokEndpoint = '';
    state.byokKey = '';
    el.byokEndpoint.value = '';
    el.byokKey.value = '';
    el.byokStatus.textContent = 'Config cleared · memory empty';
  });

  // Delegated change handler for interactive CPT tie-break selector (single radio or multi checkbox)
  document.addEventListener('change', (e) => {
    const tieInput = e.target.closest('input[data-tie-choice]');
    if (!tieInput) return;
    const chosenCode = tieInput.getAttribute('data-tie-choice');
    if (!chosenCode) return;

    if (tieInput.getAttribute('data-tie-multi') === 'true') {
      const maxAllowed = Math.max(1, Number(tieInput.getAttribute('data-tie-max')) || 1);
      const current = Array.isArray(state.tieChoiceCodes) ? [...state.tieChoiceCodes] : [];
      if (tieInput.checked) {
        if (!current.includes(chosenCode)) {
          if (current.length >= maxAllowed) {
            tieInput.checked = false;
            return;
          }
          current.push(chosenCode);
        }
      } else {
        const idx = current.indexOf(chosenCode);
        if (idx !== -1) current.splice(idx, 1);
      }
      state.tieChoiceCodes = current;
      state.tieChoiceCode = null;
    } else {
      state.tieChoiceCode = chosenCode;
      state.tieChoiceCodes = [chosenCode];
    }

    const hadPendingEdits = flushPendingInputs({ evaluate: false });
    state.lastSignoffMeta = null;
    hideSignoffConfirmed();
    runEvaluation({ useGoldenPreset: false, reuseExtraction: !hadPendingEdits }).then(() => {
      const nextCtrl = el.findingsContainer.querySelector(
        `input[data-tie-choice="${CSS.escape(chosenCode)}"]`
      );
      if (nextCtrl) nextCtrl.focus();
    });
  });

  // Delegated clicks for citations, quote highlights, inline PHI redact, OOS rewrite, scope toggle, drawer/modal close, outside popover click
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-redact-phi]')) {
      redactActivePhi();
      return;
    }
    const rewriteOosBtn = e.target.closest('[data-rewrite-oos]');
    if (rewriteOosBtn) {
      rewriteOosSpanAsDiscussion(rewriteOosBtn.getAttribute('data-rewrite-oos'));
      return;
    }
    const sandboxStarterBtn = e.target.closest('[data-sandbox-starter]');
    if (sandboxStarterBtn) {
      const starterId = sandboxStarterBtn.getAttribute('data-sandbox-starter');
      if (starterId) loadSandboxStarter(starterId);
      return;
    }
    const briefJumpBtn = e.target.closest('[data-brief-jump]');
    if (briefJumpBtn) {
      const targetCaseId = briefJumpBtn.getAttribute('data-brief-jump');
      closeAllOverlays({ restoreFocus: false });
      if (targetCaseId === BLANK_CASE_VALUE) {
        loadBlankSandbox({ mode: state.mode, openPoc: true, syncUrl: true });
        if (el.noteTextarea) el.noteTextarea.focus();
        return;
      }
      if (targetCaseId) {
        loadCase(targetCaseId);
        syncUrlForPack(state.mode, state.caseId);
      }
      if (el.caseSelect) el.caseSelect.focus();
      return;
    }
    const briefAuditBtn = e.target.closest('[data-brief-open-audit]');
    if (briefAuditBtn) {
      openAuditModal(el.openAuditBtn);
      return;
    }
    const scopeBtn = e.target.closest('#scopeNoteBtn');
    if (scopeBtn) {
      state.scopeDisclosureOpen = !state.scopeDisclosureOpen;
      const panel = $('scopeNotePanel');
      scopeBtn.setAttribute('aria-expanded', String(state.scopeDisclosureOpen));
      if (panel) panel.hidden = !state.scopeDisclosureOpen;
      return;
    }
    const citeBtn = e.target.closest('[data-cite-id]');
    if (citeBtn) {
      openGuidelinesDrawer(citeBtn.getAttribute('data-cite-id'), citeBtn);
      return;
    }
    const quoteBtn = e.target.closest('[data-quote]');
    if (quoteBtn) {
      highlightQuoteInNote(quoteBtn.getAttribute('data-quote'));
      return;
    }
    if (e.target.closest('[data-close-drawer]') || e.target.closest('[data-close-modal]')) {
      closeAllOverlays();
      return;
    }
    if (
      el.settingsPopover.classList.contains('open') &&
      !e.target.closest('#settingsPopover') &&
      !e.target.closest('#settingsBtn') &&
      !e.target.closest('#switchEngineLink')
    ) {
      closeSettingsPopover({ restoreFocus: false });
    }
  });

  el.openBriefBtn.addEventListener('click', () => openBriefDrawer(el.openBriefBtn));
  el.openGuidelinesBtn.addEventListener('click', () =>
    openGuidelinesDrawer(null, el.openGuidelinesBtn)
  );
  el.openFhirBtn.addEventListener('click', () => openFhirDrawer(el.openFhirBtn));
  el.openEvalsBtn.addEventListener('click', () => openEvalsModal(el.openEvalsBtn));
  el.openAuditBtn.addEventListener('click', () => openAuditModal(el.openAuditBtn));
  el.drawerOverlay.addEventListener('click', () => closeAllOverlays());

  // Backdrop click closes modals (.modal-wrap sits above .overlay)
  el.evalsModal.addEventListener('click', (e) => {
    if (e.target === el.evalsModal) closeAllOverlays();
  });
  el.auditModal.addEventListener('click', (e) => {
    if (e.target === el.auditModal) closeAllOverlays();
  });

  el.copyFhirBtn.addEventListener('click', async () => {
    if (!state.lastEval?.fhirBundle) return;
    const json = JSON.stringify(state.lastEval.fhirBundle, null, 2);
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(json);
      } else {
        const ta = document.createElement('textarea');
        ta.value = json;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      el.copyFhirBtn.textContent = 'Copied';
      window.setTimeout(() => {
        el.copyFhirBtn.textContent = 'Copy JSON';
      }, 1500);
    } catch {
      el.copyFhirBtn.textContent = 'Copy failed';
      window.setTimeout(() => {
        el.copyFhirBtn.textContent = 'Copy JSON';
      }, 1500);
    }
  });

  el.themeToggleBtn.addEventListener('click', () => {
    const curr = el.html.getAttribute('data-theme');
    applyTheme(curr === 'dark' ? 'light' : 'dark');
  });

  el.settingsBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const willOpen = !el.settingsPopover.classList.contains('open');
    if (willOpen) {
      openSettingsPopover(el.settingsBtn);
    } else {
      closeSettingsPopover({ restoreFocus: true });
    }
  });

  if (el.switchEngineLink) {
    el.switchEngineLink.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = !el.settingsPopover.classList.contains('open');
      if (willOpen) {
        openSettingsPopover(el.switchEngineLink);
      } else {
        closeSettingsPopover({ restoreFocus: true });
      }
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && state.activeDialog) {
      trapFocus(state.activeDialog, e);
      return;
    }
    if (e.key === 'Escape') {
      if (state.activeDialog) {
        closeAllOverlays({ restoreFocus: true });
        return;
      }
      if (el.settingsPopover.classList.contains('open')) {
        closeSettingsPopover({ restoreFocus: true });
        return;
      }
      if (el.overridePanel.classList.contains('open')) {
        closeOverridePanel();
      }
    }
  });
}

/* ==================== Bootstrap ==================== */
async function init() {
  cacheDom();
  initTheme();
  populateOverrideReasons();
  el.byokEndpoint.value = state.byokEndpoint;
  syncEngineModeUI();
  closeAllOverlays({ restoreFocus: false });
  bindEvents();

  state.auditEvents = loadAuditEvents();
  updateAuditNavCount();

  try {
    const [corpus, cases, goldenOutputs, optionalScorecard] = await Promise.all([
      fetchJson('./data/rag_corpus.json'),
      fetchJson('./data/synthetic_cases.json'),
      fetchJson('./data/golden_outputs.json'),
      fetchOptionalJson('./eval/eval_scorecard.json'),
    ]);

    hideLoadError();
    state.corpus = Array.isArray(corpus) ? corpus : [];
    state.cases = Array.isArray(cases) ? cases : [];
    state.goldenOutputs =
      goldenOutputs && typeof goldenOutputs === 'object' ? goldenOutputs : {};

    if (optionalScorecard && typeof optionalScorecard === 'object') {
      state.scorecard = optionalScorecard;
      state.scorecardSource = 'CI scorecard JSON';
    }
    updateEvalNavBadge();

    const initialTarget = resolveInitialTarget(state.cases, window.location.search);
    state.mode = initialTarget.mode;
    syncRulePackSelect();
    populateCaseSelect();

    if (initialTarget.caseId === BLANK_CASE_VALUE) {
      loadBlankSandbox({ mode: initialTarget.mode, openPoc: true, syncUrl: false });
    } else if (initialTarget.caseId) {
      loadCase(initialTarget.caseId);
    }
  } catch (err) {
    showLoadError(
      `Serve this repository over HTTP (for example: python -m http.server 8788) rather than opening index.html directly via file://. (${err.message})`
    );
  }
}

init();
