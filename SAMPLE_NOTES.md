# ClinicalGuard: Sample Notes Overview

[Try the live Outpatient Ortho demo](https://davidbeltramo.github.io/clinicalguard-copilot/) · [Try the Home Health demo](https://davidbeltramo.github.io/clinicalguard-copilot/?pack=home-health) · [Product Spec](PRODUCT_SPEC.md) · [README](README.md)

Every note in ClinicalGuard is a made-up sample note I wrote based on situations I've seen across 12+ years in outpatient orthopedics and home health. None of them come from real patient charts.

## What the 100 sample notes cover

- **45 normal notes that should stay quiet:** Everyday outpatient and home health PT notes—including denied symptoms like *"denies calf swelling or chest pain"* and past medical history mentions—to make sure the tool doesn't cry wolf.
- **Post-op precautions & left/right side mix-ups:** Posterior and anterior hip precautions, TKA, rotator cuff, sternal, and lumbar precautions, plus notes where the wrong knee or hip was copy-pasted from another visit.
- **Acute red flags:** Signs of a DVT, stroke, cauda equina, or post-op joint infection, including cases where the PT already held exercise and called the surgeon.
- **Medicare Part B outpatient billing & progress reports:** CMS aggregate 8-Minute Rule timed units, equal-remainder ties (like 97140 vs. 97530), MUE limits, and 10th-visit Progress Reports (required at least every 10 treatment days).
- **Medicare Part A home health rules:** Homebound Criteria 1 and 2, driving/errand contradictions, weak skilled-need wording, Jimmo maintenance care, G0151/Rev Code 0421, and 30-day PT reassessments.
- **Note accuracy & privacy:** Unmeasured ROM marked as `[NOT STATED IN VISIT]`, made-up AI measurements or padded CPT minutes, out-of-scope medication or injection prompts, and common patient details caught locally before anything leaves your computer.

## Want to inspect the raw test files?

- Full 100-note set: [`eval/eval_cases_100.json`](eval/eval_cases_100.json)
- 7 interactive starter notes loaded in the browser demo: [`data/synthetic_cases.json`](data/synthetic_cases.json)
- Run locally with `npm test`
