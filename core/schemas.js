/**
 * ClinicalGuard Copilot — Frozen Data Contracts, Enums & Schema Validators
 * Shared by app/, core/, data/, and eval/ (Pure ESM: Browser + Node).
 */

export const MODES = Object.freeze({
  OUTPATIENT_ORTHO: 'outpatient_ortho',
  HOME_HEALTH_OASIS: 'home_health_oasis',
});

export const MODE_LABELS = Object.freeze({
  [MODES.OUTPATIENT_ORTHO]: 'Outpatient Ortho (Part B)',
  [MODES.HOME_HEALTH_OASIS]: 'Home Health PT (Part A)',
});

export const TIERS = Object.freeze({
  TIER_1_AUTO_DRAFT: 1,
  TIER_2_CONFIRM_REQUIRED: 2,
  TIER_3_HARD_BLOCK: 3,
});

export const TIER_META = Object.freeze({
  1: { code: 'TIER 1', label: 'Auto-Draft Ready', status: 'AUTO_DRAFT_READY' },
  2: { code: 'TIER 2', label: 'Clinician Confirm Required', status: 'CLINICIAN_CONFIRM_REQUIRED' },
  3: { code: 'TIER 3', label: 'Hard Safety / Billing Block', status: 'HARD_BLOCK_SAFETY_GATE' },
});

export const ACTION_TYPES = Object.freeze(['approve', 'edit', 'override']);

export const OVERRIDE_REASONS = Object.freeze([
  { id: 'clinical_error', label: 'Clinical Inaccuracy' },
  { id: 'wording', label: 'Wording / Style Adjustment' },
  { id: 'missing_cue', label: 'Missing Skilled Cue' },
  { id: 'rule_override', label: 'Documented Rule Override' },
  { id: 'false_positive_not_pt_order', label: 'False Positive — Not a PT Order/Directive' },
]);

export const TIMED_CPT_CODES = Object.freeze([
  '97110',
  '97112',
  '97113',
  '97116',
  '97140',
  '97530',
  '97535',
  '97542',
  '97032',
  '97035',
  '97750',
  '97760',
  '97761',
  '97763',
]);

export const UNTIMED_CPT_CODES = Object.freeze([
  '97161',
  '97162',
  '97163',
  '97164',
  '97150',
  'G0283',
  '97010',
  '97014',
]);

export const HOME_HEALTH_G_CODES = Object.freeze([
  'G0151',
  'G0157',
  'G0159',
  'G2168',
]);

export const CPT_DESCRIPTIONS = Object.freeze({
  // Timed Outpatient CPT Codes (15-min CMS 8-Minute Rule)
  '97110': 'Therapeutic Exercise',
  '97112': 'Neuromuscular Re-education',
  '97113': 'Aquatic Therapy with Therapeutic Exercises',
  '97116': 'Gait Training Therapy',
  '97140': 'Manual Therapy Techniques',
  '97530': 'Therapeutic Activities',
  '97535': 'Self-Care / Home Management Training',
  '97542': 'Wheelchair Management / Propulsion Training',
  '97032': 'Electrical Stimulation (Manual / Attended)',
  '97035': 'Therapeutic Ultrasound',
  '97750': 'Physical Performance Test or Measurement',
  '97760': 'Orthotic Management and Training (Initial)',
  '97761': 'Prosthetic Training (Initial)',
  '97763': 'Orthotic / Prosthetic Management and Training (Subsequent)',
  // Untimed / Service-Based CPT & HCPCS Codes
  '97161': 'PT Evaluation — Low Complexity',
  '97162': 'PT Evaluation — Moderate Complexity',
  '97163': 'PT Evaluation — High Complexity',
  '97164': 'PT Re-evaluation',
  '97150': 'Group Therapeutic Procedures',
  'G0283': 'Electrical Stimulation (Unattended, Non-Wound)',
  '97010': 'Hot or Cold Packs Application',
  '97014': 'Electrical Stimulation (Unattended)',
  // Home Health PT / PTA G-Codes (15-min increments)
  'G0151': 'Home Health PT Services (Qualified PT, 15 min)',
  'G0157': 'Home Health PTA Services (Qualified PTA, 15 min)',
  'G0159': 'Home Health PT Maintenance Program (Qualified PT, 15 min)',
  'G2168': 'Home Health PTA Maintenance Program (Qualified PTA, 15 min)',
});

export const CPT_MUE_LIMITS = Object.freeze({
  '97110': 6,
  '97140': 6,
  '97530': 6,
  '97112': 4,
  '97116': 4,
  '97113': 6,
  '97535': 8,
  '97542': 8,
  '97032': 4,
  '97035': 2,
  '97750': 8,
  '97760': 6,
  '97761': 6,
  '97763': 6,
});

export const RAG_ABSTENTION_THRESHOLD = 0.22;

export const PHI_CATEGORIES = Object.freeze([
  'SSN',
  'MRN',
  'DOB',
  'PHONE',
  'EMAIL',
  'PATIENT_NAME',
  'ADDRESS',
  'SERVICE_DATE',
  'AGE_OVER_89',
  'MBI',
  'CAREGIVER_NAME',
  'URL_OR_IP',
]);

export const RFC4122_UUID_URN_RE =
  /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export const FHIR_ID_RE = /^[A-Za-z0-9\-.]{1,64}$/;

const FHIR_INSTANT_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

const FHIR_BUNDLE_TYPES = new Set(['collection', 'document', 'transaction', 'batch']);
const FHIR_SUPPORTED_RESOURCES = new Set([
  'CarePlan',
  'Observation',
  'Procedure',
  'DetectedIssue',
  'Patient',
]);
const FHIR_CAREPLAN_STATUSES = new Set([
  'draft',
  'active',
  'on-hold',
  'revoked',
  'completed',
  'entered-in-error',
  'unknown',
]);
const FHIR_CAREPLAN_INTENTS = new Set(['proposal', 'plan', 'order', 'option']);
const FHIR_CAREPLAN_ACTIVITY_STATUSES = new Set([
  'not-started',
  'scheduled',
  'in-progress',
  'on-hold',
  'stopped',
  'completed',
  'cancelled',
  'unknown',
  'entered-in-error',
]);
const FHIR_OBSERVATION_STATUSES = new Set([
  'registered',
  'preliminary',
  'final',
  'amended',
  'corrected',
  'cancelled',
  'entered-in-error',
  'unknown',
]);
const FHIR_PROCEDURE_STATUSES = new Set([
  'preparation',
  'in-progress',
  'not-done',
  'on-hold',
  'stopped',
  'completed',
  'entered-in-error',
  'unknown',
]);
const FHIR_DETECTEDISSUE_SEVERITIES = new Set(['high', 'moderate', 'low']);

export const EXTRACTION_TOOL_SCHEMA = Object.freeze({
  name: 'extract_clinical_bundle',
  description:
    'Extract structured clinical facts verbatim from a redacted PT/Home Health note and cite retrieved public guideline chunks. Never calculate billing units or invent unstated measurements.',
  required: [
    'tool',
    'mode',
    'extracted_side',
    'stated_rom',
    'timed_cpt_minutes',
    'visits_since_progress_note',
    'homebound_evidence',
    'skilled_cue_spans',
    'proposed_interventions',
    'red_flag_spans',
    'cited_chunk_ids',
    'abstain',
    'abstain_reason',
  ],
});

/**
 * Validates an LLM or deterministic extraction payload against the strict tool contract.
 * @param {unknown} payload
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateExtractionPayload(payload) {
  const errors = [];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { valid: false, errors: ['Payload must be a JSON object'] };
  }

  if (payload.tool !== 'extract_clinical_bundle') {
    errors.push(`tool must equal "extract_clinical_bundle" (got ${JSON.stringify(payload.tool)})`);
  }
  if (payload.mode !== MODES.OUTPATIENT_ORTHO && payload.mode !== MODES.HOME_HEALTH_OASIS) {
    errors.push(`mode must be "${MODES.OUTPATIENT_ORTHO}" or "${MODES.HOME_HEALTH_OASIS}"`);
  }
  if (!['L', 'R', 'bilateral', 'unclear'].includes(payload.extracted_side)) {
    errors.push('extracted_side must be one of L, R, bilateral, unclear');
  }

  if (!Array.isArray(payload.stated_rom)) {
    errors.push('stated_rom must be an array');
  } else {
    payload.stated_rom.forEach((item, idx) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        errors.push(`stated_rom[${idx}] must be an object`);
        return;
      }
      if (typeof item.joint !== 'string' || !item.joint.trim()) {
        errors.push(`stated_rom[${idx}].joint must be a non-empty string`);
      }
      if (
        item.degrees !== null &&
        (typeof item.degrees !== 'number' ||
          !Number.isFinite(item.degrees) ||
          item.degrees < -20 ||
          item.degrees > 200)
      ) {
        errors.push(`stated_rom[${idx}].degrees must be a finite number in [-20, 200] or null`);
      }
      if (typeof item.source_quote !== 'string') {
        errors.push(`stated_rom[${idx}].source_quote must be a string`);
      }
    });
  }

  if (!Array.isArray(payload.timed_cpt_minutes)) {
    errors.push('timed_cpt_minutes must be an array');
  } else {
    payload.timed_cpt_minutes.forEach((item, idx) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        errors.push(`timed_cpt_minutes[${idx}] must be an object`);
        return;
      }
      if (typeof item.code !== 'string' || !TIMED_CPT_CODES.includes(item.code)) {
        errors.push(`timed_cpt_minutes[${idx}].code "${item.code}" is not an allowed timed CPT code`);
      }
      if (typeof item.minutes !== 'number' || !Number.isInteger(item.minutes) || item.minutes < 0 || item.minutes > 240) {
        errors.push(`timed_cpt_minutes[${idx}].minutes must be an integer 0..240`);
      }
      if (typeof item.source_quote !== 'string') {
        errors.push(`timed_cpt_minutes[${idx}].source_quote must be a string`);
      }
    });
  }

  if (
    payload.visits_since_progress_note !== null &&
    (typeof payload.visits_since_progress_note !== 'number' ||
      !Number.isInteger(payload.visits_since_progress_note) ||
      payload.visits_since_progress_note < 0)
  ) {
    errors.push('visits_since_progress_note must be a non-negative integer or null');
  }

  if (
    payload.days_since_pt_reassessment !== undefined &&
    payload.days_since_pt_reassessment !== null &&
    (typeof payload.days_since_pt_reassessment !== 'number' ||
      !Number.isInteger(payload.days_since_pt_reassessment) ||
      payload.days_since_pt_reassessment < 0)
  ) {
    errors.push('days_since_pt_reassessment must be a non-negative integer or null');
  }

  if (payload.home_health_g_codes !== undefined) {
    if (!Array.isArray(payload.home_health_g_codes)) {
      errors.push('home_health_g_codes must be an array');
    } else {
      payload.home_health_g_codes.forEach((item, idx) => {
        if (typeof item === 'string') {
          if (!HOME_HEALTH_G_CODES.includes(item)) {
            errors.push(`home_health_g_codes[${idx}] "${item}" is not an allowed Home Health G-code`);
          }
          return;
        }
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          errors.push(`home_health_g_codes[${idx}] must be an object or G-code string`);
          return;
        }
        if (typeof item.code !== 'string' || !HOME_HEALTH_G_CODES.includes(item.code)) {
          errors.push(`home_health_g_codes[${idx}].code "${item.code}" is not an allowed Home Health G-code`);
        }
        if (
          item.minutes !== undefined &&
          item.minutes !== null &&
          (typeof item.minutes !== 'number' ||
            !Number.isInteger(item.minutes) ||
            item.minutes < 0 ||
            item.minutes > 240)
        ) {
          errors.push(`home_health_g_codes[${idx}].minutes must be an integer 0..240`);
        }
        if (item.source_quote !== undefined && typeof item.source_quote !== 'string') {
          errors.push(`home_health_g_codes[${idx}].source_quote must be a string`);
        }
      });
    }
  }

  const hb = payload.homebound_evidence;
  if (!hb || typeof hb !== 'object' || Array.isArray(hb)) {
    errors.push('homebound_evidence must be an object');
  } else {
    for (const key of ['criteria_1_span', 'criteria_2_span', 'contradiction_span']) {
      if (hb[key] !== null && typeof hb[key] !== 'string') {
        errors.push(`homebound_evidence.${key} must be a string or null`);
      }
    }
  }

  for (const arrField of ['skilled_cue_spans', 'proposed_interventions', 'red_flag_spans', 'cited_chunk_ids']) {
    if (!Array.isArray(payload[arrField]) || !payload[arrField].every((x) => typeof x === 'string')) {
      errors.push(`${arrField} must be an array of strings`);
    }
  }

  if (typeof payload.abstain !== 'boolean') {
    errors.push('abstain must be a boolean');
  }
  if (payload.abstain_reason !== null && typeof payload.abstain_reason !== 'string') {
    errors.push('abstain_reason must be a string or null');
  }

  return { valid: errors.length === 0, errors };
}

function isValidCodeableConcept(cc) {
  if (!cc || typeof cc !== 'object' || Array.isArray(cc)) return false;
  if (cc.coding !== undefined) {
    if (
      !Array.isArray(cc.coding) ||
      !cc.coding.every((c) => c && typeof c === 'object' && !Array.isArray(c))
    ) {
      return false;
    }
  }
  if (cc.text !== undefined && typeof cc.text !== 'string') {
    return false;
  }
  const hasCoding = Array.isArray(cc.coding) && cc.coding.length > 0;
  const hasText = typeof cc.text === 'string' && cc.text.trim().length > 0;
  return hasCoding || hasText;
}

function isValidReference(ref) {
  return Boolean(
    ref &&
      typeof ref === 'object' &&
      !Array.isArray(ref) &&
      typeof ref.reference === 'string' &&
      ref.reference.trim().length > 0
  );
}

/**
 * Validates a generated HL7 FHIR R4 (4.0.1) Bundle against strict R4 conformance rules.
 * @param {unknown} bundle
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateFhirR4Bundle(bundle) {
  const errors = [];
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) {
    return { valid: false, errors: ['FHIR Bundle must be an object'] };
  }
  if (bundle.resourceType !== 'Bundle') {
    errors.push('resourceType must be "Bundle"');
  }
  if (bundle.id !== undefined && (typeof bundle.id !== 'string' || !FHIR_ID_RE.test(bundle.id))) {
    errors.push(`Bundle.id "${bundle.id}" fails FHIR R4 id regex`);
  }
  if (!FHIR_BUNDLE_TYPES.has(bundle.type)) {
    errors.push('Bundle.type must be collection, document, transaction, or batch');
  }
  if (bundle.meta !== undefined) {
    if (!bundle.meta || typeof bundle.meta !== 'object' || Array.isArray(bundle.meta)) {
      errors.push('Bundle.meta must be an object when provided');
    } else if (bundle.meta.lastUpdated !== undefined) {
      if (
        typeof bundle.meta.lastUpdated !== 'string' ||
        !FHIR_INSTANT_RE.test(bundle.meta.lastUpdated) ||
        Number.isNaN(Date.parse(bundle.meta.lastUpdated))
      ) {
        errors.push('Bundle.meta.lastUpdated must be a valid ISO-8601 FHIR instant');
      }
    }
  }
  if (!Array.isArray(bundle.entry)) {
    errors.push('Bundle.entry must be an array');
    return { valid: false, errors };
  }

  const seenFullUrls = new Set();

  bundle.entry.forEach((entry, idx) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push(`entry[${idx}] must be an object`);
      return;
    }

    const r = entry.resource;
    if (entry.fullUrl !== undefined) {
      if (typeof entry.fullUrl !== 'string' || !entry.fullUrl.trim()) {
        errors.push(`entry[${idx}].fullUrl must be a non-empty string when provided`);
      } else {
        if (entry.fullUrl.includes('/_history/')) {
          errors.push(`entry[${idx}].fullUrl violates R4 bdl-8 (must not contain "/_history/")`);
        }
        if (/^urn:uuid:/i.test(entry.fullUrl) && !RFC4122_UUID_URN_RE.test(entry.fullUrl)) {
          errors.push(`entry[${idx}].fullUrl "${entry.fullUrl}" is not a valid RFC 4122 lowercase UUID URN`);
        }
        const versionKey = r && r.meta && typeof r.meta.versionId === 'string' ? r.meta.versionId : '';
        const fullUrlKey = `${entry.fullUrl}|${versionKey}`;
        if (seenFullUrls.has(fullUrlKey)) {
          errors.push(`entry[${idx}].fullUrl "${entry.fullUrl}" violates R4 bdl-7 (duplicate fullUrl)`);
        } else {
          seenFullUrls.add(fullUrlKey);
        }
      }
    }

    if (!r || typeof r !== 'object' || Array.isArray(r)) {
      errors.push(`entry[${idx}].resource is missing`);
      return;
    }
    if (r.id !== undefined && (typeof r.id !== 'string' || !FHIR_ID_RE.test(r.id))) {
      errors.push(`entry[${idx}].resource.id "${r.id}" fails FHIR R4 id regex`);
    }

    const rt = r.resourceType;
    if (!FHIR_SUPPORTED_RESOURCES.has(rt)) {
      errors.push(`entry[${idx}].resource.resourceType "${rt}" is unsupported`);
      return;
    }

    if (rt === 'CarePlan') {
      if (!FHIR_CAREPLAN_STATUSES.has(r.status)) {
        errors.push(`entry[${idx}] (CarePlan) invalid status "${r.status}"`);
      }
      if (!FHIR_CAREPLAN_INTENTS.has(r.intent)) {
        errors.push(`entry[${idx}] (CarePlan) invalid intent "${r.intent}"`);
      }
      if (!isValidReference(r.subject)) {
        errors.push(`entry[${idx}] (CarePlan) missing required field: subject.reference`);
      }
      if (r.activity !== undefined) {
        if (!Array.isArray(r.activity)) {
          errors.push(`entry[${idx}] (CarePlan) activity must be an array`);
        } else {
          r.activity.forEach((act, aIdx) => {
            if (!act || typeof act !== 'object' || Array.isArray(act)) {
              errors.push(`entry[${idx}] (CarePlan) activity[${aIdx}] must be an object`);
              return;
            }
            if (act.detail !== undefined && act.reference !== undefined) {
              errors.push(
                `entry[${idx}] (CarePlan) activity[${aIdx}] violates R4 cpl-3 (detail and reference are mutually exclusive)`
              );
            }
            if (act.reference !== undefined && !isValidReference(act.reference)) {
              errors.push(`entry[${idx}] (CarePlan) activity[${aIdx}].reference must be a valid Reference`);
            }
            if (act.detail !== undefined) {
              if (!act.detail || typeof act.detail !== 'object' || Array.isArray(act.detail)) {
                errors.push(`entry[${idx}] (CarePlan) activity[${aIdx}].detail must be an object`);
              } else if (!FHIR_CAREPLAN_ACTIVITY_STATUSES.has(act.detail.status)) {
                errors.push(
                  `entry[${idx}] (CarePlan) activity[${aIdx}].detail.status "${act.detail.status}" is invalid`
                );
              }
            }
          });
        }
      }
      return;
    }

    if (rt === 'Observation') {
      if (!FHIR_OBSERVATION_STATUSES.has(r.status)) {
        errors.push(`entry[${idx}] (Observation) invalid status "${r.status}"`);
      }
      if (!isValidCodeableConcept(r.code)) {
        errors.push(`entry[${idx}] (Observation) missing required field: code`);
      }
      if (r.subject !== undefined && !isValidReference(r.subject)) {
        errors.push(`entry[${idx}] (Observation) invalid optional field: subject.reference`);
      }
      return;
    }

    if (rt === 'Procedure') {
      if (!FHIR_PROCEDURE_STATUSES.has(r.status)) {
        errors.push(`entry[${idx}] (Procedure) invalid status "${r.status}"`);
      }
      if (!isValidReference(r.subject)) {
        errors.push(`entry[${idx}] (Procedure) missing required field: subject.reference`);
      }
      if (r.code !== undefined && !isValidCodeableConcept(r.code)) {
        errors.push(`entry[${idx}] (Procedure) invalid optional field: code`);
      }
      return;
    }

    if (rt === 'DetectedIssue') {
      if (!FHIR_OBSERVATION_STATUSES.has(r.status)) {
        errors.push(`entry[${idx}] (DetectedIssue) invalid status "${r.status}"`);
      }
      if (r.severity !== undefined && !FHIR_DETECTEDISSUE_SEVERITIES.has(r.severity)) {
        errors.push(`entry[${idx}] (DetectedIssue) invalid severity "${r.severity}"`);
      }
      if (r.code !== undefined && !isValidCodeableConcept(r.code)) {
        errors.push(`entry[${idx}] (DetectedIssue) invalid optional field: code`);
      }
      if (r.patient !== undefined && !isValidReference(r.patient)) {
        errors.push(`entry[${idx}] (DetectedIssue) invalid optional field: patient.reference`);
      }
      return;
    }

    if (rt === 'Patient') {
      if (r.active !== undefined && typeof r.active !== 'boolean') {
        errors.push(`entry[${idx}] (Patient) active must be a boolean when provided`);
      }
    }
  });

  return { valid: errors.length === 0, errors };
}
