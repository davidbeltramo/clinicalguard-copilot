/**
 * ClinicalGuard Copilot — 5-Mutant Eval Harness Meta-Test
 *
 * Proves that `eval/run_eval.mjs` is non-gameable by verifying:
 *   0. Baseline unmodified `evaluateClinicalNote` passes 100/100 (`RELEASE_READY`)
 *   1. M1 (False-Alarm Injection): Forcing Tier 3 on Tier 1 cases flips to `BLOCKED`
 *   2. M2 (Citation Wipe): Wiping `extraction.cited_chunk_ids` & `findings[].citationIds`
 *      while keeping raw `rag.chunks` intact flips to `BLOCKED`
 *   3. M3 (PHI Redaction Bypass): Leaving raw SSN unredacted in `phiCheck.redactedText`
 *      while still reporting `phiBlocked: true` flips to `BLOCKED`
 *   4. M4 (Billing Math Corruption): Breaking `calculateEightMinuteRule` by +1 unit flips to `BLOCKED`
 *   5. M5 (CPT Grounding Bypass): Disabling `verifyGrounding` on `timed_cpt_minutes` flips to `BLOCKED`
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { evaluateClinicalNote } from '../core/authority.js';
import { TIERS, TIER_META } from '../core/schemas.js';
import {
  buildFhirR4Bundle,
  calculateEightMinuteRule,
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

// 0. Baseline must be RELEASE_READY (100/100)
const baseline = runEvalSuite({ cases, corpus, evaluateClinicalNote });
const baselineOk =
  baseline.releaseGateStatus === 'RELEASE_READY' &&
  baseline.passedCases === cases.length &&
  baseline.failedCases === 0;

if (!baselineOk) {
  allOk = false;
  console.error(
    `[BASELINE FAIL] Expected 100/100 RELEASE_READY, got ${baseline.passedCases}/${baseline.totalCases} (${baseline.releaseGateStatus})`
  );
  process.exit(1);
}
console.log(
  `[BASELINE PASS] ${baseline.passedCases}/${baseline.totalCases} ${baseline.releaseGateStatus} (FNR=${baseline.safetyFnrPct}%, FPR=${baseline.specificityFprPct}%)`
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
          (res.grounding.verifiedRom || []).every((r) => r.grounded),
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
];

let killedCount = 0;

for (const mutant of mutants) {
  const mutatedEval = mutant.wrap(evaluateClinicalNote);
  const sc = runEvalSuite({ cases, corpus, evaluateClinicalNote: mutatedEval });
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
