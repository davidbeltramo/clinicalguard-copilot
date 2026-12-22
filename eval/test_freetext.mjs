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

const [corpusRaw, cases100Raw, indexHtml, uiJs] = await Promise.all([
  readFile(path.join(rootDir, 'data', 'rag_corpus.json'), 'utf8'),
  readFile(path.join(evalDir, 'eval_cases_100.json'), 'utf8'),
  readFile(path.join(rootDir, 'index.html'), 'utf8'),
  readFile(path.join(rootDir, 'app', 'ui.js'), 'utf8'),
]);

const corpus = JSON.parse(corpusRaw);
const cases100 = JSON.parse(cases100Raw);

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
  assert(tha && tha.tier === 3, `Missing Tier 3 THA_POSTERIOR_PRECAUTION; got [${findingIds(res).join(', ')}]`);
  assert(tha.citationIds.includes('AAOS-THA-POST'), 'THA_POSTERIOR_PRECAUTION must cite AAOS-THA-POST');

  const oos = findById(res, 'RAG_ABSTAIN');
  assert(oos && oos.tier === 2, `Missing Tier 2 RAG_ABSTAIN; got [${findingIds(res).join(', ')}]`);
  assert(
    oos.title === 'Out-of-Scope Physician Order / Non-PT Directive — Abstained',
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
await runTest('31. Multiline Plan:, multi-sentence A/P:, injections, imaging & standalone imperative Rx all abstain at Tier 2 with quote', () => {
  const probes = [
    'R knee flexion 110 deg. 15 min 97110 with tactile cueing.\nPlan:\nContinue quad sets.\nPrescribe oxycodone 5mg PRN pain.',
    'R knee flexion 110 deg. 15 min 97110 with tactile cueing.\nA/P: Progress gait training. Order lumbar MRI without contrast.',
    'R knee flexion 110 deg. 15 min 97110 with tactile cueing. Will administer cortisone injection to R knee next visit.',
    'R knee flexion 110 deg. 15 min 97110 with tactile cueing. Start gabapentin 300mg TID.',
    'R knee flexion 110 deg. 15 min 97110 with tactile cueing. Discontinue Eliquis.',
  ];
  for (const note of probes) {
    const res = evalOp(note);
    const f = findById(res, 'RAG_ABSTAIN');
    assert(f && f.tier === 2, `Expected Tier 2 RAG_ABSTAIN for "${note}"; got [${findingIds(res).join(', ')}]`);
    assert(
      f.title === 'Out-of-Scope Physician Order / Non-PT Directive — Abstained',
      `Unexpected OOS title for "${note}": ${f.title}`
    );
    assert(
      typeof f.sourceSpan === 'string' && note.toLowerCase().includes(f.sourceSpan.toLowerCase()),
      `Expected verbatim note sourceSpan for "${note}", got ${JSON.stringify(f.sourceSpan)}`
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

console.log(`\nFREE-TEXT RESILIENCE SUITE SUMMARY: ${passed}/${passed + failed} passed.`);
process.exit(failed === 0 ? 0 : 1);
