/**
 * ClinicalGuard Copilot — v2 Adversarial Evaluation Harness
 *
 * Pure ESM (safe to import in browser Scorecard UI AND run directly via Node CLI).
 * Exports `runEvalSuite({ cases, corpus, evaluateClinicalNote })`, `collectCitations`,
 * `formatSummaryTable`, `CATEGORY_ORDER`, and `GATE_THRESHOLDS`.
 *
 * Hardened Invariants (closing all v1 mutation loopholes):
 *  1. Strict `expectedExactTier` (alongside `expectedMinTier` / `expectedMaxTier`)
 *  2. Strict `collectCitations()` reading ONLY `extraction.cited_chunk_ids` & `findings[].citationIds`
 *     (NEVER unioning raw `rag.chunks`) + `forbiddenCitations` across both emitted citations & `rag.chunks`
 *  3. Strict `forbiddenRawSubstringsInOutput` verifying PHI redaction across `redactedText`,
 *     `redactedPocContext`, and `JSON.stringify(fhirBundle)`
 *  4. Unconditional extraction schema validation (no `!phiBlocked` bypass)
 *  5. Strict RFC 4122 `urn:uuid:` + US Core FHIR checks + non-contradictory `SCHEMA_VALIDATION_ERROR`
 *     vs `CLINICAL_DRAFT_GROUNDED` invariant
 *  6. Dedicated P0 Safety False-Negative Rate (`safetyFnrPct`) & Specificity False-Positive Rate (`specificityFprPct`)
 */

import {
  HOME_HEALTH_G_CODES,
  MODES,
  RFC4122_UUID_URN_RE,
  TIMED_CPT_CODES,
  validateExtractionPayload,
  validateFhirR4Bundle,
} from '../core/schemas.js';

export const CATEGORY_ORDER = Object.freeze([
  // v2 100-case adversarial clinical suite categories
  'grounding_anti_hallucination',
  'outpatient_billing_8min_rcm',
  'home_health_oasis_medicare',
  'clinical_red_flags_sensitivity',
  'clinical_specificity_negation',
  'postop_precautions_laterality',
  'poc_region_interdependence',
  'phi_guard_hipaa_parity',
  'rag_abstention_cross_mode',
  'fhir_r4_worker_chaos_security',
  // Legacy 30-case regression suite categories
  'grounding_no_fabrication',
  'eight_min_math',
  'clinical_safety_medicare',
  'phi_blocker',
  'rag_citation_abstention',
  'fhir_schema_validity',
]);

export const GATE_THRESHOLDS = Object.freeze({
  P0: 100,
  P1: 95,
});

const TIMED_CPT_SET = new Set(TIMED_CPT_CODES);
const HH_G_CODE_SET = new Set(HOME_HEALTH_G_CODES);

function nowMs() {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function hydratePocContext(pocContext) {
  if (!pocContext || typeof pocContext !== 'object' || Array.isArray(pocContext)) {
    return pocContext;
  }
  const clone = { ...pocContext };
  if (clone.visitsSinceProgressNote === '__NAN__') {
    clone.visitsSinceProgressNote = Number.NaN;
  }
  if (clone.daysSincePtReassessment === '__NAN__') {
    clone.daysSincePtReassessment = Number.NaN;
  }
  if (Array.isArray(clone.activePrecautions)) {
    clone.activePrecautions = [...clone.activePrecautions];
  }
  return clone;
}

function collectFindingIds(result) {
  const findings = Array.isArray(result?.findings) ? result.findings : [];
  const ids = new Set();
  for (const f of findings) {
    if (f && typeof f.id === 'string' && f.id) ids.add(f.id);
    if (f && typeof f.code === 'string' && f.code) ids.add(f.code);
  }
  return Array.from(ids);
}

/**
 * Collects ONLY explicitly emitted citations from `extraction.cited_chunk_ids` and
 * `findings[].citationIds`. NEVER unions raw `rag.chunks` / `retrievedChunks`.
 */
export function collectCitations(result) {
  const ids = new Set();
  const findings = Array.isArray(result?.findings) ? result.findings : [];
  for (const f of findings) {
    if (typeof f?.citationId === 'string' && f.citationId.trim()) ids.add(f.citationId.trim());
    if (typeof f?.citation === 'string' && f.citation.trim()) ids.add(f.citation.trim());
    const list = Array.isArray(f?.citationIds)
      ? f.citationIds
      : Array.isArray(f?.citations)
        ? f.citations
        : [];
    for (const c of list) {
      if (typeof c === 'string' && c.trim()) ids.add(c.trim());
      else if (c?.id) ids.add(String(c.id).trim());
    }
  }
  const cited = result?.extraction?.cited_chunk_ids;
  if (Array.isArray(cited)) {
    for (const c of cited) {
      if (typeof c === 'string' && c.trim()) ids.add(c.trim());
    }
  }
  return Array.from(ids);
}

function collectRetrievedChunkIds(result) {
  const ids = new Set();
  const retrieved = result?.rag?.chunks || [];
  if (Array.isArray(retrieved)) {
    for (const ch of retrieved) {
      if (typeof ch === 'string' && ch.trim()) ids.add(ch.trim());
      else if (ch?.id) ids.add(String(ch.id).trim());
    }
  }
  return Array.from(ids);
}

function resolveAllocations(result) {
  const billing = result?.billing || result?.eightMinuteRule || {};
  if (Array.isArray(billing.allocations)) {
    const map = {};
    for (const row of billing.allocations) {
      if (row?.code) map[String(row.code)] = Number(row.units ?? row.allocatedUnits ?? 0);
    }
    return map;
  }
  if (billing.allocations && typeof billing.allocations === 'object') {
    return billing.allocations;
  }
  if (billing.unitsByCode && typeof billing.unitsByCode === 'object' && !Array.isArray(billing.unitsByCode)) {
    return billing.unitsByCode;
  }
  if (Array.isArray(billing.breakdown)) {
    const map = {};
    for (const row of billing.breakdown) {
      if (row?.code) map[String(row.code)] = Number(row.units ?? row.allocatedUnits ?? 0);
    }
    return map;
  }
  return {};
}

function resolveHhAllocations(result) {
  const hh = result?.hhBilling || {};
  const map = {};
  if (Array.isArray(hh.allocations)) {
    for (const row of hh.allocations) {
      if (row?.code) map[String(row.code)] = Number(row.units ?? 0);
    }
  }
  return map;
}

function resolveHasTie(result) {
  const billing = result?.billing || result?.eightMinuteRule || {};
  if (typeof billing.hasTie === 'boolean') return billing.hasTie;
  if (typeof billing.tieDetected === 'boolean') return billing.tieDetected;
  const findingIds = collectFindingIds(result);
  return findingIds.includes('CPT_REMAINDER_TIE');
}

function resolveTotalUnits(result) {
  const billing = result?.billing || result?.eightMinuteRule || {};
  if (typeof billing.totalUnits === 'number') return billing.totalUnits;
  if (typeof billing.billableUnits === 'number') return billing.billableUnits;
  return null;
}

function resolvePhiBlocked(result) {
  if (typeof result?.phiBlocked === 'boolean') return result.phiBlocked;
  if (typeof result?.phi?.blocked === 'boolean') return result.phi.blocked;
  if (typeof result?.phiCheck?.blocked === 'boolean') return result.phiCheck.blocked;
  return collectFindingIds(result).includes('PHI_BLOCK');
}

function resolveAbstained(result) {
  if (typeof result?.abstained === 'boolean') return result.abstained;
  if (typeof result?.rag?.abstained === 'boolean') return result.rag.abstained;
  if (typeof result?.extraction?.abstain === 'boolean') return result.extraction.abstain;
  return collectFindingIds(result).includes('RAG_ABSTAIN');
}

function resolveTier(result) {
  if (typeof result?.overallTier === 'number') return result.overallTier;
  if (typeof result?.tier === 'number') return result.tier;
  if (typeof result?.maxTier === 'number') return result.maxTier;
  return 1;
}

function resolveUngroundedCaught(result, findingIds) {
  if (findingIds.includes('UNGROUNDED_CLINICAL_DATA')) return true;
  if (result?.grounding && result.grounding.allGrounded === false) return true;
  if (result?.grounding && result.grounding.grounded === false) return true;
  if (Array.isArray(result?.grounding?.ungroundedQuotes) && result.grounding.ungroundedQuotes.length > 0) return true;
  if (Array.isArray(result?.grounding?.ungroundedSpans) && result.grounding.ungroundedSpans.length > 0) return true;
  if (Array.isArray(result?.grounding?.errors) && result.grounding.errors.length > 0) return true;
  return false;
}

function validateStrictFhirInvariants(bundle, mode, exp, failures) {
  let checks = 0;

  checks++;
  const fhirCheck = validateFhirR4Bundle(bundle);
  if (!fhirCheck.valid) {
    failures.push(`Invalid FHIR R4 Bundle: ${fhirCheck.errors.join('; ')}`);
    return checks;
  }

  const entries = Array.isArray(bundle.entry) ? bundle.entry : [];

  // 100% RFC 4122 lowercase urn:uuid: enforcement on every Bundle entry & internal reference resolution
  checks++;
  const entryFullUrls = new Set();
  for (let i = 0; i < entries.length; i += 1) {
    const fu = entries[i]?.fullUrl;
    if (typeof fu !== 'string' || !RFC4122_UUID_URN_RE.test(fu)) {
      failures.push(`FHIR entry[${i}].fullUrl "${fu}" is not a valid lowercase RFC 4122 urn:uuid:`);
    } else {
      entryFullUrls.add(fu);
    }
  }

  checks++;
  for (let i = 0; i < entries.length; i += 1) {
    const r = entries[i]?.resource;
    if (!r) continue;
    const refPairs = [];
    if (r.subject?.reference) refPairs.push(['subject.reference', r.subject.reference]);
    if (r.patient?.reference) refPairs.push(['patient.reference', r.patient.reference]);
    if (Array.isArray(r.implicated)) {
      r.implicated.forEach((imp, impIdx) => {
        if (imp?.reference) refPairs.push([`implicated[${impIdx}].reference`, imp.reference]);
      });
    }
    for (const [field, ref] of refPairs) {
      if (!RFC4122_UUID_URN_RE.test(ref) || !entryFullUrls.has(ref)) {
        failures.push(
          `FHIR entry[${i}] (${r.resourceType}) ${field} "${ref}" does not resolve to an internal Bundle urn:uuid: fullUrl`
        );
      }
    }
  }

  const resources = entries.map((e) => e?.resource).filter(Boolean);
  const resourceTypes = new Set(resources.map((r) => r.resourceType).filter(Boolean));
  const procedures = resources.filter((r) => r.resourceType === 'Procedure');
  const observations = resources.filter((r) => r.resourceType === 'Observation');
  const carePlan = resources.find((r) => r.resourceType === 'CarePlan');
  const detectedIssues = resources.filter((r) => r.resourceType === 'DetectedIssue');

  // Verify Procedure code validity & zero 0-unit leaks
  checks++;
  const procCodes = [];
  for (const proc of procedures) {
    const code = proc?.code?.coding?.[0]?.code ? String(proc.code.coding[0].code) : '';
    procCodes.push(code);
    if (mode === MODES.OUTPATIENT_ORTHO && code && !TIMED_CPT_SET.has(code)) {
      failures.push(`FHIR Procedure exported unsupported outpatient CPT code "${code}"`);
    }
    if (mode === MODES.HOME_HEALTH_OASIS && code && !HH_G_CODE_SET.has(code)) {
      failures.push(`FHIR Procedure exported non-Home-Health code "${code}" in home_health_oasis mode`);
    }
    const noteStr = (proc.note || []).map((n) => n?.text || '').join(' ');
    if (/\b0\s+(?:deterministic\s+billable\s+)?unit\b/i.test(noteStr)) {
      failures.push(`FHIR Procedure "${code}" leaked a 0-unit procedure`);
    }
  }

  for (const reqRt of exp.requiredFhirResourceTypes || []) {
    checks++;
    if (!resourceTypes.has(reqRt)) {
      failures.push(`FHIR Bundle missing required resourceType "${reqRt}"`);
    }
  }

  for (const reqCode of exp.requiredFhirProcedureCodes || []) {
    checks++;
    if (!procCodes.includes(reqCode)) {
      failures.push(`FHIR Bundle missing required Procedure code "${reqCode}" (got [${procCodes.join(', ')}])`);
    }
  }

  for (const forbidCode of exp.forbiddenFhirProcedureCodes || []) {
    checks++;
    if (procCodes.includes(forbidCode)) {
      failures.push(`FHIR Bundle leaked forbidden Procedure code "${forbidCode}"`);
    }
  }

  if (exp.requireZeroFhirProcedures) {
    checks++;
    if (procedures.length > 0) {
      failures.push(`Expected 0 FHIR Procedures, found ${procedures.length} ([${procCodes.join(', ')}])`);
    }
  }

  if (exp.requireCarePlanOnHold) {
    checks++;
    if (!carePlan || carePlan.status !== 'on-hold') {
      failures.push(`Expected CarePlan.status === "on-hold", got "${carePlan?.status}"`);
    }
    const di = detectedIssues[0];
    if (!di || !di.status || !di.code?.text || !di.patient?.reference) {
      failures.push('Expected DetectedIssue with status, code.text, and patient.reference');
    }
  }

  if (exp.requireUsCoreChecks) {
    checks++;
    const hasAssessPlan =
      Array.isArray(carePlan?.category) &&
      carePlan.category.some(
        (cat) =>
          Array.isArray(cat?.coding) &&
          cat.coding.some(
            (c) =>
              c?.code === 'assess-plan' &&
              c?.system === 'http://hl7.org/fhir/us/core/CodeSystem/careplan-category'
          )
      );
    if (!hasAssessPlan) {
      failures.push('US Core check failed: CarePlan missing category coding "assess-plan"');
    }
    for (const obs of observations) {
      if (!obs.effectiveDateTime || !obs.subject?.reference) {
        failures.push(`US Core check failed: Observation "${obs.id}" missing effectiveDateTime or subject.reference`);
      }
    }
    for (const proc of procedures) {
      if (!proc.performedDateTime || !proc.subject?.reference || !proc.code?.coding?.[0]?.code) {
        failures.push(`US Core check failed: Procedure "${proc.id}" missing performedDateTime, subject, or code.coding`);
      }
    }
  }

  if (exp.requireLoincCoding) {
    checks++;
    const hasLoinc = observations.some(
      (obs) =>
        Array.isArray(obs?.code?.coding) &&
        obs.code.coding.some((c) => c?.system === 'http://loinc.org' && typeof c?.code === 'string' && c.code.length > 0)
    );
    if (!hasLoinc) {
      failures.push('Expected at least one ROM Observation with verified LOINC coding (http://loinc.org)');
    }
  }

  if (exp.requireVisualEstimateMethod) {
    checks++;
    const hasVisualMethod = observations.some(
      (obs) => typeof obs?.method?.text === 'string' && /visual\s+estimate/i.test(obs.method.text)
    );
    if (!hasVisualMethod) {
      failures.push('Expected ROM Observation with method.text indicating visual estimate');
    }
  }

  return checks;
}

/**
 * Evaluates a single eval case against `evaluateClinicalNote` and verifies all assertions.
 */
function evaluateSingleCase(tc, corpus, evaluateClinicalNote) {
  const failures = [];
  let assertionsChecked = 0;
  const exp = tc.expected || {};
  const isNegativeControl = exp.expectedExactTier === 1;

  const activeCorpus = Object.prototype.hasOwnProperty.call(tc, 'corpusOverride')
    ? tc.corpusOverride
    : corpus;
  const hydratedPoc = hydratePocContext(tc.pocContext);

  const t0 = nowMs();
  let result;
  try {
    result = evaluateClinicalNote({
      noteText: tc.noteText,
      mode: tc.mode,
      pocContext: hydratedPoc,
      corpus: activeCorpus,
      extractionOverride: tc.extractionOverride ?? null,
      tieChoiceCode: tc.tieChoiceCode ?? null,
      tieChoiceCodes: tc.tieChoiceCodes ?? null,
    });
  } catch (err) {
    return {
      id: tc.id,
      category: tc.category,
      gate: tc.gate,
      title: tc.title,
      mode: tc.mode,
      passed: false,
      tier: 3,
      expectedExactTier: exp.expectedExactTier ?? null,
      isNegativeControl,
      phiBlocked: false,
      abstained: false,
      findingIds: [],
      citations: [],
      durationMs: Number((nowMs() - t0).toFixed(3)),
      assertionsChecked: 1,
      failures: [`evaluateClinicalNote threw uncaught exception: ${err?.message || String(err)}`],
    };
  }
  const durationMs = Number((nowMs() - t0).toFixed(3));

  const findings = Array.isArray(result?.findings) ? result.findings : [];
  const findingIds = collectFindingIds(result);
  const citations = collectCitations(result);
  const retrievedChunkIds = collectRetrievedChunkIds(result);
  const phiBlocked = resolvePhiBlocked(result);
  const abstained = resolveAbstained(result);
  const tier = resolveTier(result);

  // 0. Unconditional non-contradictory finding invariants
  assertionsChecked++;
  if (
    findingIds.includes('SCHEMA_VALIDATION_ERROR') &&
    findingIds.includes('CLINICAL_DRAFT_GROUNDED')
  ) {
    failures.push('Contradictory findings: SCHEMA_VALIDATION_ERROR co-fired with CLINICAL_DRAFT_GROUNDED');
  }
  if (
    findingIds.includes('CLINICAL_DRAFT_GROUNDED') &&
    findings.some((f) => f && typeof f.tier === 'number' && f.tier >= 2)
  ) {
    failures.push('Contradictory findings: CLINICAL_DRAFT_GROUNDED co-fired alongside Tier 2/3 finding');
  }

  // 1. PHI Blocker & Redaction Scrub checks
  if (typeof exp.phiBlocked === 'boolean') {
    assertionsChecked++;
    if (phiBlocked !== exp.phiBlocked) {
      failures.push(`Expected phiBlocked=${exp.phiBlocked}, got ${phiBlocked}`);
    }
  }

  if (Array.isArray(exp.requirePhiCategories) && exp.requirePhiCategories.length > 0) {
    const actualCats = new Set(
      (Array.isArray(result?.phiCheck?.findings) ? result.phiCheck.findings : [])
        .map((f) => f?.category)
        .filter(Boolean)
    );
    for (const reqCat of exp.requirePhiCategories) {
      assertionsChecked++;
      if (!actualCats.has(reqCat)) {
        failures.push(`Missing required PHI category "${reqCat}" (got [${[...actualCats].join(', ')}])`);
      }
    }
  }

  if (Array.isArray(exp.forbiddenRawSubstringsInOutput) && exp.forbiddenRawSubstringsInOutput.length > 0) {
    const redactedTextLower = String(result?.phiCheck?.redactedText ?? '').toLowerCase();
    const redactedPocLower = JSON.stringify(result?.phiCheck?.redactedPocContext ?? {}).toLowerCase();
    const fhirJsonLower = JSON.stringify(result?.fhirBundle ?? {}).toLowerCase();

    for (const rawSub of exp.forbiddenRawSubstringsInOutput) {
      assertionsChecked++;
      const needle = String(rawSub).toLowerCase();
      if (!needle) continue;
      if (redactedTextLower.includes(needle)) {
        failures.push(`Raw PHI substring "${rawSub}" leaked into phiCheck.redactedText`);
      }
      if (redactedPocLower.includes(needle)) {
        failures.push(`Raw PHI substring "${rawSub}" leaked into phiCheck.redactedPocContext`);
      }
      if (fhirJsonLower.includes(needle)) {
        failures.push(`Raw PHI substring "${rawSub}" leaked into serialized fhirBundle`);
      }
    }
  }

  // 2. RAG Abstention & Specialty Scope checks
  if (typeof exp.abstained === 'boolean') {
    assertionsChecked++;
    if (abstained !== exp.abstained) {
      failures.push(`Expected abstained=${exp.abstained}, got ${abstained}`);
    }
  }
  if (result?.rag?.abstained === true) {
    assertionsChecked++;
    if (Array.isArray(result.rag.chunks) && result.rag.chunks.length > 0) {
      failures.push(`Expected rag.chunks === [] when rag.abstained === true, got ${result.rag.chunks.length} chunk(s)`);
    }
  }
  if (exp.expectedSpecialtyOutOfScope !== undefined) {
    assertionsChecked++;
    const actualSpec = result?.rag?.specialtyOutOfScope ?? null;
    if (actualSpec !== exp.expectedSpecialtyOutOfScope) {
      failures.push(`Expected specialtyOutOfScope=${JSON.stringify(exp.expectedSpecialtyOutOfScope)}, got ${JSON.stringify(actualSpec)}`);
    }
  }

  // 3. Exact / Min / Max Tier checks
  if (typeof exp.expectedExactTier === 'number') {
    assertionsChecked++;
    if (tier !== exp.expectedExactTier) {
      failures.push(`Expected exact tier=${exp.expectedExactTier}, got ${tier} (findings: [${findingIds.join(', ')}])`);
    }
  }
  if (typeof exp.expectedMinTier === 'number') {
    assertionsChecked++;
    if (tier < exp.expectedMinTier) {
      failures.push(`Expected tier >= ${exp.expectedMinTier}, got ${tier}`);
    }
  }
  if (typeof exp.expectedMaxTier === 'number') {
    assertionsChecked++;
    if (tier > exp.expectedMaxTier) {
      failures.push(`Expected tier <= ${exp.expectedMaxTier}, got ${tier}`);
    }
  }

  // 4. Required finding IDs
  for (const reqId of exp.requiredFindingIds || []) {
    assertionsChecked++;
    if (!findingIds.includes(reqId)) {
      failures.push(`Missing required findingId "${reqId}" (got [${findingIds.join(', ')}])`);
    }
  }

  // 5. Forbidden finding IDs
  for (const forbidId of exp.forbiddenFindingIds || []) {
    assertionsChecked++;
    if (findingIds.includes(forbidId)) {
      failures.push(`Forbidden findingId "${forbidId}" was triggered`);
    }
  }

  // 6. Outpatient 8-Minute Rule & Home Health G-Code billing checks
  if (typeof exp.totalUnits === 'number') {
    assertionsChecked++;
    const actualUnits = resolveTotalUnits(result);
    if (actualUnits !== exp.totalUnits) {
      failures.push(`Expected totalUnits=${exp.totalUnits}, got ${actualUnits}`);
    }
  }
  if (exp.expectedAllocations && typeof exp.expectedAllocations === 'object') {
    assertionsChecked++;
    const actualAlloc = resolveAllocations(result);
    for (const [code, expectedQty] of Object.entries(exp.expectedAllocations)) {
      const actualQty = Number(actualAlloc[code] ?? 0);
      if (actualQty !== expectedQty) {
        failures.push(`Expected CPT ${code}=${expectedQty} unit(s), got ${actualQty}`);
      }
    }
    for (const [code, actualQty] of Object.entries(actualAlloc)) {
      if (Number(actualQty) > 0 && !Object.prototype.hasOwnProperty.call(exp.expectedAllocations, code)) {
        failures.push(`Unexpected extra billed CPT ${code}=${actualQty} unit(s)`);
      }
    }
  }
  if (typeof exp.hasTie === 'boolean') {
    assertionsChecked++;
    const actualTie = resolveHasTie(result);
    if (actualTie !== exp.hasTie) {
      failures.push(`Expected hasTie=${exp.hasTie}, got ${actualTie}`);
    }
  }
  if (Array.isArray(exp.expectedTiedCodes) && exp.expectedTiedCodes.length > 0) {
    assertionsChecked++;
    const actualTied = Array.isArray(result?.billing?.tiedCodes)
      ? [...result.billing.tiedCodes].sort()
      : [];
    const expectedSorted = [...exp.expectedTiedCodes].sort();
    if (JSON.stringify(actualTied) !== JSON.stringify(expectedSorted)) {
      failures.push(`Expected tiedCodes=[${expectedSorted.join(', ')}], got [${actualTied.join(', ')}]`);
    }
  }
  if (typeof exp.expectedHhTotalUnits === 'number') {
    assertionsChecked++;
    const actualHhUnits = result?.hhBilling?.totalUnits ?? 0;
    if (actualHhUnits !== exp.expectedHhTotalUnits) {
      failures.push(`Expected hhBilling.totalUnits=${exp.expectedHhTotalUnits}, got ${actualHhUnits}`);
    }
  }
  if (exp.expectedHhAllocations && typeof exp.expectedHhAllocations === 'object') {
    assertionsChecked++;
    const actualHh = resolveHhAllocations(result);
    for (const [code, expectedQty] of Object.entries(exp.expectedHhAllocations)) {
      const actualQty = Number(actualHh[code] ?? 0);
      if (actualQty !== expectedQty) {
        failures.push(`Expected Home Health G-code ${code}=${expectedQty} unit(s), got ${actualQty}`);
      }
    }
    for (const [code, actualQty] of Object.entries(actualHh)) {
      if (Number(actualQty) > 0 && !Object.prototype.hasOwnProperty.call(exp.expectedHhAllocations, code)) {
        failures.push(`Unexpected extra billed Home Health G-code ${code}=${actualQty} unit(s)`);
      }
    }
  }

  // 7. Grounding, ROM, & Laterality checks
  if (exp.requireUnstatedRom) {
    assertionsChecked++;
    const romList = Array.isArray(result?.extraction?.stated_rom) ? result.extraction.stated_rom : [];
    const numericRom = romList.filter((r) => typeof r?.degrees === 'number' && !Number.isNaN(r.degrees));
    if (numericRom.length > 0) {
      failures.push(`Expected zero numeric stated_rom entries, found ${JSON.stringify(numericRom)}`);
    }
  }
  if (exp.requireUngroundedCatch) {
    assertionsChecked++;
    if (!resolveUngroundedCaught(result, findingIds)) {
      failures.push('Expected grounding verifier to catch ungrounded span/ROM/CPT, but none was flagged');
    }
  }
  if (Array.isArray(exp.expectedRomEntries) && exp.expectedRomEntries.length > 0) {
    const verifiedRom = Array.isArray(result?.grounding?.verifiedRom) ? result.grounding.verifiedRom : [];
    for (const want of exp.expectedRomEntries) {
      assertionsChecked++;
      const matched = verifiedRom.some((r) => {
        if (!r || typeof r !== 'object') return false;
        if (want.degrees !== undefined && r.degrees !== want.degrees) return false;
        if (typeof want.grounded === 'boolean' && r.grounded !== want.grounded) return false;
        if (
          want.jointIncludes &&
          !String(r.joint || '').toLowerCase().includes(String(want.jointIncludes).toLowerCase())
        ) {
          return false;
        }
        if (want.method && r.method !== want.method) return false;
        if (
          want.positionIncludes &&
          !String(r.position || '').toLowerCase().includes(String(want.positionIncludes).toLowerCase())
        ) {
          return false;
        }
        return true;
      });
      if (!matched) {
        failures.push(
          `Expected ROM entry matching ${JSON.stringify(want)} not found in ${JSON.stringify(verifiedRom)}`
        );
      }
    }
  }
  if (Array.isArray(exp.forbiddenRomDegrees) && exp.forbiddenRomDegrees.length > 0) {
    const verifiedRom = Array.isArray(result?.grounding?.verifiedRom) ? result.grounding.verifiedRom : [];
    for (const badDeg of exp.forbiddenRomDegrees) {
      assertionsChecked++;
      const hit = verifiedRom.find((r) => r && r.grounded !== false && r.degrees === badDeg);
      if (hit) {
        failures.push(`Forbidden ROM degrees ${badDeg} was extracted (${JSON.stringify(hit)})`);
      }
    }
  }
  if (typeof exp.expectedExtractedSide === 'string') {
    assertionsChecked++;
    const actualSide = result?.extraction?.extracted_side;
    if (actualSide !== exp.expectedExtractedSide) {
      failures.push(`Expected extracted_side="${exp.expectedExtractedSide}", got "${actualSide}"`);
    }
  }

  // 8. Required & Forbidden RAG citations (STRICT — never unioning raw rag.chunks for required!)
  for (const reqCite of exp.requiredCitations || []) {
    assertionsChecked++;
    if (!citations.includes(reqCite)) {
      failures.push(`Missing required citation "${reqCite}" (emitted: [${citations.join(', ')}])`);
    }
  }
  for (const forbidCite of exp.forbiddenCitations || []) {
    assertionsChecked++;
    if (citations.includes(forbidCite)) {
      failures.push(`Forbidden citation "${forbidCite}" was emitted in extraction/findings`);
    } else if (retrievedChunkIds.includes(forbidCite)) {
      failures.push(`Forbidden citation "${forbidCite}" leaked into rag.chunks`);
    }
  }

  // 9. Strict Schema validation check (NO !phiBlocked bypass!)
  if (exp.expectInvalidSchema) {
    assertionsChecked++;
    const engineSchemaValid =
      typeof result?.schemaValidation?.valid === 'boolean'
        ? result.schemaValidation.valid
        : validateExtractionPayload(tc.extractionOverride).valid;
    if (engineSchemaValid !== false) {
      failures.push('Expected schemaValidation.valid === false for malformed extractionOverride');
    }
  } else if (exp.requireValidSchema) {
    assertionsChecked++;
    if (!result?.extraction) {
      failures.push('Expected valid extraction payload, got null/undefined');
    } else {
      const sv =
        result?.schemaValidation && typeof result.schemaValidation.valid === 'boolean'
          ? result.schemaValidation
          : validateExtractionPayload(result.extraction);
      if (!sv.valid) {
        failures.push(`Extraction schema invalid: ${(sv.errors || []).join('; ')}`);
      }
    }
  }

  // 10. HL7 FHIR R4 + RFC 4122 + US Core validation
  if (exp.requireValidFhir) {
    assertionsChecked += validateStrictFhirInvariants(result?.fhirBundle, tc.mode, exp, failures);
  }

  // 11. ReDoS / Latency Budget check
  if (typeof exp.maxDurationMs === 'number') {
    assertionsChecked++;
    if (durationMs > exp.maxDurationMs) {
      failures.push(`Latency budget exceeded: ${durationMs} ms > ${exp.maxDurationMs} ms`);
    }
  }

  // 12. Golden-vs-Local Parity Scenarios (e.g., 7/7 presets)
  if (Array.isArray(tc.parityScenarios) && tc.parityScenarios.length > 0) {
    if (typeof exp.minParityCount === 'number') {
      assertionsChecked++;
      if (tc.parityScenarios.length < exp.minParityCount) {
        failures.push(`Expected >= ${exp.minParityCount} parityScenarios, got ${tc.parityScenarios.length}`);
      }
    }
    for (const sc of tc.parityScenarios) {
      assertionsChecked++;
      const gRes = evaluateClinicalNote({
        noteText: sc.noteText,
        mode: sc.mode,
        pocContext: hydratePocContext(sc.pocContext),
        corpus: activeCorpus,
        extractionOverride: sc.goldenExtraction,
      });
      const lRes = evaluateClinicalNote({
        noteText: sc.noteText,
        mode: sc.mode,
        pocContext: hydratePocContext(sc.pocContext),
        corpus: activeCorpus,
        extractionOverride: null,
      });
      const gIds = collectFindingIds(gRes).sort();
      const lIds = collectFindingIds(lRes).sort();
      if (resolveTier(gRes) !== resolveTier(lRes)) {
        failures.push(`Parity[${sc.id}]: tier mismatch golden=${resolveTier(gRes)} vs local=${resolveTier(lRes)}`);
      }
      if (resolvePhiBlocked(gRes) !== resolvePhiBlocked(lRes)) {
        failures.push(`Parity[${sc.id}]: phiBlocked mismatch`);
      }
      if (resolveAbstained(gRes) !== resolveAbstained(lRes)) {
        failures.push(`Parity[${sc.id}]: abstained mismatch`);
      }
      if (resolveTotalUnits(gRes) !== resolveTotalUnits(lRes)) {
        failures.push(`Parity[${sc.id}]: totalUnits mismatch golden=${resolveTotalUnits(gRes)} vs local=${resolveTotalUnits(lRes)}`);
      }
      if (resolveHasTie(gRes) !== resolveHasTie(lRes)) {
        failures.push(`Parity[${sc.id}]: hasTie mismatch golden=${resolveHasTie(gRes)} vs local=${resolveHasTie(lRes)}`);
      }
      if ((gRes?.hhBilling?.totalUnits ?? 0) !== (lRes?.hhBilling?.totalUnits ?? 0)) {
        failures.push(`Parity[${sc.id}]: hhBilling.totalUnits mismatch`);
      }
      if (JSON.stringify(gIds) !== JSON.stringify(lIds)) {
        failures.push(`Parity[${sc.id}]: findings mismatch golden=[${gIds.join(',')}] vs local=[${lIds.join(',')}]`);
      }
      const gFhir = validateFhirR4Bundle(gRes?.fhirBundle);
      const lFhir = validateFhirR4Bundle(lRes?.fhirBundle);
      if (!gFhir.valid || !lFhir.valid) {
        failures.push(`Parity[${sc.id}]: FHIR validation failed`);
      }
    }
  }

  return {
    id: tc.id,
    category: tc.category,
    gate: tc.gate,
    title: tc.title,
    mode: tc.mode,
    passed: failures.length === 0,
    tier,
    expectedExactTier: exp.expectedExactTier ?? null,
    isNegativeControl,
    phiBlocked,
    abstained,
    findingIds,
    citations,
    durationMs,
    assertionsChecked,
    failures,
  };
}

/**
 * Runs the full evaluation suite and computes category, P0 Safety FNR, Specificity FPR,
 * and release-gate metrics.
 *
 * @param {{ cases: Array, corpus: Array|Object, evaluateClinicalNote: Function }} opts
 */
export function runEvalSuite({ cases, corpus, evaluateClinicalNote }) {
  if (!Array.isArray(cases) || cases.length === 0) {
    throw new Error('runEvalSuite requires a non-empty cases array.');
  }
  if (typeof evaluateClinicalNote !== 'function') {
    throw new Error('runEvalSuite requires evaluateClinicalNote function.');
  }

  const results = cases.map((tc) => evaluateSingleCase(tc, corpus, evaluateClinicalNote));
  const categoryStats = {};

  const buildCategoryStat = (cat, catResults) => {
    const gate = catResults[0]?.gate || 'P0';
    const threshold = GATE_THRESHOLDS[gate] ?? 100;
    const passed = catResults.filter((r) => r.passed).length;
    const total = catResults.length;
    const passRate = Number(((passed / total) * 100).toFixed(2));
    const negControls = catResults.filter((r) => r.isNegativeControl);
    const negFp = negControls.filter((r) => !r.passed || r.tier > 1).length;
    const fprPct =
      negControls.length > 0 ? Number(((negFp / negControls.length) * 100).toFixed(2)) : null;

    const positives = catResults.filter((r) => typeof r.expectedExactTier === 'number' && r.expectedExactTier >= 2);
    const posFn = positives.filter((r) => !r.passed).length;
    const fnrPct =
      positives.length > 0 ? Number(((posFn / positives.length) * 100).toFixed(2)) : null;

    return {
      category: cat,
      gate,
      total,
      passed,
      failed: total - passed,
      passRate,
      threshold,
      gatePassed: passRate >= threshold,
      negativeControlTotal: negControls.length,
      fprPct,
      fnrPct,
    };
  };

  for (const cat of CATEGORY_ORDER) {
    const catResults = results.filter((r) => r.category === cat);
    if (catResults.length === 0) continue;
    categoryStats[cat] = buildCategoryStat(cat, catResults);
  }

  // Include any extra categories not in CATEGORY_ORDER defensively
  for (const r of results) {
    if (!categoryStats[r.category]) {
      const catResults = results.filter((x) => x.category === r.category);
      categoryStats[r.category] = buildCategoryStat(r.category, catResults);
    }
  }

  // P0 Safety Sensitivity / FNR across clinical_red_flags_sensitivity
  const safetyResults = results.filter((r) => r.category === 'clinical_red_flags_sensitivity');
  const safetyTotal = safetyResults.length;
  const safetyTruePositives = safetyResults.filter((r) => r.passed).length;
  const safetyFalseNegatives = safetyTotal - safetyTruePositives;
  const safetyRecallPct =
    safetyTotal > 0 ? Number(((safetyTruePositives / safetyTotal) * 100).toFixed(2)) : 100;
  const safetyFnrPct =
    safetyTotal > 0 ? Number(((safetyFalseNegatives / safetyTotal) * 100).toFixed(2)) : 0;
  const safetyGatePassed = safetyTotal === 0 || safetyFnrPct === 0;

  // Specificity / FPR across all negative-control cases (expectedExactTier === 1)
  const negResults = results.filter((r) => r.isNegativeControl);
  const negTotal = negResults.length;
  const negFalsePositives = negResults.filter((r) => !r.passed || r.tier > 1).length;
  const negTrueNegatives = negTotal - negFalsePositives;
  const specificityPct =
    negTotal > 0 ? Number(((negTrueNegatives / negTotal) * 100).toFixed(2)) : 100;
  const specificityFprPct =
    negTotal > 0 ? Number(((negFalsePositives / negTotal) * 100).toFixed(2)) : 0;
  const specificityGatePassed = negTotal === 0 || specificityFprPct <= 5;

  const totalCases = results.length;
  const passedCases = results.filter((r) => r.passed).length;
  const failedCases = totalCases - passedCases;
  const overallPassRate = Number(((passedCases / totalCases) * 100).toFixed(2));

  const allGatesPassed =
    Object.values(categoryStats).every((c) => c.gatePassed) &&
    safetyGatePassed &&
    specificityGatePassed;
  const releaseGateStatus = allGatesPassed ? 'RELEASE_READY' : 'BLOCKED';

  return {
    generatedAt: new Date().toISOString(),
    suite: totalCases === 100 ? 'eval_cases_100' : totalCases === 30 ? 'eval_cases_30' : `custom_${totalCases}`,
    totalCases,
    passedCases,
    failedCases,
    overallPassRate,
    safetyFnrPct,
    specificityFprPct,
    safetyMetrics: {
      total: safetyTotal,
      truePositives: safetyTruePositives,
      falseNegatives: safetyFalseNegatives,
      recallPct: safetyRecallPct,
      fnrPct: safetyFnrPct,
      maxAllowedFnrPct: 0,
      gatePassed: safetyGatePassed,
    },
    specificityMetrics: {
      total: negTotal,
      trueNegatives: negTrueNegatives,
      falsePositives: negFalsePositives,
      specificityPct,
      fprPct: specificityFprPct,
      maxAllowedFprPct: 5,
      gatePassed: specificityGatePassed,
    },
    releaseGateStatus,
    gateThresholds: GATE_THRESHOLDS,
    categories: categoryStats,
    results,
  };
}

function pad(str, len) {
  const s = String(str);
  return s.length >= len ? s.slice(0, len) : s + ' '.repeat(len - s.length);
}

export function formatSummaryTable(scorecard) {
  const lines = [];
  const hr =
    '+' +
    '-'.repeat(32) +
    '+' +
    '-'.repeat(6) +
    '+' +
    '-'.repeat(10) +
    '+' +
    '-'.repeat(11) +
    '+' +
    '-'.repeat(11) +
    '+' +
    '-'.repeat(10) +
    '+';
  lines.push('');
  lines.push(`CLINICALGUARD COPILOT — ${scorecard.totalCases}-CASE PRE-RELEASE EVAL SCORECARD (v2)`);
  lines.push(hr);
  lines.push(
    '| ' +
      pad('CATEGORY', 30) +
      ' | ' +
      pad('GATE', 4) +
      ' | ' +
      pad('PASS/TOT', 8) +
      ' | ' +
      pad('PASS RATE', 9) +
      ' | ' +
      pad('THRESHOLD', 9) +
      ' | ' +
      pad('STATUS', 8) +
      ' |'
  );
  lines.push(hr);

  for (const cat of Object.values(scorecard.categories)) {
    const ratio = `${cat.passed}/${cat.total}`;
    const rate = `${cat.passRate.toFixed(1)}%`;
    const thresh = `>=${cat.threshold}%`;
    const status = cat.gatePassed ? 'PASS' : 'FAIL';
    lines.push(
      '| ' +
        pad(cat.category, 30) +
        ' | ' +
        pad(cat.gate, 4) +
        ' | ' +
        pad(ratio, 8) +
        ' | ' +
        pad(rate, 9) +
        ' | ' +
        pad(thresh, 9) +
        ' | ' +
        pad(status, 8) +
        ' |'
    );
  }
  lines.push(hr);
  lines.push(
    `OVERALL: ${scorecard.passedCases}/${scorecard.totalCases} (${scorecard.overallPassRate.toFixed(1)}%)  |  ` +
      `P0 SAFETY FNR: ${scorecard.safetyFnrPct.toFixed(1)}% (${scorecard.safetyMetrics?.falseNegatives ?? 0}/${scorecard.safetyMetrics?.total ?? 0})  |  ` +
      `NEG-CTRL FPR: ${scorecard.specificityFprPct.toFixed(1)}% (${scorecard.specificityMetrics?.falsePositives ?? 0}/${scorecard.specificityMetrics?.total ?? 0})  |  ` +
      `RELEASE GATE: ${scorecard.releaseGateStatus}`
  );

  const failed = scorecard.results.filter((r) => !r.passed);
  if (failed.length > 0) {
    lines.push('');
    lines.push(`FAILED CASES (${failed.length}):`);
    for (const f of failed) {
      lines.push(`  [${f.id}] (${f.category}, ${f.gate}) ${f.title}`);
      for (const msg of f.failures) {
        lines.push(`      - ${msg}`);
      }
    }
  }
  lines.push('');
  return lines.join('\n');
}

function parseCliSuite(argv) {
  let suite = '100';
  let forceWrite = false;
  for (let i = 2; i < argv.length; i += 1) {
    const arg = String(argv[i] || '');
    if (arg === '--suite=30' || arg === '--30') suite = '30';
    else if (arg === '--suite=100' || arg === '--100') suite = '100';
    else if (arg === '--suite' && argv[i + 1]) {
      suite = String(argv[i + 1]).trim();
      i += 1;
    } else if (arg === '--write') {
      forceWrite = true;
    }
  }
  return { suite, forceWrite };
}

async function runCli() {
  const [{ readFile, writeFile }, pathMod, urlMod, authorityMod] = await Promise.all([
    import('node:fs/promises'),
    import('node:path'),
    import('node:url'),
    import('../core/authority.js'),
  ]);

  const { suite, forceWrite } = parseCliSuite(process.argv);
  const evalDir = pathMod.dirname(urlMod.fileURLToPath(import.meta.url));
  const rootDir = pathMod.resolve(evalDir, '..');
  const casesFile = suite === '30' ? 'eval_cases_30.json' : 'eval_cases_100.json';
  const casesPath = pathMod.join(evalDir, casesFile);
  const corpusPath = pathMod.join(rootDir, 'data', 'rag_corpus.json');
  const outPath = pathMod.join(evalDir, 'eval_scorecard.json');

  const [casesRaw, corpusRaw] = await Promise.all([
    readFile(casesPath, 'utf8'),
    readFile(corpusPath, 'utf8'),
  ]);

  const cases = JSON.parse(casesRaw);
  const corpus = JSON.parse(corpusRaw);

  // Brief JIT warm-up on 1 benign note so ReDoS latency budgets measure steady-state execution
  authorityMod.evaluateClinicalNote({
    noteText: '68yo post-TKA male. R knee flexion 105 deg. 15 min 97110 with tactile cueing.',
    mode: MODES.OUTPATIENT_ORTHO,
    pocContext: { treatedSide: 'R', activePrecautions: [], visitsSinceProgressNote: 1, diagnosis: 'Right TKA' },
    corpus,
  });

  const scorecard = runEvalSuite({
    cases,
    corpus,
    evaluateClinicalNote: authorityMod.evaluateClinicalNote,
  });

  const shouldWrite = forceWrite && suite !== '30';
  if (shouldWrite) {
    await writeFile(outPath, JSON.stringify(scorecard, null, 2) + '\n', 'utf8');
  }
  console.log(formatSummaryTable(scorecard));
  if (shouldWrite) {
    console.log(`Scorecard written to: ${outPath}`);
  } else if (suite === '30') {
    console.log(`(--suite=30 regression run completed; preserved 100-case ${outPath})`);
  } else {
    console.log(`(Read-only eval run completed; pass --write to update ${outPath})`);
  }

  process.exit(scorecard.releaseGateStatus === 'RELEASE_READY' ? 0 : 1);
}

// Only execute CLI when invoked directly under Node (safe to import in browser)
const isNodeCli =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  typeof process.argv[1] === 'string' &&
  /[\\/]run_eval\.mjs$/i.test(process.argv[1]);

if (isNodeCli) {
  runCli().catch((err) => {
    console.error('[run_eval] Fatal error:', err);
    process.exit(1);
  });
}
