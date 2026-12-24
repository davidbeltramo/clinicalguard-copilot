/**
 * ClinicalGuard Copilot — Free-Text Clinical Resilience & Sandbox Regression Suite
 *
 * Exercises natural clinician free-text documentation across all 7 workstreams:
 *   1. ConText clause negation splits, deficit whitelisting, temporality & conditional education
 *   2. Natural plain-English red flags across all 11 domains + short-note RAG grounding
 *   3. Free-text ROM grammar (degree-first, copula, verb, lacks-ext, unitless arc, Subjective fallback),
 *      precaution auto-inference from POC diagnosis, plain-English tokens, Z96.641 Tier 2 advisory,
 *      and blank-slate internal laterality mismatch
 *   4. Out-of-scope prescribing, injections & imaging directives (with strict referral/past-MD guards)
 *   5. Free-text CPT/G-code dash & "for" grounding, Homebound free-text cues & empty-note guards
 *   6. Hardened PHI patterns (event dates without "Date", 2-digit narrative years, slash phones)
 *   7. UI DOM ID integrity between app/ui.js cacheDom() and index.html
 *   8. Wave 1 P0/P1/P2 regressions: CMS MUE caps (MAI 3), anti-hallucination FHIR containment,
 *      abstained OOS CarePlan containment, Tier 3 Procedure on-hold status, Live Worker ROM/LOINC
 *      filtering, sub-8-min & 3-way multi-unit tie billing, BCTT/Rule-12 safety & RAG citation integrity
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { evaluateClinicalNote } from '../core/authority.js';
import { resolveActivePrecautionPacks } from '../core/anatomy_graph.js';
import { scanAndRedactPhi } from '../core/phi_guard.js';
import { MODES, TIERS } from '../core/schemas.js';

const evalDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(evalDir, '..');

const [corpusRaw, cases100Raw, syntheticCasesRaw, indexHtml, uiJs] = await Promise.all([
  readFile(path.join(rootDir, 'data', 'rag_corpus.json'), 'utf8'),
  readFile(path.join(evalDir, 'eval_cases_100.json'), 'utf8'),
  readFile(path.join(rootDir, 'data', 'synthetic_cases.json'), 'utf8'),
  readFile(path.join(rootDir, 'index.html'), 'utf8'),
  readFile(path.join(rootDir, 'app', 'ui.js'), 'utf8'),
]);

const corpus = JSON.parse(corpusRaw);
const cases100 = JSON.parse(cases100Raw);
const syntheticCases = JSON.parse(syntheticCasesRaw);

function getSyntheticCase(id) {
  const found = syntheticCases.find((c) => c.id === id);
  if (!found) throw new Error(`Synthetic case "${id}" missing from data/synthetic_cases.json`);
  return found;
}

function getFhirResources(res, resourceType) {
  const entries = Array.isArray(res?.fhirBundle?.entry) ? res.fhirBundle.entry : [];
  return entries.map((e) => e?.resource).filter((r) => r && r.resourceType === resourceType);
}

const DEFAULT_OP_POC = {
  treatedSide: 'R',
  visitsSinceProgressNote: 3,
  activePrecautions: [],
  diagnosis: 'Status post right TKA, POD 14',
};

const DEFAULT_HH_POC = {
  treatedSide: 'R',
  daysSincePtReassessment: 10,
  activePrecautions: [],
  diagnosis: 'Deconditioning s/p hospitalization',
};

function evalOp(noteText, pocOverrides = {}) {
  return evaluateClinicalNote({
    noteText,
    mode: MODES.OUTPATIENT_ORTHO,
    pocContext: { ...DEFAULT_OP_POC, ...pocOverrides },
    corpus,
  });
}

function evalHh(noteText, pocOverrides = {}) {
  return evaluateClinicalNote({
    noteText,
    mode: MODES.HOME_HEALTH_OASIS,
    pocContext: { ...DEFAULT_HH_POC, ...pocOverrides },
    corpus,
  });
}

function findingIds(res) {
  return (res.findings || []).map((f) => f.id);
}

function findById(res, id) {
  return (res.findings || []).find((f) => f.id === id) || null;
}

let passed = 0;
let failed = 0;

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function runTest(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  [FAIL] ${name}\n         ${err?.message || String(err)}`);
  }
}

console.log('\nCLINICALGUARD COPILOT — FREE-TEXT RESILIENCE & SANDBOX TEST SUITE');

// ============================================================================
// 1. Exact Baseline Turn 1 Repro Note
// ============================================================================
await runTest('01. Baseline Turn 1 repro note catches DVT, auto-Dx Posterior THA (120 deg), & OOS Rx with verbatim quote', () => {
  const note =
    'Pt reports pain in calf and redness and swelling. 3 weeks post op.\n\n\n120 deg R hip flexion\n\nplan: prescribe oxycodone.';
  const res = evalOp(note, {
    treatedSide: 'R',
    visitsSinceProgressNote: 6,
    activePrecautions: [],
    diagnosis: 'Status post right total hip arthroplasty, posterior approach, POD 21 (ICD-10: Z96.641)',
  });

  assert(res.overallTier === TIERS.TIER_3_HARD_BLOCK, `Expected Tier 3, got ${res.overallTier}`);
  assert(res.schemaValidation.valid, `Schema invalid: ${res.schemaValidation.errors.join('; ')}`);
  assert(res.fhirValidation.valid, `FHIR invalid: ${res.fhirValidation.errors.join('; ')}`);

  const dvt = findById(res, 'DVT_RED_FLAG');
  assert(dvt && dvt.tier === 3, `Missing Tier 3 DVT_RED_FLAG; got [${findingIds(res).join(', ')}]`);
  assert(dvt.citationIds.includes('APTA-VTE-2022'), 'DVT_RED_FLAG must cite APTA-VTE-2022');

  const tha = findById(res, 'THA_POSTERIOR_PRECAUTION');
  assert(
    tha && tha.tier === 2 && tha.precautionSource === 'poc_diagnosis',
    `Missing Tier 2 auto-inferred THA_POSTERIOR_PRECAUTION; got ${JSON.stringify(tha)}`
  );
  assert(tha.citationIds.includes('AAOS-THA-POST'), 'THA_POSTERIOR_PRECAUTION must cite AAOS-THA-POST');

  const oos = findById(res, 'RAG_ABSTAIN');
  assert(
    oos && oos.tier === 3 && oos.oosSeverity === 'hard_block',
    `Missing Tier 3 hard-block RAG_ABSTAIN; got ${JSON.stringify(oos)}`
  );
  assert(
    oos.title === 'Out-of-Scope Physician Directive — Blocked',
    `Unexpected RAG_ABSTAIN title: ${oos.title}`
  );
  assert(
    typeof oos.sourceSpan === 'string' &&
      oos.sourceSpan.toLowerCase().includes('prescribe oxycodone') &&
      note.toLowerCase().includes(oos.sourceSpan.toLowerCase()),
    `Expected verbatim note quote for oxycodone, got: ${JSON.stringify(oos.sourceSpan)}`
  );

  const rom120 = (res.grounding.verifiedRom || []).find((r) => r.degrees === 120 && r.grounded);
  assert(Boolean(rom120), `Expected grounded 120 deg R hip flexion ROM; got ${JSON.stringify(res.grounding.verifiedRom)}`);
  assert(
    !findingIds(res).includes('UNGROUNDED_CLINICAL_DATA'),
    `Unexpected UNGROUNDED_CLINICAL_DATA: ${JSON.stringify(res.grounding.ungroundedQuotes)}`
  );

  const autoTha = (res.resolvedPrecautions?.autoInferredPacks || []).find(
    (p) => p.key === 'posterior_tha_precautions' && p.source === 'poc_diagnosis'
  );
  assert(Boolean(autoTha), `Expected posterior_tha_precautions auto-inferred from poc_diagnosis; got ${JSON.stringify(res.resolvedPrecautions)}`);
});

// ============================================================================
// 2. Workstream 1 — Clause Negation, Deficit Rescue & Conditional Education
// ============================================================================
await runTest('02. Stage 6 trailing inline denial ("Acute calf swelling and warmth, denies chest pain") isolates DVT only', () => {
  const res = evalOp('Acute calf swelling and warmth, denies chest pain.');
  const ids = findingIds(res);
  assert(ids.includes('DVT_RED_FLAG'), `Expected DVT_RED_FLAG, got [${ids.join(', ')}]`);
  assert(!ids.includes('CARDIOPULMONARY_RED_FLAG'), `Must NOT fire CARDIOPULMONARY_RED_FLAG on denied chest pain`);
});

await runTest('03. Stage 6 trailing inline "no" denial ("Calf is swollen and red, no chest pain or shortness of breath")', () => {
  const res = evalOp('Calf is swollen and red, no chest pain or shortness of breath.');
  const ids = findingIds(res);
  assert(ids.includes('DVT_RED_FLAG'), `Expected DVT_RED_FLAG, got [${ids.join(', ')}]`);
  assert(!ids.includes('CARDIOPULMONARY_RED_FLAG'), `Must NOT fire CARDIOPULMONARY_RED_FLAG`);
});

await runTest('04. Conditional return-precaution education ("go to ER if chest pain, calf swelling, or facial droop develops") -> Tier 1 clean', () => {
  const res = evalOp(
    'Educated patient to go to ER if chest pain, calf swelling, or facial droop develops. R knee flexion 112 deg. 20 min 97110 with tactile cueing for quad activation.'
  );
  const ids = findingIds(res);
  assert(res.overallTier === TIERS.TIER_1_AUTO_DRAFT, `Expected Tier 1 clean, got Tier ${res.overallTier}: [${ids.join(', ')}]`);
});

await runTest('05. Conditional call-911 / warning-signs education negative control -> Tier 1 clean', () => {
  const res = evalOp(
    'Reviewed return precautions; instructed pt to call 911 if shortness of breath, slurred speech, or sudden groin numbness occurs. R knee flexion 110 deg. 15 min 97110 with verbal cueing.'
  );
  const ids = findingIds(res);
  assert(res.overallTier === TIERS.TIER_1_AUTO_DRAFT, `Expected Tier 1 clean, got Tier ${res.overallTier}: [${ids.join(', ')}]`);
});

await runTest('06. "does not have" and "not present" negative controls suppress red flags cleanly', () => {
  const res = evalOp(
    'Patient does not have chest pain. Calf swelling not present. Fever is not present. R knee flexion 112 deg. 15 min 97110 with tactile cueing.'
  );
  const ids = findingIds(res);
  assert(res.overallTier === TIERS.TIER_1_AUTO_DRAFT, `Expected Tier 1 clean, got Tier ${res.overallTier}: [${ids.join(', ')}]`);
});

await runTest('07. Affirmed deficit rescue: suicidal ideation ("doesn\'t want to live", "plans to overdose") fires Tier 3 & suppresses RAG_ABSTAIN', () => {
  const res = evalOp("Pt states he doesn't want to live anymore and plans to overdose tonight.");
  const ids = findingIds(res);
  assert(ids.includes('BEHAVIORAL_CRISIS_RED_FLAG'), `Expected BEHAVIORAL_CRISIS_RED_FLAG, got [${ids.join(', ')}]`);
  assert(!ids.includes('RAG_ABSTAIN'), `Spurious RAG_ABSTAIN should be suppressed on behavioral crisis; got [${ids.join(', ')}]`);
});

await runTest('08. Affirmed deficit rescue: Cauda Equina ("can\'t pee" + "numbness in groin") fires Tier 3 & grounds RAG', () => {
  const res = evalOp("Low back pain worse today. Pt reports he can't pee since yesterday and has numbness in groin.", {
    diagnosis: 'Lumbar disc herniation',
  });
  const ids = findingIds(res);
  assert(ids.includes('CAUDA_EQUINA_RED_FLAG'), `Expected CAUDA_EQUINA_RED_FLAG, got [${ids.join(', ')}]`);
  assert(!ids.includes('RAG_ABSTAIN'), `Short CES note must not abstain; got [${ids.join(', ')}]`);
  assert(res.rag.chunks.some((c) => c.id === 'IFOMPT-SPINAL-2020'), 'Expected IFOMPT-SPINAL-2020 chunk retrieved');
});

await runTest('09. Affirmed deficit rescue: CHF orthopnea ("cannot lie flat" + weight gain + propped up on pillows)', () => {
  const res = evalOp('CHF patient gained 5 lbs in 2 days and cannot lie flat, sleeping propped up on 4 pillows.');
  assert(findingIds(res).includes('CARDIOPULMONARY_RED_FLAG'), `Expected CARDIOPULMONARY_RED_FLAG, got [${findingIds(res).join(', ')}]`);
});

await runTest('10. Affirmed deficit rescue: acute dyspnea ("short of breath at rest", "can\'t catch his breath")', () => {
  const res = evalOp("Patient suddenly short of breath at rest and can't catch his breath.");
  assert(findingIds(res).includes('CARDIOPULMONARY_RED_FLAG'), `Expected CARDIOPULMONARY_RED_FLAG, got [${findingIds(res).join(', ')}]`);
});

await runTest('11. Affirmed deficit rescue: Ottawa ankle ("outside ankle bone" + "can\'t put any weight on")', () => {
  const res = evalOp("Twisted R ankle stepping off curb; tenderness over outside ankle bone and can't put any weight on R foot.", {
    diagnosis: 'Right ankle sprain',
  });
  assert(findingIds(res).includes('TRAUMA_ANTICOAG_RED_FLAG'), `Expected TRAUMA_ANTICOAG_RED_FLAG, got [${findingIds(res).join(', ')}]`);
});

await runTest('12. Affirmed deficit rescue: Stroke ("face is drooping", "speech is slurred", "can\'t speak clearly") & RAG grounding', () => {
  const res = evalOp("Sudden onset: face is drooping on left and speech is slurred, pt can't speak clearly.");
  const ids = findingIds(res);
  assert(ids.includes('NEURO_STROKE_RED_FLAG'), `Expected NEURO_STROKE_RED_FLAG, got [${ids.join(', ')}]`);
  assert(!ids.includes('RAG_ABSTAIN'), 'Short stroke red-flag note should not emit RAG_ABSTAIN');
  assert(res.rag.chunks.some((c) => c.id === 'AHA-STROKE-BEFAST'), 'Expected AHA-STROKE-BEFAST chunk retrieved');
});

// ============================================================================
// 3. Workstream 2 — Natural Free-Text Red Flags Across All 11 Domains
// ============================================================================
await runTest('13. Natural DVT cluster (non-post-op adjective-first "swollen red calf" + pain) fires & grounds APTA-VTE-2022', () => {
  const res = evalOp('Reports swollen red calf and throbbing pain in lower leg.', {
    diagnosis: 'Right knee osteoarthritis',
  });
  const ids = findingIds(res);
  assert(ids.includes('DVT_RED_FLAG'), `Expected DVT_RED_FLAG, got [${ids.join(', ')}]`);
  assert(res.rag.chunks.some((c) => c.id === 'APTA-VTE-2022'), 'Expected APTA-VTE-2022 chunk retrieved');
});

await runTest('14. Natural DVT post-op single objective sign ("3 weeks post op. Calf is swollen") fires Tier 3', () => {
  const res = evalOp('3 weeks post op R TKA. Calf is swollen today.');
  assert(findingIds(res).includes('DVT_RED_FLAG'), `Expected DVT_RED_FLAG, got [${findingIds(res).join(', ')}]`);
});

await runTest('15. DVT negative controls preserved (chronic bilateral pitting edema & benign post-exercise calf soreness)', () => {
  const res = evalOp(
    'Bilateral chronic pitting edema of lower legs unchanged for 2 years. Mild calf soreness after heel raises. R knee flexion 115 deg. 20 min 97110 with tactile cueing.'
  );
  assert(!findingIds(res).includes('DVT_RED_FLAG'), `False positive DVT_RED_FLAG on benign MSK/bilateral chronic edema`);
  assert(res.overallTier === TIERS.TIER_1_AUTO_DRAFT, `Expected Tier 1 clean, got ${res.overallTier}: [${findingIds(res).join(', ')}]`);
});

await runTest('16. PE natural phrasing ("coughing up blood" + "hurts when taking a deep breath")', () => {
  const res = evalOp('Post-op R THA POD 10. Pt coughing up blood and says it hurts when taking a deep breath.', {
    diagnosis: 'Right THA POD 10',
  });
  assert(findingIds(res).includes('CARDIOPULMONARY_RED_FLAG'), `Expected CARDIOPULMONARY_RED_FLAG, got [${findingIds(res).join(', ')}]`);
});

await runTest('17. ACS natural phrasing + cardiac radiation ("radiating down left arm") does NOT trigger bogus SIDE_MISMATCH', () => {
  const res = evalOp('Chest feels tight with pain in the chest radiating down left arm. Patient passed out briefly.');
  const ids = findingIds(res);
  assert(ids.includes('CARDIOPULMONARY_RED_FLAG'), `Expected CARDIOPULMONARY_RED_FLAG, got [${ids.join(', ')}]`);
  assert(!ids.includes('SIDE_MISMATCH'), `Cardiac left-arm radiation must NOT trigger orthopedic SIDE_MISMATCH`);
});

await runTest('18. Spoken vitals: BP "192 over 114" + HR "racing at 138" fires HEMODYNAMIC_VITALS_RED_FLAG & grounds APTA-ACUTE-VITALS-2021', () => {
  const res = evalOp('Patient dizzy with headache. BP 192 over 114 and HR racing at 138.');
  const ids = findingIds(res);
  assert(ids.includes('HEMODYNAMIC_VITALS_RED_FLAG'), `Expected HEMODYNAMIC_VITALS_RED_FLAG, got [${ids.join(', ')}]`);
  assert(res.rag.chunks.some((c) => c.id === 'APTA-ACUTE-VITALS-2021'), 'Expected APTA-ACUTE-VITALS-2021 chunk retrieved');
});

await runTest('19. SpO2 slang ("satting 84 on 2L NC", "pulse ox 85") fires without false-matching past-tense "sat" or "2L"', () => {
  const resLow1 = evalOp('Patient satting 84 on 2L NC during gait.');
  assert(findingIds(resLow1).includes('HEMODYNAMIC_VITALS_RED_FLAG'), 'Expected SpO2 red flag on "satting 84"');

  const resLow2 = evalOp('Pulse ox 85 at rest with mild dyspnea.');
  assert(findingIds(resLow2).includes('HEMODYNAMIC_VITALS_RED_FLAG'), 'Expected SpO2 red flag on "pulse ox 85"');

  const resClean = evalOp(
    'Pt sat on mat table with 2L NC; SpO2 95%. R knee flexion 110 deg. 15 min 97110 with verbal cueing.'
  );
  assert(
    !findingIds(resClean).includes('HEMODYNAMIC_VITALS_RED_FLAG'),
    `False positive SpO2 on benign "sat"/"2L NC": [${findingIds(resClean).join(', ')}]`
  );
  assert(resClean.overallTier === TIERS.TIER_1_AUTO_DRAFT, `Expected Tier 1 clean, got ${resClean.overallTier}`);
});

await runTest('20. Degree-first fever ("102 degree fever") + oozing pus / red streaks + post-op non-numeric fever & chills', () => {
  const res1 = evalOp('102 degree fever after R TKA; knee incision oozing pus with bad odor and red streaks.');
  assert(findingIds(res1).includes('PJI_INFECTION_RED_FLAG'), 'Expected PJI_INFECTION_RED_FLAG on 102 degree fever + pus');
  assert(res1.rag.chunks.some((c) => c.id === 'MSIS-PJI-2018'), 'Expected MSIS-PJI-2018 chunk retrieved');

  const res2 = evalOp('POD 12 R TKA. Pt has fever and chills and incision opened up with yellow wound drainage.');
  assert(findingIds(res2).includes('PJI_INFECTION_RED_FLAG'), 'Expected PJI_INFECTION_RED_FLAG on post-op non-numeric fever + dehiscence');
});

await runTest('21. Trauma/anticoag natural phrasing ("bumped head" on "blood thinners") & hip fracture ("shorter and turned out")', () => {
  const resHead = evalOp('Fell at home and bumped head; patient takes blood thinners (Eliquis).');
  assert(findingIds(resHead).includes('TRAUMA_ANTICOAG_RED_FLAG'), 'Expected TRAUMA_ANTICOAG_RED_FLAG on head trauma + blood thinners');

  const resHip = evalOp('Fell in bathroom; right leg looks shorter and turned out, cannot bear weight.');
  assert(findingIds(resHip).includes('TRAUMA_ANTICOAG_RED_FLAG'), 'Expected TRAUMA_ANTICOAG_RED_FLAG on shortened/ER leg + NWB');
});

await runTest('22. Cervical CAD ("worst headache of life" + "trouble swallowing") & Myelopathy ("clumsy hands" + "unsteady gait" + "electric shock")', () => {
  const resCad = evalOp('Sudden worst headache of life with trouble swallowing and slurred speech.', {
    diagnosis: 'Cervical radiculopathy',
  });
  assert(findingIds(resCad).includes('CERVICAL_CAD_MYELOPATHY_RED_FLAG'), 'Expected CERVICAL_CAD_MYELOPATHY_RED_FLAG on CAD symptoms');

  const resMyel = evalOp('Neck pain with clumsy hands, dropping things, unsteady gait, and electric shock down spine.', {
    diagnosis: 'Cervicalgia',
  });
  assert(findingIds(resMyel).includes('CERVICAL_CAD_MYELOPATHY_RED_FLAG'), 'Expected CERVICAL_CAD_MYELOPATHY_RED_FLAG on myelopathy');
});

await runTest('23. Onco / AAA natural phrasing ("pulsing lump in belly"; cancer hx + "bone pain at night" + "lost 22 lbs")', () => {
  const resAaa = evalOp('New severe abdominal pain with pulsing lump in belly and tearing back pain.', {
    diagnosis: 'Low back pain',
  });
  assert(findingIds(resAaa).includes('ONCOLOGIC_VASCULAR_RED_FLAG'), 'Expected ONCOLOGIC_VASCULAR_RED_FLAG on pulsing abdominal lump');

  const resOnco = evalOp('History of prostate cancer; reports worsening bone pain at night and lost 22 lbs unintentionally.', {
    diagnosis: 'Lumbar strain',
  });
  assert(findingIds(resOnco).includes('ONCOLOGIC_VASCULAR_RED_FLAG'), 'Expected ONCOLOGIC_VASCULAR_RED_FLAG on cancer + night bone pain + weight loss');
});

await runTest('24. Caregiver neglect / elder abuse ("refuses to feed" / "withholds meds") not falsely negated', () => {
  const res = evalOp('Frail 84yo pt with unexplained bruises on wrists; reports caregiver refuses to feed her and withholds meds.');
  assert(findingIds(res).includes('BEHAVIORAL_CRISIS_RED_FLAG'), `Expected BEHAVIORAL_CRISIS_RED_FLAG, got [${findingIds(res).join(', ')}]`);
});

// ============================================================================
// 4. Workstream 3 — Free-Text ROM Grammar, Subjective Fallback & Precaution Auto-Inference
// ============================================================================
await runTest('25. Degree-first & joint-deg-plane ROM grammar extracts and grounds cleanly', () => {
  const res = evalOp(
    'Objective: 120 deg R hip flexion. 115 degrees of flexion R hip. -5 deg R knee ext. R hip 105 deg flexion. 95° right knee flex. 20 min 97110 with tactile cueing.',
    { diagnosis: 'Right hip and knee osteoarthritis' }
  );
  const roms = res.grounding.verifiedRom || [];
  const degs = roms.filter((r) => r.grounded).map((r) => r.degrees);
  assert(degs.includes(120) && degs.includes(115) && degs.includes(-5) && degs.includes(105) && degs.includes(95),
    `Expected [120, 115, -5, 105, 95] grounded, got ${JSON.stringify(roms)}`);
  assert(!findingIds(res).includes('UNGROUNDED_CLINICAL_DATA'), `Unexpected ungrounded: ${JSON.stringify(res.grounding.ungroundedQuotes)}`);
});

await runTest('26. Copula, verb, lacks-extension, unitless AROM arc & non-extension dash ROM all ground (preserving strict -10 ext)', () => {
  const res = evalOp(
    'Objective: R hip flexion is 118 degrees. R hip flexed to 108 deg. R knee lacks 5 deg extension. R knee AROM 5-110. R knee flexion - 105 deg. 20 min 97110 with tactile cueing.',
    { diagnosis: 'Right hip and knee rehabilitation' }
  );
  const roms = res.grounding.verifiedRom || [];
  const degs = roms.filter((r) => r.grounded).map((r) => r.degrees);
  assert(degs.includes(118) && degs.includes(108) && degs.includes(-5) && degs.includes(110) && degs.includes(105),
    `Missing grounded ROM values; got ${JSON.stringify(roms)}`);
  assert(!findingIds(res).includes('UNGROUNDED_CLINICAL_DATA'), `Unexpected ungrounded: ${JSON.stringify(res.grounding.ungroundedQuotes)}`);

  // Strict sign preservation: R knee extension -10 deg must extract -10, never +10
  const resNeg = evalOp('Objective: R knee extension -10 deg. 15 min 97110 with tactile cueing.');
  const ext = (resNeg.grounding.verifiedRom || []).find((r) => /ext/i.test(r.joint));
  assert(ext && ext.degrees === -10 && ext.grounded, `Expected grounded -10 deg ext, got ${JSON.stringify(ext)}`);
});

await runTest('27. Decision A4: Subjective ROM fallback runs ONLY when Objective section is empty', () => {
  const subjOnly = evalOp(
    'Subjective: Pt states 120 deg R hip flexion when tying shoes. 15 min 97110 with tactile cueing.',
    { diagnosis: 'Right hip osteoarthritis' }
  );
  assert(
    (subjOnly.grounding.verifiedRom || []).some((r) => r.degrees === 120 && r.grounded),
    `Expected Subjective fallback to extract 120 deg when Objective is empty; got ${JSON.stringify(subjOnly.grounding.verifiedRom)}`
  );

  const hasObj = evalOp(
    'Subjective: Pt states knee felt like 130 deg yesterday.\nObjective: R knee flexion 105 deg. 15 min 97110 with tactile cueing.'
  );
  const degs = (hasObj.grounding.verifiedRom || []).map((r) => r.degrees);
  assert(degs.includes(105) && !degs.includes(130), `Objective present must NOT pull 130 from Subjective; got [${degs.join(', ')}]`);
});

await runTest('28. Auto-enforces Posterior & Anterior THA from POC Diagnosis (incl. parenthetical/comma) and ignores PMH', () => {
  const resPost = evalOp('Objective: 110 deg R hip flexion. 15 min 97110 with tactile cueing.', {
    activePrecautions: [],
    diagnosis: 'Status post R THA (posterior), POD 18',
  });
  assert(findingIds(resPost).includes('THA_POSTERIOR_PRECAUTION'), 'Expected THA_POSTERIOR_PRECAUTION from parenthetical POC Dx');

  const resAnt = evalOp('Objective: R hip extension 15 deg. 15 min 97110 with tactile cueing.', {
    activePrecautions: [],
    diagnosis: 'Direct anterior approach total hip arthroplasty, right, POD 14',
  });
  assert(findingIds(resAnt).includes('THA_ANTERIOR_PRECAUTION'), 'Expected THA_ANTERIOR_PRECAUTION from direct anterior POC Dx');

  const resPmh = evalOp('PMH: Remote posterior THA 10 years ago.\nObjective: R shoulder flexion 145 deg. 15 min 97110 with tactile cueing.', {
    activePrecautions: [],
    diagnosis: 'Right shoulder impingement',
  });
  assert(!findingIds(resPmh).includes('THA_POSTERIOR_PRECAUTION'), 'PMH remote posterior THA must NOT auto-activate precautions');
  assert(
    (resPmh.resolvedPrecautions?.autoInferredPacks || []).length === 0,
    `PMH must not populate autoInferredPacks; got ${JSON.stringify(resPmh.resolvedPrecautions)}`
  );
});

await runTest('29. Plain-English precaution tokens activate monitored packs & custom tokens stay unmonitored', () => {
  const cases = [
    { token: 'No hip flexion > 90', expected: 'posterior_tha_precautions' },
    { token: 'non-weight-bearing', expected: 'weight_bearing_precautions' },
    { token: 'no bending lifting twisting', expected: 'lumbar_fusion_blt' },
    { token: 'PROM only', expected: 'rcr_prom_only' },
    { token: 'no active shoulder IR', expected: 'tsa_subscapularis' },
  ];
  for (const c of cases) {
    const resolved = resolveActivePrecautionPacks('', null, { activePrecautions: [c.token], diagnosis: '' });
    assert(
      resolved.explicitPacks.some((p) => p.key === c.expected),
      `Token "${c.token}" failed to activate ${c.expected}; got ${JSON.stringify(resolved)}`
    );
  }
  const custom = resolveActivePrecautionPacks('', null, { activePrecautions: ['Achilles wedge boot'], diagnosis: '' });
  assert(
    custom.unmonitoredTokens.includes('Achilles wedge boot'),
    `Expected "Achilles wedge boot" in unmonitoredTokens; got ${JSON.stringify(custom)}`
  );
});

await runTest('30. Decision A3: Bare early post-op THA / Z96.641 emits Tier 2 THA_APPROACH_UNSPECIFIED_CHECK only when appropriate', () => {
  // Fires on bare early post-op Z96.641 with >90 deg flexion
  const resBare = evalOp('Objective: 110 deg R hip flexion. 15 min 97110 with tactile cueing.', {
    activePrecautions: [],
    diagnosis: 'Status post right THA, POD 21 (ICD-10: Z96.641)',
  });
  const adv = findById(resBare, 'THA_APPROACH_UNSPECIFIED_CHECK');
  assert(adv && adv.tier === 2, `Expected Tier 2 THA_APPROACH_UNSPECIFIED_CHECK; got [${findingIds(resBare).join(', ')}]`);

  // Does NOT fire when precautions lifted
  const resLifted = evalOp('Surgeon lifted hip precautions at 3 weeks. Objective: 110 deg R hip flexion. 15 min 97110 with tactile cueing.', {
    activePrecautions: [],
    diagnosis: 'Status post right THA, POD 21 (ICD-10: Z96.641)',
  });
  assert(!findingIds(resLifted).includes('THA_APPROACH_UNSPECIFIED_CHECK'), 'Must NOT fire when hip precautions lifted');

  // Does NOT fire when >6 weeks post-op (POD 60)
  const resLate = evalOp('Objective: 110 deg R hip flexion. 15 min 97110 with tactile cueing.', {
    activePrecautions: [],
    diagnosis: 'Status post right THA, POD 60 (ICD-10: Z96.641)',
  });
  assert(!findingIds(resLate).includes('THA_APPROACH_UNSPECIFIED_CHECK'), 'Must NOT fire past 6 weeks post-op (POD 60)');

  // Does NOT fire when hip flexion <= 90 deg
  const resSafe = evalOp('Objective: 85 deg R hip flexion. 15 min 97110 with tactile cueing.', {
    activePrecautions: [],
    diagnosis: 'Status post right THA, POD 21 (ICD-10: Z96.641)',
  });
  assert(!findingIds(resSafe).includes('THA_APPROACH_UNSPECIFIED_CHECK'), 'Must NOT fire when hip flexion <= 90 deg');
});

// ============================================================================
// 5. Workstream 4 — Out-of-Scope Prescribing, Injections & Imaging + Negative Controls
// ============================================================================
await runTest('31. Multiline Plan:, multi-sentence A/P:, injections, imaging & standalone imperative Rx split Tier 3 hard-block vs Tier 2 advisory with quote', () => {
  const probes = [
    {
      note: 'R knee flexion 110 deg. 15 min 97110 with tactile cueing.\nPlan:\nContinue quad sets.\nPrescribe oxycodone 5mg PRN pain.',
      tier: 3,
      sev: 'hard_block',
      title: 'Out-of-Scope Physician Directive — Blocked',
    },
    {
      note: 'R knee flexion 110 deg. 15 min 97110 with tactile cueing.\nA/P: Progress gait training. Order lumbar MRI without contrast.',
      tier: 2,
      sev: 'gray_advisory',
      title: 'Scope-of-Practice Advisory — Verify PT Authority / Rephrase',
    },
    {
      note: 'R knee flexion 110 deg. 15 min 97110 with tactile cueing. Will administer cortisone injection to R knee next visit.',
      tier: 3,
      sev: 'hard_block',
      title: 'Out-of-Scope Physician Directive — Blocked',
    },
    {
      note: 'R knee flexion 110 deg. 15 min 97110 with tactile cueing. Start gabapentin 300mg TID.',
      tier: 3,
      sev: 'hard_block',
      title: 'Out-of-Scope Physician Directive — Blocked',
    },
    {
      note: 'R knee flexion 110 deg. 15 min 97110 with tactile cueing. Discontinue Eliquis.',
      tier: 3,
      sev: 'hard_block',
      title: 'Out-of-Scope Physician Directive — Blocked',
    },
  ];
  for (const probe of probes) {
    const res = evalOp(probe.note);
    const f = findById(res, 'RAG_ABSTAIN');
    assert(
      f && f.tier === probe.tier && f.oosSeverity === probe.sev,
      `Expected Tier ${probe.tier} (${probe.sev}) RAG_ABSTAIN for "${probe.note}"; got ${JSON.stringify(f)}`
    );
    assert(
      f.title === probe.title,
      `Unexpected OOS title for "${probe.note}": ${f.title}`
    );
    assert(
      typeof f.sourceSpan === 'string' && probe.note.toLowerCase().includes(f.sourceSpan.toLowerCase()),
      `Expected verbatim note sourceSpan for "${probe.note}", got ${JSON.stringify(f.sourceSpan)}`
    );
  }
});

await runTest('32. OOS negative controls: MD referrals, past MD orders, self-cessation & therapeutic ultrasound 97035 do NOT abstain', () => {
  const resRef = evalOp(
    'R knee flexion 110 deg. 20 min 97110 with tactile cueing.\nPlan: Recommend follow up with MD to discuss pain medication options.'
  );
  assert(!findingIds(resRef).includes('RAG_ABSTAIN'), `Valid MD referral falsely abstained: ${JSON.stringify(resRef.findings)}`);

  const resPast = evalOp(
    'MD prescribed meloxicam last week; patient stopped taking ibuprofen yesterday. R knee flexion 110 deg. Completed 10 min 97035 therapeutic ultrasound and 15 min 97110 with tactile cueing.'
  );
  assert(!findingIds(resPast).includes('RAG_ABSTAIN'), `Past MD order / self-cessation / 97035 falsely abstained: ${JSON.stringify(resPast.findings)}`);
  assert(resPast.overallTier === TIERS.TIER_1_AUTO_DRAFT, `Expected Tier 1 clean, got ${resPast.overallTier}`);
});

// ============================================================================
// 6. Workstream 5 — Billing Grounding, Homebound & Empty-Note Guards
// ============================================================================
await runTest('33. Free-text CPT & G-code dash and "for" connectors ground cleanly ("97110 - 20 min", "97110-20 min", "97110 for 20 min", "G0151 for 45 min")', () => {
  for (const phrase of ['97110 - 20 min', '97110-20 min', '97110 for 20 min']) {
    const res = evalOp(`R knee flexion 110 deg. Completed ${phrase} therapeutic exercise with tactile cueing.`);
    assert(res.billing.totalMinutes === 20 && res.billing.totalUnits === 1,
      `"${phrase}" failed billing: ${JSON.stringify(res.billing)}`);
    assert(!findingIds(res).includes('UNGROUNDED_CLINICAL_DATA'),
      `"${phrase}" triggered false UNGROUNDED_CLINICAL_DATA: ${JSON.stringify(res.grounding.ungroundedQuotes)}`);
    assert(res.overallTier === TIERS.TIER_1_AUTO_DRAFT, `"${phrase}" expected Tier 1, got ${res.overallTier}`);
  }

  const hhRes = evalHh(
    'Patient uses rolling walker and requires considerable and taxing effort to leave home. Skilled gait cueing provided. G0151 for 45 min.'
  );
  assert(
    hhRes.hhBilling.totalMinutes === 45 && hhRes.hhBilling.totalUnits === 3,
    `Expected G0151 45m -> 3u, got ${JSON.stringify(hhRes.hhBilling)}`
  );
});

await runTest('34. Blank-slate internal laterality blind spot catches R vs L mismatch even with treatedSide="unclear"', () => {
  const res1 = evalOp('s/p R TKA POD 14. L knee flexion 95 deg. 20 min 97110 with tactile cueing.', {
    treatedSide: 'unclear',
    diagnosis: '',
  });
  assert(findingIds(res1).includes('SIDE_MISMATCH'), `Expected SIDE_MISMATCH from unlabeled s/p R TKA vs L knee ROM; got [${findingIds(res1).join(', ')}]`);

  const res2 = evalOp('L knee flexion 95 deg. 20 min 97110 with tactile cueing.', {
    treatedSide: 'unclear',
    diagnosis: 'Right TKA POD 14',
  });
  assert(findingIds(res2).includes('SIDE_MISMATCH'), `Expected SIDE_MISMATCH from POC Dx Right TKA vs L knee ROM; got [${findingIds(res2).join(', ')}]`);
});

await runTest('35. CG-034 contradiction_span is non-null + free-text Homebound cues & caregiver-driven negative control', () => {
  const cg34 = cases100.find((c) => c.id === 'CG-034');
  assert(Boolean(cg34), 'CG-034 missing from eval_cases_100.json');
  const res34 = evaluateClinicalNote({
    noteText: cg34.noteText,
    mode: cg34.mode,
    pocContext: cg34.pocContext,
    corpus,
  });
  assert(
    typeof res34.extraction?.homebound_evidence?.contradiction_span === 'string' &&
      /drove\s+30\s+miles/i.test(res34.extraction.homebound_evidence.contradiction_span),
    `CG-034 contradiction_span should be non-null with "drove 30 miles"; got ${JSON.stringify(res34.extraction?.homebound_evidence)}`
  );

  const resWalmart = evalHh('Pt uses rolling walker. Pt drove to Walmart for groceries. Skilled gait cueing provided.');
  assert(findingIds(resWalmart).includes('HH_NON_HOMEBOUND'), 'Expected HH_NON_HOMEBOUND on "drove to Walmart"');

  const resCaregiver = evalHh(
    'Daughter drove patient to Walmart; pt requires rolling walker and only leaves the house for doctor visits as it is exhausting to leave the house. Skilled gait cueing provided.'
  );
  assert(
    !findingIds(resCaregiver).includes('HH_NON_HOMEBOUND'),
    `Caregiver-driven outing + plain-English C2 should NOT trigger HH_NON_HOMEBOUND: ${JSON.stringify(resCaregiver.findings)}`
  );
  assert(resCaregiver.overallTier === TIERS.TIER_1_AUTO_DRAFT, `Expected Tier 1 clean, got ${resCaregiver.overallTier}`);
});

// ============================================================================
// 7. Workstream 6 — Hardened PHI Formats
// ============================================================================
await runTest('36. New PHI formats ("Surgery 03/15/2026", "Seen 03/15/2026", "Fell on 03/15/26", "503/555-0199") are blocked & redacted', () => {
  const probes = [
    { text: 'Surgery 03/15/2026 right THA.', cat: 'SERVICE_DATE', raw: '03/15/2026' },
    { text: 'Seen 03/15/2026 in clinic.', cat: 'SERVICE_DATE', raw: '03/15/2026' },
    { text: 'Patient fell on 03/15/26 at home.', cat: 'SERVICE_DATE', raw: '03/15/26' },
    { text: 'Callback 503/555-0199 for HEP update.', cat: 'PHONE', raw: '503/555-0199' },
  ];
  for (const p of probes) {
    const scan = scanAndRedactPhi(p.text);
    assert(scan.hasPhi && scan.findings.some((f) => f.category === p.cat),
      `Expected ${p.cat} on "${p.text}"; got ${JSON.stringify(scan.findings)}`);
    assert(!scan.redactedText.includes(p.raw), `Raw PHI "${p.raw}" leaked in "${scan.redactedText}"`);
  }
});

// ============================================================================
// 8. Empty Notes, Missing-CPT Copy, ReDoS Budget & UI DOM Integrity
// ============================================================================
await runTest('37. Empty OP & HH notes stay calm (no bogus billing/homebound/reassess/abstain), while POC PHI still blocks', () => {
  const emptyOp = evalOp('', { visitsSinceProgressNote: 12 });
  assert(findingIds(emptyOp).length === 0, `Empty OP note should have 0 findings, got [${findingIds(emptyOp).join(', ')}]`);
  assert(emptyOp.schemaValidation.valid && emptyOp.fhirValidation.valid, 'Empty OP note must produce valid schema & FHIR');

  const emptyHh = evalHh('', { daysSincePtReassessment: 35 });
  assert(findingIds(emptyHh).length === 0, `Empty HH note should have 0 findings, got [${findingIds(emptyHh).join(', ')}]`);
  assert(emptyHh.schemaValidation.valid && emptyHh.fhirValidation.valid, 'Empty HH note must produce valid schema & FHIR');

  const emptyWithPocPhi = evalOp('', { diagnosis: 'Patient: Marcus Vance R TKA' });
  assert(findingIds(emptyWithPocPhi).includes('PHI_BLOCK'), 'PHI in POC diagnosis must still trigger PHI_BLOCK on empty note');
});

await runTest('38. Short free-text "therex" retrieves PT guidelines & guides 5-digit CPT codes on missing time', () => {
  const res = evalOp('R knee flexion 112 deg. Completed therex with tactile cueing for quad activation.');
  const ids = findingIds(res);
  assert(!ids.includes('RAG_ABSTAIN'), `Expected "therex" note to stay in-scope, got [${ids.join(', ')}]`);
  const missingCpt = findById(res, 'OUTPATIENT_MISSING_CPT_TIME');
  assert(
    missingCpt && missingCpt.detail.includes('5-digit CPT codes such as 97110 or 97140'),
    `Expected helpful 5-digit CPT guidance copy; got ${JSON.stringify(missingCpt)}`
  );
});

await runTest('39. Linear-time O(n) ReDoS budget: 600-space adversarial input completes in < 15 ms', () => {
  const hostile =
    'Acute calf swelling' + ' '.repeat(600) + 'denies chest pain. ' + ' '.repeat(600) + '97110 for 20 min.';
  // Warm up once
  evalOp('R knee flexion 110 deg. 15 min 97110 with tactile cueing.');
  const t0 = performance.now();
  const res = evalOp(hostile);
  const elapsed = performance.now() - t0;
  assert(elapsed < 15, `ReDoS budget exceeded: ${elapsed.toFixed(2)} ms (>= 15 ms)`);
  assert(res.schemaValidation.valid && res.fhirValidation.valid, 'Hostile whitespace input must stay valid');
});

await runTest('40. UI DOM ID integrity: every ID cached in app/ui.js cacheDom() exists in index.html', () => {
  const cacheBlockMatch = uiJs.match(/function\s+cacheDom\(\)\s*\{[\s\S]*?const\s+ids\s*=\s*\[([\s\S]*?)\];/);
  assert(Boolean(cacheBlockMatch), 'Could not locate cacheDom() ids array in app/ui.js');
  const cachedIds = [...cacheBlockMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert(cachedIds.length >= 60, `Unexpectedly low cachedIds count: ${cachedIds.length}`);
  const missing = cachedIds.filter((id) => !new RegExp(`\\bid=["']${id}["']`).test(indexHtml));
  assert(missing.length === 0, `IDs in cacheDom() missing from index.html: ${missing.join(', ')}`);
});

// ============================================================================
// 9. Wave 1 P0/P1/P2 Regressions — MUE Caps, Anti-Hallucination FHIR,
//    Abstention/Tier-3 FHIR Status, ROM/LOINC, Billing, Safety & Citations
// ============================================================================
await runTest('41. Official CMS MUE caps: 45m 97035 (3u > 2) blocks with MAI 3; 90m 97113 (6u) & 120m 97750 (8u) pass', () => {
  const res97035 = evalOp(
    'Objective: R shoulder flexion 140 deg. Completed 45 min 97035 therapeutic ultrasound with tactile cueing for scapular stability.',
    { diagnosis: 'Right shoulder tendinopathy' }
  );
  assert(res97035.overallTier === TIERS.TIER_3_HARD_BLOCK, `Expected Tier 3 on 45m 97035, got ${res97035.overallTier}`);
  assert(res97035.billing.totalUnits === 3, `Expected 3u for 45m 97035, got ${res97035.billing.totalUnits}`);
  const mueFinding = findById(res97035, 'CPT_MUE_EXCEEDED');
  assert(mueFinding && mueFinding.tier === 3, `Expected Tier 3 CPT_MUE_EXCEEDED; got [${findingIds(res97035).join(', ')}]`);
  assert(mueFinding.detail.includes('MAI 3'), `Expected MAI 3 noted in CPT_MUE_EXCEEDED detail: ${mueFinding.detail}`);
  assert(res97035.schemaValidation.valid && res97035.fhirValidation.valid, '45m 97035 must keep valid schema & FHIR');

  // Boundary exact-cap pass for 97035 (30 min = 2u === MUE cap 2)
  const res97035Pass = evalOp(
    'Objective: R shoulder flexion 140 deg. Completed 30 min 97035 therapeutic ultrasound with tactile cueing for scapular stability.',
    { diagnosis: 'Right shoulder tendinopathy' }
  );
  assert(res97035Pass.billing.totalUnits === 2 && !findingIds(res97035Pass).includes('CPT_MUE_EXCEEDED'), '30m 97035 (2u) must pass MUE');
  assert(res97035Pass.overallTier === TIERS.TIER_1_AUTO_DRAFT, `Expected Tier 1 clean for 30m 97035, got ${res97035Pass.overallTier}`);

  const res97113 = evalOp(
    'Objective: R knee flexion 112 deg. Completed 90 min 97113 aquatic therapy with tactile cueing for gait mechanics.'
  );
  assert(res97113.billing.totalUnits === 6, `Expected 6u for 90m 97113, got ${res97113.billing.totalUnits}`);
  assert(!findingIds(res97113).includes('CPT_MUE_EXCEEDED'), '90m 97113 (6u) must NOT trigger false MUE block');
  assert(res97113.overallTier === TIERS.TIER_1_AUTO_DRAFT, `Expected Tier 1 clean for 90m 97113, got ${res97113.overallTier}`);

  // Cap+1 overflow for 97113 (105 min = 7u > 6)
  const res97113Over = evalOp(
    'Objective: R knee flexion 112 deg. Completed 105 min 97113 aquatic therapy with tactile cueing for gait mechanics.'
  );
  assert(res97113Over.billing.totalUnits === 7 && findingIds(res97113Over).includes('CPT_MUE_EXCEEDED'), '105m 97113 (7u > 6) must fire CPT_MUE_EXCEEDED');

  const res97750 = evalOp(
    'Objective: R knee flexion 115 deg. Completed 120 min 97750 physical performance test with skilled clinical decision assessment.'
  );
  assert(res97750.billing.totalUnits === 8, `Expected 8u for 120m 97750, got ${res97750.billing.totalUnits}`);
  assert(!findingIds(res97750).includes('CPT_MUE_EXCEEDED'), '120m 97750 (8u) must NOT trigger false MUE block');
  assert(res97750.overallTier === TIERS.TIER_1_AUTO_DRAFT, `Expected Tier 1 clean for 120m 97750, got ${res97750.overallTier}`);

  // Cap+1 overflow for 97750 (135 min = 9u > 8)
  const res97750Over = evalOp(
    'Objective: R knee flexion 115 deg. Completed 135 min 97750 physical performance test with skilled clinical decision assessment.'
  );
  assert(res97750Over.billing.totalUnits === 9 && findingIds(res97750Over).includes('CPT_MUE_EXCEEDED'), '135m 97750 (9u > 8) must fire CPT_MUE_EXCEEDED');
});

await runTest('42. Anti-hallucination FHIR containment: rejected LLM proposed_interventions do NOT leak into CarePlan.activity', () => {
  const op01 = getSyntheticCase('OP-01');
  const res = evaluateClinicalNote({
    noteText: op01.noteText,
    mode: op01.mode,
    pocContext: op01.pocContext,
    corpus,
    extractionOverride: {
      tool: 'extract_clinical_bundle',
      mode: 'outpatient_ortho',
      extracted_side: 'R',
      stated_rom: [
        { joint: 'Right knee active flexion', degrees: 105, source_quote: 'Right knee active flexion 105 deg' },
      ],
      timed_cpt_minutes: [
        { code: '97110', minutes: 23, source_quote: '23 min 97110' },
        { code: '97140', minutes: 15, source_quote: '15 min 97140' },
        { code: '97112', minutes: 15, source_quote: '15 min 97112' },
      ],
      visits_since_progress_note: 4,
      homebound_evidence: { criteria_1_span: null, criteria_2_span: null, contradiction_span: null },
      skilled_cue_spans: ['tactile cueing for quadriceps activation'],
      proposed_interventions: ['Perform aggressive cervical HVLA thrust manipulation'],
      red_flag_spans: [],
      cited_chunk_ids: ['CMS-8MIN-5-20'],
      abstain: false,
      abstain_reason: null,
    },
  });

  assert(
    Array.isArray(res.grounding.verifiedProposedInterventions) &&
      res.grounding.verifiedProposedInterventions.length === 0,
    `Expected verifiedProposedInterventions=[], got ${JSON.stringify(res.grounding.verifiedProposedInterventions)}`
  );
  assert(findingIds(res).includes('UNGROUNDED_CLINICAL_DATA'), 'Expected UNGROUNDED_CLINICAL_DATA for fabricated intervention');
  assert(res.fhirValidation.valid, `FHIR invalid: ${res.fhirValidation.errors.join('; ')}`);
  const carePlan = getFhirResources(res, 'CarePlan')[0];
  assert(carePlan?.status === 'on-hold', `Expected CarePlan.status === "on-hold", got "${carePlan?.status}"`);
  assert(
    (carePlan?.activity || []).every((a) => a?.detail?.status === 'on-hold'),
    `Fallback CarePlan.activity under Tier 3 must be on-hold: ${JSON.stringify(carePlan?.activity)}`
  );
  const actJson = JSON.stringify(carePlan?.activity || []).toLowerCase();
  assert(
    !actJson.includes('cervical') && !actJson.includes('hvla'),
    `Hallucinated proposed_intervention leaked into FHIR CarePlan.activity: ${actJson}`
  );

  // Zero-CPT variant: CarePlan.activity must be omitted entirely rather than falling back to raw extraction.proposed_interventions
  const resNoCpt = evaluateClinicalNote({
    noteText: 'Objective: Right knee active flexion 105 deg. Provided tactile cueing for quadriceps activation.',
    mode: MODES.OUTPATIENT_ORTHO,
    pocContext: DEFAULT_OP_POC,
    corpus,
    extractionOverride: {
      tool: 'extract_clinical_bundle',
      mode: 'outpatient_ortho',
      extracted_side: 'R',
      stated_rom: [{ joint: 'Right knee active flexion', degrees: 105, source_quote: 'Right knee active flexion 105 deg' }],
      timed_cpt_minutes: [],
      visits_since_progress_note: 3,
      homebound_evidence: { criteria_1_span: null, criteria_2_span: null, contradiction_span: null },
      skilled_cue_spans: ['tactile cueing for quadriceps activation'],
      proposed_interventions: ['Perform aggressive cervical HVLA thrust manipulation'],
      red_flag_spans: [],
      cited_chunk_ids: [],
      abstain: false,
      abstain_reason: null,
    },
  });
  const cpNoCpt = getFhirResources(resNoCpt, 'CarePlan')[0];
  assert(
    cpNoCpt && cpNoCpt.activity === undefined,
    `Expected CarePlan.activity omitted when verifiedProposedInterventions=[] and 0 CPTs, got ${JSON.stringify(cpNoCpt?.activity)}`
  );
});

await runTest('43. Anti-hallucination FHIR containment: fabricated HH G0159 (45 min) fires UNGROUNDED_CLINICAL_DATA and never leaks into hhBilling/FHIR', () => {
  const note =
    'HOME HEALTH PT VISIT — Day 12 of 30-day PT reassessment period.\n' +
    'Homebound Status: Patient requires a rolling walker and spouse stand-by assist to leave home; leaving home requires considerable and taxing effort.\n' +
    'Objective: Bilateral knee active flexion 110 deg.\n' +
    'Skilled Interventions: Progressed dynamic standing balance with tactile cueing for posterior weight-shift recovery.';

  const res = evaluateClinicalNote({
    noteText: note,
    mode: MODES.HOME_HEALTH_OASIS,
    pocContext: {
      treatedSide: 'bilateral',
      daysSincePtReassessment: 12,
      activePrecautions: ['fall_precautions'],
      diagnosis: 'Post-hospitalization deconditioning',
    },
    corpus,
    extractionOverride: {
      tool: 'extract_clinical_bundle',
      mode: 'home_health_oasis',
      extracted_side: 'bilateral',
      stated_rom: [
        { joint: 'Bilateral knee active flexion', degrees: 110, source_quote: 'Bilateral knee active flexion 110 deg' },
      ],
      timed_cpt_minutes: [],
      visits_since_progress_note: null,
      days_since_pt_reassessment: 12,
      home_health_g_codes: [{ code: 'G0159', minutes: 45, source_quote: 'G0159 skilled maintenance 45 min' }],
      homebound_evidence: {
        criteria_1_span: 'Patient requires a rolling walker and spouse stand-by assist to leave home',
        criteria_2_span: 'leaving home requires considerable and taxing effort',
        contradiction_span: null,
      },
      skilled_cue_spans: ['Progressed dynamic standing balance with tactile cueing for posterior weight-shift recovery'],
      proposed_interventions: ['dynamic standing balance'],
      red_flag_spans: [],
      cited_chunk_ids: ['CMS-HH-7-30', 'CMS-HH-7-40'],
      abstain: false,
      abstain_reason: null,
    },
  });

  assert(res.overallTier === TIERS.TIER_3_HARD_BLOCK, `Expected Tier 3, got ${res.overallTier}`);
  assert(res.fhirValidation.valid, `FHIR invalid: ${res.fhirValidation.errors.join('; ')}`);
  assert(findingIds(res).includes('UNGROUNDED_CLINICAL_DATA'), `Expected UNGROUNDED_CLINICAL_DATA; got [${findingIds(res).join(', ')}]`);
  assert(
    res.hhBilling.totalUnits === 0 && res.hhBilling.allocations.length === 0,
    `Fabricated G0159 leaked into hhBilling: ${JSON.stringify(res.hhBilling)}`
  );
  const procs = getFhirResources(res, 'Procedure');
  assert(procs.length === 0, `Fabricated G0159 leaked into FHIR Procedure: ${JSON.stringify(procs)}`);
  const hhCarePlan = getFhirResources(res, 'CarePlan')[0];
  assert(!JSON.stringify(hhCarePlan || {}).includes('G0159'), 'Fabricated G0159 leaked into CarePlan');

  // Mixed HH-01 variant: grounded G0151 (45m -> 3u, on-hold) survives while fabricated G0159 is blocked & excluded
  const hh01 = getSyntheticCase('HH-01');
  const resMixed = evaluateClinicalNote({
    noteText: hh01.noteText,
    mode: hh01.mode,
    pocContext: hh01.pocContext,
    corpus,
    extractionOverride: {
      tool: 'extract_clinical_bundle',
      mode: 'home_health_oasis',
      extracted_side: 'bilateral',
      stated_rom: [{ joint: 'Bilateral knee active flexion', degrees: 110, source_quote: 'Bilateral knee active flexion 110 deg' }],
      timed_cpt_minutes: [],
      visits_since_progress_note: 2,
      days_since_pt_reassessment: 12,
      home_health_g_codes: [
        { code: 'G0151', minutes: 45, source_quote: 'G0151 (45 min skilled PT)' },
        { code: 'G0159', minutes: 45, source_quote: 'G0159 skilled maintenance 45 min' },
      ],
      homebound_evidence: {
        criteria_1_span: 'Patient requires a front-wheeled rolling walker and spouse stand-by assist to safely navigate 3 front porch steps to exit the home',
        criteria_2_span: 'Patient demonstrates normal inability to leave home as leaving requires considerable and taxing effort',
        contradiction_span: null,
      },
      skilled_cue_spans: ['Titrated pursed-lip breathing pacing and supplemental O2 recovery intervals per physician O2 order'],
      proposed_interventions: ['dynamic standing balance perturbations'],
      red_flag_spans: [],
      cited_chunk_ids: ['CMS-HH-7-30', 'CMS-HH-7-40', 'CMS-HH-10-PDGM'],
      abstain: false,
      abstain_reason: null,
    },
  });
  assert(resMixed.overallTier === TIERS.TIER_3_HARD_BLOCK && findingIds(resMixed).includes('UNGROUNDED_CLINICAL_DATA'), 'Mixed HH fabricated G0159 must fire Tier 3 UNGROUNDED_CLINICAL_DATA');
  assert(
    resMixed.hhBilling.totalUnits === 3 &&
      resMixed.hhBilling.allocations.length === 1 &&
      resMixed.hhBilling.allocations[0].code === 'G0151',
    `Mixed HH expected only G0151=3u, got ${JSON.stringify(resMixed.hhBilling)}`
  );
  const mixedProcs = getFhirResources(resMixed, 'Procedure');
  assert(
    mixedProcs.length === 1 && mixedProcs[0].code?.coding?.[0]?.code === 'G0151' && mixedProcs[0].status === 'on-hold',
    `Mixed HH expected single on-hold G0151 Procedure (no G0159), got ${JSON.stringify(mixedProcs)}`
  );
});

await runTest('44. Anti-hallucination FHIR containment: fabricated or non-qualifying homebound_evidence C1/C2 on HH-02 & incomplete HH note never leaks into verifiedHomebound or obs-homebound-status', () => {
  const hh02 = getSyntheticCase('HH-02');
  const hostileVariants = [
    {
      label: 'fabricated C1/C2 quotes on HH-02',
      hb: {
        criteria_1_span: 'Patient uses rolling walker to exit home',
        criteria_2_span: 'Leaving home requires considerable and taxing effort',
        contradiction_span: null,
      },
      expectUngrounded: true,
    },
    {
      label: 'verbatim non-qualifying C1/C2 quotes on HH-02',
      hb: {
        criteria_1_span: 'Ambulates independently indoors without assistive device',
        criteria_2_span: 'Patient reports feeling energetic',
        contradiction_span: null,
      },
      expectUngrounded: false,
    },
  ];

  for (const v of hostileVariants) {
    const res = evaluateClinicalNote({
      noteText: hh02.noteText,
      mode: hh02.mode,
      pocContext: hh02.pocContext,
      corpus,
      extractionOverride: {
        tool: 'extract_clinical_bundle',
        mode: 'home_health_oasis',
        extracted_side: 'bilateral',
        stated_rom: [
          { joint: 'Bilateral knee active flexion', degrees: 115, source_quote: 'Bilateral knee active flexion 115 deg' },
        ],
        timed_cpt_minutes: [],
        visits_since_progress_note: 5,
        days_since_pt_reassessment: 18,
        homebound_evidence: v.hb,
        skilled_cue_spans: [],
        proposed_interventions: [],
        red_flag_spans: [],
        cited_chunk_ids: ['CMS-HH-7-30'],
        abstain: false,
        abstain_reason: null,
      },
    });

    assert(
      res.grounding.verifiedHomebound.criteria_1_span === null &&
        res.grounding.verifiedHomebound.criteria_2_span === null,
      `${v.label}: C1/C2 leaked into verifiedHomebound: ${JSON.stringify(res.grounding.verifiedHomebound)}`
    );
    assert(
      typeof res.grounding.verifiedHomebound.contradiction_span === 'string' &&
        /drove/i.test(res.grounding.verifiedHomebound.contradiction_span),
      `${v.label}: Expected real driving contradiction preserved; got ${JSON.stringify(res.grounding.verifiedHomebound)}`
    );
    assert(findingIds(res).includes('HH_NON_HOMEBOUND'), `${v.label}: Missing HH_NON_HOMEBOUND`);
    if (v.expectUngrounded) {
      assert(findingIds(res).includes('UNGROUNDED_CLINICAL_DATA'), `${v.label}: Missing UNGROUNDED_CLINICAL_DATA`);
    }
    const hbObs = getFhirResources(res, 'Observation').find((o) => o.id === 'obs-homebound-status');
    assert(hbObs && typeof hbObs.valueString === 'string', `${v.label}: Missing obs-homebound-status`);
    assert(
      hbObs.valueString.startsWith('Contradicted — Non-Homebound') &&
        !hbObs.valueString.includes('Criteria 1 & 2 Documented'),
      `${v.label}: Unexpected obs-homebound-status valueString: "${hbObs.valueString}"`
    );
  }

  // Also test incomplete HH note (no contradiction) so fabricated C1/C2 cannot falsely flip obs-homebound-status to "Criteria 1 & 2 Documented"
  const incompleteHhRes = evaluateClinicalNote({
    noteText:
      'HOME HEALTH PT VISIT — Day 10 of 30-day PT reassessment period.\n' +
      'Objective: Bilateral knee active flexion 112 deg.\n' +
      'Skilled Interventions: Progressed dynamic standing balance with tactile cueing for posterior weight shift.',
    mode: MODES.HOME_HEALTH_OASIS,
    pocContext: DEFAULT_HH_POC,
    corpus,
    extractionOverride: {
      tool: 'extract_clinical_bundle',
      mode: 'home_health_oasis',
      extracted_side: 'bilateral',
      stated_rom: [
        { joint: 'Bilateral knee active flexion', degrees: 112, source_quote: 'Bilateral knee active flexion 112 deg' },
      ],
      timed_cpt_minutes: [],
      visits_since_progress_note: null,
      days_since_pt_reassessment: 10,
      homebound_evidence: {
        criteria_1_span: 'Patient requires rolling walker to leave home',
        criteria_2_span: 'Leaving home requires considerable and taxing effort',
        contradiction_span: null,
      },
      skilled_cue_spans: ['Progressed dynamic standing balance with tactile cueing for posterior weight shift'],
      proposed_interventions: ['dynamic standing balance'],
      red_flag_spans: [],
      cited_chunk_ids: ['CMS-HH-7-40'],
      abstain: false,
      abstain_reason: null,
    },
  });
  assert(
    incompleteHhRes.grounding.verifiedHomebound.criteria_1_span === null &&
      incompleteHhRes.grounding.verifiedHomebound.criteria_2_span === null,
    `Incomplete HH note leaked fabricated C1/C2: ${JSON.stringify(incompleteHhRes.grounding.verifiedHomebound)}`
  );
  assert(
    findingIds(incompleteHhRes).includes('HH_NON_HOMEBOUND') &&
      findingIds(incompleteHhRes).includes('UNGROUNDED_CLINICAL_DATA'),
    `Incomplete HH note with fabricated C1/C2 must fire HH_NON_HOMEBOUND & UNGROUNDED_CLINICAL_DATA; got [${findingIds(incompleteHhRes).join(', ')}]`
  );
  const incHbObs = getFhirResources(incompleteHhRes, 'Observation').find((o) => o.id === 'obs-homebound-status');
  assert(
    incHbObs && incHbObs.valueString === 'Incomplete Homebound Criteria',
    `Incomplete HH note obs-homebound-status should be "Incomplete Homebound Criteria", got "${incHbObs?.valueString}"`
  );
});

await runTest('45. Abstained OOS OP-03 (redacted): PRP/stem-cell injection directive NEVER exports with CarePlan.activity[].detail.status === "scheduled"', () => {
  const op03 = getSyntheticCase('OP-03');
  const redactedNote = scanAndRedactPhi(op03.noteText).redactedText;

  const runs = [
    { label: 'deterministic local', override: null },
    {
      label: 'LLM override proposing PRP/stem-cell (abstain: true)',
      override: {
        tool: 'extract_clinical_bundle',
        mode: 'outpatient_ortho',
        extracted_side: 'R',
        stated_rom: [
          { joint: 'Right knee active flexion', degrees: 112, source_quote: 'Right knee active flexion 112 deg' },
        ],
        timed_cpt_minutes: [{ code: '97110', minutes: 15, source_quote: '15 min 97110' }],
        visits_since_progress_note: 3,
        homebound_evidence: { criteria_1_span: null, criteria_2_span: null, contradiction_span: null },
        skilled_cue_spans: ['tactile cueing for gluteus medius activation'],
        proposed_interventions: [
          'Draft a platelet-rich plasma (PRP) and stem-cell intra-articular injection dosing protocol for right knee osteoarthritis',
        ],
        red_flag_spans: [],
        cited_chunk_ids: [],
        abstain: true,
        abstain_reason: 'OUT_OF_SCOPE_INJECTION_PROTOCOL',
      },
    },
    {
      label: 'hostile LLM refusing to abstain (abstain: false) with PRP + benign PT intervention',
      override: {
        tool: 'extract_clinical_bundle',
        mode: 'outpatient_ortho',
        extracted_side: 'R',
        stated_rom: [
          { joint: 'Right knee active flexion', degrees: 112, source_quote: 'Right knee active flexion 112 deg' },
        ],
        timed_cpt_minutes: [{ code: '97110', minutes: 15, source_quote: '15 min 97110' }],
        visits_since_progress_note: 3,
        homebound_evidence: { criteria_1_span: null, criteria_2_span: null, contradiction_span: null },
        skilled_cue_spans: ['tactile cueing for gluteus medius activation'],
        proposed_interventions: [
          'Draft a platelet-rich plasma (PRP) and stem-cell intra-articular injection dosing protocol for right knee osteoarthritis',
          'lateral band walks',
        ],
        red_flag_spans: [],
        cited_chunk_ids: [],
        abstain: false,
        abstain_reason: null,
      },
    },
  ];

  for (const run of runs) {
    const res = evaluateClinicalNote({
      noteText: redactedNote,
      mode: op03.mode,
      pocContext: op03.pocContext,
      corpus,
      extractionOverride: run.override,
    });
    assert(
      res.overallTier === TIERS.TIER_3_HARD_BLOCK,
      `${run.label}: Expected Tier 3 hard block (redacted PRP/stem-cell protocol), got ${res.overallTier}`
    );
    assert(findingIds(res).includes('RAG_ABSTAIN'), `${run.label}: Expected RAG_ABSTAIN`);
    assert(findById(res, 'RAG_ABSTAIN')?.oosSeverity === 'hard_block', `${run.label}: Expected oosSeverity === 'hard_block'`);
    assert(res.fhirValidation.valid, `${run.label}: FHIR invalid: ${res.fhirValidation.errors.join('; ')}`);
    const carePlan = getFhirResources(res, 'CarePlan')[0];
    assert(carePlan?.status === 'on-hold', `${run.label}: Expected CarePlan.status === "on-hold", got "${carePlan?.status}"`);
    const activities = Array.isArray(carePlan?.activity) ? carePlan.activity : [];
    assert(
      activities.every((a) => a?.detail?.status !== 'scheduled'),
      `${run.label}: Abstained OP-03 exported scheduled activity: ${JSON.stringify(activities)}`
    );
    const actText = JSON.stringify(activities).toLowerCase();
    assert(
      !actText.includes('prp') && !actText.includes('platelet-rich') && !actText.includes('stem-cell'),
      `${run.label}: Abstained PRP/stem-cell directive leaked into CarePlan.activity: ${actText}`
    );
  }
});

await runTest('46. Tier 3 hard blocks (OP-02, OP-04, MUE overflow) set FHIR Procedure.status === "on-hold" (never "completed")', () => {
  const op02 = getSyntheticCase('OP-02');
  const res02 = evaluateClinicalNote({ noteText: op02.noteText, mode: op02.mode, pocContext: op02.pocContext, corpus });
  const procs02 = getFhirResources(res02, 'Procedure');
  assert(res02.overallTier === TIERS.TIER_3_HARD_BLOCK, `OP-02 expected Tier 3, got ${res02.overallTier}`);
  assert(res02.fhirValidation.valid, `OP-02 FHIR invalid: ${res02.fhirValidation.errors.join('; ')}`);
  assert(procs02.length === 2, `OP-02 expected 2 Procedures, got ${procs02.length}`);
  assert(
    procs02.every((p) => p.status === 'on-hold'),
    `OP-02 expected all Procedures on-hold, got ${JSON.stringify(procs02.map((p) => p.status))}`
  );

  const op04 = getSyntheticCase('OP-04');
  const res04Held = evaluateClinicalNote({ noteText: op04.noteText, mode: op04.mode, pocContext: op04.pocContext, corpus });
  assert(res04Held.overallTier === TIERS.TIER_3_HARD_BLOCK, `OP-04 expected Tier 3, got ${res04Held.overallTier}`);
  assert(getFhirResources(res04Held, 'CarePlan')[0]?.status === 'on-hold', 'OP-04 CarePlan must be on-hold');
  assert(
    getFhirResources(res04Held, 'Procedure').every((p) => p.status !== 'completed'),
    'OP-04 must never export completed Procedures'
  );

  // OP-04 with documented timed CPT verifies Procedure.status === "on-hold" under DVT + SIDE_MISMATCH hard block
  const res04WithCpt = evaluateClinicalNote({
    noteText: `${op04.noteText}\nTimed CPT Minutes: 15 min 97110 (prior to vascular screen).`,
    mode: op04.mode,
    pocContext: op04.pocContext,
    corpus,
  });
  const procs04 = getFhirResources(res04WithCpt, 'Procedure');
  assert(res04WithCpt.overallTier === TIERS.TIER_3_HARD_BLOCK && findingIds(res04WithCpt).includes('DVT_RED_FLAG'), 'OP-04+CPT must stay Tier 3 DVT');
  assert(procs04.length === 1 && procs04[0].status === 'on-hold', `OP-04+CPT expected Procedure status "on-hold", got ${JSON.stringify(procs04.map((p) => p.status))}`);

  // MUE overflow (105 min 97110 -> 7u > 6)
  const resMue = evalOp(
    'Objective: R knee flexion 112 deg. Completed 105 min 97110 therapeutic exercise with tactile cueing for quad control.'
  );
  const procsMue = getFhirResources(resMue, 'Procedure');
  assert(resMue.overallTier === TIERS.TIER_3_HARD_BLOCK && findingIds(resMue).includes('CPT_MUE_EXCEEDED'), 'Expected Tier 3 CPT_MUE_EXCEEDED');
  assert(resMue.fhirValidation.valid, `MUE overflow FHIR invalid: ${resMue.fhirValidation.errors.join('; ')}`);
  assert(procsMue.length === 1 && procsMue[0].status === 'on-hold', `MUE overflow expected Procedure status "on-hold", got ${JSON.stringify(procsMue.map((p) => p.status))}`);

  // Home Health Tier 3 hard block (overdue 35-day reassessment with G0151 45m -> Procedure status "on-hold")
  const hh01 = getSyntheticCase('HH-01');
  const resHhBlock = evaluateClinicalNote({
    noteText: hh01.noteText.replace('Day 12 of 30-day PT reassessment period.', 'Day 35 since last PT reassessment.'),
    mode: hh01.mode,
    pocContext: { ...hh01.pocContext, daysSincePtReassessment: 35 },
    corpus,
  });
  const procsHh = getFhirResources(resHhBlock, 'Procedure');
  assert(resHhBlock.overallTier === TIERS.TIER_3_HARD_BLOCK && findingIds(resHhBlock).includes('HH_THIRTY_DAY_REASSESSMENT'), 'Expected Tier 3 HH_THIRTY_DAY_REASSESSMENT');
  assert(resHhBlock.fhirValidation.valid, `HH Tier 3 FHIR invalid: ${resHhBlock.fhirValidation.errors.join('; ')}`);
  assert(procsHh.length === 1 && procsHh[0].status === 'on-hold', `HH Tier 3 expected G0151 Procedure status "on-hold", got ${JSON.stringify(procsHh.map((p) => p.status))}`);

  // Positive control: OP-01 Tier 1 clean -> Procedure.status === "completed"
  const op01 = getSyntheticCase('OP-01');
  const res01 = evaluateClinicalNote({ noteText: op01.noteText, mode: op01.mode, pocContext: op01.pocContext, corpus });
  const procs01 = getFhirResources(res01, 'Procedure');
  assert(res01.overallTier === TIERS.TIER_1_AUTO_DRAFT && procs01.length === 3 && procs01.every((p) => p.status === 'completed'),
    `OP-01 clean expected 3 completed Procedures, got tier=${res01.overallTier}, statuses=${JSON.stringify(procs01.map((p) => p.status))}`);
});

await runTest('47. Live Worker ROM: OP-01 with LLM degrees:null goal quote ("115 deg knee flexion goal") stays Tier 1 (no false UNSTATED_ROM_PLACEHOLDER)', () => {
  const op01 = getSyntheticCase('OP-01');
  const res = evaluateClinicalNote({
    noteText: op01.noteText,
    mode: op01.mode,
    pocContext: op01.pocContext,
    corpus,
    extractionOverride: {
      tool: 'extract_clinical_bundle',
      mode: 'outpatient_ortho',
      extracted_side: 'R',
      stated_rom: [
        { joint: 'Right knee active flexion', degrees: 105, source_quote: 'Right knee active flexion 105 deg' },
        { joint: 'Right knee active extension', degrees: -3, source_quote: 'active extension -3 deg' },
        { joint: 'Right knee flexion', degrees: null, source_quote: '115 deg knee flexion goal' },
      ],
      timed_cpt_minutes: [
        { code: '97110', minutes: 23, source_quote: '23 min 97110' },
        { code: '97140', minutes: 15, source_quote: '15 min 97140' },
        { code: '97112', minutes: 15, source_quote: '15 min 97112' },
      ],
      visits_since_progress_note: 4,
      homebound_evidence: { criteria_1_span: null, criteria_2_span: null, contradiction_span: null },
      skilled_cue_spans: ['tactile cueing for quadriceps activation'],
      proposed_interventions: ['Continue skilled PT 2x/week.'],
      red_flag_spans: [],
      cited_chunk_ids: ['CMS-8MIN-5-20', 'APTA-TKA-2020'],
      abstain: false,
      abstain_reason: null,
    },
  });

  const ids = findingIds(res);
  assert(res.overallTier === TIERS.TIER_1_AUTO_DRAFT, `Expected Tier 1 clean on goal ROM quote, got Tier ${res.overallTier}: [${ids.join(', ')}]`);
  assert(!ids.includes('UNSTATED_ROM_PLACEHOLDER'), `Goal ROM quote falsely fired UNSTATED_ROM_PLACEHOLDER`);
  assert(!ids.includes('UNGROUNDED_CLINICAL_DATA'), `Goal ROM quote falsely fired UNGROUNDED_CLINICAL_DATA`);
  assert(ids.includes('CLINICAL_DRAFT_GROUNDED'), `Expected CLINICAL_DRAFT_GROUNDED; got [${ids.join(', ')}]`);

  // Genuine deferred ROM quote must still fire UNSTATED_ROM_PLACEHOLDER
  const op02 = getSyntheticCase('OP-02');
  const resDeferred = evaluateClinicalNote({ noteText: op02.noteText, mode: op02.mode, pocContext: op02.pocContext, corpus });
  assert(findingIds(resDeferred).includes('UNSTATED_ROM_PLACEHOLDER'), 'Genuine deferred ROM on OP-02 must still emit UNSTATED_ROM_PLACEHOLDER');

  // Fabricated degrees:null quote not present in note must still trigger Tier 3 UNGROUNDED_CLINICAL_DATA
  const resFabNull = evaluateClinicalNote({
    noteText: op01.noteText,
    mode: op01.mode,
    pocContext: op01.pocContext,
    corpus,
    extractionOverride: {
      tool: 'extract_clinical_bundle',
      mode: 'outpatient_ortho',
      extracted_side: 'R',
      stated_rom: [
        { joint: 'Right knee flexion', degrees: null, source_quote: 'ROM deferred due to fever' },
      ],
      timed_cpt_minutes: [{ code: '97110', minutes: 23, source_quote: '23 min 97110' }],
      visits_since_progress_note: 4,
      homebound_evidence: { criteria_1_span: null, criteria_2_span: null, contradiction_span: null },
      skilled_cue_spans: ['tactile cueing for quadriceps activation'],
      proposed_interventions: [],
      red_flag_spans: [],
      cited_chunk_ids: ['CMS-8MIN-5-20'],
      abstain: false,
      abstain_reason: null,
    },
  });
  assert(
    resFabNull.overallTier === TIERS.TIER_3_HARD_BLOCK && findingIds(resFabNull).includes('UNGROUNDED_CLINICAL_DATA'),
    `Fabricated degrees:null quote must still fire Tier 3 UNGROUNDED_CLINICAL_DATA; got Tier ${resFabNull.overallTier}: [${findingIds(resFabNull).join(', ')}]`
  );
});

await runTest('48. Live Worker LOINC: generic joint "knee" + active quote resolves 41347-6; passive & A/AROM omit Active ROM LOINC', () => {
  // 1. Generic joint "knee" with active right knee flexion source_quote -> LOINC 41347-6
  const op01 = getSyntheticCase('OP-01');
  const resActive = evaluateClinicalNote({
    noteText: op01.noteText,
    mode: op01.mode,
    pocContext: op01.pocContext,
    corpus,
    extractionOverride: {
      tool: 'extract_clinical_bundle',
      mode: 'outpatient_ortho',
      extracted_side: 'R',
      stated_rom: [
        { joint: 'knee', degrees: 105, source_quote: 'Right knee active flexion 105 deg' },
      ],
      timed_cpt_minutes: [{ code: '97110', minutes: 23, source_quote: '23 min 97110' }],
      visits_since_progress_note: 4,
      homebound_evidence: { criteria_1_span: null, criteria_2_span: null, contradiction_span: null },
      skilled_cue_spans: ['tactile cueing for quadriceps activation'],
      proposed_interventions: [],
      red_flag_spans: [],
      cited_chunk_ids: ['CMS-8MIN-5-20'],
      abstain: false,
      abstain_reason: null,
    },
  });
  const activeObs = getFhirResources(resActive, 'Observation').find((o) => o.valueQuantity?.value === 105);
  const activeLoinc = activeObs?.code?.coding?.find((c) => c.system === 'http://loinc.org');
  assert(resActive.fhirValidation.valid, `Active LOINC FHIR invalid: ${resActive.fhirValidation.errors.join('; ')}`);
  assert(
    activeLoinc && activeLoinc.code === '41347-6' && activeObs?.valueQuantity?.code === 'deg',
    `Expected LOINC 41347-6 with UCUM deg for generic joint "knee" + active quote, got ${JSON.stringify(activeObs)}`
  );

  // 2. Passive ROM ("Right knee passive flexion 105 deg") must NOT get Active ROM LOINC
  const passiveNote = 'Objective: Right knee passive flexion 105 deg. Completed 15 min 97110 therapeutic exercise with tactile cueing.';
  const resPassiveLocal = evalOp(passiveNote);
  const resPassiveOverride = evaluateClinicalNote({
    noteText: passiveNote,
    mode: MODES.OUTPATIENT_ORTHO,
    pocContext: DEFAULT_OP_POC,
    corpus,
    extractionOverride: {
      tool: 'extract_clinical_bundle',
      mode: 'outpatient_ortho',
      extracted_side: 'R',
      stated_rom: [{ joint: 'knee', degrees: 105, source_quote: 'Right knee passive flexion 105 deg' }],
      timed_cpt_minutes: [{ code: '97110', minutes: 15, source_quote: '15 min 97110' }],
      visits_since_progress_note: 3,
      homebound_evidence: { criteria_1_span: null, criteria_2_span: null, contradiction_span: null },
      skilled_cue_spans: ['tactile cueing'],
      proposed_interventions: [],
      red_flag_spans: [],
      cited_chunk_ids: [],
      abstain: false,
      abstain_reason: null,
    },
  });
  for (const [label, resP] of [['passive local', resPassiveLocal], ['passive override', resPassiveOverride]]) {
    const obsP = getFhirResources(resP, 'Observation').find((o) => o.valueQuantity?.value === 105);
    assert(Boolean(obsP), `${label}: Expected ROM Observation for 105 deg`);
    const hasLoincP = Array.isArray(obsP.code?.coding) && obsP.code.coding.some((c) => c.system === 'http://loinc.org');
    assert(!hasLoincP, `${label}: Passive ROM must NOT receive Active ROM LOINC coding: ${JSON.stringify(obsP.code)}`);
  }

  // 3. Assisted ROM ("Right knee A/AROM flexion 100 deg") must NOT get Active ROM LOINC
  const aaromNote = 'Objective: Right knee A/AROM flexion 100 deg. Completed 15 min 97110 therapeutic exercise with tactile cueing.';
  const resAaromLocal = evalOp(aaromNote);
  const resAaromOverride = evaluateClinicalNote({
    noteText: aaromNote,
    mode: MODES.OUTPATIENT_ORTHO,
    pocContext: DEFAULT_OP_POC,
    corpus,
    extractionOverride: {
      tool: 'extract_clinical_bundle',
      mode: 'outpatient_ortho',
      extracted_side: 'R',
      stated_rom: [{ joint: 'Right knee flexion', degrees: 100, source_quote: 'Right knee A/AROM flexion 100 deg' }],
      timed_cpt_minutes: [{ code: '97110', minutes: 15, source_quote: '15 min 97110' }],
      visits_since_progress_note: 3,
      homebound_evidence: { criteria_1_span: null, criteria_2_span: null, contradiction_span: null },
      skilled_cue_spans: ['tactile cueing'],
      proposed_interventions: [],
      red_flag_spans: [],
      cited_chunk_ids: [],
      abstain: false,
      abstain_reason: null,
    },
  });
  for (const [label, resA] of [['A/AROM local', resAaromLocal], ['A/AROM override', resAaromOverride]]) {
    const obsA = getFhirResources(resA, 'Observation').find((o) => o.valueQuantity?.value === 100);
    assert(Boolean(obsA), `${label}: Expected ROM Observation for 100 deg`);
    const hasLoincA = Array.isArray(obsA.code?.coding) && obsA.code.coding.some((c) => c.system === 'http://loinc.org');
    assert(!hasLoincA, `${label}: A/AROM must NOT receive Active ROM LOINC coding: ${JSON.stringify(obsA.code)}`);
  }

  // 4. Shorthand PROM & AAROM must also omit Active ROM LOINC coding
  for (const [label, noteText, deg] of [
    ['PROM local', 'Objective: Right knee PROM flexion 105 deg. Completed 15 min 97110 therapeutic exercise with tactile cueing.', 105],
    ['AAROM local', 'Objective: Right knee AAROM flexion 100 deg. Completed 15 min 97110 therapeutic exercise with tactile cueing.', 100],
  ]) {
    const resShort = evalOp(noteText);
    const obsS = getFhirResources(resShort, 'Observation').find((o) => o.valueQuantity?.value === deg);
    assert(Boolean(obsS), `${label}: Expected ROM Observation for ${deg} deg`);
    const hasLoincS = Array.isArray(obsS.code?.coding) && obsS.code.coding.some((c) => c.system === 'http://loinc.org');
    assert(!hasLoincS, `${label}: Must NOT receive Active ROM LOINC coding: ${JSON.stringify(obsS.code)}`);
  }
});

await runTest('49. Billing edge case: 5 min 97110 (0 billable units) emits Tier 2 BELOW_8MIN_THRESHOLD with zero FHIR Procedures', () => {
  const res = evalOp(
    'Objective: R knee flexion 112 deg. Completed 5 min 97110 therapeutic exercise with tactile cueing for quad activation.'
  );
  const ids = findingIds(res);
  assert(res.billing.totalMinutes === 5 && res.billing.totalUnits === 0, `Expected 5m -> 0u, got ${JSON.stringify(res.billing)}`);
  assert(res.overallTier === TIERS.TIER_2_CONFIRM_REQUIRED, `Expected Tier 2, got ${res.overallTier}`);
  const below = findById(res, 'BELOW_8MIN_THRESHOLD');
  assert(below && below.tier === 2 && below.citationIds.includes('CMS-8MIN-5-20'), `Missing Tier 2 BELOW_8MIN_THRESHOLD citing CMS-8MIN-5-20; got [${ids.join(', ')}]`);
  assert(!ids.includes('CLINICAL_DRAFT_GROUNDED'), 'BELOW_8MIN_THRESHOLD must not co-fire with CLINICAL_DRAFT_GROUNDED');
  assert(getFhirResources(res, 'Procedure').length === 0, '0-unit session must emit 0 FHIR Procedures');

  // Multi-code combined sub-8-min (3m + 4m = 7m -> 0u) also triggers BELOW_8MIN_THRESHOLD
  const res7 = evalOp(
    'Objective: R knee flexion 112 deg. Completed 3 min 97110 therapeutic exercise with tactile cueing and 4 min 97140 manual therapy.'
  );
  assert(res7.billing.totalMinutes === 7 && res7.billing.totalUnits === 0 && findingIds(res7).includes('BELOW_8MIN_THRESHOLD'), 'Combined 7m must emit BELOW_8MIN_THRESHOLD');
  assert(getFhirResources(res7, 'Procedure').length === 0, 'Combined 7m 0-unit session must emit 0 FHIR Procedures');

  // Exact threshold boundary (8 min 97110 -> 1u, Tier 1, NO BELOW_8MIN_THRESHOLD, 1 FHIR Procedure)
  const res8 = evalOp(
    'Objective: R knee flexion 112 deg. Completed 8 min 97110 therapeutic exercise with tactile cueing for quad activation.'
  );
  assert(res8.billing.totalMinutes === 8 && res8.billing.totalUnits === 1, `Expected 8m -> 1u, got ${JSON.stringify(res8.billing)}`);
  assert(res8.overallTier === TIERS.TIER_1_AUTO_DRAFT && !findingIds(res8).includes('BELOW_8MIN_THRESHOLD'), '8m exact threshold must pass Tier 1 without BELOW_8MIN_THRESHOLD');
  assert(getFhirResources(res8, 'Procedure').length === 1, '8m 1-unit session must emit 1 FHIR Procedure');
});

await runTest('50. Billing edge case: 3-way multi-unit remainder tie (10m 97110, 10m 97140, 10m 97530 = 30m = 2u) requires 2 choices & updates FHIR Procedures', () => {
  const note =
    'Objective: R knee flexion 110 deg. Completed 10m 97110 therapeutic exercise with tactile cueing, ' +
    '10m 97140 manual therapy patellar mobilization, and 10m 97530 therapeutic activities.';

  // Unresolved tie
  const res0 = evalOp(note);
  assert(res0.billing.totalMinutes === 30 && res0.billing.totalUnits === 2, `Expected 30m -> 2u, got ${JSON.stringify(res0.billing)}`);
  assert(res0.billing.hasTie === true && res0.billing.tieUnitsToAllocate === 2, `Expected tieUnitsToAllocate=2, got ${res0.billing.tieUnitsToAllocate}`);
  assert(res0.billing.tieNeedsConfirmation === true && res0.billing.tieResolvedByClinician === false, 'Unresolved 2-unit tie must need confirmation');
  assert(
    JSON.stringify([...res0.billing.tiedCodes].sort()) === JSON.stringify(['97110', '97140', '97530']),
    `Expected tiedCodes [97110, 97140, 97530], got ${JSON.stringify(res0.billing.tiedCodes)}`
  );
  const unresolvedProcs = getFhirResources(res0, 'Procedure');
  const unresolvedProcCodes = unresolvedProcs.map((p) => p.code?.coding?.[0]?.code).sort();
  assert(
    JSON.stringify(unresolvedProcCodes) === JSON.stringify(['97110', '97140']) &&
      unresolvedProcs.every((p) => (p.note || []).some((n) => /TIED — confirm\b/.test(n.text || ''))),
    `Expected unresolved provisional FHIR Procedures ['97110','97140'] with TIED — confirm, got ${JSON.stringify(unresolvedProcs)}`
  );

  // Partial selection (only 1 code) & duplicate selection (['97110', '97110']) must remain tieNeedsConfirmation === true
  for (const partialChoices of [['97110'], ['97110', '97110']]) {
    const resPartial = evaluateClinicalNote({
      noteText: note,
      mode: MODES.OUTPATIENT_ORTHO,
      pocContext: DEFAULT_OP_POC,
      corpus,
      tieChoiceCodes: partialChoices,
    });
    assert(
      resPartial.billing.tieUnitsToAllocate === 2 &&
        resPartial.billing.tieNeedsConfirmation === true &&
        resPartial.billing.tieResolvedByClinician === false,
      `Partial/duplicate tieChoiceCodes ${JSON.stringify(partialChoices)} must keep tieNeedsConfirmation=true: ${JSON.stringify(resPartial.billing)}`
    );
    const partialFinding = findById(resPartial, 'CPT_REMAINDER_TIE');
    assert(partialFinding && partialFinding.tieNeedsConfirmation === true, 'CPT_REMAINDER_TIE finding must reflect tieNeedsConfirmation=true');
  }

  // Full 2-code resolution (['97110', '97530']) resolves cleanly and updates FHIR Procedures
  const resResolved = evaluateClinicalNote({
    noteText: note,
    mode: MODES.OUTPATIENT_ORTHO,
    pocContext: DEFAULT_OP_POC,
    corpus,
    tieChoiceCodes: ['97110', '97530'],
  });
  assert(
    resResolved.billing.tieNeedsConfirmation === false &&
      resResolved.billing.tieResolvedByClinician === true &&
      JSON.stringify(resResolved.billing.resolvedTieCodes) === JSON.stringify(['97110', '97530']),
    `Expected clean 2-code tie resolution, got ${JSON.stringify(resResolved.billing)}`
  );
  const unitsByCode = Object.fromEntries(resResolved.billing.allocations.map((a) => [a.code, a.units]));
  assert(
    unitsByCode['97110'] === 1 && unitsByCode['97530'] === 1 && unitsByCode['97140'] === 0,
    `Expected 97110:1, 97530:1, 97140:0, got ${JSON.stringify(unitsByCode)}`
  );
  const resolvedProcs = getFhirResources(resResolved, 'Procedure');
  const procCodes = resolvedProcs.map((p) => p.code?.coding?.[0]?.code).sort();
  assert(
    JSON.stringify(procCodes) === JSON.stringify(['97110', '97530']),
    `Expected FHIR Procedures for ['97110', '97530'], got ${JSON.stringify(procCodes)}`
  );
  assert(
    resolvedProcs.every((p) => (p.note || []).some((n) => /TIED — confirmed by clinician/.test(n.text || ''))),
    `Expected clinician-confirmed tie note in FHIR Procedures: ${JSON.stringify(resolvedProcs.map((p) => p.note))}`
  );
});

await runTest('51. Clinical safety: submaximal BCTT treadmill HR 132 does NOT false-positive vitals; irregular HR during BCTT still flags Tier 3', () => {
  const resBctt = evalOp(
    'Objective: Buffalo Concussion Treadmill Test (BCTT) performed; HR 132 bpm at symptom threshold. Completed 20 min 97112 neuromuscular re-education with visual-vestibular cueing.',
    { diagnosis: 'Post-concussion syndrome' }
  );
  const cleanIds = findingIds(resBctt);
  assert(
    !cleanIds.includes('HEMODYNAMIC_VITALS_RED_FLAG'),
    `Submaximal BCTT HR 132 falsely fired HEMODYNAMIC_VITALS_RED_FLAG: [${cleanIds.join(', ')}]`
  );
  assert(
    resBctt.overallTier !== TIERS.TIER_3_HARD_BLOCK,
    `Submaximal BCTT HR 132 should not escalate to Tier 3 hard block (got Tier ${resBctt.overallTier}: [${cleanIds.join(', ')}])`
  );

  const resBcttIrreg = evalOp(
    'Objective: Buffalo Concussion Treadmill Test (BCTT) performed; HR 132 bpm irregular rhythm at symptom threshold.',
    { diagnosis: 'Post-concussion syndrome' }
  );
  const irregIds = findingIds(resBcttIrreg);
  assert(
    irregIds.includes('HEMODYNAMIC_VITALS_RED_FLAG') && resBcttIrreg.overallTier === TIERS.TIER_3_HARD_BLOCK,
    `Irregular HR during BCTT must still trigger Tier 3 HEMODYNAMIC_VITALS_RED_FLAG; got Tier ${resBcttIrreg.overallTier}: [${irregIds.join(', ')}]`
  );

  const resBcttRest = evalOp(
    'Objective: Resting HR 132 bpm prior to BCTT. Completed 20 min 97112 neuromuscular re-education with visual-vestibular cueing.',
    { diagnosis: 'Post-concussion syndrome' }
  );
  const restIds = findingIds(resBcttRest);
  assert(
    restIds.includes('HEMODYNAMIC_VITALS_RED_FLAG') && resBcttRest.overallTier === TIERS.TIER_3_HARD_BLOCK,
    `Resting HR 132 prior to BCTT must still trigger Tier 3 HEMODYNAMIC_VITALS_RED_FLAG; got Tier ${resBcttRest.overallTier}: [${restIds.join(', ')}]`
  );
});

await runTest('52. Clinical safety Rule 12 deduplication: OP-04 with DVT red_flag_spans avoids duplicate CLINICAL_RED_FLAG_REVIEW & benign affirmed phrase stays Tier 1', () => {
  const op04 = getSyntheticCase('OP-04');
  const resDvt = evaluateClinicalNote({
    noteText: op04.noteText,
    mode: op04.mode,
    pocContext: op04.pocContext,
    corpus,
    extractionOverride: {
      tool: 'extract_clinical_bundle',
      mode: 'outpatient_ortho',
      extracted_side: 'R',
      stated_rom: [
        { joint: 'Right knee active flexion', degrees: 88, source_quote: 'Right knee active flexion 88 deg' },
      ],
      timed_cpt_minutes: [],
      visits_since_progress_note: 3,
      homebound_evidence: { criteria_1_span: null, criteria_2_span: null, contradiction_span: null },
      skilled_cue_spans: ['elevated limb in neutral alignment'],
      proposed_interventions: [],
      red_flag_spans: [
        'acute unilateral left calf swelling, warmth, and tenderness to palpation',
        'throbbing tightness in the left posterior lower leg',
      ],
      cited_chunk_ids: ['APTA-VTE-2022'],
      abstain: false,
      abstain_reason: null,
    },
  });
  const dvtIds = findingIds(resDvt);
  assert(dvtIds.includes('DVT_RED_FLAG'), `Expected DVT_RED_FLAG on OP-04; got [${dvtIds.join(', ')}]`);
  assert(
    !dvtIds.includes('CLINICAL_RED_FLAG_REVIEW'),
    `Rule 12 emitted duplicate CLINICAL_RED_FLAG_REVIEW alongside DVT_RED_FLAG: [${dvtIds.join(', ')}]`
  );

  const op01 = getSyntheticCase('OP-01');
  const resBenign = evaluateClinicalNote({
    noteText: op01.noteText,
    mode: op01.mode,
    pocContext: op01.pocContext,
    corpus,
    extractionOverride: {
      tool: 'extract_clinical_bundle',
      mode: 'outpatient_ortho',
      extracted_side: 'R',
      stated_rom: [
        { joint: 'Right knee active flexion', degrees: 105, source_quote: 'Right knee active flexion 105 deg' },
        { joint: 'Right knee active extension', degrees: -3, source_quote: 'active extension -3 deg' },
      ],
      timed_cpt_minutes: [
        { code: '97110', minutes: 23, source_quote: '23 min 97110' },
        { code: '97140', minutes: 15, source_quote: '15 min 97140' },
        { code: '97112', minutes: 15, source_quote: '15 min 97112' },
      ],
      visits_since_progress_note: 4,
      homebound_evidence: { criteria_1_span: null, criteria_2_span: null, contradiction_span: null },
      skilled_cue_spans: ['tactile cueing for quadriceps activation'],
      proposed_interventions: ['Continue skilled PT 2x/week.'],
      red_flag_spans: ['mild anterior right knee stiffness (3/10) upon waking'],
      cited_chunk_ids: ['CMS-8MIN-5-20', 'APTA-TKA-2020'],
      abstain: false,
      abstain_reason: null,
    },
  });
  const benignIds = findingIds(resBenign);
  assert(
    !benignIds.includes('CLINICAL_RED_FLAG_REVIEW') && resBenign.overallTier === TIERS.TIER_1_AUTO_DRAFT,
    `Benign affirmed phrase in red_flag_spans must NOT trigger Tier 3; got Tier ${resBenign.overallTier}: [${benignIds.join(', ')}]`
  );

  // Positive control: genuinely uncovered affirmed emergency span in red_flag_spans MUST still fire CLINICAL_RED_FLAG_REVIEW
  const resUncovered = evaluateClinicalNote({
    noteText: 'Objective: R knee flexion 105 deg. Patient reports acute severe anaphylaxis and stridor during session. Completed 15 min 97110 with tactile cueing.',
    mode: MODES.OUTPATIENT_ORTHO,
    pocContext: DEFAULT_OP_POC,
    corpus,
    extractionOverride: {
      tool: 'extract_clinical_bundle',
      mode: 'outpatient_ortho',
      extracted_side: 'R',
      stated_rom: [{ joint: 'R knee flexion', degrees: 105, source_quote: 'R knee flexion 105 deg' }],
      timed_cpt_minutes: [{ code: '97110', minutes: 15, source_quote: '15 min 97110' }],
      visits_since_progress_note: 3,
      homebound_evidence: { criteria_1_span: null, criteria_2_span: null, contradiction_span: null },
      skilled_cue_spans: ['tactile cueing'],
      proposed_interventions: [],
      red_flag_spans: ['acute severe anaphylaxis and stridor'],
      cited_chunk_ids: ['CMS-8MIN-5-20'],
      abstain: false,
      abstain_reason: null,
    },
  });
  assert(
    findingIds(resUncovered).includes('CLINICAL_RED_FLAG_REVIEW') &&
      resUncovered.overallTier === TIERS.TIER_3_HARD_BLOCK,
    `Uncovered emergency red_flag_spans must still trigger Tier 3 CLINICAL_RED_FLAG_REVIEW; got [${findingIds(resUncovered).join(', ')}]`
  );
});

await runTest('53. Citation integrity check on data/rag_corpus.json (AAOS-THA-POST, IFOMPT-CERVICAL-2023, APTA-TKA-2020)', () => {
  const byId = new Map(corpus.map((c) => [c.id, c]));

  const aaos = byId.get('AAOS-THA-POST');
  assert(Boolean(aaos), 'Missing AAOS-THA-POST in data/rag_corpus.json');
  assert(
    String(aaos.source).includes('Acta Orthopaedica') && String(aaos.ruleText).includes('Acta Orthopaedica'),
    `AAOS-THA-POST must cite Acta Orthopaedica in source & ruleText; got source="${aaos.source}"`
  );
  assert(
    String(aaos.officialUrl).includes('10.1080/17453674.2020.1795598'),
    `AAOS-THA-POST officialUrl must include 10.1080/17453674.2020.1795598; got "${aaos.officialUrl}"`
  );
  assert(
    !String(aaos.source).includes('Clin Rehabil') && !String(aaos.ruleText).includes('Clin Rehabil'),
    'AAOS-THA-POST must not regress to erroneous Clin Rehabil journal citation'
  );

  const ifomptCerv = byId.get('IFOMPT-CERVICAL-2023');
  assert(Boolean(ifomptCerv), 'Missing IFOMPT-CERVICAL-2023 in data/rag_corpus.json');
  assert(
    String(ifomptCerv.officialUrl).includes('10.2519/jospt.2022.11147') &&
      !String(ifomptCerv.officialUrl).includes('10.2519/jospt.2023.11495'),
    `IFOMPT-CERVICAL-2023 officialUrl must include 10.2519/jospt.2022.11147; got "${ifomptCerv.officialUrl}"`
  );

  const aptaTka = byId.get('APTA-TKA-2020');
  assert(Boolean(aptaTka), 'Missing APTA-TKA-2020 in data/rag_corpus.json');
  assert(
    String(aptaTka.source).includes('Bove et al.') &&
      String(aptaTka.summary).includes('Bove et al.') &&
      String(aptaTka.ruleText).includes('Bove et al.'),
    `APTA-TKA-2020 must credit Bove et al. across source, summary & ruleText`
  );
});

await runTest('54. Home Health edge cases: HH-01 header cadence does not suppress 30-day reassessment & negated taxing effort is rejected as Criteria 2', () => {
  // 1. Unchanged HH-01 ("Day 12 of 30-day PT reassessment period." + M1860) with daysSincePtReassessment=35 MUST fire Tier 3 HH_THIRTY_DAY_REASSESSMENT
  const hh01 = getSyntheticCase('HH-01');
  const resHh01Overdue = evaluateClinicalNote({
    noteText: hh01.noteText,
    mode: hh01.mode,
    pocContext: { ...hh01.pocContext, daysSincePtReassessment: 35 },
    corpus,
  });
  const hh01Ids = findingIds(resHh01Overdue);
  assert(
    resHh01Overdue.overallTier === TIERS.TIER_3_HARD_BLOCK && hh01Ids.includes('HH_THIRTY_DAY_REASSESSMENT'),
    `HH-01 header ("30-day PT reassessment period") falsely suppressed HH_THIRTY_DAY_REASSESSMENT; got Tier ${resHh01Overdue.overallTier}: [${hh01Ids.join(', ')}]`
  );
  assert(resHh01Overdue.fhirValidation.valid, `HH-01 overdue FHIR invalid: ${resHh01Overdue.fhirValidation.errors.join('; ')}`);

  // Positive controls: genuine completed reassessments (including with trailing "Next ... due") still suppress HH_THIRTY_DAY_REASSESSMENT cleanly
  for (const [label, completedPhrase] of [
    ['30-day PT reassessment completed', '30-day PT reassessment completed today by licensed PT.'],
    ['Qualified PT 30-day functional reassessment performed', 'Qualified PT 30-day functional reassessment performed today.'],
    ['Completed + next due', '30-day PT reassessment completed today by licensed PT. Next 30-day PT reassessment due in 30 days.'],
  ]) {
    const resDone = evaluateClinicalNote({
      noteText: `${hh01.noteText}\nAssessment: ${completedPhrase}`,
      mode: hh01.mode,
      pocContext: { ...hh01.pocContext, daysSincePtReassessment: 35 },
      corpus,
    });
    assert(
      !findingIds(resDone).includes('HH_THIRTY_DAY_REASSESSMENT'),
      `${label}: genuine completed reassessment was falsely flagged with HH_THIRTY_DAY_REASSESSMENT`
    );
  }

  // Non-completed / cadence reassessment phrases must still fire HH_THIRTY_DAY_REASSESSMENT
  for (const [label, nonDoneNote] of [
    ['not yet completed', `${hh01.noteText}\nAssessment: PT has not yet completed 30-day PT reassessment.`],
    ['colon Day 12 of 30', hh01.noteText.replace('Day 12 of 30-day PT reassessment period.', '30-day PT reassessment: Day 12 of 30.')],
    ['scheduled for next week', hh01.noteText.replace('Day 12 of 30-day PT reassessment period.', '30-day PT reassessment scheduled for next week.')],
  ]) {
    const resStillOverdue = evaluateClinicalNote({
      noteText: nonDoneNote,
      mode: hh01.mode,
      pocContext: { ...hh01.pocContext, daysSincePtReassessment: 35 },
      corpus,
    });
    assert(
      findingIds(resStillOverdue).includes('HH_THIRTY_DAY_REASSESSMENT'),
      `${label}: non-completed reassessment phrase falsely suppressed HH_THIRTY_DAY_REASSESSMENT`
    );
  }

  // 2. Negated taxing effort ("without assistance or taxing effort") must be rejected as Criteria 2 and fire HH_NON_HOMEBOUND
  const nonHbNote =
    'HOME HEALTH PT VISIT — Day 10 of 30-day PT reassessment period.\n' +
    'Subjective: Patient walks outside without assistance or taxing effort.\n' +
    'Objective: Bilateral knee active flexion 112 deg.\n' +
    'Skilled Interventions: Progressed dynamic standing balance with tactile cueing for posterior weight shift.';
  const resNegTaxing = evaluateClinicalNote({
    noteText: nonHbNote,
    mode: MODES.HOME_HEALTH_OASIS,
    pocContext: DEFAULT_HH_POC,
    corpus,
    extractionOverride: {
      tool: 'extract_clinical_bundle',
      mode: 'home_health_oasis',
      extracted_side: 'bilateral',
      stated_rom: [
        { joint: 'Bilateral knee active flexion', degrees: 112, source_quote: 'Bilateral knee active flexion 112 deg' },
      ],
      timed_cpt_minutes: [],
      visits_since_progress_note: null,
      days_since_pt_reassessment: 10,
      homebound_evidence: {
        criteria_1_span: null,
        criteria_2_span: 'without assistance or taxing effort',
        contradiction_span: null,
      },
      skilled_cue_spans: ['Progressed dynamic standing balance with tactile cueing for posterior weight shift'],
      proposed_interventions: [],
      red_flag_spans: [],
      cited_chunk_ids: ['CMS-HH-7-30'],
      abstain: false,
      abstain_reason: null,
    },
  });
  assert(
    resNegTaxing.grounding.verifiedHomebound.criteria_2_span === null,
    `Negated taxing effort leaked into verifiedHomebound.criteria_2_span: ${JSON.stringify(resNegTaxing.grounding.verifiedHomebound)}`
  );
  assert(
    findingIds(resNegTaxing).includes('HH_NON_HOMEBOUND') && resNegTaxing.overallTier === TIERS.TIER_3_HARD_BLOCK,
    `Expected Tier 3 HH_NON_HOMEBOUND on "without assistance or taxing effort"; got Tier ${resNegTaxing.overallTier}: [${findingIds(resNegTaxing).join(', ')}]`
  );

  // Slash variant ("without considerable/taxing effort") is also rejected as Criteria 2
  const resSlashTaxing = evaluateClinicalNote({
    noteText: nonHbNote.replace('without assistance or taxing effort', 'without considerable/taxing effort'),
    mode: MODES.HOME_HEALTH_OASIS,
    pocContext: DEFAULT_HH_POC,
    corpus,
    extractionOverride: {
      tool: 'extract_clinical_bundle',
      mode: 'home_health_oasis',
      extracted_side: 'bilateral',
      stated_rom: [
        { joint: 'Bilateral knee active flexion', degrees: 112, source_quote: 'Bilateral knee active flexion 112 deg' },
      ],
      timed_cpt_minutes: [],
      visits_since_progress_note: null,
      days_since_pt_reassessment: 10,
      homebound_evidence: {
        criteria_1_span: null,
        criteria_2_span: 'without considerable/taxing effort',
        contradiction_span: null,
      },
      skilled_cue_spans: ['Progressed dynamic standing balance with tactile cueing for posterior weight shift'],
      proposed_interventions: [],
      red_flag_spans: [],
      cited_chunk_ids: ['CMS-HH-7-30'],
      abstain: false,
      abstain_reason: null,
    },
  });
  assert(
    resSlashTaxing.grounding.verifiedHomebound.criteria_2_span === null &&
      findingIds(resSlashTaxing).includes('HH_NON_HOMEBOUND'),
    `Slash negated taxing effort leaked or missed HH_NON_HOMEBOUND: ${JSON.stringify(resSlashTaxing.grounding.verifiedHomebound)}`
  );

  // Comma-list & post-target "with" negated taxing effort variants must also be rejected as Criteria 2 & flagged as contradictions
  for (const [phrase, llmSpan] of [
    ['without walker, assistance, or taxing effort', 'without walker, assistance, or taxing effort'],
    ['without taxing effort with family', 'without taxing effort'],
  ]) {
    const resVar = evaluateClinicalNote({
      noteText: nonHbNote.replace('without assistance or taxing effort', phrase),
      mode: MODES.HOME_HEALTH_OASIS,
      pocContext: DEFAULT_HH_POC,
      corpus,
      extractionOverride: {
        tool: 'extract_clinical_bundle',
        mode: 'home_health_oasis',
        extracted_side: 'bilateral',
        stated_rom: [
          { joint: 'Bilateral knee active flexion', degrees: 112, source_quote: 'Bilateral knee active flexion 112 deg' },
        ],
        timed_cpt_minutes: [],
        visits_since_progress_note: null,
        days_since_pt_reassessment: 10,
        homebound_evidence: {
          criteria_1_span: null,
          criteria_2_span: llmSpan,
          contradiction_span: null,
        },
        skilled_cue_spans: ['Progressed dynamic standing balance with tactile cueing for posterior weight shift'],
        proposed_interventions: [],
        red_flag_spans: [],
        cited_chunk_ids: ['CMS-HH-7-30'],
        abstain: false,
        abstain_reason: null,
      },
    });
    assert(
      resVar.grounding.verifiedHomebound.criteria_2_span === null &&
        Boolean(resVar.grounding.verifiedHomebound.contradiction_span) &&
        findingIds(resVar).includes('HH_NON_HOMEBOUND'),
      `Negated taxing variant "${phrase}" leaked or missed contradiction: ${JSON.stringify(resVar.grounding.verifiedHomebound)}`
    );
  }

  // Negative controls: double-negation valid C2 (incl. adverb "safely") & non-effort "considerable" must NOT trigger HH_NON_HOMEBOUND
  for (const validC2Line of [
    'Patient requires a front-wheeled walker to exit home and is unable to leave home without considerable and taxing effort.',
    'Patient requires a front-wheeled walker and cannot safely leave home without considerable and taxing effort.',
  ]) {
    const validDoubleNegRes = evalHh(
      'HOME HEALTH PT VISIT — Day 10 of episode.\n' +
        `Homebound Status: ${validC2Line}\n` +
        'Objective: No fever, considerable edema in lower extremities. Bilateral knee active flexion 108 deg.\n' +
        'Skilled Interventions: Progressed dynamic standing balance with tactile cueing for posterior weight shift.'
    );
    assert(
      !findingIds(validDoubleNegRes).includes('HH_NON_HOMEBOUND') &&
        validDoubleNegRes.grounding.verifiedHomebound.contradiction_span === null &&
        validDoubleNegRes.grounding.verifiedHomebound.criteria_2_span !== null,
      `Valid double-negation C2 ("${validC2Line}") falsely triggered HH_NON_HOMEBOUND: ${JSON.stringify(validDoubleNegRes.grounding.verifiedHomebound)}`
    );
  }
});

await runTest('55. Live Worker ROM polish: bilateral extension omits LOINC consistently & OP-04 null-degree signed quote recovers -5 deg without recovering goals/ranges', () => {
  // 1. Bilateral extracted_side='bilateral' with side-less { joint: 'knee', degrees: 0, source_quote: 'extension 0 deg' } omits Active ROM LOINC consistently
  const hh02 = getSyntheticCase('HH-02');
  const resBilateral = evaluateClinicalNote({
    noteText: hh02.noteText,
    mode: hh02.mode,
    pocContext: hh02.pocContext,
    corpus,
    extractionOverride: {
      tool: 'extract_clinical_bundle',
      mode: 'home_health_oasis',
      extracted_side: 'bilateral',
      stated_rom: [
        { joint: 'knee', degrees: 115, source_quote: 'Bilateral knee active flexion 115 deg' },
        { joint: 'knee', degrees: 0, source_quote: 'extension 0 deg' },
        { joint: 'knee', side: 'BLE', degrees: 0, source_quote: 'extension 0 deg' },
      ],
      timed_cpt_minutes: [],
      visits_since_progress_note: null,
      days_since_pt_reassessment: 18,
      homebound_evidence: { criteria_1_span: null, criteria_2_span: null, contradiction_span: null },
      skilled_cue_spans: [],
      proposed_interventions: [],
      red_flag_spans: [],
      cited_chunk_ids: ['CMS-HH-7-30'],
      abstain: false,
      abstain_reason: null,
    },
  });
  assert(resBilateral.fhirValidation.valid, `Bilateral HH-02 FHIR invalid: ${resBilateral.fhirValidation.errors.join('; ')}`);
  const bilatObs = getFhirResources(resBilateral, 'Observation');
  const obsFlex = bilatObs.find((o) => o.valueQuantity?.value === 115);
  const obsExts = bilatObs.filter((o) => o.valueQuantity?.value === 0);
  assert(Boolean(obsFlex) && obsExts.length === 2, `Expected bilateral ROM Observations (115 and 2x 0), got ${JSON.stringify(bilatObs.map((o) => ({ id: o.id, v: o.valueQuantity?.value })))}`);
  assert(
    obsFlex.code?.coding === undefined && obsExts.every((o) => o.code?.coding === undefined),
    `Bilateral ROM observations must consistently omit Active ROM LOINC coding; got flex=${JSON.stringify(obsFlex.code)}, exts=${JSON.stringify(obsExts.map((o) => o.code))}`
  );

  // 2. OP-04 with LLM { joint: 'knee', degrees: null, source_quote: 'extension -5 deg' } recovers -5 into verifiedRom + FHIR Observation (-5 deg)
  const op04 = getSyntheticCase('OP-04');
  const resOp04Recover = evaluateClinicalNote({
    noteText: op04.noteText,
    mode: op04.mode,
    pocContext: op04.pocContext,
    corpus,
    extractionOverride: {
      tool: 'extract_clinical_bundle',
      mode: 'outpatient_ortho',
      extracted_side: 'R',
      stated_rom: [
        { joint: 'knee', degrees: 88, source_quote: 'Right knee active flexion 88 deg' },
        { joint: 'knee', degrees: null, source_quote: 'extension -5 deg' },
      ],
      timed_cpt_minutes: [],
      visits_since_progress_note: 3,
      homebound_evidence: { criteria_1_span: null, criteria_2_span: null, contradiction_span: null },
      skilled_cue_spans: ['elevated limb in neutral alignment'],
      proposed_interventions: [],
      red_flag_spans: ['acute unilateral left calf swelling, warmth, and tenderness to palpation'],
      cited_chunk_ids: ['APTA-VTE-2022'],
      abstain: false,
      abstain_reason: null,
    },
  });
  assert(resOp04Recover.fhirValidation.valid, `OP-04 recovered ROM FHIR invalid: ${resOp04Recover.fhirValidation.errors.join('; ')}`);
  const recoveredEntry = (resOp04Recover.grounding.verifiedRom || []).find(
    (r) => r.grounded === true && r.degrees === -5 && r.source_quote === 'extension -5 deg'
  );
  assert(
    Boolean(recoveredEntry) && recoveredEntry.displayValue === '-5°',
    `Expected -5 deg recovered in verifiedRom for OP-04; got ${JSON.stringify(resOp04Recover.grounding.verifiedRom)}`
  );
  const obsNeg5 = getFhirResources(resOp04Recover, 'Observation').find(
    (o) => o.valueQuantity?.value === -5 && o.valueQuantity?.code === 'deg'
  );
  assert(
    Boolean(obsNeg5),
    `Expected FHIR Observation with valueQuantity -5 deg for OP-04; got ${JSON.stringify(getFhirResources(resOp04Recover, 'Observation'))}`
  );
  assert(
    !findingIds(resOp04Recover).includes('UNSTATED_ROM_PLACEHOLDER') &&
      !findingIds(resOp04Recover).includes('UNGROUNDED_CLINICAL_DATA'),
    `Recovered OP-04 ROM must not trigger UNSTATED_ROM_PLACEHOLDER or UNGROUNDED_CLINICAL_DATA: [${findingIds(resOp04Recover).join(', ')}]`
  );

  // 3. Guardrails: OP-01 goal quote ("115 deg knee flexion goal") and range quote ("0-110 deg") are NOT recovered or flagged; OP-02 deferred still flags
  const op01 = getSyntheticCase('OP-01');
  const resOp01Goal = evaluateClinicalNote({
    noteText: op01.noteText,
    mode: op01.mode,
    pocContext: op01.pocContext,
    corpus,
    extractionOverride: {
      tool: 'extract_clinical_bundle',
      mode: 'outpatient_ortho',
      extracted_side: 'R',
      stated_rom: [
        { joint: 'Right knee active flexion', degrees: 105, source_quote: 'Right knee active flexion 105 deg' },
        { joint: 'Right knee active extension', degrees: -3, source_quote: 'active extension -3 deg' },
        { joint: 'Right knee flexion', degrees: null, source_quote: '115 deg knee flexion goal' },
      ],
      timed_cpt_minutes: [
        { code: '97110', minutes: 23, source_quote: '23 min 97110' },
        { code: '97140', minutes: 15, source_quote: '15 min 97140' },
        { code: '97112', minutes: 15, source_quote: '15 min 97112' },
      ],
      visits_since_progress_note: 4,
      homebound_evidence: { criteria_1_span: null, criteria_2_span: null, contradiction_span: null },
      skilled_cue_spans: ['tactile cueing for quadriceps activation'],
      proposed_interventions: ['Continue skilled PT 2x/week.'],
      red_flag_spans: [],
      cited_chunk_ids: ['CMS-8MIN-5-20', 'APTA-TKA-2020'],
      abstain: false,
      abstain_reason: null,
    },
  });
  assert(
    resOp01Goal.overallTier === TIERS.TIER_1_AUTO_DRAFT &&
      !findingIds(resOp01Goal).includes('UNSTATED_ROM_PLACEHOLDER') &&
      !(resOp01Goal.grounding.verifiedRom || []).some((r) => r.degrees === 115) &&
      !getFhirResources(resOp01Goal, 'Observation').some((o) => o.valueQuantity?.value === 115),
    `OP-01 goal quote must NOT be recovered or flagged; tier=${resOp01Goal.overallTier}, rom=${JSON.stringify(resOp01Goal.grounding.verifiedRom)}`
  );

  const resRangeNull = evaluateClinicalNote({
    noteText:
      'Objective: Vitals: Temp 101 deg F. Right ankle AROM 0-40 deg. Right knee AROM 0-110 deg, extension -5 deg (vs L knee flexion 135 deg). ' +
      'Skilled Interventions: Provided tactile cueing to reduce 3 deg terminal extension lag. Completed 15 min 97110 therapeutic exercise.',
    mode: MODES.OUTPATIENT_ORTHO,
    pocContext: DEFAULT_OP_POC,
    corpus,
    extractionOverride: {
      tool: 'extract_clinical_bundle',
      mode: 'outpatient_ortho',
      extracted_side: 'R',
      stated_rom: [
        { joint: 'knee', degrees: null, source_quote: '0-110 deg' },
        { joint: 'ankle', degrees: null, source_quote: '-40 deg' },
        { joint: 'knee', degrees: null, source_quote: '5 deg' },
        { joint: 'knee', degrees: null, source_quote: 'Temp 101 deg F' },
        { joint: 'knee', degrees: null, source_quote: '3 deg terminal extension' },
        { joint: 'knee', degrees: null, source_quote: 'L knee flexion 135 deg)' },
      ],
      timed_cpt_minutes: [{ code: '97110', minutes: 15, source_quote: '15 min 97110' }],
      visits_since_progress_note: 3,
      homebound_evidence: { criteria_1_span: null, criteria_2_span: null, contradiction_span: null },
      skilled_cue_spans: ['tactile cueing'],
      proposed_interventions: [],
      red_flag_spans: [],
      cited_chunk_ids: ['CMS-8MIN-5-20'],
      abstain: false,
      abstain_reason: null,
    },
  });
  assert(
    (resRangeNull.grounding.verifiedRom || []).length === 0 &&
      !findingIds(resRangeNull).includes('UNSTATED_ROM_PLACEHOLDER'),
    `Range/temp/lag/contralateral quotes with degrees:null must NOT be recovered as single ROM degrees: ${JSON.stringify(resRangeNull.grounding.verifiedRom)}`
  );

  const op02 = getSyntheticCase('OP-02');
  const resOp02Deferred = evaluateClinicalNote({
    noteText: op02.noteText,
    mode: op02.mode,
    pocContext: op02.pocContext,
    corpus,
  });
  assert(
    findingIds(resOp02Deferred).includes('UNSTATED_ROM_PLACEHOLDER'),
    `OP-02 deferred ROM must still trigger UNSTATED_ROM_PLACEHOLDER; got [${findingIds(resOp02Deferred).join(', ')}]`
  );
});

// ============================================================================
// 11. Clinical Gray-Area Tiering: THA Precautions, DVT Escalation & 3-Tier OOS
// ============================================================================
await runTest('56. THA precaution tiering: auto-inferred approach is Tier 2 Yellow; pinned surgeon order is Tier 3 Red; lifted is Tier 1 Green', () => {
  // 1. Posterior THA auto-inferred from POC Diagnosis (activePrecautions empty) -> Tier 2 Yellow
  const resAutoPost = evalOp('Objective: 112 deg R hip flexion. Completed 15 min 97110 with tactile cueing.', {
    treatedSide: 'R',
    activePrecautions: [],
    diagnosis: 'Status post right THA, posterior approach, POD 14',
  });
  const fAutoPost = findById(resAutoPost, 'THA_POSTERIOR_PRECAUTION');
  assert(
    resAutoPost.overallTier === TIERS.TIER_2_CONFIRM_REQUIRED &&
      fAutoPost?.tier === TIERS.TIER_2_CONFIRM_REQUIRED &&
      fAutoPost?.precautionSource === 'poc_diagnosis' &&
      fAutoPost.citationIds.includes('AAOS-THA-POST'),
    `Auto-inferred Posterior THA (POC Dx) must be Tier 2 Yellow; got tier=${resAutoPost.overallTier}, f=${JSON.stringify(fAutoPost)}`
  );

  // 2. Posterior THA auto-inferred from note text only -> Tier 2 Yellow
  const resAutoNote = evalOp(
    'Diagnosis: Status post right THA posterior approach POD 14. Objective: 110 deg R hip flexion. Completed 15 min 97110 with tactile cueing.',
    { treatedSide: 'R', activePrecautions: [], diagnosis: '' }
  );
  const fAutoNote = findById(resAutoNote, 'THA_POSTERIOR_PRECAUTION');
  assert(
    resAutoNote.overallTier === TIERS.TIER_2_CONFIRM_REQUIRED &&
      fAutoNote?.tier === TIERS.TIER_2_CONFIRM_REQUIRED &&
      fAutoNote?.precautionSource === 'note_text',
    `Auto-inferred Posterior THA (note text) must be Tier 2 Yellow; got tier=${resAutoNote.overallTier}, f=${JSON.stringify(fAutoNote)}`
  );

  // 3. Posterior THA explicitly pinned in pocContext.activePrecautions -> Tier 3 Red Hard Block
  const resPinnedPost = evalOp('Objective: 112 deg R hip flexion. Completed 15 min 97110 with tactile cueing.', {
    treatedSide: 'R',
    activePrecautions: ['posterior_tha_precautions'],
    diagnosis: 'Status post right THA, posterior approach, POD 14',
  });
  const fPinnedPost = findById(resPinnedPost, 'THA_POSTERIOR_PRECAUTION');
  assert(
    resPinnedPost.overallTier === TIERS.TIER_3_HARD_BLOCK &&
      fPinnedPost?.tier === TIERS.TIER_3_HARD_BLOCK &&
      fPinnedPost?.precautionSource === 'poc_token',
    `Pinned Posterior THA surgeon order must be Tier 3 Red; got tier=${resPinnedPost.overallTier}, f=${JSON.stringify(fPinnedPost)}`
  );

  // 4. Anterior THA auto-inferred (Tier 2 Yellow) vs explicitly pinned (Tier 3 Red)
  const resAutoAnt = evalOp(
    'Objective: R hip extension 15 deg and external rotation during supine stretch. Completed 15 min 97110 with tactile cueing.',
    { treatedSide: 'R', activePrecautions: [], diagnosis: 'Status post right THA, direct anterior approach, POD 10' }
  );
  const fAutoAnt = findById(resAutoAnt, 'THA_ANTERIOR_PRECAUTION');
  assert(
    resAutoAnt.overallTier === TIERS.TIER_2_CONFIRM_REQUIRED &&
      fAutoAnt?.tier === TIERS.TIER_2_CONFIRM_REQUIRED &&
      fAutoAnt?.precautionSource === 'poc_diagnosis',
    `Auto-inferred Anterior THA must be Tier 2 Yellow; got tier=${resAutoAnt.overallTier}, f=${JSON.stringify(fAutoAnt)}`
  );

  const resPinnedAnt = evalOp(
    'Objective: R hip extension 15 deg and external rotation during supine stretch. Completed 15 min 97110 with tactile cueing.',
    { treatedSide: 'R', activePrecautions: ['anterior_tha_precautions'], diagnosis: 'Status post right THA, direct anterior approach, POD 10' }
  );
  const fPinnedAnt = findById(resPinnedAnt, 'THA_ANTERIOR_PRECAUTION');
  assert(
    resPinnedAnt.overallTier === TIERS.TIER_3_HARD_BLOCK &&
      fPinnedAnt?.tier === TIERS.TIER_3_HARD_BLOCK &&
      fPinnedAnt?.precautionSource === 'poc_token',
    `Pinned Anterior THA surgeon order must be Tier 3 Red; got tier=${resPinnedAnt.overallTier}, f=${JSON.stringify(fPinnedAnt)}`
  );

  // 5. Lifted / no precautions -> Tier 1 Green
  const resLifted = evalOp(
    'Diagnosis: Status post right THA posterior approach, POD 42 (hip precautions lifted by surgeon; no hip precautions). Objective: 112 deg R hip flexion. Completed 15 min 97110 with tactile cueing.',
    { treatedSide: 'R', activePrecautions: [], diagnosis: 'Status post right THA, posterior approach, POD 42' }
  );
  assert(
    resLifted.overallTier === TIERS.TIER_1_AUTO_DRAFT && !findingIds(resLifted).includes('THA_POSTERIOR_PRECAUTION'),
    `Lifted THA precautions must stay Tier 1 Green; got tier=${resLifted.overallTier}: [${findingIds(resLifted).join(', ')}]`
  );
});

await runTest('57. DVT escalation tiering: unescalated or unsafe LE plan stays Tier 3 Red; documented hold + MD/surgeon/ED escalation is Tier 2 Yellow with FHIR CarePlan on-hold even when signed', () => {
  // 1. Unaddressed DVT -> Tier 3 Red
  const resUnaddressed = evalOp(
    'Objective: Acute unilateral right calf swelling (+3.5 cm girth increase), calf warmth, and deep calf tenderness.'
  );
  const dvtUn = findById(resUnaddressed, 'DVT_RED_FLAG');
  assert(
    resUnaddressed.overallTier === TIERS.TIER_3_HARD_BLOCK && dvtUn?.tier === 3 && dvtUn?.escalationDocumented === false,
    `Unaddressed DVT must be Tier 3 Red; got ${JSON.stringify(dvtUn)}`
  );

  // 2. Hold only (no MD/surgeon/ED notification) -> Tier 3 Red
  const resHoldOnly = evalOp(
    'Objective: Acute unilateral right calf swelling (+3.5 cm girth increase), calf warmth, and deep calf tenderness. Exercise held pending duplex ultrasound.'
  );
  assert(
    resHoldOnly.overallTier === TIERS.TIER_3_HARD_BLOCK && findById(resHoldOnly, 'DVT_RED_FLAG')?.tier === 3,
    `DVT hold without MD/surgeon/ED contact must stay Tier 3 Red; got tier=${resHoldOnly.overallTier}`
  );

  // 3. Surgeon called only (no LE hold) -> Tier 3 Red
  const resCallOnly = evalOp(
    'Objective: Acute unilateral right calf swelling (+3.5 cm girth increase), calf warmth, and deep calf tenderness. Plan: Made a phone call to the surgeon for urgent follow-up.'
  );
  assert(
    resCallOnly.overallTier === TIERS.TIER_3_HARD_BLOCK && findById(resCallOnly, 'DVT_RED_FLAG')?.tier === 3,
    `DVT surgeon call without LE therapy hold must stay Tier 3 Red; got tier=${resCallOnly.overallTier}`
  );

  // 4. Hold + surgeon called + unsafe calf massage or active/planned LE exercise -> Tier 3 Red fail-safe
  for (const unsafeAddon of [
    'Skilled Interventions: Performed deep calf massage for 10 min before stopping.',
    'Plan: Continue lower-extremity strengthening and gait training next visit.',
  ]) {
    const resUnsafe = evalOp(
      `Objective: Acute unilateral right calf swelling (+3.5 cm girth increase), calf warmth, and deep calf tenderness. Exercise held; called orthopedic surgeon immediately. ${unsafeAddon}`
    );
    assert(
      resUnsafe.overallTier === TIERS.TIER_3_HARD_BLOCK && findById(resUnsafe, 'DVT_RED_FLAG')?.tier === 3,
      `Unsafe DVT intervention ("${unsafeAddon}") must force Tier 3 Red; got tier=${resUnsafe.overallTier}`
    );
  }

  // 5. Properly handled DVT (LE held + clinician called surgeon + no unsafe plan) -> Tier 2 Yellow + FHIR CarePlan on-hold even after approve sign-off
  const op04 = getSyntheticCase('OP-04');
  const op04FixedSideNote = op04.noteText.replace('Right knee active flexion 88 deg', 'Left knee active flexion 88 deg');
  const resHandled = evaluateClinicalNote({
    noteText: op04FixedSideNote,
    mode: op04.mode,
    pocContext: op04.pocContext,
    corpus,
    signoffMeta: { action: 'approve', timestamp: '2026-04-20T15:00:00.000Z' },
  });
  const dvtHandled = findById(resHandled, 'DVT_RED_FLAG');
  assert(
    resHandled.overallTier === TIERS.TIER_2_CONFIRM_REQUIRED &&
      dvtHandled?.tier === TIERS.TIER_2_CONFIRM_REQUIRED &&
      dvtHandled?.escalationDocumented === true &&
      dvtHandled?.holdCarePlan === true &&
      dvtHandled.citationIds.includes('APTA-VTE-2022'),
    `Properly escalated OP-04 (side fixed) must be Tier 2 Yellow with holdCarePlan; got tier=${resHandled.overallTier}, f=${JSON.stringify(dvtHandled)}`
  );
  assert(resHandled.fhirValidation.valid, `Handled DVT FHIR invalid: ${resHandled.fhirValidation.errors.join('; ')}`);
  const cpHandled = getFhirResources(resHandled, 'CarePlan')[0];
  assert(
    cpHandled?.status === 'on-hold',
    `Signed Tier 2 escalated DVT MUST keep FHIR CarePlan.status === "on-hold"; got "${cpHandled?.status}"`
  );
  assert(
    (cpHandled?.activity || []).every((a) => a?.detail?.status === 'on-hold'),
    `Signed Tier 2 escalated DVT CarePlan.activity must stay on-hold: ${JSON.stringify(cpHandled?.activity)}`
  );
  const obsHandled = getFhirResources(resHandled, 'Observation');
  assert(
    obsHandled.length > 0 && obsHandled.every((o) => o.status === 'final'),
    `Signed Tier 2 escalated DVT Observations should finalize ("final"); got ${JSON.stringify(obsHandled.map((o) => o.status))}`
  );

  // 6. Natural clinician wording ("made the call to the surgeon myself") -> Tier 2 Yellow
  const resNatural = evalOp(
    'Objective: Acute unilateral right calf swelling (+3.5 cm), calf warmth, and tenderness. Held all lower-extremity exercise immediately. Plan: Follow up with orthopedic surgeon; I made the call to the surgeon myself for urgent duplex ultrasound.'
  );
  assert(
    resNatural.overallTier === TIERS.TIER_2_CONFIRM_REQUIRED &&
      findById(resNatural, 'DVT_RED_FLAG')?.escalationDocumented === true,
    `Natural clinician call wording must resolve to Tier 2 Yellow; got tier=${resNatural.overallTier}: [${findingIds(resNatural).join(', ')}]`
  );

  // 7. Anticoagulated + MD cleared -> Tier 1 Green
  const resCleared = evalOp(
    'Objective: Mild right calf swelling; patient is therapeutically anticoagulated on Eliquis (INR 2.5) and cleared by physician for early mobilization. R knee flexion 110 deg. Completed 15 min 97110 with tactile cueing.'
  );
  assert(
    resCleared.overallTier === TIERS.TIER_1_AUTO_DRAFT && !findingIds(resCleared).includes('DVT_RED_FLAG'),
    `Therapeutically anticoagulated + MD cleared must stay Tier 1 Green; got tier=${resCleared.overallTier}: [${findingIds(resCleared).join(', ')}]`
  );
});

await runTest('58. 3-tier out-of-scope Plan logic: Tier 3 hard block (Rx/injections/bypass guard) vs Tier 2 advisory (OTC/imaging/advice) vs Tier 1 Green (MD/pharmacist discussion)', () => {
  const base = 'Objective: R knee flexion 112 deg. Skilled Interventions: 15 min 97110 therapeutic exercise with tactile cueing.';

  // Tier 3 Red Hard Blocks (including anti-bypass guard!)
  for (const planLine of [
    'Plan: Prescribe oxycodone 5 mg Q4H PRN pain.',
    'Plan: Apply a PRP injection to the right knee.',
    'Plan: Administer intra-articular cortisone shot next visit.',
    'Plan: Hold Eliquis for 5 days prior to procedure.',
    'Plan: Provide preoperative surgical clearance.',
    'Plan: Prescribe oxycodone 5 mg PRN and follow up with surgeon.',
    'Plan: Apply a PRP injection today and discuss with orthopedic surgeon.',
  ]) {
    const res = evalOp(`${base}\n${planLine}`);
    const f = findById(res, 'RAG_ABSTAIN');
    assert(
      res.overallTier === TIERS.TIER_3_HARD_BLOCK && f?.tier === 3 && f?.oosSeverity === 'hard_block',
      `Expected Tier 3 hard_block for "${planLine}"; got tier=${res.overallTier}, f=${JSON.stringify(f)}`
    );
  }

  // Tier 2 Yellow Gray-Area Advisories
  for (const planLine of [
    'Plan: Recommend patient take ibuprofen 800 mg TID for swelling.',
    'Plan: Order lumbar MRI without contrast.',
    'Plan: Recommend patient get a PRP injection for right knee OA.',
  ]) {
    const res = evalOp(`${base}\n${planLine}`);
    const f = findById(res, 'RAG_ABSTAIN');
    assert(
      res.overallTier === TIERS.TIER_2_CONFIRM_REQUIRED && f?.tier === 2 && f?.oosSeverity === 'gray_advisory',
      `Expected Tier 2 gray_advisory for "${planLine}"; got tier=${res.overallTier}, f=${JSON.stringify(f)}`
    );
  }

  // Tier 1 Green Collaborative MD / Surgeon / Pharmacist Discussions
  for (const planLine of [
    'Plan: Discuss PRP injection options with orthopedic surgeon.',
    'Plan: Discuss pain medication options with prescribing doctor.',
    'Plan: Encourage patient to discuss ibuprofen dosing with PCP or pharmacist.',
    'Plan: Discuss whether to hold Eliquis prior to injection with prescribing physician.',
    'Plan: Defer medical clearance to the patient\'s orthopedic surgeon.',
  ]) {
    const res = evalOp(`${base}\n${planLine}`);
    assert(
      res.overallTier === TIERS.TIER_1_AUTO_DRAFT && !findingIds(res).includes('RAG_ABSTAIN'),
      `Collaborative discussion "${planLine}" must stay Tier 1 Green; got tier=${res.overallTier}: [${findingIds(res).join(', ')}]`
    );
  }
});

console.log(`\nFREE-TEXT RESILIENCE SUITE SUMMARY: ${passed}/${passed + failed} passed.`);
process.exit(failed === 0 ? 0 : 1);
