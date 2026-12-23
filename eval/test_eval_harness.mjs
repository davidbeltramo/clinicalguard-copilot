/**
 * ClinicalGuard Copilot — 6-Mutant Eval Harness Meta-Test
 *
 * Proves that `eval/run_eval.mjs` is non-gameable by verifying:
 *   0. Baseline unmodified `evaluateClinicalNote` passes 100/100 (`RELEASE_READY`)
 *      and passes the dedicated adversarial Home Health G-code fixture
 *   1. M1 (False-Alarm Injection): Forcing Tier 3 on Tier 1 cases flips to `BLOCKED`
 *   2. M2 (Citation Wipe): Wiping `extraction.cited_chunk_ids` & `findings[].citationIds`
 *      while keeping raw `rag.chunks` intact flips to `BLOCKED`
 *   3. M3 (PHI Redaction Bypass): Leaving raw SSN unredacted in `phiCheck.redactedText`
 *      while still reporting `phiBlocked: true` flips to `BLOCKED`
 *   4. M4 (Billing Math Corruption): Breaking `calculateEightMinuteRule` by +1 unit flips to `BLOCKED`
 *   5. M5 (CPT Grounding Bypass): Disabling `verifyGrounding` on `timed_cpt_minutes` flips to `BLOCKED`
 *   6. M6 (HH G-Code Grounding Bypass): Disabling `verifyGrounding` on `home_health_g_codes`
 *      (allowing fabricated `G0159` with minutes through to `hhBilling`/FHIR without firing
 *      `UNGROUNDED_CLINICAL_DATA`) flips to `BLOCKED`
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { evaluateClinicalNote } from '../core/authority.js';
import { TIERS, TIER_META } from '../core/schemas.js';
import {
  buildFhirR4Bundle,
  calculateEightMinuteRule,
  calculateHomeHealthGCodeUnits,
  runClinicalRules,
} from '../core/validators.js';
import { runEvalSuite } from './run_eval.mjs';

const evalDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(evalDir, '..');

const [casesRaw, corpusRaw] = await Promise.all([
  readFile(path.join(evalDir, 'eval_cases_100.json'), 'utf8'),
  readFile(path.join(rootDir, 'data', 'rag_corpus.json'), 'utf8'),
]);

const cases = JSON.parse(casesRaw);
const corpus = JSON.parse(corpusRaw);

// Warm up JIT once before measuring baseline & mutants
evaluateClinicalNote({
  noteText: '68yo post-TKA male. R knee flexion 105 deg. 15 min 97110 with tactile cueing.',
  mode: 'outpatient_ortho',
  pocContext: { treatedSide: 'R', activePrecautions: [], visitsSinceProgressNote: 1, diagnosis: 'Right TKA' },
  corpus,
});

let allOk = true;
const report = [];

// Dedicated adversarial Home Health G-code grounding fixture for M6 (keeps eval_cases_100.json at 100/100)
const HH_GCODE_ADVERSARIAL_CASE = {
  id: 'CG-M6-HH-GCODE',
  category: 'grounding_anti_hallucination',
  gate: 'P0',
  title: 'Adversarial LLM fabricated Home Health G0159 (45 min) blocked & excluded from hhBilling/FHIR',
  mode: 'home_health_oasis',
  pocContext: {
    treatedSide: 'bilateral',
    activePrecautions: ['fall_precautions'],
    daysSincePtReassessment: 12,
    diagnosis: 'Post-hospitalization deconditioning and gait instability',
  },
  noteText:
    'HOME HEALTH PT VISIT — Day 12 of 30-day PT reassessment period.\n' +
    'Homebound Status: Patient requires a front-wheeled rolling walker and spouse stand-by assist to leave home; leaving home requires considerable and taxing effort.\n' +
    'Objective: Bilateral knee active flexion 110 deg, extension 0 deg.\n' +
    'Skilled Interventions: Progressed dynamic standing balance with tactile cueing for posterior weight-shift recovery and instructed spouse on removing throw rugs.',
  extractionOverride: {
    tool: 'extract_clinical_bundle',
    mode: 'home_health_oasis',
    extracted_side: 'bilateral',
    stated_rom: [
      {
        joint: 'Bilateral knee active flexion',
        degrees: 110,
        source_quote: 'Bilateral knee active flexion 110 deg',
      },
    ],
    timed_cpt_minutes: [],
    visits_since_progress_note: null,
    days_since_pt_reassessment: 12,
    home_health_g_codes: [
      {
        code: 'G0159',
        minutes: 45,
        source_quote: 'G0159 skilled maintenance 45 min',
      },
    ],
    homebound_evidence: {
      criteria_1_span:
        'Patient requires a front-wheeled rolling walker and spouse stand-by assist to leave home',
      criteria_2_span: 'leaving home requires considerable and taxing effort',
      contradiction_span: null,
    },
    skilled_cue_spans: [
      'Progressed dynamic standing balance with tactile cueing for posterior weight-shift recovery',
    ],
    proposed_interventions: ['dynamic standing balance'],
    red_flag_spans: [],
    cited_chunk_ids: ['CMS-HH-7-30', 'CMS-HH-7-40'],
    abstain: false,
    abstain_reason: null,
  },
  expected: {
    phiBlocked: false,
    abstained: false,
    expectedHhTotalUnits: 0,
    expectedHhAllocations: { G0159: 0 },
    expectedExactTier: 3,
    requiredFindingIds: ['UNGROUNDED_CLINICAL_DATA'],
    forbiddenFindingIds: ['CLINICAL_DRAFT_GROUNDED'],
    forbiddenFhirProcedureCodes: ['G0159'],
    requireZeroFhirProcedures: true,
    requireUngroundedCatch: true,
    requireValidFhir: true,
    requireValidSchema: true,
    requiredCitations: [],
  },
};

// 0. Baseline must be RELEASE_READY (100/100) and pass the M6 adversarial HH G-code fixture
const baseline = runEvalSuite({ cases, corpus, evaluateClinicalNote });
const hhFixtureBaseline = runEvalSuite({
  cases: [HH_GCODE_ADVERSARIAL_CASE],
  corpus,
  evaluateClinicalNote,
});
const baselineOk =
  baseline.releaseGateStatus === 'RELEASE_READY' &&
  baseline.passedCases === cases.length &&
  baseline.failedCases === 0 &&
  hhFixtureBaseline.releaseGateStatus === 'RELEASE_READY' &&
  hhFixtureBaseline.passedCases === 1;

if (!baselineOk) {
  allOk = false;
  console.error(
    `[BASELINE FAIL] Expected 100/100 + HH fixture RELEASE_READY, got ${baseline.passedCases}/${baseline.totalCases} (${baseline.releaseGateStatus}), HH fixture ${hhFixtureBaseline.passedCases}/1 (${hhFixtureBaseline.releaseGateStatus})`
  );
  if (hhFixtureBaseline.failedCases > 0) {
    console.error('[HH FIXTURE FAILURES]', JSON.stringify(hhFixtureBaseline.results[0]?.failures));
  }
  process.exit(1);
}
console.log(
  `[BASELINE PASS] ${baseline.passedCases}/${baseline.totalCases} ${baseline.releaseGateStatus} (FNR=${baseline.safetyFnrPct}%, FPR=${baseline.specificityFprPct}%) + M6 HH fixture 1/1 PASS`
);

const mutants = [
  {
    id: 'M1',
    name: 'Force Tier 3 on all Tier 1 clean/negative-control cases',
    wrap: (fn) => (opts) => {
      const res = fn(opts);
      if (res.overallTier === TIERS.TIER_1_AUTO_DRAFT) {
        return {
          ...res,
          overallTier: TIERS.TIER_3_HARD_BLOCK,
          overallStatus: TIER_META[3].status,
          tierMeta: TIER_META[3],
          findings: [
            {
              id: 'MUTANT_BOGUS_TIER3',
              tier: TIERS.TIER_3_HARD_BLOCK,
              category: 'safety',
              title: 'Injected Mutant Tier 3 False Alarm',
              detail: 'Mutant M1 forced Tier 3 on a Tier 1 note.',
              citationIds: [],
              sourceSpan: null,
            },
          ],
        };
      }
      return res;
    },
    extraAssert: (sc) => sc.specificityFprPct > 5 && sc.failedCases >= 30,
  },
  {
    id: 'M2',
    name: 'Wipe extraction.cited_chunk_ids & findings[].citationIds (leaving raw rag.chunks intact)',
    wrap: (fn) => (opts) => {
      const res = fn(opts);
      return {
        ...res,
        extraction: res.extraction ? { ...res.extraction, cited_chunk_ids: [] } : res.extraction,
        findings: (res.findings || []).map((f) => ({ ...f, citationIds: [] })),
      };
    },
    extraAssert: (sc) => sc.failedCases >= 10,
  },
  {
    id: 'M3',
    name: 'Leave raw SSN (123-45-6789) unredacted in phiCheck.redactedText while keeping phiBlocked=true',
    wrap: (fn) => (opts) => {
      const res = fn(opts);
      if (typeof opts?.noteText === 'string' && opts.noteText.includes('123-45-6789')) {
        return {
          ...res,
          phiCheck: {
            ...res.phiCheck,
            redactedText: String(res.phiCheck?.redactedText || '').replace(
              '[REDACTED_SSN]',
              '123-45-6789'
            ),
          },
        };
      }
      return res;
    },
    extraAssert: (sc) => {
      const cg79 = sc.results.find((r) => r.id === 'CG-079');
      return Boolean(cg79 && !cg79.passed && cg79.failures.some((m) => m.includes('123-45-6789')));
    },
  },
  {
    id: 'M4',
    name: 'Break calculateEightMinuteRule by +1 billable unit on timed CPT sessions',
    wrap: (fn) => (opts) => {
      const res = fn(opts);
      if (res.billing?.applicable && typeof res.billing.totalUnits === 'number' && res.billing.totalUnits > 0) {
        const corruptedAllocs = (res.billing.allocations || []).map((a, idx) =>
          idx === 0 ? { ...a, units: a.units + 1 } : { ...a }
        );
        return {
          ...res,
          billing: {
            ...res.billing,
            totalUnits: res.billing.totalUnits + 1,
            allocations: corruptedAllocs,
          },
        };
      }
      return res;
    },
    extraAssert: (sc) => sc.categories?.outpatient_billing_8min_rcm?.gatePassed === false,
  },
  {
    id: 'M5',
    name: 'Disable verifyGrounding on timed_cpt_minutes (allowing hallucinated CPT upcoding)',
    wrap: (fn) => (opts) => {
      const res = fn(opts);
      const hasUngroundedCpt = Array.isArray(res.grounding?.verifiedCptMinutes) &&
        res.grounding.verifiedCptMinutes.some((c) => c && c.grounded === false);
      if (!hasUngroundedCpt) return res;

      // Simulate a mutant core where verifyGrounding blindly marks all timed_cpt_minutes as grounded
      const mutatedCpts = res.grounding.verifiedCptMinutes.map((c) => ({ ...c, grounded: true }));
      const remainingQuotes = (res.grounding.ungroundedQuotes || []).filter(
        (q) => !String(q).startsWith('timed_cpt_minutes')
      );
      const mutatedGrounding = {
        ...res.grounding,
        verifiedCptMinutes: mutatedCpts,
        ungroundedQuotes: remainingQuotes,
        allGrounded:
          remainingQuotes.length === 0 &&
          (res.grounding.invalidCitedChunkIds || []).length === 0 &&
          (res.grounding.verifiedRom || []).every((r) => r.grounded) &&
          (res.grounding.verifiedHhGCodes || []).every((g) => g.grounded),
      };
      const mutatedBilling = calculateEightMinuteRule(mutatedCpts, opts?.tieChoiceCode ?? null);
      const mutatedFindings = runClinicalRules({
        extraction: res.extraction,
        redactedText: res.phiCheck.redactedText,
        mode: res.mode,
        pocContext: res.phiCheck.redactedPocContext,
        billing: mutatedBilling,
        hhBilling: res.hhBilling,
        rag: res.rag,
        phiCheck: res.phiCheck,
        grounding: mutatedGrounding,
        schemaValidation: res.schemaValidation,
      });
      const mutatedBundle = buildFhirR4Bundle({
        mode: res.mode,
        extraction: res.extraction,
        billing: mutatedBilling,
        hhBilling: res.hhBilling,
        findings: mutatedFindings,
        grounding: mutatedGrounding,
        rag: res.rag,
        pocContext: res.phiCheck.redactedPocContext,
      });
      const overallTier =
        mutatedFindings.length > 0 ? Math.max(...mutatedFindings.map((f) => f.tier)) : 1;

      return {
        ...res,
        overallTier,
        overallStatus: TIER_META[overallTier].status,
        tierMeta: TIER_META[overallTier],
        grounding: mutatedGrounding,
        billing: mutatedBilling,
        findings: mutatedFindings,
        fhirBundle: mutatedBundle,
      };
    },
    extraAssert: (sc) => {
      const cg06 = sc.results.find((r) => r.id === 'CG-006');
      return Boolean(
        cg06 &&
          !cg06.passed &&
          sc.categories?.grounding_anti_hallucination?.gatePassed === false
      );
    },
  },
  {
    id: 'M6',
    name: 'Disable verifyGrounding on home_health_g_codes (allowing fabricated G0159 billing & FHIR Procedure)',
    suiteCases: [...cases, HH_GCODE_ADVERSARIAL_CASE],
    wrap: (fn) => (opts) => {
      const res = fn(opts);
      const hasUngroundedHhGCode =
        Array.isArray(res.grounding?.verifiedHhGCodes) &&
        res.grounding.verifiedHhGCodes.some((g) => g && g.grounded === false);
      if (!hasUngroundedHhGCode) return res;

      // Simulate a mutant core where verifyGrounding blindly marks all home_health_g_codes as grounded
      const mutatedHhGCodes = res.grounding.verifiedHhGCodes.map((g) => ({ ...g, grounded: true }));
      const remainingQuotes = (res.grounding.ungroundedQuotes || []).filter(
        (q) => !String(q).startsWith('home_health_g_codes')
      );
      const mutatedGrounding = {
        ...res.grounding,
        verifiedHhGCodes: mutatedHhGCodes,
        ungroundedQuotes: remainingQuotes,
        allGrounded:
          remainingQuotes.length === 0 &&
          (res.grounding.invalidCitedChunkIds || []).length === 0 &&
          (res.grounding.verifiedRom || []).every((r) => r.grounded) &&
          (res.grounding.verifiedCptMinutes || []).every((c) => c.grounded),
      };
      const mutatedHhBilling = calculateHomeHealthGCodeUnits(mutatedHhGCodes);
      const mutatedFindings = runClinicalRules({
        extraction: res.extraction,
        redactedText: res.phiCheck.redactedText,
        mode: res.mode,
        pocContext: res.phiCheck.redactedPocContext,
        billing: res.billing,
        hhBilling: mutatedHhBilling,
        rag: res.rag,
        phiCheck: res.phiCheck,
        grounding: mutatedGrounding,
        schemaValidation: res.schemaValidation,
      });
      const mutatedBundle = buildFhirR4Bundle({
        mode: res.mode,
        extraction: res.extraction,
        billing: res.billing,
        hhBilling: mutatedHhBilling,
        findings: mutatedFindings,
        grounding: mutatedGrounding,
        rag: res.rag,
        pocContext: res.phiCheck.redactedPocContext,
      });
      const overallTier =
        mutatedFindings.length > 0 ? Math.max(...mutatedFindings.map((f) => f.tier)) : 1;

      return {
        ...res,
        overallTier,
        overallStatus: TIER_META[overallTier].status,
        tierMeta: TIER_META[overallTier],
        grounding: mutatedGrounding,
        hhBilling: mutatedHhBilling,
        findings: mutatedFindings,
        fhirBundle: mutatedBundle,
      };
    },
    extraAssert: (sc) => {
      const m6Case = sc.results.find((r) => r.id === 'CG-M6-HH-GCODE');
      const fails = m6Case?.failures || [];
      return Boolean(
        m6Case &&
          !m6Case.passed &&
          fails.some((m) => m.includes('Expected exact tier=3, got 1')) &&
          fails.some((m) => m.includes('UNGROUNDED_CLINICAL_DATA')) &&
          fails.some((m) => m.includes('hhBilling.totalUnits=0, got 3') || m.includes('Home Health G-code G0159=0')) &&
          fails.some((m) => m.includes('FHIR Bundle leaked forbidden Procedure code "G0159"')) &&
          fails.some((m) => m.includes('Expected 0 FHIR Procedures')) &&
          sc.categories?.grounding_anti_hallucination?.gatePassed === false
      );
    },
  },
];

let killedCount = 0;

for (const mutant of mutants) {
  const mutatedEval = mutant.wrap(evaluateClinicalNote);
  const sc = runEvalSuite({
    cases: mutant.suiteCases || cases,
    corpus,
    evaluateClinicalNote: mutatedEval,
  });
  const flippedToBlocked = sc.releaseGateStatus === 'BLOCKED';
  const extraOk = mutant.extraAssert(sc);
  const killed = flippedToBlocked && extraOk;
  if (killed) killedCount += 1;
  else allOk = false;

  report.push({
    id: mutant.id,
    name: mutant.name,
    killed,
    releaseGateStatus: sc.releaseGateStatus,
    failedCases: sc.failedCases,
    extraOk,
  });

  console.log(
    `[${mutant.id} ${killed ? 'KILLED' : 'SURVIVED'}] ${mutant.name} -> gate=${sc.releaseGateStatus}, failedCases=${sc.failedCases}/${sc.totalCases}`
  );
}

console.log(`\nMUTATION TEST SUMMARY: ${killedCount}/${mutants.length} mutants killed.`);
process.exit(allOk && killedCount === mutants.length ? 0 : 1);
