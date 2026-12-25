# ClinicalGuard: Product Notes

David Beltramo, PT, DPT

I'm a physical therapist, not an engineer. I've spent 12+ years in outpatient ortho and home health, mostly charting in Epic. I designed the clinical workflows, Medicare rules, safety checks, and sample test notes in ClinicalGuard from what I've seen in clinic, and I used Claude Code to build the browser demo.

[Outpatient Ortho demo](https://davidbeltramo.github.io/clinicalguard-copilot/) · [Home Health demo](https://davidbeltramo.github.io/clinicalguard-copilot/?pack=home-health) · [README](README.md)

## The problem

AI scribes usually write nice sentences. Where they lose a clinician's trust is in the details: carrying forward a knee ROM that wasn't measured this visit, getting 8-Minute Rule units wrong, missing a post-op precaution, copy-pasting the wrong side, or flagging symptoms the patient actually denied. Each one is a patient safety problem or a Medicare audit problem, and the clinician is the one who has to catch it before signing.

I focused on two settings I know well. In outpatient ortho (Medicare Part B), that means timed CPT codes, 10th-visit Progress Reports, and post-op precautions. In Home Health (Medicare Part A), it means homebound status, skilled-need wording, and 30-day reassessments.

## What it checks

Safety
- Red flags like acute DVT, stroke signs, cauda equina, and joint infection after surgery
- Post-op precautions, for example a proposed 110° hip flexion stretch for a patient with posterior THA precautions
- Wrong side or wrong body part, like right knee ROM copy-pasted into a left TKA note
- Denied symptoms vs. active ones, and old history vs. what's happening today

Medicare and billing
- 8-Minute Rule math, including ties where 97140 and 97530 have the same leftover minutes (the clinician picks)
- Daily unit limits (MUE caps)
- Overdue 10th-visit Progress Reports in outpatient
- Missed 30-day reassessments and homebound contradictions in home health (like a patient driving to the grocery store 3x a week)

Note accuracy and privacy
- Every number and alert quotes the exact line in the note it came from, with a link to the CMS, APTA, or AAOS source
- ROM that wasn't measured shows as [NOT STATED IN VISIT] instead of a guess
- A privacy check spots names, birth dates, phone numbers, and similar details and locks the note until they're removed, before anything leaves your computer

## How the rules and the AI split the work

Fixed, predictable rules handle every safety check and all the billing math. The optional AI only helps read the note wording. If the AI makes up a number that isn't in the note, the rules catch it and throw it out. If the AI isn't available, the demo keeps working without it.

## How sign-off works

ClinicalGuard never signs, bills, diagnoses, or prescribes. The clinician always reviews and signs off.

| Level | Examples | What the clinician does |
| --- | --- | --- |
| Ready | No safety, billing, or privacy issues found | Reviews and signs |
| Needs a look | Unmeasured ROM, an 8-Minute Rule tie, weak skilled-need wording | Picks the code or confirms, then signs |
| Stop | Red flag, precaution conflict, overdue Progress Report, homebound conflict | Fixes the note, or overrides with a written reason |

If the plan includes something outside PT scope (stopping a blood thinner, prescribing, injection protocols), it gets flagged with a one-click option to rewrite it as a discussion with the MD.

## What it won't do

- Record visits or listen to audio
- Write anything back into an EHR
- Give medication, imaging, or injection advice
- Cover full OASIS scoring or areas like pelvic floor, vestibular, peds, or wound care

## How I'd roll it out

1. Run it quietly on 200+ consented, de-identified notes and compare its alerts to what clinicians actually signed.
2. Turn it on for a few pilot clinicians and log every edit and override, so I can see which alerts help and which are noise.
3. Once clinicians trust it, let clean signed notes pass straight through billing review and send only flagged notes to billing staff. Sign-off always stays with the clinician.

What I'd watch: no made-up measurements or minutes ever reaching a signed note, very few false alarms on normal notes, how often clinicians rewrite big chunks, time saved per follow-up note (goal of a few minutes), and whether clinicians are still using it after a few weeks.

## Where this stands

I tested it on 100 sample notes I wrote myself, including 45 normal notes that shouldn't trigger warnings, plus a batch of messy pasted notes. It hasn't touched live hospital charts. Real clinic use would need a signed HIPAA Business Associate Agreement (BAA) and a real EHR integration.
