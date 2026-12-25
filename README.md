# ClinicalGuard

Safety and Medicare checks for physical therapy notes.

I'm David Beltramo, a physical therapist (PT, DPT), not an engineer. I designed the clinical workflows, Medicare rules, safety checks, and sample test notes in ClinicalGuard from 12+ years in outpatient ortho and home health, and I used Claude Code to build the browser demo so people can click through it instead of reading about it.

It covers Outpatient Ortho PT (Medicare Part B) and Home Health PT (Medicare Part A). It runs in your browser with no login, and every note in it is made-up sample data.

[Outpatient Ortho demo](https://davidbeltramo.github.io/clinicalguard-copilot/) · [Home Health demo](https://davidbeltramo.github.io/clinicalguard-copilot/?pack=home-health) · [DVT + wrong-side case](https://davidbeltramo.github.io/clinicalguard-copilot/?case=OP-04) · [Blank note](https://davidbeltramo.github.io/clinicalguard-copilot/?case=blank) · [Product Notes](PRODUCT_SPEC.md)

![ClinicalGuard outpatient view flagging a posterior hip precaution conflict, an overdue 10th-visit Progress Report, an 8-Minute Rule tie, and hip ROM marked as not stated in the visit](docs/clinicalguard-op02-desktop.png)

## Why I built it

AI scribes are good at writing sentences. Where they lose clinicians is the small stuff that matters: a ROM number carried forward from last week, 8-Minute Rule units that don't add up, a missed hip precaution, a right knee copy-pasted into a left knee note, or an alert on a symptom the patient denied. I wanted to see what a tool would look like if it caught those things before the clinician signs, and showed exactly why.

## 4 things to try in 60 seconds

1. [Posterior hip replacement](https://davidbeltramo.github.io/clinicalguard-copilot/) (default view). It blocks a 110° seated hip flexion stretch against posterior THA precautions, flags an overdue 10th-visit Progress Report, marks unmeasured hip ROM as [NOT STATED IN VISIT], and asks you to break a 35-minute tie between 97140 and 97530.
2. [Acute DVT + wrong-side ROM](https://davidbeltramo.github.io/clinicalguard-copilot/?case=OP-04). A left TKA patient with new left calf swelling, plus right knee ROM copy-pasted by mistake. It puts exercise and billing on hold until the DVT is ruled out.
3. [Home Health conflict](https://davidbeltramo.github.io/clinicalguard-copilot/?pack=home-health). The patient drives to errands 3x a week, which contradicts homebound status, and the note says "tolerated gait training well" without showing skilled need. It also tracks the 30-day reassessment.
4. [Your own note](https://davidbeltramo.github.io/clinicalguard-copilot/?case=blank). Paste or type a made-up PT note. Click **Try privacy check** to watch it lock when a patient name or birth date shows up, or **Test AI mistake** to see it catch a made-up ROM number, padded CPT minutes, and a fake Medicare citation.

## How the rules and the optional AI split the work

Fixed, predictable rules handle all the safety checks and billing math. The optional AI only helps read the note wording. If the AI invents something that isn't in the note, the rules throw it out. If the AI is off or unavailable, everything still works.

Every alert quotes the exact line in the note it came from and links to the CMS, APTA, or AAOS source behind it. The privacy check looks for names, birth dates, phone numbers, and similar details before anything leaves your computer.

ClinicalGuard never signs, bills, diagnoses, or prescribes. The clinician always reviews and signs off, and has to write a reason to override a hard stop.

## How I tested it

I wrote 100 sample notes covering the situations I've run into in clinic: red flags, post-op precautions, wrong-side notes, 8-Minute Rule ties, Progress Reports, homebound problems, and privacy slips. 45 of them are normal notes that shouldn't trigger any warnings, because a tool that cries wolf gets ignored fast. I also tested messy notes pasted the way people actually type them. Every time I changed a rule, I reran all of them to make sure nothing else broke.

## Limits

- These are notes I wrote, not live hospital charts.
- The privacy check is a demo. Real clinic use would need a signed HIPAA Business Associate Agreement (BAA) and a real EHR integration.
- It doesn't record visits, write back into an EHR, or give medication, imaging, or injection advice.
- Specialty areas like pelvic floor, vestibular, peds, and wound care aren't covered yet.

Please don't enter real patient information. This is a demo for exploring safer AI note review, not a tool for patient care.

## Running locally

```bash
npm test        # rerun all the sample note checks
npm run serve   # open the demo at http://127.0.0.1:8788
```
