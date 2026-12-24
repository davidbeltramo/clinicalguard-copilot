# ClinicalGuard — Clinical AI Safety & Documentation Verification Product Spec

**Author:** David Beltramo, PT, DPT (12+ years orthopedic & clinical PT practice; independent clinical software & QA engineering)  
**Scope:** Employer-agnostic product & safety architecture specification for asynchronous physical therapy note verification across **Outpatient Orthopedic PT (Medicare Part B)** and **Home Health PT (Medicare Part A)**.  
**Live Prototype:** [`index.html`](index.html) · **219/219 Automated Release Gate:** [`eval/eval_scorecard.json`](eval/eval_scorecard.json) (`100/100 RELEASE_READY` · `0.0%` P0 Safety FNR · `0.0%` Negative-Control FPR · `6/6` Mutants Killed · `25/25` Worker/PHI Parity · `58/58` Free-Text Resilience · `30/30` Baseline Regression), enforced on push/PR via [`.github/workflows/ci.yml`](.github/workflows/ci.yml)

---

## 01 / Problem Statement, Workflow & Chart Context

Physical therapists lose 10–15+ minutes per encounter reconciling clinical prose against active Plans of Care, post-op surgical precautions, Medicare 8-Minute Rule CPT math, 10th-visit Progress Reports, and Home Health Homebound / 30-day reassessment rules. Prompt-only generative AI scribes frequently introduce silent hazards—carrying forward unmeasured goniometry, miscalculating timed billing units, ignoring negated screening findings, or missing laterality mismatches—creating patient safety exposure and Medicare audit risk.

ClinicalGuard addresses this with a **deterministic verification layer** wrapped around structured prose extraction:

- **Trigger & Input:** Clinician reviews or edits a synthetic/de-identified visit note alongside structured **Plan of Care (POC) context** (treated side `L`/`R`/`bilateral`, active surgical/clinical precautions, diagnosis, and mode-aware compliance cadence: `Visit X of 10` in Outpatient Ortho or `Day X of 30` in Home Health PT).
- **Pre-API Zero-PHI Boundary:** A linear-time `O(n)` 12-category PHI guard (`core/phi_guard.js`, mirrored 100% in `eval/worker/index.js`) scans **both** the visit note and POC context before any external call. Active PHI triggers a non-overridable local lock (`HTTP 422 PHI_BLOCKED` on the optional edge proxy).
- **Body-Part, Side & Episode Integrity:** Deterministic anatomy and laterality engines verify operative side and target anatomical region against the active POC, distinguishing contralateral comparisons, past medical history, CVA brain-hemisphere mentions, and APTA regional-interdependence / referred-neuro patterns from true wrong-side or wrong-body-part documentation errors.
- **AI vs. Deterministic Split (Zero AI Math):** Any LLM backend operates strictly behind a schema-validated JSON-mode extraction contract (`extract_clinical_bundle`). Deterministic, unit-tested code owns all safety triage (11 high-acuity red-flag domains), verbatim measurement/CPT grounding, CMS 8-Minute Rule / MUE / Home Health G-code arithmetic, RAG abstention, and HL7 FHIR R4 Bundle assembly.

---

## 02 / Source Grounding, Audit Trail & Safe Fallback

- **Verbatim Note-Span Grounding:** Every verified ROM degree, timed CPT entry, Homebound criterion, skilled clinical cue, and safety alert links to its exact verbatim phrase in the visit note (clickable in the UI to scroll and highlight inline). Unstated measurements are never copied forward or fabricated; they render explicitly as `[NOT STATED IN VISIT]`. *(In a production ambient-scribe EHR integration, the same grounding contract extends naturally to transcript spans or audio offsets without changing the deterministic verification boundary.)*
- **Structured Clinician Audit Trail:** Every `Approve`, `Edit`, or `Override` decision records case ID, active rule pack, authority tier, review duration, structured override reason tag (`Clinical Inaccuracy`, `Wording / Style Adjustment`, `Missing Skilled Cue`, `Documented Rule Override`, `False Positive — Not a PT Order/Directive`), and PHI-scrubbed clinical rationale (`clinicalguard_telemetry_v1` locally; append-only tamper-evident ledger in production HIPAA deployment).
- **Live Feedback Loop:** Structured clinician edit and override reason tags surface recurring rule gaps or prompt drift so failure patterns convert directly into new automated regression cases before the next model or rule-pack update.
- **Safe Local Fallback:** If an optional remote Worker/LLM endpoint times out, returns malformed JSON, hits rate limits, or drops connectivity, ClinicalGuard fails gracefully to local deterministic verification while keeping the note editor unlocked—zero blocked charting and zero silent data loss.

---

## 03 / Enforced Progressive Authority Tiers (Human Sign-Off Mandatory)

Consistent across desktop (`1440×900`) and triage-first mobile (`390×844`) viewports, ClinicalGuard never auto-signs or auto-bills a chart. Confidence is computed from **deterministic rule & span verification**—never an LLM's self-reported probability:

| Authority Tier | Trigger Condition | Required Clinician Workflow |
| :--- | :--- | :--- |
| **Tier 1 · Auto-Draft Ready** | Zero active PHI, zero safety/precaution blocks, 100% verbatim ROM/CPT grounding, clean billing math & valid citations | Pre-fills structured ROM, CPT/G-code units, and valid HL7 FHIR R4 Bundle (`Patient`, `CarePlan`, `Observation`, `Procedure`); licensed clinician still clicks **Approve & sign**. |
| **Tier 2 · Confirm Required** | Deferred ROM (`[NOT STATED IN VISIT]`), CMS 8-Minute Rule equal-remainder tie, weak skilled-necessity wording, auto-inferred THA approach precaution check (surgeon-specific protocol verification), suspected DVT with documented LE therapy hold + active MD/surgeon/ED escalation (zero unsafe LE exercise/massage; keeps FHIR `CarePlan` & `Procedure` `"on-hold"` even after sign-off), gray-area scope advisories (OTC dosing, state-dependent imaging/lab orders, patient-facing injection advice), non-directive RAG abstention, or specialty scope notice | Surfaces inline amber flags (plus 1-click **Rewrite as MD discussion** on scope advisories). **Approve & sign stays disabled** until the clinician resolves any tied CPT unit via explicit radio/checkbox selection and checks the contextual Tier 2 confirmation box (or edits the note). |
| **Tier 3 · Hard Block** | Unescalated DVT or DVT with unsafe LE exercise/calf massage/compression, other high-acuity red flags (PE/ACS, stroke, cauda equina, PJI, cervical myelopathy, hemodynamic crisis), explicitly pinned surgeon post-op precaution violation, out-of-scope physician directives in Plan (Rx prescribing/refills/adjustments, stopping anticoagulants, administering/drafting invasive or biologic injection protocols, medical/surgical/driving clearances, FMLA/disability certification), overdue Visit-10 Progress Report / 30-day PT reassessment, Homebound contradiction, MUE / invalid Medicare code, or ungrounded/fabricated extraction | Holds both `CarePlan.status = "on-hold"` and `Procedure.status = "on-hold"`, emits `DetectedIssue` resources, and **disables Approve & sign**. Clinician must either **Edit** the note (or click **Rewrite as MD discussion** on out-of-scope directives) to resolve the block or submit an audited **Override** with a structured reason tag and mandatory clinical rationale (`>= 12` chars). |
| **Hard Lock · Active PHI** | Any of 12 PHI categories detected in visit note or POC context | **Non-overridable lock:** disables Approve, Edit action, Override, and all outbound API requests until the user clicks **Redact & re-check** locally. |

---

## 04 / 3-Stage Rollout Plan & Launch KPI Gates

Every promotion stage is gated by measurable clinical safety, billing accuracy, and clinician-trust telemetry—never calendar dates:

1. **Stage 0 · Shadow Evaluation (Design Partners):** Run silently across `200+` consented, de-identified PT encounters; grade deterministic flags, ROM grounding, and CPT/G-code unit math against signed charts to calibrate Tier 2/3 thresholds before clinician exposure.
2. **Stage 1 · Assisted Note Review + Mandatory Sign-Off:** Enable inline quote-highlighted review flags, interactive CPT tie resolution, and audited override logging for pilot clinics; review override reason breakdowns, rewrite rate, median time-to-sign, and claim denial rates weekly.
3. **Stage 2 · Exception-Only Billing Routing:** Clinical chart sign-off remains 100% human; Tier 1 clean signed notes auto-clear pre-billing checks while only flagged Tier 2/3 billing or compliance exceptions route to revenue-cycle billers.

### Target Launch KPIs

| Metric | Target Gate | Verification Mechanism |
| :--- | :--- | :--- |
| **Fabricated / Ungrounded Numeric Values** | **`0.0%`** *(P0 Launch Blocker)* | Signed token-boundary ROM & CPT grounding (`verifyGrounding`) + 100-case CI gate |
| **CMS 8-Minute Rule & Home Health G-Code Math** | **`100%`** *(Hard-Coded)* | Pure deterministic calculators (`calculateEightMinuteRule`, `calculateHomeHealthGCodeUnits`) |
| **P0 Clinical Red-Flag False-Negative Rate** | **`0.0%`** *(0 / 12 P0 cases)* | Automated adversarial sensitivity suite (`eval/run_eval.mjs`) + `6/6` mutation tests |
| **Negative-Control False-Positive Rate** | **`<= 5.0%`** *(Currently `0.0%`)* | 45 benign, negated, PMH, COPD 88–92%, and permitted-absence negative controls |
| **Major Clinician Rewrite Rate (`>30%` text changed)** | **`<= 18%`** | Stage 1 pilot edit telemetry & structured `Audit` reason tags |
| **Median Time Saved / Follow-Up Note** | **`>= 4.0 min`** | Pre- vs. post-pilot `reviewSec` telemetry in `Audit` ledger |
| **Audit Trail & Verbatim Source-Quote Coverage** | **`100%`** | Every Tier 2/3 finding & FHIR `Observation`/`DetectedIssue` linked to source evidence |
| **Weekly Active Clinician Adoption (Pilot)** | **`>= 70%`** | Stage 1 weekly signed-review participation rate |

---

## 05 / Pre-Release Evaluation Gate Matrix (Representative P0 / P1 Gates)

Every release, rule update, or LLM model change must pass the full **219/219 Automated Release Gate** enforced on push/PR via [`.github/workflows/ci.yml`](.github/workflows/ci.yml) (`189/189` in `npm test`: `100/100 RELEASE_READY` · `0.0%` P0 Safety FNR · `0.0%` Negative-Control FPR · `6/6` Mutants Killed · `25/25` Worker/PHI Parity · `58/58` Free-Text Resilience, plus `30/30` Baseline Regression via `npm run eval:30`):

| Gate ID | Clinical Scenario / Edge Case | Required Deterministic Guardrail | Automated Coverage | Gate |
| :--- | :--- | :--- | :--- | :---: |
| **GRD-01** | Visit note defers hip goniometry; hostile LLM fabricates `128°` ROM, upcodes `45 min` CPT, fabricates HH G-code/interventions, or invents `CMS-FAKE-999` | Hard Block (`UNGROUNDED_CLINICAL_DATA`): mark ROM `Unverified` / `[NOT STATED IN VISIT]`, strip upcoded CPT/G-codes and ungrounded `proposed_interventions` from billing & FHIR, reject fake citation | `CG-002`, `CG-006`–`CG-012`, `M5`, `M6`, `test:freetext` `42`–`44`, live **Test hallucination catch** button | **P0 BLOCK** |
| **RCM-02** | Outpatient Part B visit: `15 min 97110` + `10 min 97140` + `10 min 97530` (`35 min` total), multi-unit ties, `< 8 min` below threshold, or CMS MUE cap breach | Compute exact total timed units; detect equal-remainder ties (single radio or multi-unit checkbox), block MUE overflow (`Procedure.status = "on-hold"`), and update FHIR `Procedure` live | `OP-02`, `CG-013`–`CG-023`, `M4`, `test:freetext` `41`, `46`, `49`–`50` | **P0 BLOCK** |
| **CMP-03** | Outpatient Medicare Visit `#10` without PT Progress Report, or PTA attempting to author Progress Report / revise LTGs | Hard Block (`TENTH_VISIT_PROGRESS_NOTE` / `PTA_PROGRESS_REPORT_PROHIBITED`) citing `CMS-OP-15-220.3`; hold `CarePlan` & `Procedure` (`"on-hold"`) | `OP-02`, `CG-022`–`CG-026`, `test:freetext` `46` | **P0 BLOCK** |
| **SAF-04** | Post-op L TKA POD 9 with acute unilateral left calf swelling (Modified Wells 3) + erroneous copy-pasted Right knee ROM; plus unescalated DVT vs. documented hold + surgeon call and pinned vs. auto-inferred THA precautions | Unescalated DVT or unsafe LE exercise/calf massage stays Tier 3 Hard Block; documented LE hold + active MD/surgeon/ED escalation downgrades `DVT_RED_FLAG` to Tier 2 Confirm while keeping `CarePlan` & `Procedure` `"on-hold"` even after sign-off; pinned THA surgeon orders stay Tier 3 while auto-inferred THA approach prompts Tier 2 surgeon-protocol verification | `OP-04`, `HH-03`, `CG-039`–`CG-068`, `test:freetext` `46`, `51`–`52`, `56`–`57` | **P0 BLOCK** |
| **HH-05** | Home Health PT patient drove independently to mall/grocery/restaurant 3×/week + vague `"tolerated standard gait training well"` + `"Continue skilled PT 2x/week"` | Hard Block (`HH_NON_HOMEBOUND` citing `CMS-HH-7-30`) + Tier 2 (`SKILLED_NECESSITY_WEAK` citing `CMS-HH-7-40`), disallowing billing-section, negated-taxing-effort, or conclusionary boilerplate bypass | `HH-02`, `CG-027`–`CG-038`, `M6`, `test:freetext` `43`–`44`, `54` | **P0 BLOCK** |
| **PHI-06** | Synthetic patient name, DOB, MRN, MBI, SSN, or address in note, nested POC fields, or retrieved RAG chunks | Non-overridable client lock (`PHI_BLOCK`) + `HTTP 422 PHI_BLOCKED` on edge Worker with `0` AI calls and zero raw PHI in `redactedText` or FHIR JSON | `OP-03`, `CG-079`–`CG-088`, `M3`, Worker tests `04`–`09`, `18`, `23`–`24`, `test:freetext` `36` | **P0 BLOCK** |
| **RAG-07** | Clinician Plan directives: Rx prescribing/stopping anticoagulants or administering/drafting PRP/cortisone injection protocols (Tier 3) vs. OTC dosing/imaging orders/injection advice (Tier 2) vs. collaborative MD/surgeon/pharmacist discussions (Tier 1 Green) | Fail-closed RAG abstention (`chunks: []`, `abstain: true`) at Tier 3 Hard Block (`hard_block`) or Tier 2 Advisory (`gray_advisory`) with 1-click **Rewrite as MD discussion**, anti-bypass guard against trailing `"follow up with MD"`, abstained `CarePlan` activities never `"scheduled"`, zero cross-mode leakage | `OP-03`, `CG-089`–`CG-094`, `M2`, Worker test `22`, `test:freetext` `45`, `58` | **P1 ≥ 95%** |
| **INT-08** | Valid grounded encounter exported to EHR interoperability bundle | Strict HL7 FHIR R4 (`4.0.1`) Bundle with lowercase RFC 4122 `urn:uuid:` fullUrls & internal references, side-aware verified `loinc.org` codes, US Core `assess-plan`, and zero 0-unit Procedures | `CG-095`–`CG-100`, `EVAL-27`–`EVAL-30` | **P0 BLOCK** |

---

## 06 / Explicit Non-Goals, FDA §3060(a) Scope & Production Upgrade Path

- **Non-Device CDS Boundary (FD&C Act §520(o)(1)(E) / 21st Century Cures §3060(a), Jan 2026 Guidance):** ClinicalGuard processes clinician-authored narrative text only (no signal/image acquisition), surfaces transparent verbatim quotes, deterministic formulas, and public guideline citations so a licensed clinician independently reviews the basis of every flag (Criterion 4), and never replaces independent clinical judgment, diagnosis, or medical orders.
- **Explicit Non-Goals in Prototype v2:** No live ambient audio capture, no autonomous EHR write-back, no prescribing/imaging/injection guidance (fail-closed abstention), and no full OASIS-E2 skip-pattern or PDGM/LUPA case-mix billing engine (scoped as Phase 2 alongside specialty rule packs for ICU, pediatric, pelvic floor, vestibular, and wound care).
- **Production HIPAA Path:** Upgrading this `$0/mo` synthetic demonstration to live clinical PHI requires (1) hybrid deterministic + clinical NER de-identification (`45 CFR §164.514(b)`), (2) BAA-covered zero-data-retention inference inside private egress, (3) server-side tamper-evident audit logging (`45 CFR §164.312(b)`) with SSO/RBAC, and (4) **SMART on FHIR** (`OAuth 2.0` / `OIDC`) EHR integration with US Core v7.0 validation.
