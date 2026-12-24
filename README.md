# ClinicalGuard

[![CI](https://github.com/davidbeltramo/clinicalguard-copilot/actions/workflows/ci.yml/badge.svg)](https://github.com/davidbeltramo/clinicalguard-copilot/actions/workflows/ci.yml)

**A zero-PHI clinical note review prototype for physical therapy — built to separate deterministic clinical rules and billing math from LLM prose parsing.**

ClinicalGuard runs locally in the browser with zero external dependencies and covers **Outpatient Orthopedic PT (Medicare Part B)** and **Home Health PT (Medicare Part A)**. Instead of trusting a language model to do billing math or catch safety issues on its own, any optional LLM only extracts structured fields, while plain unit-tested JavaScript enforces PHI blocking, verbatim quote verification, Medicare 8-Minute Rule / Home Health G-code math, red-flag triage, post-op precautions, and HL7 FHIR R4 export.

**[Outpatient Ortho Demo](https://davidbeltramo.github.io/clinicalguard-copilot/)** · **[Home Health PT Demo](https://davidbeltramo.github.io/clinicalguard-copilot/?pack=home-health)** · **[DVT + Wrong-Side Case](https://davidbeltramo.github.io/clinicalguard-copilot/?case=OP-04)** · **[Blank PT Sandbox](https://davidbeltramo.github.io/clinicalguard-copilot/?case=blank)** · **[Product Spec](PRODUCT_SPEC.md)**

![ClinicalGuard Outpatient Ortho workspace showing OP-02 Posterior THA precaution hard block, 10th-visit Medicare Progress Report gate, live 35-minute CPT remainder tie-breaker, and unstated ROM placeholder](docs/clinicalguard-op02-desktop.png)

---

## Why I built this (and how)

After 12+ years practicing physical therapy, I know where AI scribes and documentation tools lose clinician trust quickly. It's rarely the narrative phrasing. It's carrying forward a range-of-motion measurement that wasn't actually taken that visit, getting Medicare 8-Minute Rule units wrong, missing a post-op precaution or a copy-pasted wrong side, or firing false red-flag alerts on symptoms the patient explicitly denied.

ClinicalGuard is a working prototype built around one core product rule: **don't let an LLM do math, invent measurements, or auto-sign a chart.** I designed the clinical workflows, safety tiers, Medicare rules, and synthetic edge cases from clinical practice, and used AI-assisted coding tools to build out the browser app, deterministic rule modules, and automated test suite.

---

## What to try in 60 seconds

Everything runs locally on synthetic data with no login or API key:

1. **[OP-02 · Posterior THA (default view)](https://davidbeltramo.github.io/clinicalguard-copilot/)** — Blocks a proposed 110° seated hip flexion stretch against active posterior hip precautions, flags an overdue 10th-visit Medicare Progress Report, marks deferred hip ROM as `[NOT STATED IN VISIT]`, and lets you break a 35-minute 8-Minute Rule tie (`97140` vs. `97530`) with live updates to the FHIR R4 bundle.
2. **[OP-04 · Acute DVT + wrong-side ROM](https://davidbeltramo.github.io/clinicalguard-copilot/?case=OP-04)** — Post-op left TKA with unilateral left calf swelling (Modified Wells 3) and erroneous copy-pasted right knee ROM. Holds the care plan and billing pending urgent DVT rule-out.
3. **[HH-02 · Home Health Part A conflict](https://davidbeltramo.github.io/clinicalguard-copilot/?pack=home-health)** — Flags a non-homebound contradiction (patient driving independently to errands 3x/week) alongside vague unskilled wording and a 30-day PT reassessment cadence bar.
4. **[Blank PT Sandbox](https://davidbeltramo.github.io/clinicalguard-copilot/?case=blank)** — Start from a clean empty note to paste or type your own synthetic PT text (precautions auto-detect from the Plan of Care diagnosis, plus optional one-click free-text stress tests; use [`/?pack=home-health&case=blank`](https://davidbeltramo.github.io/clinicalguard-copilot/?pack=home-health&case=blank) for Home Health).
5. **Live stress buttons (top of the visit note):** Click **Try PHI check** to see the pre-API PHI lock trigger and redact locally, or **Test hallucination catch** to inject a simulated bad LLM payload (fabricated ROM degrees, upcoded CPT minutes, and a fake CMS citation) and watch the grounding validator strip it out.

---

## How it works

```mermaid
flowchart LR
  subgraph IN["1. Pre-API PHI Guard"]
    direction TB
    NOTE["Visit Note + Plan of Care\nOutpatient Part B / Home Health Part A"]
    PHI{"12-Category PHI Check\nNote + POC · Client & Worker Parity\nHard Lock if PHI Present"}
  end

  subgraph PARSE["2. Parsing & Clinical Context"]
    direction TB
    PARSER["Section & ROM Parser\nSOAP / HH Sections · ROM Arcs"]
    CTX["Context Clause Analyzer\nNegation · History vs. Current\nContralateral & Clearing Screens"]
  end

  subgraph EXT["3. Guidelines & Extraction"]
    direction TB
    RAG["Mode-Isolated Guideline Lookup\n15 Public CMS / APTA / AAOS / HL7 Excerpts\nFail-Closed Abstention"]
    JSON["Structured JSON Extraction\nLocal Deterministic Default\nor Optional Cloudflare Worker"]
  end

  subgraph DET["4. Deterministic Clinical Rules"]
    direction TB
    SAFE["Safety & Anatomy Rules\n11 Red-Flag Domains · 10 Body Regions\nPrecautions · Laterality · POC Match"]
    BILL["Billing & Grounding Checks\nCMS 8-Min Rule + Ties + MUE\nHH Part A G-Codes · Verbatim Quotes"]
  end

  subgraph OUT["5. FHIR Export & Clinician Sign-Off"]
    direction TB
    FHIR["HL7 FHIR R4 Bundle\nCarePlan · Observation · Procedure\nDetectedIssue"]
    AUTH["Progressive Sign-Off Tiers\nTier 1 Ready · Tier 2 Confirm / CPT Tie\nTier 3 Hard Block (Override Rationale)"]
  end

  NOTE --> PHI
  PHI -- "PHI Matched (Blocked Locally)" --> AUTH
  PHI -- "Zero PHI" --> PARSE
  PARSER --> CTX
  CTX --> RAG --> JSON
  CTX --> SAFE
  JSON --> SAFE
  JSON --> BILL
  SAFE --> FHIR --> AUTH
  BILL --> FHIR
  SAFE --> AUTH
  BILL --> AUTH

  classDef slateCard fill:#FFFFFF,stroke:#0F172A,stroke-width:1.5px,color:#0F172A
  classDef tealCard fill:#F0FDFA,stroke:#0F766E,stroke-width:2px,color:#0F172A
  classDef amberCard fill:#FFFBEB,stroke:#B45309,stroke-width:1.8px,color:#0F172A
  classDef crimsonCard fill:#FEF2F2,stroke:#B91C1C,stroke-width:2.2px,color:#B91C1C

  class NOTE,PARSER,CTX,FHIR slateCard
  class RAG,BILL tealCard
  class JSON,AUTH amberCard
  class PHI,SAFE crimsonCard

  style IN fill:#F6F8FA,stroke:#CBD5E1,color:#0F172A
  style PARSE fill:#F6F8FA,stroke:#CBD5E1,color:#0F172A
  style EXT fill:#F6F8FA,stroke:#CBD5E1,color:#0F172A
  style DET fill:#F6F8FA,stroke:#CBD5E1,color:#0F172A
  style OUT fill:#F6F8FA,stroke:#CBD5E1,color:#0F172A
```

### Core modules (`core/` and `app/`)

* **Pre-API PHI guard (`core/phi_guard.js` & `eval/worker/index.js`):** Scans both the visit note and Plan of Care fields for 12 identifier types (SSN, MRN, DOB, MBI, phone, email, patient name, caregiver name, address, service date, age >89, URL/IP) before any optional network call can leave the browser. Excludes common false positives like provider NPIs, referring doctors, vitals, and orthopedic eponyms (Wells, Lachman, Trendelenburg, Borg). Active PHI triggers a non-overridable UI lock until redacted.
* **Section and context parsing (`core/clinical_parser.js`, `core/clinical_context.js`):** Splits SOAP and Home Health notes into sections, parses range-of-motion formats (AAOS arcs like `5-105°`, shoulder positioning, compound planes), and checks clause-level negation, past medical history, future goals, and contralateral comparisons so a denied symptom or old surgical history doesn't fire a false alert.
* **Mode-isolated guideline lookup (`core/rag_retriever.js`, `data/rag_corpus.json`):** Searches 15 public clinical and regulatory excerpts (CMS Medicare manuals, APTA, AAOS, MSIS, IFOMPT, AHA, HL7) with Outpatient Part B and Home Health Part A strictly isolated from each other. Fails closed (`chunks: []`) on out-of-scope medical requests like prescribing, injections, or imaging orders.
* **Verbatim grounding (`core/validators.js`, `core/authority.js`):** Checks extracted ROM numbers, CPT/G-code minutes, proposed interventions, and Homebound criteria directly against exact wording in the visit note. Catches sign flips (`+10°` vs. `-10°`), numbers accidentally pulled from CPT codes or pain scales, fabricated interventions/G-codes, and upcoded minutes. Unstated ROM renders as `[NOT STATED IN VISIT]` rather than guessing or carrying forward prior values.
* **Clinical safety, anatomy, and billing rules (`core/safety_engine.js`, `core/anatomy_graph.js`, `core/validators.js`):**
  * **11 high-acuity red-flag domains:** DVT (Modified Wells, plus an advisory on obsolete Homans sign), cardiopulmonary (PE/ACS/syncope/decompensated CHF), hemodynamic vitals (preserving 88–92% COPD SpO2 targets), prosthetic joint infection, stroke (BE-FAST), trauma on anticoagulants, cauda equina, cervical myelopathy/CAD, oncologic/vascular flags, and behavioral crisis.
  * **10-region anatomy & precaution checks:** Posterior/anterior THA precautions, weight-bearing limits, post-op protocols, laterality conflicts, and POC body-region mismatches (while recognizing valid referred neuro and regional-interdependence treatment).
  * **Medicare Part B & Part A billing math:** Exact CMS 8-Minute Rule across 14 timed CPT codes with interactive remainder-tie selection, daily MUE caps, Visit-10 Progress Report and PTA authorship gates (`CMS-OP-15-220.3`), Home Health Part A G-codes (`G0151`/`G0157`/`G0159`/`G2168`), 30-day PT reassessment checks (`42 CFR §409.44`), and two-criteria Homebound verification with permitted-absence protections.
* **Progressive authority & FHIR R4 output (`core/schemas.js`, `app/ui.js`):** Never auto-signs or auto-bills. Tier 1 notes still require clinician sign-off; Tier 2 requires resolving CPT ties and checking a confirmation box; Tier 3 hard blocks require either editing the note or logging a structured override reason and clinical rationale (`>= 12` chars). Exports a schema-validated HL7 FHIR R4 (`4.0.1`) `Bundle` (`Patient`, `CarePlan`, `Observation`, `Procedure`, `DetectedIssue`).

---

## Automated synthetic regression suite

To make sure rule changes don't silently break safety triage or create alert fatigue, the repo includes a 100-case synthetic test suite ([`eval/eval_scorecard.json`](eval/eval_scorecard.json)) runnable locally via `npm run eval` or inside the app's **Evals 100/100** modal.

*Note: These 100 cases are synthetic regression checks written to test edge cases and guardrails before changes ship—not a clinical validation study on real-world EHR notes. Within the 100-case suite, `94/100` cases test the local deterministic safety, billing, and FHIR boundary directly, while `6/100` inject simulated LLM `extractionOverride` payloads (`5` hostile/malformed outputs testing hallucination and schema rejection, plus `1` spoken-number dictation check), supplemented by adversarial override tests in `test:freetext` and live Worker extraction tests.*

| Test Category | Gate | Passed | Negative Controls | False Positives | Status |
| :--- | :---: | :---: | :---: | :---: | :---: |
| Grounding & anti-hallucination | P0 | 12 / 12 | 7 | 0 | PASS |
| Outpatient billing, 8-Min Rule & RCM | P0 | 14 / 14 | 8 | 0 | PASS |
| Home Health PT Part A & Medicare | P0 | 12 / 12 | 7 | 0 | PASS |
| Clinical red flags (sensitivity) | P0 | 12 / 12 | — | — | PASS |
| Clinical specificity & negation | P1 | 10 / 10 | 9 | 0 | PASS |
| Post-op precautions & laterality | P0 | 10 / 10 | 1 | 0 | PASS |
| POC region & interdependence | P1 | 8 / 8 | 5 | 0 | PASS |
| PHI guard & HIPAA parity | P0 | 10 / 10 | 3 | 0 | PASS |
| Guideline abstention & mode isolation | P1 | 6 / 6 | 2 | 0 | PASS |
| FHIR R4, error fallback & Worker security | P0 | 6 / 6 | 3 | 0 | PASS |
| **Total** | **P0 + P1** | **100 / 100** | **45** | **0** | **RELEASE_READY** |

Companion automated checks (`219/219` total across all 5 suites — `189/189` in `npm test` plus `30/30` in `eval:30`, enforced automatically via [`.github/workflows/ci.yml`](.github/workflows/ci.yml)):
* **6/6 mutation checks (`npm run test:mutants`):** Deliberately breaks six rules (`M1`–`M6`: false alarm injection, citation wipe, PHI bypass, +1 unit billing error, CPT grounding bypass, and Home Health G-code grounding bypass) to confirm the eval runner actually catches regressions instead of passing vacuously.
* **25/25 Worker & PHI parity tests (`npm run test:worker`):** Verifies the optional Cloudflare Worker rejects the exact same PHI patterns as the browser (`HTTP 422`), enforces nested POC and guideline-domain parity, normalizes numeric inputs cleanly, strips Home Health fields on Outpatient requests, enforces CORS and rate limits, and blocks invalid model paths.
* **58/58 free-text resilience & adversarial regression tests (`npm run test:freetext`):** Tests natural free-text clinical notes across all 11 red-flag domains, negation and conditional-education boundaries, pinned vs. auto-inferred THA precaution tiering, DVT escalation tiering with FHIR `CarePlan` hold, 3-tier out-of-scope Plan logic, hostile extraction overrides, FHIR status containment, and blank-sandbox edge cases.
* **30/30 baseline suite (`npm run eval:30`):** Earlier regression set maintained for backward compatibility (`30 / 30`).

---

## Scope, FDA Non-Device CDS alignment & production HIPAA path

### Intentional boundaries
* **Included:** Outpatient Orthopedic PT (Part B) and Home Health PT (Part A) documentation verification, synthetic FHIR R4 bundle generation, and local browser audit logging.
* **Intentionally out of scope:** Live ambient audio capture, EHR write-back, prescribing/injection/imaging guidance (triggers abstention), full OASIS-E2 skip-pattern or PDGM case-mix calculators, and specialty rule sets (ICU, pediatrics, pelvic floor, vestibular, wound care—flagged transparently via a scope notice rather than guessing).

### FDA §3060(a) Non-Device CDS alignment
ClinicalGuard is structured around the four statutory criteria for Non-Device Clinical Decision Support under the 21st Century Cures Act (§3060(a)):
1. Processes clinician-authored narrative text and Plan of Care metadata only (no signals or medical images).
2. Organizes measurements, billing time math, and public clinical/regulatory reference criteria.
3. Supports—never replaces—a licensed clinician's judgment (human sign-off is mandatory on every tier).
4. Surfaces the exact clickable source quote, billing formula, and public guideline citation behind every flag so a clinician can independently verify the basis.

### Demo vs. production HIPAA deployment

| Capability | Current Synthetic Browser Demo (`$0/mo`) | Production HIPAA Clinical Deployment |
| :--- | :--- | :--- |
| **PHI handling** | 12-category pattern guard blocking synthetic identifiers locally and on the optional Worker | Hybrid pattern + clinical NER de-identification (e.g., Presidio / Comprehend Medical) under HIPAA Safe Harbor or Expert Determination |
| **LLM inference** | Runs locally offline by default; optional Cloudflare Workers AI or Gemini BYOK | BAA-covered zero-data-retention inference (Vertex AI, Bedrock, Azure OpenAI, or Cloudflare Enterprise) over private egress |
| **Audit logging** | Browser `localStorage` (`clinicalguard_telemetry_v1`, 500-event cap) with JSON export | Server-side append-only audit ledger (`45 CFR §164.312(b)`), SSO/RBAC, and encryption in transit and at rest |
| **EHR integration** | Editable synthetic Plan of Care bar + downloadable FHIR R4 JSON | SMART on FHIR (`OAuth 2.0` / `OIDC`) launch inside an EHR (e.g., Epic, WebPT, or other ambulatory/rehab platforms) with US Core validation |

---

## Running locally

Requires Node.js (for tests) and Python or any static file server (to serve locally). Zero `npm install` step needed.

```bash
# Run the full test stack (189/189: 100 eval + 6 mutants + 25 Worker/PHI + 58 free-text)
# Strictly read-only on eval/eval_scorecard.json
npm test

# Individual suites:
npm run eval          # 100-case synthetic eval suite (read-only)
npm run eval:write    # 100-case eval suite + explicit refresh of eval/eval_scorecard.json
npm run test:mutants  # 6/6 mutation harness checks (M1-M6)
npm run test:worker   # 25/25 Worker & client-server PHI parity tests
npm run test:freetext # 58/58 free-text resilience & adversarial regression tests
npm run eval:30       # 30/30 legacy baseline regression suite (219/219 total with npm test)

# Serve the app locally at http://127.0.0.1:8788
npm run serve
```

### Demo URL parameters
* `/` — Outpatient Ortho (Part B), loads `OP-02`
* `/?pack=home-health` — Home Health PT (Part A), loads `HH-02`
* `/?case=blank` — Blank Outpatient PT sandbox (`/?pack=home-health&case=blank` for Home Health sandbox)
* `/?case=OP-04` — Deep-links directly to any preset (`OP-01`–`OP-04`, `HH-01`–`HH-03`, or `blank`)

### Optional Cloudflare Worker (`eval/worker/`)
The app works 100% offline by default. If you want to test live JSON-mode extraction through Cloudflare Workers AI (`Llama 3.1 8B` with `Gemma 4 26B` fallback) or a Gemini BYOK key (held in browser memory only):

```bash
cd eval/worker
npx wrangler deploy
```

Rate limiting (`12 req / 60s` per IP via `DEMO_RATE_LIMITER`) runs before body parsing or PHI scanning, and Worker observability logs/traces are disabled in [`eval/worker/wrangler.toml`](eval/worker/wrangler.toml).

---

## Privacy & clinical disclaimer

All sample cases and test fixtures in this repository are **100% synthetic** and derived exclusively from public CMS Medicare manuals, public APTA/AAOS/MSIS/IFOMPT/AHA clinical guideline summaries, and public HL7 FHIR R4 specifications. ClinicalGuard is a prototype for exploring clinical AI safety workflows—never enter real Protected Health Information (PHI) or rely on it for patient care.
