# ClinicalGuard: Product Notes

David Beltramo, PT, DPT

[Outpatient Ortho demo](https://davidbeltramo.github.io/clinicalguard-copilot/) · [Home Health demo](https://davidbeltramo.github.io/clinicalguard-copilot/?pack=home-health) · [README](README.md)

ClinicalGuard checks PT notes, including AI scribe drafts, for safety, Medicare, and accuracy problems before the therapist signs. The clinical side is mine: the workflows, Medicare rules, safety checks, and test scenarios come from 12+ years in outpatient ortho and home health, mostly charting in Epic. I used Claude Code to build the clickable demo. These notes cover who it's for, the calls I made, and how I'd test it with real clinicians.

## The problem and who it's for

AI scribes usually write nice sentences. They lose a clinician's trust in the details: carrying forward a knee ROM nobody measured this visit, getting 8-Minute Rule units wrong, missing a post-op precaution, copying the wrong side, or listing symptoms the patient denied. The PT has to catch every one of those before signing.

Those misses land on other desks too. Clinic leaders worry about patient safety and therapists burning out on chart review. Compliance and billing teams deal with Medicare denials, clawbacks, and rework. Scribe and EHR teams need clinicians to keep trusting the tool, or they quietly stop using it.

I focused on two settings I know well: outpatient ortho under Medicare Part B, and Home Health under Medicare Part A.

## What it checks

- Safety: posterior THA hip precautions, plus red flags like signs of a DVT, stroke, cauda equina, or a joint infection after surgery.
- Medicare and billing rules: 8-Minute Rule timed units, CPT 97140 vs. 97530 minutes, MUE caps, 10th-visit Progress Reports, homebound status, skilled-need wording, and 30-day reassessments.
- Note accuracy and privacy: unmeasured or carried-forward numbers, wrong-side mix-ups, denied symptoms showing up as present, and a demo check for patient details like names and birth dates.

Each alert links to the CMS, APTA, or AAOS source behind it.

## How sign-off works

| Level | What it means | What the PT does |
| :--- | :--- | :--- |
| Ready | No issues found | Review and sign |
| Needs a look | Worth a second glance, like unmeasured ROM, an 8-Minute Rule tie, or weak skilled-need wording | Fix it or confirm it's fine |
| Stop | A likely safety or Medicare problem, like hip flexion past 90° after a posterior THA | Fix it, or override with a written reason |

If a note drifts into medication, imaging, or injection advice, ClinicalGuard suggests rewording it as something to discuss with the patient's physician.

## Key product tradeoffs

1. **Three levels, not one alarm.** If everything blocks, clinicians tune it out. If it only warns quietly, real problems slip through. Three levels save the hard stops for the things that matter.
2. **Stops can be overridden with a written reason.** Real exceptions happen, like a surgeon clearing hip flexion past 90°. A permanent lockout would push PTs to work around the tool. The override log also shows me which rules are too noisy.
3. **Unmeasured ROM shows `[NOT STATED IN VISIT]`.** Guessing puts made-up numbers into a legal record. Hiding it leaves a gap nobody notices. The placeholder takes the PT a second to fill in or leave as is.
4. **Fixed rules handle safety and billing. AI only reads the wording.** Hip precautions and Medicare math have right answers that shouldn't change from one run to the next. The optional AI helps read how the note is written. If it invents something, the rules catch it and throw it out, and everything still works with the AI turned off.

## What I left out of v1

No audio recording, no writing back into the EHR, no medication, imaging, or injection advice, and no full OASIS scoring. Specialty packs like pelvic floor, vestibular, peds, and wound care aren't built yet.

## Where this belongs in a real clinic

ClinicalGuard works best inside the EHR or AI scribe a clinic already uses, not as one more tab a PT has to remember to open. Catching a problem at sign-off takes seconds. Catching it weeks later means a rework request or a denied claim.

For clinic leaders, that means fewer safety misses and less after-hours chart cleanup for therapists. For billing teams, it means fewer Medicare denials and less rework. For EHR and scribe companies, it helps clinicians keep trusting the AI drafts.

## How I'd roll it out and what I'd measure

1. Shadow test quietly on 200+ consented, de-identified past notes and compare its alerts to what clinicians actually signed.
2. Pilot with a small group of clinicians and log every edit and override, so we can see which alerts help and which are noise.
3. Once clinicians trust it, let clean signed notes move straight through billing review and send only flagged notes to billing staff. Sign-off always stays with the PT.

What I'd watch:

- 0 made-up measurements or CPT minutes reaching a signed note
- Under 5% false alarms on clean notes
- Override rate for each rule, to tune the noisy ones
- Target: 2–3 minutes saved per follow-up note
- Clinicians still using it weekly at 30 days

## Where this stands

I tested it on 100 sample notes I wrote, including 45 normal notes that shouldn't set off any warnings, plus messy pasted notes. It hasn't touched live hospital charts. Real clinic use would need a signed HIPAA Business Associate Agreement (BAA) and real EHR integration.
