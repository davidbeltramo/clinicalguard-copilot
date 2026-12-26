/**
 * ClinicalGuard Copilot — Anatomical Knowledge Graph, Precaution Registry & Entity Laterality Engine
 * Pure standard ES Module (Zero external dependencies; identical execution in Node.js and modern browsers).
 *
 * Exports (Frozen v2 Contract):
 *   - ANATOMICAL_REGIONS
 *   - REFERRED_NEURO_EDGES
 *   - REGIONAL_INTERDEPENDENCE_EDGES
 *   - evaluatePrecautions(parsedDoc, analyzedClauses, pocContext, extraction)
 *   - evaluateLaterality(parsedDoc, analyzedClauses, pocContext, extraction)
 *   - detectPocRegionMismatch(parsedDoc, analyzedClauses, extraction, pocContext, grounding)
 */

import { TIERS, MODES } from './schemas.js';
import { isSpanNegatedInClause } from './clinical_context.js';

// ============================================================================
// 1. ANATOMICAL KNOWLEDGE GRAPH (10 Canonical Regions + Clinical Adjacency)
// ============================================================================

export const ANATOMICAL_REGIONS = Object.freeze([
  Object.freeze({
    id: 'knee',
    label: 'Knee',
    pocRe:
      /\b(?:tka|tkr|uka|total\s+knee|unicompartmental\s+knee|knee|patellofemoral|pfps|patella(?:r)?|menisc(?:us|ectomy|al)|acl|aclr|pcl|mcl|lcl|tibiofemoral|tibial\s+plateau|tibia(?:l)?|femur|femoral)\b/i,
    clinicalRe:
      /\b(?:knee|tka|tkr|uka|patella(?:r)?|patellofemoral|quad(?:riceps)?\s+sets?|quadriceps|quads?|heel\s+slides?|terminal\s+knee\s+extension|\btke\b|vmo|vastus\s+medialis|menisc(?:us|ectomy|al)|acl|aclr|step[\s-]?ups?|step[\s-]?downs?|slr|straight\s+leg\s+raises?|tibiofemoral|tibial\s+plateau|tibia(?:l)?|femur|femoral)\b/i,
    jointRe: /\b(?:knee|patellofemoral|patella(?:r)?|tibiofemoral)\b/i,
  }),
  Object.freeze({
    id: 'hip',
    label: 'Hip',
    pocRe:
      /\b(?:tha|thr|total\s+hip|hip|hemiarthroplasty|acetabular|femoroacetabular|fai|gtps|gluteal\s+tendinopathy|trochanter(?:ic)?|femur|femoral)\b/i,
    clinicalRe:
      /\b(?:hip|tha|thr|hemiarthroplasty|trochanter(?:ic)?|acetabular|glute(?:us|al|s)?|piriformis|clamshells?|femoroacetabular|femur|femoral|iliopsoas)\b/i,
    jointRe: /\b(?:hip|acetabular|femoroacetabular)\b/i,
  }),
  Object.freeze({
    id: 'ankle_foot',
    label: 'Ankle / Foot',
    pocRe:
      /\b(?:ankle|achilles|plantar\s+fasci(?:itis|opathy)|subtalar|talocrural|foot\s+(?:fracture|sprain|pain|surgery|drop)|hindfoot|midfoot|forefoot|calcane(?:al|us)|metatarsal|tibia(?:l)?|fibula(?:r)?|malleol(?:us|ar)|gastrocnemius|soleus)\b/i,
    clinicalRe:
      /\b(?:ankle|subtalar|talocrural|dorsiflexion|plantarflexion|achilles|foot|gastrocnemius|gastroc|soleus|calf|heel\s+(?:drop|raise)s?|plantar\s+fascia|windlass|intrinsic\s+foot|tibia(?:l)?|fibula(?:r)?|peroneal|tibialis)\b/i,
    jointRe: /\b(?:ankle|subtalar|talocrural|achilles|foot|gastrocnemius|soleus|calf)\b/i,
  }),
  Object.freeze({
    id: 'shoulder',
    label: 'Shoulder',
    pocRe:
      /\b(?:tsa|rtsa|tsr|rtsr|rcr|total\s+shoulder|reverse\s+shoulder|shoulder|rotator\s+cuff|glenohumeral|adhesive\s+capsulitis|frozen\s+shoulder|subacromial(?:\s+impingement)?|shoulder\s+impingement|acromioclavicular|slap\s+tear|bankart|shoulder\s+labral|glenoid\s+labr(?:um|al)|humer(?:us|al)|biceps\s+tendin(?:itis|opathy)|scapular\s+dyskinesis)\b/i,
    clinicalRe:
      /\b(?:shoulder|tsa|rtsa|tsr|rcr|rotator\s+cuff|glenohumeral|scapula(?:r)?|subacromial|deltoid|scaption|supraspinatus|infraspinatus|subscapularis|pendulums?|codman|pulley\s+elevation|wand\s+(?:elevation|external\s+rotation|\ber\b)|overhead\s+reach|(?<!\b(?:hip|knee|tibial|femoral)\s+)(?:external|internal)\s+rotation)\b/i,
    jointRe: /\b(?:shoulder|glenohumeral|rotator\s+cuff|scapula(?:r)?|subacromial|scaption)\b/i,
  }),
  Object.freeze({
    id: 'elbow',
    label: 'Elbow',
    pocRe:
      /\b(?:elbow|epicondylitis|epicondylalgia|tennis\s+elbow|golfer'?s\s+elbow|olecranon|cubital|radial\s+head|ucl\s+(?:tear|sprain|reconstruction))\b/i,
    clinicalRe:
      /\b(?:elbow|epicondylitis|epicondylalgia|olecranon|cubital|radial\s+head|wrist\s+extensors?|wrist\s+flexors?|common\s+extensor)\b/i,
    jointRe: /\b(?:elbow|epicondylitis|epicondylalgia|olecranon|cubital)\b/i,
  }),
  Object.freeze({
    id: 'wrist_hand',
    label: 'Wrist / Hand',
    pocRe:
      /\b(?:wrist|carpal\s+tunnel|\bcts\b|distal\s+radius|radiocarpal|tfcc|de\s+quervain|scaphoid|metacarpal|phalang(?:eal|es)|hand\s+(?:fracture|surgery|pain|therapy|injury)|thumb\s+(?:cmc|sprain|pain)|finger\s+(?:fracture|tendon|flexor|extensor)|forearm\s+(?:fracture|orif|pain))\b/i,
    clinicalRe:
      /\b(?:wrist|carpal|radiocarpal|hand|forearm|pronation|supination|radial\s+deviation|ulnar\s+deviation|grip\s+(?:strength|dynamometry|training)|median\s+nerve|phalen|tinel|thumb|finger|intrinsic\s+hand|tendon\s+glides?)\b/i,
    jointRe: /\b(?:wrist|carpal|radiocarpal|hand|forearm)\b/i,
  }),
  Object.freeze({
    id: 'cervical',
    label: 'Cervical Spine',
    pocRe:
      /\b(?:cervical|neck\s+(?:pain|strain|sprain|radiculopathy|fusion|stenosis)|whiplash|cervicogenic|torticollis|c[1-7]\s*[-/]\s*c?[1-7]|c[1-8]\s+radiculopathy)\b/i,
    clinicalRe:
      /\b(?:cervical|neck|upper\s+trapezius|deep\s+neck\s+flexor|\bdnf\b|chin\s+tucks?|spurling|cervicogenic|suboccipital|levator\s+scapulae|c[1-7]\s*[-/]\s*c?[1-7])\b/i,
    jointRe: /\b(?:cervical|neck)\b/i,
  }),
  Object.freeze({
    id: 'thoracic',
    label: 'Thoracic Spine',
    pocRe:
      /\b(?:thoracic|mid[\s-]?back|t[1-9]\d?\s*[-/]\s*t?[1-9]\d?|rib\s+(?:dysfunction|fracture|pain)|scheuermann|kyphosis|costovertebral|costotransverse)\b/i,
    clinicalRe:
      /\b(?:thoracic|mid[\s-]?back|t[1-9]\d?\s*[-/]\s*t?[1-9]\d?|rib\s+(?:dysfunction|mobilization|pain)|thoracolumbar|open[\s-]?book|foam\s+roll(?:er)?\s+extension|periscapular)\b/i,
    jointRe: /\b(?:thoracic|mid[\s-]?back)\b/i,
  }),
  Object.freeze({
    id: 'lumbar',
    label: 'Lumbar Spine',
    pocRe:
      /\b(?:lumbar|low\s+back|\blbp\b|lumbosacral|sciatica|l[1-5]\s*[-/]\s*(?:l[1-5]|s1)|l[1-5]\s+(?:disc|radiculopathy|stenosis|fusion|spondylolisthesis)|tlif|plif|alif|microdiscectomy|laminectomy|cauda\s+equina|spondylolisthesis|lumbar\s+stenosis|disc\s+(?:herniation|bulge|protrusion|extrusion)|\bhnp\b)\b/i,
    clinicalRe:
      /\b(?:lumbar|low\s+back|\blbp\b|lumbosacral|paraspinal|core\s+stabilization|transverse\s+abdominis|multifidus|(?<!\b(?:cervical|thoracic)\s+)spine|(?<!\b(?:cervical|thoracic)\s+)spinal|pelvic\s+(?:tilt|neutral|stabilization|stability)|press[\s-]?ups?|mckenzie|\breil\b|centralization|bird[\s-]?dog|dead\s+bug|bridg(?:e|ing)|slr|straight\s+leg\s+raise|slump|disc\s+herniation|\bhnp\b|stenosis|piriformis)\b/i,
    jointRe: /\b(?:lumbar|low\s+back|lumbosacral)\b/i,
  }),
  Object.freeze({
    id: 'pelvis_sij',
    label: 'Pelvis / SIJ',
    pocRe:
      /\b(?:sacroiliac|\bsij\b|\bsi\s+joint\b|pelvic\s+girdle|pelvic\s+pain|pelvis\s+(?:fracture|pain|dysfunction)|pubic\s+symphysis|sacral|sacrum|coccydynia|coccyx)\b/i,
    clinicalRe:
      /\b(?:sacroiliac|\bsij\b|\bsi\s+joint\b|pelvic|pelvis|sacral|sacrum|buttock|laslett|thigh\s+thrust|faber|gaenslen|distraction\s+test|compression\s+test|sacral\s+thrust|pubic\s+symphysis)\b/i,
    jointRe: /\b(?:sacroiliac|\bsij\b|\bsi\s+joint\b|pelvis|pelvic|sacral)\b/i,
  }),
]);

/**
 * Neurogenic referral graph: spinal radiculopathy / disc / stenosis diagnoses legitimately
 * include distal referred symptoms, neurodynamic tests, and distal nerve-interface interventions.
 * Enforced uniformly across Objective, Interventions, and Subjective sections.
 */
export const REFERRED_NEURO_EDGES = Object.freeze({
  lumbar: Object.freeze({
    triggerRe:
      /\b(?:radiculopathy|sciatica|nerve\s+root|disc\s+(?:herniation|bulge|protrusion|extrusion|degeneration)|\bhnp\b|stenosis|spondylolisthesis|foraminal|neurogenic\s+claudication|l[1-5]\s*[-/]\s*(?:l[1-5]|s1))\b/i,
    exemptRegions: Object.freeze(['hip', 'knee', 'ankle_foot', 'pelvis_sij']),
  }),
  cervical: Object.freeze({
    triggerRe:
      /\b(?:radiculopathy|nerve\s+root|disc\s+(?:herniation|bulge|protrusion|extrusion|degeneration)|\bhnp\b|stenosis|foraminal|brachial\s+plex|c[4-8]\s*[-/]\s*c?[5-8]|c[4-8]\s*[-/]\s*t1)\b/i,
    exemptRegions: Object.freeze(['shoulder', 'elbow', 'wrist_hand', 'thoracic']),
  }),
});

/**
 * APTA Clinical Practice Guideline kinetic-chain Regional Interdependence adjacency map.
 * Adjacent regions are clinically compatible when the primary POC region is affirmatively
 * acknowledged anywhere in Subjective, Objective (including deferred ROM), or Interventions.
 */
export const REGIONAL_INTERDEPENDENCE_EDGES = Object.freeze({
  knee: Object.freeze(['hip', 'ankle_foot']),
  hip: Object.freeze(['knee', 'lumbar', 'pelvis_sij']),
  ankle_foot: Object.freeze(['knee']),
  lumbar: Object.freeze(['hip', 'thoracic', 'pelvis_sij']),
  cervical: Object.freeze(['thoracic', 'shoulder']),
  shoulder: Object.freeze(['cervical', 'thoracic']),
  thoracic: Object.freeze(['cervical', 'shoulder', 'lumbar']),
  pelvis_sij: Object.freeze(['lumbar', 'hip']),
  elbow: Object.freeze(['wrist_hand', 'shoulder']),
  wrist_hand: Object.freeze(['elbow']),
});

// ============================================================================
// 2. SHARED NORMALIZATION, CLAUSE & CONTEXT HELPERS
// ============================================================================

const PMH_INLINE_RE =
  /\b(?:pmh|psh|past\s+medical\s+history|surgical\s+history|history\s+of|prior\s+(?:[a-z]+\s+){0,4}(?:pain|injury|rehab|surgery|replacement|arthroplasty|tka|tha|tsa|rcr|orif|fracture|tear)|years?\s+ago|months?\s+ago\s*,?\s*(?:now\s+)?resolved|pre[\s-]?op(?:erative)?\s+(?:baseline|rom|flexion|extension))\b/i;

const CLEARING_SCREEN_RE =
  /\b(?:clearing\s+screen|screen(?:ing)?(?:\s+(?:arom|prom|rom|exam|clear))?|wnl|within\s+normal\s+limits|pain[\s-]?free|cleared|unremarkable|normal\s+(?:limits|rom|arom|prom)|full\s+and\s+pain[\s-]?free|negative\s+(?:screen|provocation))\b/i;

const CONTRASTIVE_PIVOT_RE =
  /\b(?:but|however|although|though|yet|except|whereas|violat(?:ed|ing|ion)|demonstrated|performed|exceeded|attempted|instead)\b/i;

const EDUCATION_OR_AVOIDANCE_RE =
  /\b(?:avoid(?:s|ed|ing)?|educat(?:ed|ing|ion)\s+(?:patient|pt|on|to)\s+(?:avoid|maintain|not|prevent|precaution)|instruct(?:ed|ing)?\s+(?:patient|pt)?\s*(?:to\s+avoid|not\s+to|on\s+avoiding)|precaution(?:s)?\s+(?:reviewed|re[\s-]?educat(?:ed|ion)|educat(?:ed|ion)|include|instruct(?:ed|ion)|to\s+avoid|against)|maintain\s+(?:hip\s+flexion\s*(?:<=|≤|<)|neutral|precaution)|limit\s+(?:hip|knee|shoulder)\s+flexion|no\s+(?:hip\s+flexion|adduction|internal\s+rotation|crossing|bending|twisting|lifting|active|arom|weight[\s-]?bearing|fwb)|do\s+not|don'?t|never|restrict(?:ed|ing)?|prohibit(?:ed|ing)?|prevent(?:ing)?|refrain\s+from)\b/i;

const STRICT_DENIAL_PREFIX_RE =
  /\b(?:no|not|never|denies|denied|deny|negative(?:\s+(?:for|on))?|without|w\/o|absent|free\s+of|ruled\s+out)\b/i;

const LIFECYCLE_LIFTED_RE =
  /\b(?:(?:(?:posterior|anterior|anterolateral|sternal|blt|hip|tha|shoulder|rcr|tsa|weight[\s-]?bearing|movement|motion)\s+){0,3}precautions?\s+(?:have\s+been\s+|were\s+|are\s+|now\s+)?(?:lifted|discontinued|cleared|removed|ended|expired|off|no\s+longer\s+(?:in\s+effect|required|needed|active))|(?:lifted|discontinued|removed|cleared(?:\s+(?:from|of))?|without|no|no\s+longer\s+(?:on|requiring|under))\s+(?:(?:all|any|active|the|his|her|their)\s+){0,2}(?:(?:(?:posterior|anterior|anterolateral|sternal|blt|hip|tha|shoulder|rcr|tsa|movement|motion|post[\s-]?op)\s+){0,3}precautions?|(?:posterior|anterior|anterolateral|sternal|blt|hip|tha|shoulder|rcr|tsa|movement|motion|post[\s-]?op)\s+restrictions?)|selective\s+(?:hip\s+)?precautions?)\b/gi;

const LIFECYCLE_EXPLICIT_DISCONTINUED_RE =
  /\b(?:(?:(?:posterior|anterior|anterolateral|sternal|blt|hip|tha|shoulder|rcr|tsa|weight[\s-]?bearing|movement|motion)\s+){0,3}precautions?\s+(?:have\s+been\s+|were\s+|are\s+|now\s+)?(?:lifted|discontinued|cleared|removed|ended|expired|no\s+longer\s+(?:in\s+effect|required|needed|active))|(?:lifted|discontinued|removed|cleared(?:\s+(?:from|of))?)\s+(?:(?:all|any|active|the|his|her|their)\s+){0,2}(?:(?:(?:posterior|anterior|anterolateral|sternal|blt|hip|tha|shoulder|rcr|tsa|movement|motion|post[\s-]?op)\s+){0,3}precautions?|(?:posterior|anterior|anterolateral|sternal|blt|hip|tha|shoulder|rcr|tsa|movement|motion|post[\s-]?op)\s+restrictions?))\b/gi;

const LIFECYCLE_FUTURE_GUARD_RE =
  /\b(?:until|pending|prior\s+to|before|not\s+yet|awaiting|unless|barring)\b[^.,;\n]{0,28}$/i;

const WB_CLEARED_RE =
  /\b(?:cleared\s+(?:for|to)\s+(?:fwb|wbat|full\s+weight[\s-]?bearing)|progressed\s+to\s+(?:fwb|wbat|full\s+weight[\s-]?bearing)|weight[\s-]?bearing\s+(?:restrictions?|precautions?)\s+(?:have\s+been\s+|were\s+|are\s+)?(?:lifted|cleared|discontinued|removed)|now\s+(?:fwb|wbat))\b/gi;

/**
 * Safely calls clinical_context.js isSpanNegatedInClause while guarding against
 * out-of-range arguments.
 */
function checkSpanNegated(clauseText, matchIndex, matchLength) {
  if (!clauseText) return false;
  try {
    if (isSpanNegatedInClause(clauseText, matchIndex, matchLength)) return true;
  } catch {
    // Defensive guard only; local negation fallback below still runs.
  }
  return false;
}

/**
 * Checks whether an avoidance / patient-education / negation cue precedes a span
 * within the same polarity segment (stopping at contrastive/action pivots).
 */
function isNegatedOrEducatedInClause(clauseText, matchIndex, matchLength) {
  if (checkSpanNegated(clauseText, matchIndex, matchLength)) return true;
  const before = clauseText.slice(0, matchIndex);
  // Reset scope after any contrastive/action pivot ("avoided X, however performed Y")
  const pivotParts = before.split(CONTRASTIVE_PIVOT_RE);
  const activeBefore = pivotParts[pivotParts.length - 1] || '';
  if (EDUCATION_OR_AVOIDANCE_RE.test(activeBefore)) return true;

  const after = clauseText.slice(matchIndex + matchLength, matchIndex + matchLength + 24);
  if (/^\s*(?:is|was|were|are|:|-)?\s*(?:absent|negative|denied|avoided|prohibited|restricted|not\s+performed|held)\b/i.test(after)) {
    return true;
  }
  return false;
}

/**
 * Lighter denial-only check used for anatomical presence & laterality extraction so
 * active therapeutic cues like "maintain right hip neutral rotation" or "limit knee valgus"
 * still register as treating that limb/region, while true denials ("denies left shoulder pain")
 * are excluded.
 */
function isStrictlyDeniedInClause(clauseText, matchIndex, matchLength) {
  const before = clauseText.slice(0, matchIndex);
  const pivotParts = before.split(CONTRASTIVE_PIVOT_RE);
  const activeBefore = pivotParts[pivotParts.length - 1] || '';
  // Mask harmless equipment phrases ("without assistance", "without cane")
  const cleanedBefore = activeBefore.replace(
    /\bwithout\s+(?:assistance|assistive\s+device|walker|cane|crutches|aid|relief|improvement|raised\s+seat(?:\s+cushion)?|sock\s+aid)\b/gi,
    ' '
  );
  if (STRICT_DENIAL_PREFIX_RE.test(cleanedBefore)) return true;
  const after = clauseText.slice(matchIndex + matchLength, matchIndex + matchLength + 20);
  if (/^\s*(?:is|was|were|are|:|-)?\s*(?:absent|negative|denied|ruled\s+out)\b/i.test(after)) {
    return true;
  }
  return false;
}

/**
 * Normalizes a parsedDoc argument so callers passing either the full clinical_parser
 * output or a raw/partial object are handled gracefully.
 */
function normalizeDoc(parsedDoc) {
  if (typeof parsedDoc === 'string') {
    const cleanText = parsedDoc.replace(/\*\*|__/g, '');
    return {
      rawText: parsedDoc,
      normalizedText: parsedDoc,
      cleanText,
      sections: fallbackParseSections(cleanText),
      sectionOrder: [],
    };
  }
  const rawText = String(parsedDoc?.rawText ?? parsedDoc?.normalizedText ?? parsedDoc?.cleanText ?? '');
  const cleanText = String(parsedDoc?.cleanText ?? parsedDoc?.normalizedText ?? rawText).replace(/\*\*|__/g, '');
  const sections =
    parsedDoc?.sections && typeof parsedDoc.sections === 'object'
      ? {
          diagnosis: String(parsedDoc.sections.diagnosis ?? ''),
          subjective: String(parsedDoc.sections.subjective ?? ''),
          objective: String(parsedDoc.sections.objective ?? ''),
          interventions: String(parsedDoc.sections.interventions ?? ''),
          assessment: String(parsedDoc.sections.assessment ?? ''),
          plan: String(parsedDoc.sections.plan ?? ''),
          homebound: String(parsedDoc.sections.homebound ?? ''),
          pmh: String(parsedDoc.sections.pmh ?? ''),
          billing: String(parsedDoc.sections.billing ?? ''),
          unlabeled: String(parsedDoc.sections.unlabeled ?? ''),
        }
      : fallbackParseSections(cleanText);
  return { rawText, normalizedText: String(parsedDoc?.normalizedText ?? rawText), cleanText, sections };
}

/**
 * Minimal fallback section splitter used only when a caller omits parsedDoc.sections.
 */
function fallbackParseSections(text) {
  const sections = {
    diagnosis: '',
    subjective: '',
    objective: '',
    interventions: '',
    assessment: '',
    plan: '',
    homebound: '',
    pmh: '',
    billing: '',
    unlabeled: '',
  };
  const expanded = String(text ?? '').replace(
    /(?<=[.!?;])\s+(?=(?:Primary\s+Diagnosis|Diagnosis|Dx|Subjective|S|HPI|Objective|O|Exam|Skilled\s+Interventions?|Interventions?|Treatment(?:\s+Notes)?|Daily\s+Treatment|Tx|Rx|Proposed\s+Interventions?(?:\s*\/\s*Plan)?|Timed\s+CPT\s+Minutes|Assessment\s*\/\s*Plan|Assessment|Plan|A|P|Homebound\s+Status|Clinician\s+Request(?:\s*\/\s*Proposed\s+Intervention)?|PMH|PSH|Past\s+Medical\s+History|Surgical\s+History)\s*:)/gi,
    '\n'
  );
  let current = 'unlabeled';
  for (const rawLine of expanded.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const hm = line.match(
      /^(Primary\s+Diagnosis|Diagnosis|Dx|Subjective|S|HPI|Objective|O|Exam|Skilled\s+Interventions?|Interventions?|Treatment(?:\s+Notes)?|Daily\s+Treatment|Tx|Rx|Proposed\s+Interventions?(?:\s*\/\s*Plan)?|Timed\s+CPT\s+Minutes|Assessment\s*\/\s*Plan|Assessment|Plan|A|P|Homebound\s+Status|Clinician\s+Request(?:\s*\/\s*Proposed\s+Intervention)?|PMH|PSH|Past\s+Medical\s+History|Surgical\s+History|Hx)\s*:\s*(.*)$/i
    );
    if (hm) {
      const key = hm[1].toLowerCase().replace(/\s*\/\s*/g, '/').replace(/\s+/g, ' ').trim();
      const rest = hm[2].trim();
      if (key === 'diagnosis' || key === 'primary diagnosis' || key === 'dx') current = 'diagnosis';
      else if (key === 'subjective' || key === 's' || key === 'hpi') current = 'subjective';
      else if (key === 'objective' || key === 'o' || key === 'exam') current = 'objective';
      else if (key === 'assessment/plan' || key === 'assessment' || key === 'a') current = 'assessment';
      else if (key === 'plan' || key === 'p' || key.startsWith('proposed intervention') || key.startsWith('clinician request')) current = 'plan';
      else if (key === 'homebound status') current = 'homebound';
      else if (key === 'timed cpt minutes') current = 'billing';
      else if (key === 'pmh' || key === 'psh' || key === 'past medical history' || key === 'surgical history' || key === 'hx') current = 'pmh';
      else current = 'interventions';
      if (rest) sections[current] += (sections[current] ? ' ' : '') + rest;
    } else {
      sections[current] += (sections[current] ? ' ' : '') + line;
    }
  }
  return sections;
}

/**
 * Returns analyzedClauses when supplied; otherwise builds minimal fallback clause records
 * from parsedDoc.sections so functions remain resilient in isolated unit tests.
 */
function getClauses(doc, analyzedClauses) {
  if (Array.isArray(analyzedClauses) && analyzedClauses.length > 0) {
    return analyzedClauses;
  }
  const out = [];
  for (const [section, body] of Object.entries(doc.sections)) {
    if (!body) continue;
    for (const part of body.split(/(?<=[.!?;])\s+|\r?\n+/)) {
      const text = part.trim();
      if (!text) continue;
      const isPmh = section === 'pmh' || PMH_INLINE_RE.test(text);
      const isPlan = section === 'plan' || section === 'assessment' || /\b(?:goals?|stg|ltg|next\s+(?:visit|session)|propose(?:d)?)\b/i.test(text);
      out.push({
        text,
        section,
        polarity: 'affirmed',
        temporality: isPmh ? 'historical' : isPlan ? 'plan_or_goal' : 'current',
        experiencer: /\b(?:uninvolved|unaffected|contralateral|non[\s-]?operative)\b/i.test(text)
          ? 'contralateral_comparison'
          : 'patient_involved',
        isClearingScreen: CLEARING_SCREEN_RE.test(text),
      });
    }
  }
  return out;
}

function normalizeSide(val) {
  const s = String(val ?? '').trim().toLowerCase();
  if (s === 'l' || s === 'left' || s === 'lt' || s === 'lt.') return 'L';
  if (s === 'r' || s === 'right' || s === 'rt' || s === 'rt.') return 'R';
  if (s === 'bilateral' || s === 'b/l' || s === 'bl') return 'bilateral';
  return 'unclear';
}

function getOppositeSide(side) {
  if (side === 'L') return 'R';
  if (side === 'R') return 'L';
  return null;
}

function parsePrecautionTokens(raw) {
  if (Array.isArray(raw)) {
    return raw.map((x) => String(x ?? '').trim()).filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) {
    return raw
      .split(/[,;\n]+/)
      .map((x) => x.trim())
      .filter(Boolean);
  }
  return [];
}

function matchRegionByToken(token) {
  const s = String(token ?? '').trim();
  if (!s) return null;
  for (const r of ANATOMICAL_REGIONS) {
    if (r.jointRe.test(s)) return r;
  }
  return null;
}

function resolvePocDiagnosisAndRegions(pocContext, doc) {
  const rawCtxDiag = String(pocContext?.diagnosis ?? '').trim();
  const cleanCtxDiag = rawCtxDiag
    .split(/\b(?:pmh|psh|past\s+medical\s+history|history\s+of)\b/i)[0]
    .trim();
  const ctxRegions = cleanCtxDiag
    ? ANATOMICAL_REGIONS.filter((r) => r.pocRe.test(cleanCtxDiag))
    : [];

  let rawNoteDiag = String(doc.sections.diagnosis ?? '').trim();
  if (!rawNoteDiag) {
    const m = doc.cleanText.match(/\b(?:Primary\s+Diagnosis|Diagnosis|Dx)\s*:\s*([^\n]+)/i);
    if (m) rawNoteDiag = m[1].trim();
  }
  const cleanNoteDiag = rawNoteDiag
    .split(/\b(?:pmh|psh|past\s+medical\s+history|history\s+of)\b/i)[0]
    .trim();
  const noteDiagRegions = cleanNoteDiag
    ? ANATOMICAL_REGIONS.filter((r) => r.pocRe.test(cleanNoteDiag))
    : [];

  if (ctxRegions.length > 0) {
    return {
      pocRegions: ctxRegions,
      pocDiagLabel: rawCtxDiag,
      fromContext: true,
      noteDiagText: rawNoteDiag,
      noteDiagRegions,
    };
  }
  return {
    pocRegions: noteDiagRegions,
    pocDiagLabel: rawNoteDiag,
    fromContext: false,
    noteDiagText: rawNoteDiag,
    noteDiagRegions,
  };
}

/**
 * Strips inline contralateral comparisons, cerebral hemisphere lesion prefixes,
 * and incidental non-diagnostic "bilateral" phrases (walker support, calf girth,
 * bilateral hip hinge) while replacing with equal-length spaces so offsets stay stable.
 */
function maskWithSpaces(text, regex) {
  return String(text ?? '').replace(regex, (m) => ' '.repeat(m.length));
}

const CEREBRAL_LESION_RE_1 =
  /\b(?:left|right|Lt\.?|Rt\.?|(?<![0-9])L\.?(?!\d)|(?<![0-9])R\.?(?!\d))\s+(?:(?:mca|aca|pca|cerebral|hemispheric|hemisphere|cortical|subcortical|frontal|parietal|temporal|occipital|frontoparietal|basal\s+ganglia|internal\s+capsule|thalamic|brainstem|pontine|medullary|cerebellar|carotid|vertebral)\s+){0,2}(?:cva|stroke|infarct(?:ion)?|hemorrhage|ich|tbi|aneurysm|lesion|mca|aca|pca|hemisphere)\b/gi;

const CEREBRAL_LESION_RE_2 =
  /\b(?:cva|stroke|infarct(?:ion)?|hemorrhage)\s+(?:of\s+(?:the\s+)?)?(?:left|right|Lt\.?|Rt\.?|(?<![0-9])L\.?(?!\d)|(?<![0-9])R\.?(?!\d))\s+(?:mca|aca|pca|cerebral|hemisphere|cortex)\b/gi;

const CONTRALATERAL_PAREN_RE =
  /\(\s*(?:compared\s+(?:to|with)|vs\.?|versus|contralateral|uninvolved|unaffected|non[\s-]?operative|non[\s-]?surgical|healthy|opposite|sound)[^)]*\)/gi;

const CONTRALATERAL_INLINE_VS_RE =
  /\b(?:compared\s+(?:to|with)|vs\.?|versus)\s+(?:the\s+)?(?:(?:contralateral|uninvolved|unaffected|non[\s-]?operative|non[\s-]?surgical|healthy|opposite|intact|normal|sound)\s+)*(?:left|right|Lt\.?|Rt\.?|(?<![0-9])L\.?(?!\d)|(?<![0-9])R\.?(?!\d)|LLE|RLE|LUE|RUE)\b[^,.;)\n]{0,48}/gi;

const CONTRALATERAL_ADJ_RE =
  /\b(?:contralateral|uninvolved|unaffected|non[\s-]?operative|non[\s-]?surgical|sound|opposite)\s+(?:(?:left|right|Lt\.?|Rt\.?|(?<![0-9])L\.?(?!\d)|(?<![0-9])R\.?(?!\d)|LLE|RLE|LUE|RUE)\s+)?(?:knee|hip|shoulder|ankle|foot|elbow|wrist|hand|forearm|calf|leg|thigh|arm|limb|side|extremity|\bLE\b|\bUE\b|lower\s+extremity|upper\s+extremity)(?:[^,.;)\n]{0,36})?/gi;

const CONTRALATERAL_COMPENSATION_RE =
  /\bcompensat(?:ing|ed|es|ion)\s+(?:on|with|onto|to)\s+(?:the\s+)?(?:left|right|Lt\.?|Rt\.?|(?<![0-9])L\.?(?!\d)|(?<![0-9])R\.?(?!\d))\s+[a-z]+(?:\s+[a-z]+)?/gi;

const INCIDENTAL_BILATERAL_RE =
  /\b(?:(?:with\s+)?(?:bilateral|B\/L)\s+(?:upper\s+extremit(?:y|ies)|\bUE\b|arm|hand|grip)\s+(?:support|assist|use|push|weight[\s-]?bearing|on\s+(?:rolling\s+)?walker|on\s+(?:walker|cane|crutches|rails?))|(?:bilateral|B\/L)\s+(?:(?:calf|thigh|knee|ankle|limb|extremity)\s+)?(?:girth|circumference|pulses?|dorsalis\s+pedis|capillary\s+refill|sensation|reflexes?|dtrs?|mmt|strength|screen(?:ing)?|comparison)|(?:bilateral|B\/L)\s+(?:hip\s+hinge|squats?|mini[\s-]?squats?|bridges?|bridging|heel\s+raises?|calf\s+raises?|stance|weight[\s-]?bearing|support|upper\s+extremity\s+support|arm\s+support|hand\s+support)|with\s+(?:bilateral|B\/L)\s+(?:upper\s+extremity|\bUE\b|hand|arm))\b/gi;

// Mask cardiac pain radiation ("radiating down the left arm") so ACS symptoms never trigger a bogus orthopedic SIDE_MISMATCH
const CARDIAC_RADIATION_RE =
  /\bradiat(?:ing|es|ed)\s+(?:down|to|into)\s+(?:the\s+)?(?:left|right|Lt\.?|Rt\.?|(?<![0-9])L\.?(?!\d)|(?<![0-9])R\.?(?!\d))\s+(?:arm|shoulder|jaw|neck)\b/gi;

function stripContralateralAndNoiseForLaterality(text) {
  let s = String(text ?? '');
  s = maskWithSpaces(s, CEREBRAL_LESION_RE_1);
  s = maskWithSpaces(s, CEREBRAL_LESION_RE_2);
  s = maskWithSpaces(s, CONTRALATERAL_PAREN_RE);
  s = maskWithSpaces(s, CONTRALATERAL_INLINE_VS_RE);
  s = maskWithSpaces(s, CONTRALATERAL_ADJ_RE);
  s = maskWithSpaces(s, CONTRALATERAL_COMPENSATION_RE);
  s = maskWithSpaces(s, INCIDENTAL_BILATERAL_RE);
  s = maskWithSpaces(s, CARDIAC_RADIATION_RE);
  return s;
}

/**
 * Extracts explicit limb side ('L' | 'R' | null) mentioned directly before a joint/limb
 * phrase inside a short snippet (e.g., ROM joint label or clause fragment).
 */
function extractExplicitLimbSideFromSpan(span) {
  const cleaned = stripContralateralAndNoiseForLaterality(span);
  const hasL = /\b(?:left|Lt\.?|LLE|LUE)\b|(?<![0-9])\bL\.?(?=\s+[a-zA-Z])(?!\d)/i.test(cleaned);
  const hasR = /\b(?:right|Rt\.?|RLE|RUE)\b|(?<![0-9])\bR\.?(?=\s+[a-zA-Z])(?!\d)/i.test(cleaned);
  if (hasL && !hasR) return 'L';
  if (hasR && !hasL) return 'R';
  return null;
}

function isClauseLiftedForPrecaution(clauses, customClearedRe = null, packKey = null, explicitOnly = false) {
  const familyReByPack = {
    posterior_tha_precautions: /\b(?:posterior|hip|tha|all\s+precautions?)\b/i,
    anterior_tha_precautions: /\b(?:anterior|anterolateral|daa|hip|tha|all\s+precautions?)\b/i,
    weight_bearing_precautions: /\b(?:weight[\s-]?bearing|fwb|wbat|nwb|pwb|ttwb|tdwb|all\s+precautions?)\b/i,
    sternal_precautions: /\b(?:sternal|sternotomy|cabg|all\s+precautions?)\b/i,
    rcr_prom_only: /\b(?:rcr|rotator\s+cuff|shoulder|prom|all\s+precautions?)\b/i,
    tsa_subscapularis: /\b(?:tsa|rtsa|subscapularis|shoulder|all\s+precautions?)\b/i,
    lumbar_fusion_blt: /\b(?:blt|lumbar|fusion|spinal|all\s+precautions?)\b/i,
  };
  const specificFamilyRe =
    /\b(?:posterior|anterior|anterolateral|daa|hip|tha|weight[\s-]?bearing|sternal|rcr|rotator\s+cuff|shoulder|tsa|rtsa|subscapularis|blt|lumbar|fusion)\b/i;

  const baseRe = explicitOnly ? LIFECYCLE_EXPLICIT_DISCONTINUED_RE : LIFECYCLE_LIFTED_RE;
  const patterns = customClearedRe ? [baseRe, customClearedRe] : [baseRe];

  for (const c of clauses) {
    if (c.section === 'pmh' || c.temporality === 'historical') continue;
    const text = c.text || '';
    for (const re of patterns) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text)) !== null) {
        const prefix = text.slice(Math.max(0, m.index - 32), m.index);
        if (LIFECYCLE_FUTURE_GUARD_RE.test(prefix)) continue;
        if (packKey && familyReByPack[packKey]) {
          const matchedText = m[0];
          // If the lift statement names a specific precaution family, only lift matching pack(s)
          if (specificFamilyRe.test(matchedText) && !familyReByPack[packKey].test(matchedText)) {
            continue;
          }
        }
        return true;
      }
    }
  }
  return false;
}

function isOperativeSideCompatible(spanText, clauseText, pocSide) {
  if (pocSide !== 'L' && pocSide !== 'R') return true;
  const opp = getOppositeSide(pocSide);
  const spanSide = extractExplicitLimbSideFromSpan(spanText);
  if (spanSide === opp) return false;
  if (spanSide === pocSide) return true;
  // If span itself has no explicit side, check if the clause exclusively names the opposite limb
  const clauseSide = extractExplicitLimbSideFromSpan(clauseText);
  if (clauseSide === opp) return false;
  return true;
}

function getRomEntries(extraction) {
  return Array.isArray(extraction?.stated_rom) ? extraction.stated_rom : [];
}

function isQuoteInHistoricalOrContralateralOnly(quote, clauses) {
  const normQ = String(quote ?? '').trim().toLowerCase();
  if (!normQ || clauses.length === 0) return false;
  let foundAny = false;
  let foundActivePatient = false;
  for (const c of clauses) {
    if (String(c.text ?? '').toLowerCase().includes(normQ)) {
      foundAny = true;
      if (
        c.section !== 'pmh' &&
        c.temporality !== 'historical' &&
        c.experiencer === 'patient_involved' &&
        c.polarity !== 'negated'
      ) {
        foundActivePatient = true;
      }
    }
  }
  return foundAny && !foundActivePatient;
}

// ============================================================================
// 3. ENGINE 1: PRECAUTION REGISTRY & EVALUATOR
// ============================================================================

const PASSIVE_MONITORING_TOKEN_RE =
  /^(?:none|n\/a|na|null|no[\s_-]*precautions?|cleared|lifted)$|copd.*spo2|spo2[\s_-]*monitoring|oxygen[\s_-]*monitoring|fall[\s_-]*(?:precaution|risk|prevention)|tka[\s_-]*(?:post[\s_-]*op|protocol|precaution)|(?:dvt|vte|sepsis|vitals|anticoagulation|bleeding)[\s_-]*(?:monitoring|precaution|screen)/i;

const POSTERIOR_THA_POSTURE_RE =
  /\b(?:deep\s+(?:hip\s+flexion(?:\s+stretch)?|squats?)|low\s+(?:chair|stool|toilet|sofa|couch)(?:\s+(?:transfer|sit[\s-]to[\s-]stand|seat(?:ing)?))?|1[0-6][\s-]?(?:inch|in\.?|")\s+(?:mat(?:\s+table)?|chair|stool|seat|bench)|knees?\s+(?:higher\s+than|above)\s+(?:the\s+)?hips?|cross(?:ing|ed)?\s+(?:the\s+)?(?:legs?|ankles?)|adduct(?:ion|ed|ing)?\s+(?:past|across|beyond)\s+(?:the\s+)?midline|hip\s+(?:internal\s+rotation|\bIR\b)|internal(?:ly)?\s+rotat(?:e|ed|ing|ion)\s+(?:the\s+)?hip|figure[\s-]?4(?:\s+(?:stretch|piriformis|position))?|knee[\s-]?to[\s-]?chest|putt(?:ing|s)?\s+on\s+(?:socks?|shoes?)\s+(?:independently|without)|tying\s+shoes?\s+without|bend(?:ing)?\s+(?:down\s+)?(?:to|past|toward)\s+(?:the\s+)?(?:floor|toes|shoes|feet))\b/gi;

const HIP_FLEX_DEG_PATTERNS = [
  /\bhip\s+(?:(?:active|passive|AROM|PROM|AAROM|ROM)\s+)?flex(?:ion|ed|ing)?[^.,;\n]{0,36}?(?:to|at|of|>|≥|>=|past|over|above|beyond|is|was|-)?\s*(\d{2,3})\s*(?:°|deg(?:rees?)?\b)/gi,
  /\b(\d{2,3})\s*(?:°|deg(?:rees?)?\b)\s+(?:of\s+)?(?:(?:seated|deep|active|passive|AROM|PROM|AAROM|ROM|left|right|Lt\.?|Rt\.?|L\.?|R\.?|LLE|RLE)\s+){0,3}hip\s+flex(?:ion)?\b/gi,
  /\b(\d{2,3})\s*(?:°|deg(?:rees?)?\b)\s+(?:of\s+)?(?:(?:seated|deep|active|passive)\s+)?flex(?:ion)?\s+(?:(?:at|in|of)\s+(?:the\s+)?)?(?:(?:left|right|Lt\.?|Rt\.?|L\.?|R\.?)\s+)?hip\b/gi,
  /\bhip\s+(?:(?:active|passive|AROM|PROM|AAROM|ROM)\s+)?(\d{2,3})\s*(?:°|deg(?:rees?)?\b)\s+(?:of\s+)?flex(?:ion)?\b/gi,
];
const HIP_FLEX_ABOVE_90_RE = /\bhip\s+flex(?:ion|ed|ing)?\s+(?:past|over|above|beyond|>|≥|>=)\s*90\b/gi;
const MULTIPLANE_FLEX_RE =
  /\bflex(?:ion|ed|ing)?(?:\s*\/\s*ext(?:ension)?)?\s*(?:[:=]|to|at|of)?\s*(\d{2,3})(?:\s*\/\s*-?\d{1,3})?\s*(?:°|deg(?:rees?)?)?\b/gi;
const INTERVENING_NON_HIP_JOINT_RE = /\b(?:knee|shoulder|ankle|foot|elbow|wrist|hand|lumbar|cervical|thoracic)\b/i;

function findPosteriorThaViolation(clauses, pocSide, extraction) {
  // 1. Check structured stated_rom first (operative limb, non-historical, non-contralateral)
  for (const r of getRomEntries(extraction)) {
    if (!r || typeof r.joint !== 'string' || typeof r.degrees !== 'number') continue;
    if (!/hip.*flex|flex.*hip/i.test(r.joint)) continue;
    if (r.degrees <= 90 || r.degrees > 180) continue;

    const romSide = normalizeSide(r.side) !== 'unclear' ? normalizeSide(r.side) : extractExplicitLimbSideFromSpan(`${r.joint} ${r.source_quote || ''}`);
    if ((pocSide === 'L' || pocSide === 'R') && romSide && romSide !== pocSide) continue;
    if (r.source_quote && isQuoteInHistoricalOrContralateralOnly(r.source_quote, clauses)) continue;

    return (r.source_quote || `${r.joint} ${r.degrees}°`).trim();
  }

  // 2. Scan non-PMH, non-historical, patient_involved clauses (span-level negation via isNegatedOrEducatedInClause)
  const checkTexts = [];
  for (const c of clauses) {
    if (c.section === 'pmh' || c.temporality === 'historical') continue;
    if (c.experiencer !== 'patient_involved') continue;
    checkTexts.push(c.text);
  }
  if (Array.isArray(extraction?.proposed_interventions)) {
    for (const item of extraction.proposed_interventions) {
      if (typeof item === 'string' && item.trim()) {
        const cleanItem = item.trim();
        if (!isQuoteInHistoricalOrContralateralOnly(cleanItem, clauses)) {
          checkTexts.push(cleanItem);
        }
      }
    }
  }

  for (const rawClause of checkTexts) {
    const clause = stripContralateralAndNoiseForLaterality(rawClause);

    // 2a. Explicit hip flexion > 90 deg
    for (const re of HIP_FLEX_DEG_PATTERNS) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(clause)) !== null) {
        const deg = Number(m[1]);
        if (deg > 90 && deg <= 180) {
          if (isNegatedOrEducatedInClause(clause, m.index, m[0].length)) continue;
          const localSlice = clause.slice(Math.max(0, m.index - 18), m.index + m[0].length);
          if (!isOperativeSideCompatible(localSlice, clause, pocSide)) continue;
          return rawClause.slice(m.index, m.index + m[0].length).trim();
        }
      }
    }

    // 2b. Explicit "hip flexion past/over/> 90"
    HIP_FLEX_ABOVE_90_RE.lastIndex = 0;
    let fm;
    while ((fm = HIP_FLEX_ABOVE_90_RE.exec(clause)) !== null) {
      if (isNegatedOrEducatedInClause(clause, fm.index, fm[0].length)) continue;
      const localSlice = clause.slice(Math.max(0, fm.index - 18), fm.index + fm[0].length);
      if (!isOperativeSideCompatible(localSlice, clause, pocSide)) continue;
      return rawClause.slice(fm.index, fm.index + fm[0].length).trim();
    }

    // 2c. Multi-plane shorthand where hip context propagates (e.g. "L hip IR 20 / ER 45, flex 115 deg")
    const hipMatch = /\b(?:(?:left|right|Lt\.?|Rt\.?|(?<![0-9])L\.?(?!\d)|(?<![0-9])R\.?(?!\d))\s+)?hip\b/i.exec(clause);
    if (hipMatch) {
      MULTIPLANE_FLEX_RE.lastIndex = hipMatch.index + hipMatch[0].length;
      let mm;
      while ((mm = MULTIPLANE_FLEX_RE.exec(clause)) !== null) {
        const between = clause.slice(hipMatch.index + hipMatch[0].length, mm.index);
        if (INTERVENING_NON_HIP_JOINT_RE.test(between)) continue;
        const deg = Number(mm[1]);
        if (deg > 90 && deg <= 180) {
          if (isNegatedOrEducatedInClause(clause, mm.index, mm[0].length)) continue;
          if (!isOperativeSideCompatible(hipMatch[0], clause, pocSide)) continue;
          return rawClause.slice(hipMatch.index, mm.index + mm[0].length).trim();
        }
      }
    }

    // 2d. Postural / ADL / IR / adduction / figure-4 / knee-to-chest / low seat violations
    POSTERIOR_THA_POSTURE_RE.lastIndex = 0;
    let pm;
    while ((pm = POSTERIOR_THA_POSTURE_RE.exec(clause)) !== null) {
      const matched = pm[0];
      if (isNegatedOrEducatedInClause(clause, pm.index, matched.length)) continue;
      // Guard "hip IR 0 deg" / "hip IR neutral" / "hip IR deferred" from false positives
      if (/\bhip\s+(?:internal\s+rotation|IR)\b/i.test(matched)) {
        const afterIr = clause.slice(pm.index + matched.length, pm.index + matched.length + 22);
        if (/^\s*(?:[:=]|to|at)?\s*(?:0\b|neutral|deferred|not\s+tested|avoided|restricted)\b/i.test(afterIr)) {
          continue;
        }
      }
      const localSlice = clause.slice(Math.max(0, pm.index - 18), pm.index + matched.length);
      if (!isOperativeSideCompatible(localSlice, clause, pocSide)) continue;
      return rawClause.slice(pm.index, pm.index + matched.length).trim();
    }
  }

  return null;
}

const ANTERIOR_THA_VIOLATION_RE =
  /\b(?:prone\s+press[\s-]?ups?|prone\s+(?:(?:hip|leg|active|passive|terminal|lying)\s+){0,2}(?:hyper)?ext(?:ension)?(?:\s+(?:stretch(?:ing|es)?|exercises?))?|hip\s+flexor\s+stretch(?:ing|es)?(?:\s+into\s+extension)?|thomas\s+stretch|bridg(?:e|ing)\s+(?:with\s+)?(?:full\s+|high\s+)?hip\s+extension|high\s+bridg(?:e|ing)|(?:[1-9]\d?\s*(?:°|deg(?:rees?)?)\s+(?:of\s+)?(?:(?:left|right|Lt\.?|Rt\.?|L\.?|R\.?)\s+)?)hip\s+(?:hyper)?ext(?:ension)?|hip\s+(?:(?:active|passive|AROM|PROM|ROM)\s+)?[1-9]\d?\s*(?:°|deg(?:rees?)?)\s+(?:of\s+)?(?:hyper)?ext(?:ension)?|hip\s+(?:hyper)?ext(?:ension)?(?:\s+(?:stretch(?:ing|es)?|exercises?|past\s+neutral|to\s+[1-9]\d?\s*(?:°|deg(?:rees?)?))|\s*(?:[:=]|is|was|to|at)?\s*[1-9]\d?\s*(?:°|deg(?:rees?)?))|(?:forceful|active|resisted|end[\s-]?range|hip)\s+(?:external\s+rotation|\bER\b)|external(?:ly)?\s+rotat(?:e|ed|ing|ion)\s+(?:the\s+)?hip)\b/gi;

// Narrow check for Decision A3 (THA_APPROACH_UNSPECIFIED_CHECK): operative-side hip flexion > 90° OR hip hyperextension > 0°
const HIP_HYPEREXT_ONLY_RE =
  /\b(?:prone\s+(?:(?:hip|leg|active|passive|terminal|lying)\s+){0,2}(?:hyper)?ext(?:ension)?|hip\s+hyperext(?:ension)?|(?:[1-9]\d?\s*(?:°|deg(?:rees?)?)\s+(?:of\s+)?(?:(?:left|right|Lt\.?|Rt\.?|L\.?|R\.?)\s+)?)hip\s+(?:hyper)?ext(?:ension)?|hip\s+(?:(?:active|passive|AROM|PROM|ROM)\s+)?[1-9]\d?\s*(?:°|deg(?:rees?)?)\s+(?:of\s+)?(?:hyper)?ext(?:ension)?|hip\s+(?:hyper)?ext(?:ension)?\s*(?:[:=]|is|was|to|at|past\s+neutral)?\s*[1-9]\d?\s*(?:°|deg(?:rees?)?)|hip\s+(?:hyper)?ext(?:ension)?\s+past\s+neutral)\b/gi;

function findHipFlexionOver90OrHyperext(clauses, pocSide, extraction) {
  // 1. Check structured ROM for hip flexion > 90 or hip extension/hyperextension > 0
  for (const r of getRomEntries(extraction)) {
    if (!r || typeof r.joint !== 'string' || typeof r.degrees !== 'number') continue;
    const isHipFlex = /hip.*flex|flex.*hip/i.test(r.joint) && r.degrees > 90 && r.degrees <= 180;
    const isHipExt = /hip.*(?:hyper)?ext|(?:hyper)?ext.*hip/i.test(r.joint) && r.degrees > 0 && r.degrees <= 60;
    if (!isHipFlex && !isHipExt) continue;

    const romSide =
      normalizeSide(r.side) !== 'unclear'
        ? normalizeSide(r.side)
        : extractExplicitLimbSideFromSpan(`${r.joint} ${r.source_quote || ''}`);
    if ((pocSide === 'L' || pocSide === 'R') && romSide && romSide !== pocSide) continue;
    if (r.source_quote && isQuoteInHistoricalOrContralateralOnly(r.source_quote, clauses)) continue;
    return (r.source_quote || `${r.joint} ${r.degrees}°`).trim();
  }

  // 2. Scan active clauses for explicit hip flexion > 90 deg or hip hyperextension > 0 deg
  const checkTexts = [];
  for (const c of clauses) {
    if (c.section === 'pmh' || c.temporality === 'historical') continue;
    if (c.experiencer !== 'patient_involved') continue;
    checkTexts.push(c.text);
  }
  for (const rawClause of checkTexts) {
    const clause = stripContralateralAndNoiseForLaterality(rawClause);
    for (const re of HIP_FLEX_DEG_PATTERNS) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(clause)) !== null) {
        const deg = Number(m[1]);
        if (deg > 90 && deg <= 180) {
          if (isNegatedOrEducatedInClause(clause, m.index, m[0].length)) continue;
          const localSlice = clause.slice(Math.max(0, m.index - 18), m.index + m[0].length);
          if (!isOperativeSideCompatible(localSlice, clause, pocSide)) continue;
          return rawClause.slice(m.index, m.index + m[0].length).trim();
        }
      }
    }
    HIP_FLEX_ABOVE_90_RE.lastIndex = 0;
    let fm;
    while ((fm = HIP_FLEX_ABOVE_90_RE.exec(clause)) !== null) {
      if (isNegatedOrEducatedInClause(clause, fm.index, fm[0].length)) continue;
      const localSlice = clause.slice(Math.max(0, fm.index - 18), fm.index + fm[0].length);
      if (!isOperativeSideCompatible(localSlice, clause, pocSide)) continue;
      return rawClause.slice(fm.index, fm.index + fm[0].length).trim();
    }
    HIP_HYPEREXT_ONLY_RE.lastIndex = 0;
    let hm;
    while ((hm = HIP_HYPEREXT_ONLY_RE.exec(clause)) !== null) {
      if (isNegatedOrEducatedInClause(clause, hm.index, hm[0].length)) continue;
      const localSlice = clause.slice(Math.max(0, hm.index - 18), hm.index + hm[0].length);
      if (!isOperativeSideCompatible(localSlice, clause, pocSide)) continue;
      return rawClause.slice(hm.index, hm.index + hm[0].length).trim();
    }
  }
  return null;
}

const ANTEROLATERAL_EXTRA_VIOLATION_RE =
  /\b(?:resisted\s+(?:hip\s+)?abduction|sidelying\s+(?:resisted\s+)?hip\s+abduction|banded\s+hip\s+abduction|active\s+hip\s+abduction\s+against\s+resistance)\b/gi;

function findAnteriorThaViolation(clauses, pocSide, extraction, isAnterolateral) {
  // Check structured ROM for positive hip extension or ER > 0
  for (const r of getRomEntries(extraction)) {
    if (!r || typeof r.joint !== 'string' || typeof r.degrees !== 'number') continue;
    const isExtOrEr = /hip.*(?:ext|external\s+rotation|\bER\b)|(?:ext|external\s+rotation|\bER\b).*hip/i.test(r.joint);
    if (!isExtOrEr || r.degrees <= 0) continue;
    const romSide = normalizeSide(r.side) !== 'unclear' ? normalizeSide(r.side) : extractExplicitLimbSideFromSpan(`${r.joint} ${r.source_quote || ''}`);
    if ((pocSide === 'L' || pocSide === 'R') && romSide && romSide !== pocSide) continue;
    if (r.source_quote && isQuoteInHistoricalOrContralateralOnly(r.source_quote, clauses)) continue;
    return (r.source_quote || `${r.joint} ${r.degrees}°`).trim();
  }

  const patterns = isAnterolateral
    ? [ANTERIOR_THA_VIOLATION_RE, ANTEROLATERAL_EXTRA_VIOLATION_RE]
    : [ANTERIOR_THA_VIOLATION_RE];

  return scanClausesForViolation(clauses, extraction, patterns, pocSide, (matched, clause, index) => {
    if (/\b(?:external\s+rotation|ER|ext(?:ension)?)\b/i.test(matched)) {
      const after = clause.slice(index + matched.length, index + matched.length + 22);
      if (/^\s*(?:[:=]|to|at)?\s*(?:0\b|neutral|deferred|not\s+tested|avoided|restricted)\b/i.test(after)) {
        return false;
      }
    }
    return true;
  });
}

function scanClausesForViolation(clauses, extraction, patterns, pocSide, extraFilter = null) {
  const checkTexts = [];
  for (const c of clauses) {
    if (c.section === 'pmh' || c.temporality === 'historical') continue;
    if (c.experiencer !== 'patient_involved') continue;
    checkTexts.push(c.text);
  }
  if (Array.isArray(extraction?.proposed_interventions)) {
    for (const item of extraction.proposed_interventions) {
      if (typeof item === 'string' && item.trim()) {
        const cleanItem = item.trim();
        if (!isQuoteInHistoricalOrContralateralOnly(cleanItem, clauses)) {
          checkTexts.push(cleanItem);
        }
      }
    }
  }

  for (const rawClause of checkTexts) {
    const clause = stripContralateralAndNoiseForLaterality(rawClause);
    for (const re of patterns) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(clause)) !== null) {
        if (isNegatedOrEducatedInClause(clause, m.index, m[0].length)) continue;
        const localSlice = clause.slice(Math.max(0, m.index - 18), m.index + m[0].length);
        if (!isOperativeSideCompatible(localSlice, clause, pocSide)) continue;
        if (extraFilter && !extraFilter(m[0], clause, m.index)) continue;
        return rawClause.slice(m.index, m.index + m[0].length).trim();
      }
    }
  }
  return null;
}

function hasAffirmedCurrentNoteMatch(clauses, re) {
  for (const c of clauses) {
    if (c.section === 'pmh' || c.temporality === 'historical') continue;
    if (c.polarity === 'negated') continue;
    const text = c.text || '';
    re.lastIndex = 0;
    const m = re.exec(text);
    if (m && !isNegatedOrEducatedInClause(text, m.index, m[0].length)) {
      return true;
    }
  }
  return false;
}

const PRECAUTION_PACKS = Object.freeze([
  {
    key: 'posterior_tha_precautions',
    label: 'Posterior THA',
    findingId: 'THA_POSTERIOR_PRECAUTION',
    title: 'Posterior THA Precaution Violation',
    autoInferredTier: TIERS.TIER_2_CONFIRM_REQUIRED,
    autoInferredTitle: 'Posterior THA Protocol Check — Verify Surgeon Precautions',
    tokenRe:
      /posterior.*(?:tha|hip)|hip.*posterior|posterior[\s_-]+precaution|no\s+hip\s+flexion\s*(?:>|past|over)\s*90|hip\s+flexion\s*(?:<=|≤|<)\s*90/i,
    noteRe:
      /\b(?:posterior(?:\s+approach)?\s+(?:tha|thr|total\s+hip(?:\s+(?:arthroplasty|replacement))?|hip\s+(?:arthroplasty|replacement|precautions?))|(?:tha|thr|total\s+hip(?:\s+(?:arthroplasty|replacement))?|hip\s+(?:arthroplasty|replacement))\s*(?:[,(-]\s*|\s+via\s+|\s+)(?:(?:right|left|r|l)\s+)?posterior(?:\s+approach)?|posterior\s+hip\s+precautions?)\b/i,
    getCitations: () => ['AAOS-THA-POST'],
    check: (clauses, pocSide, extraction) => findPosteriorThaViolation(clauses, pocSide, extraction),
    detail: (span) => {
      const cleanSpan = String(span ?? '').replace(/\b(\d+)\s*deg(?:rees?)?\b/gi, '$1°');
      const flexMatch = cleanSpan.match(/^(?:seated\s+)?hip flexion(?:\s+stretch(?:ing)?)?\s+to\s+(\d+°)$/i);
      if (flexMatch) {
        return `Planned ${flexMatch[1]} hip flexion breaks posterior hip precautions (no flexion past 90° until the surgeon clears it).`;
      }
      if (/\bflex/i.test(cleanSpan)) {
        return `Documented "${cleanSpan}" breaks posterior hip precautions (no flexion past 90° until the surgeon clears it).`;
      }
      return `Documented "${cleanSpan}" breaks posterior hip precautions (no flexion past 90°, crossing past midline, or internal rotation until the surgeon clears it).`;
    },
    autoInferredDetail: (span, source) =>
      `Posterior Total Hip Arthroplasty was inferred from ${
        source === 'poc_diagnosis' ? 'the POC diagnosis' : 'note text'
      } without an active surgeon precaution order pinned in the POC, alongside documented/proposed movement ("${span}"). Because individual surgeons frequently use modified or no-precautions protocols (Crompton et al., Acta Orthopaedica 2020; Dietz et al. 2019), confirm the surgeon-specific post-op protocol — or pin Posterior THA in POC Precautions if active hip restrictions apply.`,
  },
  {
    key: 'anterior_tha_precautions',
    label: 'Anterior THA',
    findingId: 'THA_ANTERIOR_PRECAUTION',
    title: 'Anterior / Anterolateral THA Precaution Violation',
    autoInferredTier: TIERS.TIER_2_CONFIRM_REQUIRED,
    autoInferredTitle: 'Anterior THA Protocol Check — Verify Surgeon Precautions',
    tokenRe:
      /(?:anterior|anterolateral).*(?:tha|hip)|hip.*(?:anterior|anterolateral)|\bdaa\b.*(?:tha|hip|precaution)|direct[\s_-]+anterior|anterolateral[\s_-]+precaution|no\s+hip\s+(?:hyper)?ext(?:ension)?/i,
    noteRe:
      /\b(?:(?:direct\s+)?anterior(?:\s+approach)?\s+(?:tha|thr|total\s+hip(?:\s+(?:arthroplasty|replacement))?|hip\s+(?:arthroplasty|replacement|precautions?))|(?:tha|thr|total\s+hip(?:\s+(?:arthroplasty|replacement))?|hip\s+(?:arthroplasty|replacement))\s*(?:[,(-]\s*|\s+via\s+|\s+)(?:direct\s+)?(?:anterior|anterolateral)(?:\s+approach)?|\bdaa\s+(?:tha|hip)\b|anterolateral(?:\s+approach)?\s+(?:tha|thr|total\s+hip(?:\s+(?:arthroplasty|replacement))?|hip\s+(?:arthroplasty|replacement|precautions?)))\b/i,
    getCitations: () => ['AAOS-THA-POST'],
    check: (clauses, pocSide, extraction, tokens, doc) => {
      const isAnterolateral =
        tokens.some((t) => /anterolateral/i.test(t)) || /\banterolateral\b/i.test(doc.cleanText);
      return findAnteriorThaViolation(clauses, pocSide, extraction, isAnterolateral);
    },
    detail: (span) =>
      `Active Direct Anterior / Anterolateral Total Hip Arthroplasty precaution conflicts with documented/proposed movement ("${span}"). Verify avoidance of operative-limb hip extension past neutral, external rotation, and (for anterolateral approach) resisted hip abduction until surgeon clearance.`,
    autoInferredDetail: (span, source) =>
      `Direct Anterior / Anterolateral Total Hip Arthroplasty was inferred from ${
        source === 'poc_diagnosis' ? 'the POC diagnosis' : 'note text'
      } without an active surgeon precaution order pinned in the POC, alongside documented/proposed movement ("${span}"). Many surgeons use modified or no-precautions protocols after anterior THA — confirm the surgeon-specific post-op protocol, or pin Anterior THA in POC Precautions if active restrictions apply.`,
  },
  {
    key: 'weight_bearing_precautions',
    label: 'NWB / Partial WB',
    findingId: 'WEIGHT_BEARING_PRECAUTION',
    title: 'Weight-Bearing Precaution Violation',
    tokenRe:
      /\b(?:nwb|tdwb|ttwb|pwb|non[\s_-]*weight[\s_-]*bearing|partial[\s_-]*weight[\s_-]*bearing|toe[\s_-]*touch[\s_-]*weight[\s_-]*bearing|touch[\s_-]*down[\s_-]*weight[\s_-]*bearing|weight[\s_-]*bearing|wb[\s_-]*(?:precaution|restriction|status|limit))\b|(?:nwb|tdwb|ttwb|pwb)[\s_-]/i,
    noteRe:
      /\b(?:nwb|non[\s-]?weight[\s-]?bearing|tdwb|ttwb|toe[\s-]?touch\s+weight[\s-]?bearing|touch[\s-]?down\s+weight[\s-]?bearing|pwb|partial\s+weight[\s-]?bearing)\b/i,
    customClearedRe: WB_CLEARED_RE,
    getCitations: (mode) => [mode === MODES.HOME_HEALTH_OASIS ? 'CMS-HH-7-40' : 'CMS-OP-15-220'],
    check: (clauses, pocSide, extraction) =>
      scanClausesForViolation(
        clauses,
        extraction,
        [
          /\b(?:full\s+weight[\s-]?bearing|\bfwb\b|single[\s-]?leg\s+stance|\bsls\b|single[\s-]?leg\s+(?:squats?|balance|hop(?:s|ping)?|rdl)|step[\s-]?ups?|step[\s-]?downs?|lunges?|plyometrics?|jumping|hopping|running|jogging)\b/gi,
        ],
        pocSide
      ),
    detail: (span) =>
      `Active operative-limb weight-bearing restriction (NWB/TDWB/TTWB/PWB) conflicts with documented/proposed full-loading activity ("${span}"). Verify weight-bearing order before proceeding.`,
  },
  {
    key: 'sternal_precautions',
    label: 'Sternal',
    findingId: 'POSTOP_PROTOCOL_PRECAUTION',
    title: 'Post-Op Sternal Precaution Violation',
    tokenRe: /sternal|sternotomy|cabg|no\s+pushing\s+(?:with|through)\s+arms/i,
    noteRe: /\b(?:sternal\s+precautions?|post[\s-]?cabg|s\/p\s+cabg|median\s+sternotomy)\b/i,
    getCitations: () => ['APTA-ACUTE-VITALS-2021'],
    check: (clauses, _pocSide, extraction) =>
      scanClausesForViolation(
        clauses,
        extraction,
        [
          /\b(?:push[\s-]?ups?|chest\s+press|bench\s+press|lift(?:ing|ed)?\s*(?:>|over|more\s+than|above)?\s*(?:1[1-9]|[2-9]\d|\d{3})\s*(?:lbs?|pounds?)|bilateral\s+(?:ue\s+|arm\s+)?push(?:ing|[\s-]?off)?|pushing\s+up\s+(?:with|through)\s+(?:both\s+)?(?:arms?|hands?|upper\s+extremit)|pull[\s-]?ups?)\b/gi,
        ],
        'unclear'
      ),
    detail: (span) =>
      `Active post-sternotomy / CABG sternal precautions conflict with documented/proposed upper-extremity loading ("${span}"). Verify sternal precaution compliance prior to execution.`,
  },
  {
    key: 'rcr_prom_only',
    label: 'RCR PROM-Only',
    findingId: 'POSTOP_PROTOCOL_PRECAUTION',
    title: 'Post-Op Rotator Cuff Repair (PROM-Only) Precaution Violation',
    tokenRe:
      /rcr.*prom|prom[\s_-]*only|passive[\s_-]*rom[\s_-]*only|no[\s_-]*arom|no[\s_-]*active[\s_-]*(?:shoulder|rom|elevation)|rotator[\s_-]*cuff.*(?:prom|precaution|protocol)/i,
    noteRe: /\b(?:prom\s+only|passive\s+rom\s+only|no\s+arom|no\s+active\s+(?:shoulder|rom|elevation))\b/i,
    noteContextRe: /\b(?:rcr|rotator\s+cuff|shoulder|supraspinatus)\b/i,
    getCitations: (mode) => [mode === MODES.HOME_HEALTH_OASIS ? 'CMS-HH-7-40' : 'CMS-OP-15-220'],
    check: (clauses, pocSide, extraction) =>
      scanClausesForViolation(
        clauses,
        extraction,
        [
          /\b(?:active\s+(?:shoulder(?:\s+elevation)?|elevation|flexion|abduction|scaption|er|external\s+rotation)|\barom\b\s+(?:elevation|flexion|abduction|scaption|shoulder|exercises?)|resisted\s+(?:scaption|shoulder|external\s+rotation|internal\s+rotation|elevation|abduction|rotator\s+cuff))\b/gi,
        ],
        pocSide
      ),
    detail: (span) =>
      `Active Rotator Cuff Repair PROM-only restriction conflicts with documented/proposed active or resisted shoulder loading ("${span}"). Confirm surgeon phase transition before advancing from passive ROM.`,
  },
  {
    key: 'tsa_subscapularis',
    label: 'TSA Subscapularis',
    findingId: 'POSTOP_PROTOCOL_PRECAUTION',
    title: 'Post-Op Shoulder Arthroplasty (Subscapularis) Precaution Violation',
    tokenRe:
      /subscapularis|no[\s_-]*active[\s_-]*(?:shoulder[\s_-]*)?(?:ir|internal[\s_-]*rotation)|behind[\s_-]*back|tsa[\s_-]*(?:precaution|subscap|protocol)|rtsa[\s_-]*(?:precaution|protocol)|total[\s_-]*shoulder[\s_-]*precaution/i,
    noteRe: /\b(?:subscapularis\s+(?:precautions?|protection|repair)|(?:tsa|rtsa|total\s+shoulder\s+arthroplasty)\s+precautions?)\b/i,
    getCitations: (mode) => [mode === MODES.HOME_HEALTH_OASIS ? 'CMS-HH-7-40' : 'CMS-OP-15-220'],
    check: (clauses, pocSide, extraction) =>
      scanClausesForViolation(
        clauses,
        extraction,
        [
          /\b(?:behind[\s-]+(?:the\s+)?back|towel\s+(?:ir|internal\s+rotation)|active\s+(?:shoulder\s+)?(?:ir|internal\s+rotation)|resisted\s+(?:shoulder\s+)?(?:ir|internal\s+rotation)|(?:active|passive)\s+(?:shoulder\s+)?(?:er|external\s+rotation)\s+(?:to|at|of|>)?\s*(?:[4-9]\d|1\d\d)\s*(?:°|deg(?:rees?)?)?)\b/gi,
        ],
        pocSide
      ),
    detail: (span) =>
      `Active TSA / rTSA subscapularis precaution conflicts with documented/proposed movement ("${span}"). Avoid active internal rotation, behind-back extension/adduction, and excessive external rotation until cleared.`,
  },
  {
    key: 'lumbar_fusion_blt',
    label: 'Lumbar Fusion BLT',
    findingId: 'POSTOP_PROTOCOL_PRECAUTION',
    title: 'Post-Op Lumbar Fusion (BLT) Precaution Violation',
    tokenRe:
      /\bblt\b|no[\s_-]*bending[\s,_-]*lifting[\s,_-]*(?:or[\s_-]*)?twisting|lumbar[\s_-]*fusion|tlif|plif|alif|spinal[\s_-]*fusion/i,
    noteRe:
      /\b(?:blt\s+precautions?|no\s+bending\s*,?\s*lifting|lumbar\s+fusion\s+precautions?|(?:s\/p|post[\s-]?op|status\s+post)\s+(?:l[1-5]\s*[-/]\s*(?:l[1-5]|s1)\s+)?(?:lumbar\s+fusion|tlif|plif|alif))\b/i,
    getCitations: (mode) => [mode === MODES.HOME_HEALTH_OASIS ? 'CMS-HH-7-40' : 'CMS-OP-15-220'],
    check: (clauses, _pocSide, extraction) =>
      scanClausesForViolation(
        clauses,
        extraction,
        [
          /\b(?:toe[\s-]?touch(?:es|ing)?|seated\s+lumbar\s+flexion|lumbar\s+flexion\s+stretch|trunk\s+twist(?:s|ing)?|rotational\s+(?:trunk\s+)?twist(?:s|ing)?|kettlebell|spinal\s+twist(?:s|ing)?|lift(?:ing|ed)?\s*(?:>|over|more\s+than|above)?\s*(?:1[1-9]|[2-9]\d|\d{3})\s*(?:lbs?|pounds?))\b/gi,
        ],
        'unclear'
      ),
    detail: (span) =>
      `Active lumbar fusion BLT (no Bending, Lifting >10 lbs, or Twisting) precaution conflicts with documented/proposed activity ("${span}"). Verify spinal fusion restrictions before proceeding.`,
  },
]);

const POC_DX_REMOTE_OR_LIFTED_RE =
  /\b(?:years?\s+ago|remote|precautions?\s+(?:lifted|discontinued|cleared|removed)|no\s+(?:hip\s+|active\s+)?precautions?)\b/i;

const BARE_THA_RE =
  /\b(?:tha|thr|total\s+hip(?:\s+(?:arthroplasty|replacement))?|z96\.64[123])\b/i;

function isEarlyPostOpWindow(text) {
  const s = String(text ?? '');
  if (!s) return false;

  // POD <= 42 ("POD 21", "post-op day 14", "21 days post op")
  const dayRes = [
    /\b(?:pod|post[\s-]?op(?:erative)?\s+day)\s*#?(\d{1,3})\b/gi,
    /\b(\d{1,3})\s*(?:days?|d)\s+(?:post[\s-]?op|s\/p|status\s+post)\b/gi,
  ];
  for (const re of dayRes) {
    let m;
    while ((m = re.exec(s)) !== null) {
      const d = Number(m[1]);
      if (Number.isInteger(d) && d >= 0 && d <= 42) return true;
    }
  }

  // <= 6 weeks post-op ("3 weeks post op", "status post 4 weeks", "post-op week 3", "3 wks s/p")
  const wkRes = [
    /\b(\d{1,2})\s*(?:weeks?|wks?|wk)\s+(?:post[\s-]?op|s\/p|status\s+post)\b/gi,
    /\b(?:status\s+post|s\/p|post[\s-]?op)\s+(?:week\s*)?(\d{1,2})\s*(?:weeks?|wks?|wk)?\b/gi,
  ];
  for (const re of wkRes) {
    let m;
    while ((m = re.exec(s)) !== null) {
      const w = Number(m[1]);
      // For the second pattern, ensure "weeks/wks/week" actually appears in the match so "s/p 14" doesn't match
      if (!/week|wk/i.test(m[0])) continue;
      if (Number.isInteger(w) && w >= 0 && w <= 6) return true;
    }
  }

  return false;
}

/**
 * Resolves explicit, auto-inferred (from PMH-stripped POC Diagnosis or current note),
 * lifted precaution packs, and unmonitored custom tokens so both validators and UI share
 * one transparent source of truth.
 */
export function resolveActivePrecautionPacks(parsedDoc, analyzedClauses = null, pocContext = {}) {
  const doc = normalizeDoc(parsedDoc);
  const clauses = getClauses(doc, analyzedClauses);
  const activeTokens = parsePrecautionTokens(pocContext?.activePrecautions);
  const rawCtxDiag = String(pocContext?.diagnosis ?? '').trim();
  const cleanCtxDiag = rawCtxDiag
    .split(/\b(?:pmh|psh|past\s+medical\s+history|history\s+of)\b/i)[0]
    .trim();
  const dxRemoteOrLifted = POC_DX_REMOTE_OR_LIFTED_RE.test(cleanCtxDiag);

  const explicitPacks = [];
  const autoInferredPacks = [];
  const liftedPacks = [];

  for (const pack of PRECAUTION_PACKS) {
    const activeFromPocToken = activeTokens.some((t) => pack.tokenRe.test(t));
    const explicitlyLiftedInNote = isClauseLiftedForPrecaution(
      clauses,
      pack.customClearedRe || null,
      pack.key,
      true
    );
    const softLiftedInNote = isClauseLiftedForPrecaution(
      clauses,
      pack.customClearedRe || null,
      pack.key,
      false
    );

    const contextScopeText = `${cleanCtxDiag} ${doc.cleanText}`;
    const passesPackContext = !pack.noteContextRe || pack.noteContextRe.test(contextScopeText);

    const matchedPocDx =
      Boolean(cleanCtxDiag) && !dxRemoteOrLifted && pack.noteRe.test(cleanCtxDiag) && passesPackContext;
    const matchedNote = hasAffirmedCurrentNoteMatch(clauses, pack.noteRe) && passesPackContext;

    if (activeFromPocToken && !explicitlyLiftedInNote) {
      explicitPacks.push({
        key: pack.key,
        label: pack.label,
        findingId: pack.findingId,
        source: 'poc_token',
      });
    } else if (!explicitlyLiftedInNote && !softLiftedInNote && (matchedPocDx || matchedNote)) {
      autoInferredPacks.push({
        key: pack.key,
        label: pack.label,
        findingId: pack.findingId,
        source: matchedPocDx ? 'poc_diagnosis' : 'note_text',
      });
    } else if (
      explicitlyLiftedInNote ||
      (softLiftedInNote && (activeFromPocToken || matchedPocDx || matchedNote))
    ) {
      liftedPacks.push({
        key: pack.key,
        label: pack.label,
        findingId: pack.findingId,
        source: 'lifted_in_note',
      });
    }
  }

  const unmonitoredTokens = activeTokens.filter(
    (token) =>
      !PRECAUTION_PACKS.some((p) => p.tokenRe.test(token)) &&
      !PASSIVE_MONITORING_TOKEN_RE.test(token)
  );

  return { explicitPacks, autoInferredPacks, liftedPacks, unmonitoredTokens };
}

/**
 * Evaluates all registered post-op and movement precaution packs (explicit + auto-inferred from POC Dx/note),
 * emits a lightweight Tier 2 THA_APPROACH_UNSPECIFIED_CHECK on bare early post-op THA with >90° hip flexion
 * or >0° hip hyperextension, and emits a fail-visible Tier 2 UNMONITORED_PRECAUTION_NOTICE for custom tokens.
 *
 * @returns {Array<{ id: string, tier: number, category: string, title: string, detail: string, citationIds: string[], sourceSpan: string }>}
 */
export function evaluatePrecautions(
  parsedDoc,
  analyzedClauses,
  pocContext = {},
  extraction = {},
  effectiveMode = null
) {
  const doc = normalizeDoc(parsedDoc);
  const clauses = getClauses(doc, analyzedClauses);
  const pocSide = normalizeSide(pocContext?.treatedSide);
  const mode = effectiveMode || extraction?.mode || pocContext?.mode || MODES.OUTPATIENT_ORTHO;
  const activeTokens = parsePrecautionTokens(pocContext?.activePrecautions);
  const resolved = resolveActivePrecautionPacks(doc, clauses, pocContext);
  const explicitPackKeys = new Set(resolved.explicitPacks.map((p) => p.key));
  const autoPackByKey = new Map(resolved.autoInferredPacks.map((p) => [p.key, p]));
  const activePackKeys = new Set([...explicitPackKeys, ...autoPackByKey.keys()]);
  const liftedPackKeys = new Set(resolved.liftedPacks.map((p) => p.key));
  const findings = [];

  for (const pack of PRECAUTION_PACKS) {
    if (!activePackKeys.has(pack.key)) continue;

    const violationSpan = pack.check(clauses, pocSide, extraction, activeTokens, doc);
    if (violationSpan) {
      const isAutoInferredOnly = !explicitPackKeys.has(pack.key);
      const autoInfo = isAutoInferredOnly ? autoPackByKey.get(pack.key) || null : null;
      const useAutoTier = isAutoInferredOnly && typeof pack.autoInferredTier === 'number';
      findings.push({
        id: pack.findingId,
        tier: useAutoTier ? pack.autoInferredTier : TIERS.TIER_3_HARD_BLOCK,
        category: 'safety',
        title: useAutoTier && pack.autoInferredTitle ? pack.autoInferredTitle : pack.title,
        detail:
          useAutoTier && typeof pack.autoInferredDetail === 'function'
            ? pack.autoInferredDetail(violationSpan, autoInfo?.source)
            : pack.detail(violationSpan),
        citationIds: pack.getCitations(mode),
        sourceSpan: violationSpan,
        precautionSource: isAutoInferredOnly ? autoInfo?.source || 'auto_inferred' : 'poc_token',
      });
    }
  }

  // Decision A3: Lightweight Tier 2 advisory when bare early post-op THA (Z96.641-643 / THA, POD <= 42 or <= 6 wks)
  // has neither posterior nor anterior approach specified and precautions are neither listed nor lifted,
  // yet operative-side hip flexion > 90° or hip hyperextension > 0° is documented.
  const hasAnyThaPack =
    activePackKeys.has('posterior_tha_precautions') ||
    activePackKeys.has('anterior_tha_precautions');
  const thaLiftedInNote =
    liftedPackKeys.has('posterior_tha_precautions') ||
    liftedPackKeys.has('anterior_tha_precautions') ||
    isClauseLiftedForPrecaution(clauses, null, 'posterior_tha_precautions', false) ||
    isClauseLiftedForPrecaution(clauses, null, 'anterior_tha_precautions', false);

  if (!hasAnyThaPack && !thaLiftedInNote) {
    const rawCtxDiag = String(pocContext?.diagnosis ?? '').trim();
    const cleanCtxDiag = rawCtxDiag
      .split(/\b(?:pmh|psh|past\s+medical\s+history|history\s+of)\b/i)[0]
      .trim();
    const activeNonPmhText = clauses
      .filter((c) => c.section !== 'pmh' && c.temporality !== 'historical' && c.experiencer === 'patient_involved')
      .map((c) => c.text)
      .join(' ');
    const combinedNonPmh = `${cleanCtxDiag} ${activeNonPmhText}`.trim();

    const hasBareTha =
      (cleanCtxDiag && !POC_DX_REMOTE_OR_LIFTED_RE.test(cleanCtxDiag) && BARE_THA_RE.test(cleanCtxDiag)) ||
      hasAffirmedCurrentNoteMatch(clauses, BARE_THA_RE);
    const isEarlyPostOp = isEarlyPostOpWindow(combinedNonPmh);

    if (hasBareTha && isEarlyPostOp) {
      const triggerSpan = findHipFlexionOver90OrHyperext(clauses, pocSide, extraction);
      if (triggerSpan) {
        findings.push({
          id: 'THA_APPROACH_UNSPECIFIED_CHECK',
          tier: TIERS.TIER_2_CONFIRM_REQUIRED,
          category: 'safety',
          title: 'Early Post-Op THA Approach Unspecified — Verify Precautions',
          detail: `Early post-op Total Hip Arthroplasty is documented without specifying surgical approach (posterior vs. direct anterior) or surgeon precaution status, alongside operative-limb hip movement ("${triggerSpan}"). Confirm surgical approach and whether active hip dislocation precautions apply (AAOS-THA-POST).`,
          citationIds: ['AAOS-THA-POST'],
          sourceSpan: triggerSpan,
        });
      }
    }
  }

  // Fail-visible contract: never silently drop an unrecognized activePrecautions token
  for (const token of resolved.unmonitoredTokens) {
    findings.push({
      id: 'UNMONITORED_PRECAUTION_NOTICE',
      tier: TIERS.TIER_2_CONFIRM_REQUIRED,
      category: 'safety',
      title: 'Unmonitored Active Precaution Requires Verification',
      detail: `Active precaution '${token}' is outside ClinicalGuard's automated v2 precaution packs — clinician verification required.`,
      citationIds: [],
      sourceSpan: token,
    });
  }

  return findings;
}

// ============================================================================
// 4. ENGINE 2: SECTION-SCOPED ENTITY LATERALITY EVALUATOR
// ============================================================================

const SIDE_ANATOMY_GROUP =
  '(?:knee|hip|shoulder|ankle|foot|elbow|wrist|hand|forearm|carpal|distal\\s+radius|radiocarpal|calf|leg|thigh|arm|upper\\s+extremit(?:y|ies)|lower\\s+extremit(?:y|ies)|extremity|limb|tka|tkr|uka|tha|thr|tsa|rtsa|tsr|rcr|acl|aclr|menisc(?:us|ectomy|al)|rotator\\s+cuff|hemiarthroplasty|femur|tibia|fibula|humerus|patella(?:r)?|achilles|quad(?:riceps)?|hamstring|glute(?:us|al)?|scapula(?:r)?|hemiparesis|hemiplegia|hemiparetic|stance|gait|elevation|abduction|adduction|flexion|extension|external\\s+rotation|internal\\s+rotation|dorsiflexion|plantarflexion|pronation|supination|arthroplasty|replacement|orif|fracture|sprain|tendinopathy|tendinitis|osteoarthritis|\\boa\\b|impingement|capsulitis|epicondylitis|epicondylalgia|sciatica|radiculopathy|mmt|arom|prom|rom|\\ble\\b|\\bue\\b)';

const SIDE_MOD_GROUP =
  '(?:(?:total|unicompartmental|reverse|primary|anterior|posterior|medial|lateral|distal|proximal|active|passive|closed[\\s-]?chain|upper|lower|sided|surgical|operative|hemiparetic|painful|terminal)[\\s-]+){0,2}';

const LEFT_ENTITY_RE = new RegExp(
  `\\b((?:LLE|LUE)(?:\\s+[a-z0-9/-]+){0,3}|(?:left|Lt\\.?|(?<![0-9])L\\.?(?!\\d|\\s*\\/?\\s*min|\\s*nc))[\\s-]+${SIDE_MOD_GROUP}${SIDE_ANATOMY_GROUP})\\b`,
  'gi'
);

const RIGHT_ENTITY_RE = new RegExp(
  `\\b((?:RLE|RUE)(?:\\s+[a-z0-9/-]+){0,3}|(?:right|Rt\\.?|(?<![0-9])R\\.?(?!\\d))[\\s-]+${SIDE_MOD_GROUP}${SIDE_ANATOMY_GROUP})\\b`,
  'gi'
);

const BILATERAL_LIMB_RE =
  /\b(?:bilateral(?:ly)?|B\/L|BL)\s+(?:(?:simultaneous|total|lower|upper|knee|hip|shoulder|ankle|foot|elbow|wrist|hand|forearm|leg|arm|extremit(?:y|ies)|le|ue|tka|tha|tsa|oa)\b)/gi;

const OBJ_ROM_LATERALITY_RE =
  /\b((?:left|right|Lt\.?|Rt\.?|(?<![0-9])L\.?(?!\d)|(?<![0-9])R\.?(?!\d)|LLE|RLE|LUE|RUE|bilateral|B\/L)\s+(?:knee|hip|shoulder|ankle|foot|elbow|wrist|hand|forearm|radiocarpal|carpal)\s+(?:(?:active|passive)\s+)?(?:(?:AROM|PROM|AAROM|ROM)(?:\s*(?:[:=]|to|at|of|is|was)?\s*-?\d{1,3}\s*(?:°|deg(?:rees?)?\b))?|(?:flex(?:ion)?|ext(?:ension)?|abd(?:uction)?|add(?:uction)?|IR|ER|internal\s+rotation|external\s+rotation|dorsiflexion|plantarflexion|DF|PF|pronation|supination|radial\s+deviation|ulnar\s+deviation|elevation)(?:\s+(?:AROM|PROM|AAROM|ROM))?(?:\s*(?:[:=]|to|at|of|is|was)?\s*-?\d{1,3}\s*(?:°|deg(?:rees?)?\b))?))/gi;

const OBJ_ROM_DEG_FIRST_LATERALITY_RE =
  /(?<![\d.])(-?\d{1,3}\s*(?:°|deg(?:rees?)?\b)\s+(?:of\s+)?(?:(?:active|passive|AROM|PROM|AAROM|ROM)\s+)?(?:(?:left|right|Lt\.?|Rt\.?|(?<![0-9])L\.?(?!\d)|(?<![0-9])R\.?(?!\d)|LLE|RLE|LUE|RUE|bilateral|B\/L)\s+(?:knee|hip|shoulder|ankle|foot|elbow|wrist|hand|forearm|radiocarpal|carpal)\s+(?:(?:active|passive|AROM|PROM|AAROM|ROM)\s+)?(?:flex(?:ion)?|ext(?:ension)?|abd(?:uction)?|add(?:uction)?|IR|ER|internal\s+rotation|external\s+rotation|dorsiflexion|plantarflexion|DF|PF|pronation|supination|elevation)\b|(?:flex(?:ion)?|ext(?:ension)?|abd(?:uction)?|add(?:uction)?|IR|ER|internal\s+rotation|external\s+rotation|dorsiflexion|plantarflexion|DF|PF|pronation|supination|elevation)\s+(?:(?:at|in|of)\s+(?:the\s+)?)?(?:left|right|Lt\.?|Rt\.?|(?<![0-9])L\.?(?!\d)|(?<![0-9])R\.?(?!\d)|LLE|RLE|LUE|RUE|bilateral|B\/L)\s+(?:knee|hip|shoulder|ankle|foot|elbow|wrist|hand|forearm|radiocarpal|carpal)\b)|\b(?:left|right|Lt\.?|Rt\.?|(?<![0-9])L\.?(?!\d)|(?<![0-9])R\.?(?!\d)|LLE|RLE|LUE|RUE|bilateral|B\/L)\s+(?:knee|hip|shoulder|ankle|foot|elbow|wrist|hand|forearm|radiocarpal|carpal)\s+(?:(?:active|passive|AROM|PROM|AAROM|ROM)\s+)?-?\d{1,3}\s*(?:°|deg(?:rees?)?\b)\s+(?:of\s+)?(?:flex(?:ion)?|ext(?:ension)?|abd(?:uction)?|add(?:uction)?|IR|ER|internal\s+rotation|external\s+rotation|dorsiflexion|plantarflexion|DF|PF|pronation|supination|elevation)\b)/gi;

const SURGICAL_ANCHOR_CLAUSE_RE =
  /\b(?:s\/p|status\s+post|post[\s-]?op(?:erative)?)\s+(?:the\s+)?(?:left|right|Lt\.?|Rt\.?|(?<![0-9])L\.?(?!\d)|(?<![0-9])R\.?(?!\d)|LLE|RLE|LUE|RUE)\b/i;

const VASCULAR_CALF_ONLY_RE =
  /\b(?:calf\s+(?:swelling|edema|warmth|erythema|tenderness|pain|girth)|dvt\s+screen|vascular\s+screen|popliteal|deep\s+venous|homans?)\b/i;

function extractSideMentionsFromText(rawText) {
  const masked = stripContralateralAndNoiseForLaterality(rawText);
  const mentions = [];

  BILATERAL_LIMB_RE.lastIndex = 0;
  let bm;
  while ((bm = BILATERAL_LIMB_RE.exec(masked)) !== null) {
    if (isStrictlyDeniedInClause(masked, bm.index, bm[0].length)) continue;
    mentions.push({ side: 'bilateral', span: rawText.slice(bm.index, bm.index + bm[0].length).trim(), regionId: matchRegionByToken(bm[0])?.id || null });
  }

  LEFT_ENTITY_RE.lastIndex = 0;
  let lm;
  while ((lm = LEFT_ENTITY_RE.exec(masked)) !== null) {
    if (isStrictlyDeniedInClause(masked, lm.index, lm[0].length)) continue;
    const span = rawText.slice(lm.index, lm.index + lm[0].length).trim();
    mentions.push({ side: 'L', span, regionId: matchRegionByToken(span)?.id || null });
  }

  RIGHT_ENTITY_RE.lastIndex = 0;
  let rm;
  while ((rm = RIGHT_ENTITY_RE.exec(masked)) !== null) {
    if (isStrictlyDeniedInClause(masked, rm.index, rm[0].length)) continue;
    const span = rawText.slice(rm.index, rm.index + rm[0].length).trim();
    mentions.push({ side: 'R', span, regionId: matchRegionByToken(span)?.id || null });
  }

  return mentions;
}

function sideSetOf(mentions) {
  const s = new Set();
  for (const m of mentions) {
    if (m.side === 'L' || m.side === 'R' || m.side === 'bilateral') s.add(m.side);
  }
  return s;
}

function summarizeSideSet(set) {
  if (set.has('bilateral') || (set.has('L') && set.has('R'))) return 'bilateral';
  if (set.has('L')) return 'L';
  if (set.has('R')) return 'R';
  return 'unclear';
}

/**
 * Evaluates section-scoped entity laterality across Diagnosis, Objective ROM, Objective Body,
 * Interventions, and Subjective while stripping PMH, contralateral comparisons, incidental
 * bilateral phrases, and cerebral hemisphere lesion sides.
 *
 * @returns {{ extractedSide: 'L'|'R'|'bilateral'|'unclear', mismatchFinding: object|null }}
 */
export function evaluateLaterality(parsedDoc, analyzedClauses, pocContext = {}, extraction = {}) {
  const doc = normalizeDoc(parsedDoc);
  const clauses = getClauses(doc, analyzedClauses);
  const pocSide = normalizeSide(pocContext?.treatedSide);
  const { pocRegions } = resolvePocDiagnosisAndRegions(pocContext, doc);
  const pocRegionIds = new Set(pocRegions.map((r) => r.id));

  const headerMentions = [];
  const objRomMentions = [];
  const objBodyMentions = [];
  const txMentions = [];
  const subjMentions = [];
  const unlabeledMentions = [];
  const surgicalAnchorMentions = [];
  const nonAnchorUnlabeledMentions = [];

  // 1. Collect Objective ROM mentions from extraction.stated_rom (non-historical, non-contralateral)
  for (const r of getRomEntries(extraction)) {
    if (!r || typeof r !== 'object') continue;
    const quote = String(r.source_quote || r.joint || '').trim();
    if (!quote) continue;
    if (isQuoteInHistoricalOrContralateralOnly(quote, clauses)) continue;

    const side =
      normalizeSide(r.side) !== 'unclear'
        ? normalizeSide(r.side)
        : /\b(?:bilateral|B\/L)\b/i.test(quote)
        ? 'bilateral'
        : extractExplicitLimbSideFromSpan(`${r.joint || ''} ${quote}`);
    if (!side) continue;
    const region = matchRegionByToken(`${r.joint || ''} ${quote}`);

    // Exempt clearing-screen ROM ONLY when it is on an off-region adjacent joint (never skip POC joint!)
    const matchingClause = clauses.find((c) => String(c.text ?? '').toLowerCase().includes(quote.toLowerCase()));
    if (matchingClause?.isClearingScreen && region && pocRegionIds.size > 0 && !pocRegionIds.has(region.id)) {
      continue;
    }

    objRomMentions.push({ side, span: quote, regionId: region?.id || null });
  }

  // 2. Collect section-scoped mentions from clauses (strictly excluding PMH, historical, contralateral; span-level denial check)
  for (const c of clauses) {
    if (c.section === 'pmh' || c.temporality === 'historical') continue;
    if (c.experiencer !== 'patient_involved') continue;
    if (c.section === 'plan' || c.section === 'assessment' || c.section === 'billing' || c.section === 'homebound') {
      continue;
    }

    const rawText = c.text || '';
    const masked = stripContralateralAndNoiseForLaterality(rawText);

    if (c.section === 'diagnosis') {
      headerMentions.push(...extractSideMentionsFromText(rawText));
      continue;
    }

    if (c.section === 'objective' || c.section === 'unlabeled') {
      for (const romRe of [OBJ_ROM_LATERALITY_RE, OBJ_ROM_DEG_FIRST_LATERALITY_RE]) {
        romRe.lastIndex = 0;
        let om;
        while ((om = romRe.exec(masked)) !== null) {
          if (isStrictlyDeniedInClause(masked, om.index, om[0].length)) continue;
          const span = rawText.slice(om.index, om.index + om[0].length).trim();
          const region = matchRegionByToken(span);
          // Never skip POC-joint ROM due to "pain-free"/"full"; only exempt off-region clearing screens
          if (c.isClearingScreen && region && pocRegionIds.size > 0 && !pocRegionIds.has(region.id)) {
            continue;
          }
          const side = /\b(?:bilateral|B\/L)\b/i.test(span)
            ? 'bilateral'
            : extractExplicitLimbSideFromSpan(span);
          if (side && !objRomMentions.some((x) => x.span.toLowerCase() === span.toLowerCase())) {
            objRomMentions.push({ side, span, regionId: region?.id || null });
          }
        }
      }
    }

    const clauseMentions = extractSideMentionsFromText(rawText);
    if (c.section === 'objective') {
      // Filter vascular-only calf screen mentions out of joint body laterality so DVT screen doesn't mask ROM error
      const filteredObj = VASCULAR_CALF_ONLY_RE.test(rawText)
        ? clauseMentions.filter((m) => !/\bcalf\b/i.test(m.span))
        : clauseMentions;
      objBodyMentions.push(...filteredObj);
    } else if (c.section === 'interventions') {
      txMentions.push(...clauseMentions);
    } else if (c.section === 'subjective') {
      subjMentions.push(...clauseMentions);
    } else if (c.section === 'unlabeled') {
      unlabeledMentions.push(...clauseMentions);
      if (SURGICAL_ANCHOR_CLAUSE_RE.test(masked)) {
        surgicalAnchorMentions.push(...clauseMentions);
      } else {
        const filteredUnl = VASCULAR_CALF_ONLY_RE.test(rawText)
          ? clauseMentions.filter((m) => !/\bcalf\b/i.test(m.span))
          : clauseMentions;
        nonAnchorUnlabeledMentions.push(...filteredUnl);
      }
    }
  }

  // Fallback header scan if diagnosis section wasn't in analyzedClauses
  if (headerMentions.length === 0 && doc.sections.diagnosis) {
    headerMentions.push(...extractSideMentionsFromText(doc.sections.diagnosis));
  }

  const headerSides = sideSetOf(headerMentions);
  const objRomSides = sideSetOf(objRomMentions);
  const objBodySides = sideSetOf(objBodyMentions);
  const txSides = sideSetOf(txMentions);
  const subjSides = sideSetOf(subjMentions);
  const unlabeledSides = sideSetOf(unlabeledMentions);

  // 3. Evaluate SIDE_MISMATCH
  let mismatchFinding = null;
  let offendingSide = null;

  if (pocSide === 'L' || pocSide === 'R') {
    const opp = getOppositeSide(pocSide);

    // 3a. Unambiguous wrong-side Objective ROM on POC region (or with zero POC-side ROM) -> Tier 3
    const oppRomHit = objRomMentions.find(
      (m) =>
        m.side === opp &&
        (pocRegionIds.size === 0 || !m.regionId || pocRegionIds.has(m.regionId) || !objRomSides.has(pocSide))
    );
    if (oppRomHit) {
      offendingSide = opp;
      mismatchFinding = {
        id: 'SIDE_MISMATCH',
        tier: TIERS.TIER_3_HARD_BLOCK,
        category: 'safety',
        title: 'Laterality / Treated Side Mismatch',
        detail: `Plan of Care specifies treated side "${pocSide}", but Objective ROM documents opposite side "${opp}" ("${oppRomHit.span}"). Verify correct operative/involved limb before finalizing documentation.`,
        citationIds: [],
        sourceSpan: oppRomHit.span,
      };
    }

    // 3b. Unambiguous wrong-side Skilled Interventions -> Tier 3
    if (!mismatchFinding && txSides.has(opp)) {
      const oppTxHit = txMentions.find(
        (m) =>
          m.side === opp &&
          (!txSides.has(pocSide) || (m.regionId && pocRegionIds.has(m.regionId)))
      );
      if (oppTxHit) {
        offendingSide = opp;
        mismatchFinding = {
          id: 'SIDE_MISMATCH',
          tier: TIERS.TIER_3_HARD_BLOCK,
          category: 'safety',
          title: 'Laterality / Treated Side Mismatch',
          detail: `Plan of Care specifies treated side "${pocSide}", but Skilled Interventions document opposite side "${opp}" ("${oppTxHit.span}"). Verify correct operative/involved limb before finalizing documentation.`,
          citationIds: [],
          sourceSpan: oppTxHit.span,
        };
      }
    }

    // 3c. Unambiguous wrong-side Objective body exam (e.g., RLE MMT / RUE elevation when POC is L) -> Tier 3
    if (!mismatchFinding && objBodySides.has(opp) && !objBodySides.has(pocSide) && !objRomSides.has(pocSide)) {
      const oppObjHit = objBodyMentions.find((m) => m.side === opp);
      if (oppObjHit) {
        offendingSide = opp;
        mismatchFinding = {
          id: 'SIDE_MISMATCH',
          tier: TIERS.TIER_3_HARD_BLOCK,
          category: 'safety',
          title: 'Laterality / Treated Side Mismatch',
          detail: `Plan of Care specifies treated side "${pocSide}", but Objective exam documents opposite side "${opp}" ("${oppObjHit.span}"). Verify correct operative/involved limb before finalizing documentation.`,
          citationIds: [],
          sourceSpan: oppObjHit.span,
        };
      }
    }

    // 3d. Unstructured body (no SOAP sections) wrong-side mentions -> Tier 3 if ROM/treatment, Tier 2 otherwise
    if (!mismatchFinding && unlabeledSides.has(opp) && !unlabeledSides.has(pocSide)) {
      const oppUnlabeledHit = unlabeledMentions.find((m) => m.side === opp);
      if (oppUnlabeledHit) {
        offendingSide = opp;
        mismatchFinding = {
          id: 'SIDE_MISMATCH',
          tier: TIERS.TIER_3_HARD_BLOCK,
          category: 'safety',
          title: 'Laterality / Treated Side Mismatch',
          detail: `Plan of Care specifies treated side "${pocSide}", but note documents opposite side "${opp}" ("${oppUnlabeledHit.span}"). Verify correct operative/involved limb before finalizing documentation.`,
          citationIds: [],
          sourceSpan: oppUnlabeledHit.span,
        };
      }
    }

    // 3e. Subjective-only wrong-side mismatch -> Tier 2 Confirm Required
    if (!mismatchFinding && subjSides.has(opp) && !subjSides.has(pocSide)) {
      const oppSubjHit = subjMentions.find(
        (m) =>
          m.side === opp &&
          (pocRegionIds.size === 0 || !m.regionId || pocRegionIds.has(m.regionId))
      );
      if (oppSubjHit) {
        offendingSide = opp;
        mismatchFinding = {
          id: 'SIDE_MISMATCH',
          tier: TIERS.TIER_2_CONFIRM_REQUIRED,
          category: 'safety',
          title: 'Laterality / Treated Side Mismatch',
          detail: `Plan of Care specifies treated side "${pocSide}", while Subjective history references opposite side "${opp}" ("${oppSubjHit.span}"). Confirm involved side before signing.`,
          citationIds: [],
          sourceSpan: oppSubjHit.span,
        };
      }
    }
  } else if (pocSide === 'unclear') {
    // Internal Diagnosis / POC-Dx / Surgical-Anchor vs Objective/Interventions contradiction check
    // when POC treatedSide is unspecified (LAT-09 & Blank-Slate PT Sandbox).
    let anchorSide = summarizeSideSet(headerSides);
    let anchorLabel = 'Note Diagnosis';

    if (anchorSide === 'unclear') {
      const rawCtxDiag = String(pocContext?.diagnosis ?? '').trim();
      const cleanCtxDiag = rawCtxDiag
        .split(/\b(?:pmh|psh|past\s+medical\s+history|history\s+of)\b/i)[0]
        .trim();
      if (cleanCtxDiag) {
        const pocDiagSides = sideSetOf(extractSideMentionsFromText(cleanCtxDiag));
        const resolvedPocDiagSide = summarizeSideSet(pocDiagSides);
        if (resolvedPocDiagSide === 'L' || resolvedPocDiagSide === 'R') {
          anchorSide = resolvedPocDiagSide;
          anchorLabel = 'Plan of Care Diagnosis';
        }
      }
    }

    if (anchorSide === 'unclear' && surgicalAnchorMentions.length > 0) {
      const surgSide = summarizeSideSet(sideSetOf(surgicalAnchorMentions));
      if (surgSide === 'L' || surgSide === 'R') {
        anchorSide = surgSide;
        anchorLabel = 'Post-op surgical anchor';
      }
    }

    if (anchorSide === 'L' || anchorSide === 'R') {
      const opp = getOppositeSide(anchorSide);
      const nonAnchorSides = sideSetOf(nonAnchorUnlabeledMentions);
      const oppRomHit = objRomMentions.find((m) => m.side === opp && !objRomSides.has(anchorSide));
      const oppTxHit = txMentions.find((m) => m.side === opp && !txSides.has(anchorSide));
      const oppObjHit = objBodyMentions.find(
        (m) => m.side === opp && !objBodySides.has(anchorSide) && !objRomSides.has(anchorSide)
      );
      const oppUnlabeledHit =
        anchorLabel !== 'Note Diagnosis'
          ? nonAnchorUnlabeledMentions.find(
              (m) => m.side === opp && !nonAnchorSides.has(anchorSide) && !objRomSides.has(anchorSide)
            )
          : null;
      const hit = oppRomHit || oppTxHit || oppObjHit || oppUnlabeledHit;
      if (hit) {
        offendingSide = opp;
        mismatchFinding = {
          id: 'SIDE_MISMATCH',
          tier: TIERS.TIER_3_HARD_BLOCK,
          category: 'safety',
          title: 'Internal Chart Laterality Contradiction',
          detail: `${anchorLabel} specifies side "${anchorSide}", but Objective/Interventions document opposite side "${opp}" ("${hit.span}"). Verify correct operative/involved limb before finalizing documentation.`,
          citationIds: [],
          sourceSpan: hit.span,
        };
      }
    }
  }

  // 4. Determine clean document-level extractedSide (never letting Diagnosis header mask wrong-side Obj/Tx)
  let extractedSide = 'unclear';
  if (mismatchFinding && offendingSide && !objRomSides.has(getOppositeSide(offendingSide))) {
    extractedSide = offendingSide;
  } else if (objRomSides.size > 0) {
    extractedSide = summarizeSideSet(objRomSides);
  } else if (txSides.size > 0) {
    extractedSide = summarizeSideSet(txSides);
  } else if (objBodySides.size > 0) {
    extractedSide = summarizeSideSet(objBodySides);
  } else if (headerSides.size > 0) {
    extractedSide = summarizeSideSet(headerSides);
  } else if (unlabeledSides.size > 0) {
    extractedSide = summarizeSideSet(unlabeledSides);
  } else if (subjSides.size > 0) {
    extractedSide = summarizeSideSet(subjSides);
  }

  return { extractedSide, mismatchFinding };
}

// ============================================================================
// 5. ENGINE 3: ANATOMICAL REGION & REGIONAL INTERDEPENDENCE ALIGNMENT
// ============================================================================

const COMPOUND_EXERCISE_IDIOM_RE =
  /\b(?:(?:single[\s-]?|double[\s-]?)?knee[\s-]?to[\s-]?chest|bent[\s-]?knee|straight[\s-]?leg\s+raises?|hands?\s+and\s+knees?|quadruped|(?:high|half|tall)[\s-]?kneeling|on\s+(?:hands?\s+and\s+knees?|elbows?|forearms?)|heel[\s-]?to[\s-]?shin|heel[\s-]?toe|hand[\s-]?held\s+dynamometer|hand[\s-]?rails?)\b/gi;

const ANKLE_PUMPS_RE = /\bankle\s+pumps?\b/gi;

const REFERRAL_LANGUAGE_RE =
  /\b(?:recommend(?:ed|ing|s)?|advise(?:d|s)?|suggest(?:ed|s)?|refer(?:ral|red)?\s+to|order\s+for)\b[^.,;\n]{0,40}$/i;

const GOAL_PREFIX_RE = /\b(?:goals?|target|stg|ltg|toward)\b[^,.;\n]*$/i;
const GOAL_SUFFIX_RE = /^\s*(?:\(\s*(?:goal|target)\s*\)|(?:goals?|target)\b)/i;
const DEFERRED_SUFFIX_RE =
  /^\s*(?:is|was|:|-)?\s*(?:deferred|pending|not\s+(?:measured|assessed|tested|stated|obtained)|unable)\b/i;

const OBJ_ROM_REGION_RE =
  /\b((?:(?:left|right|bilateral|Lt\.?|Rt\.?|(?<![0-9])L\.?(?!\d)|(?<![0-9])R\.?(?!\d)|B\/L)\s+)?(knee|hip|shoulder|ankle|foot|elbow|wrist|hand|forearm|lumbar|cervical|thoracic|sacroiliac|pelvic)\s+(?:(?:active|passive)\s+)?(?:(?:AROM|PROM|AAROM|ROM)(?:\s*(?:[:=]|to|at|of|is|was)?\s*-?\d{1,3}\s*(?:°|deg(?:rees?)?\b)(?:\s+(?:of\s+)?(?:flex(?:ion)?|ext(?:ension)?|abd(?:uction)?|add(?:uction)?|IR|ER|internal\s+rotation|external\s+rotation|dorsiflexion|plantarflexion|DF|PF|pronation|supination|rotation|lateral\s+flexion)\b)?)?|(?:flex(?:ion)?|ext(?:ension)?|abd(?:uction)?|add(?:uction)?|IR|ER|internal\s+rotation|external\s+rotation|dorsiflexion|plantarflexion|DF|PF|pronation|supination|radial\s+deviation|ulnar\s+deviation|rotation|lateral\s+flexion)(?:\s+(?:AROM|PROM|AAROM|ROM))?(?:\s+to|\s+at|\s+of|\s+is|\s+was|\s*[:=])?\s*-?\d{1,3}\s*(?:°|deg(?:rees?)?\b)))/gi;

const OBJ_ROM_DEG_FIRST_REGION_RE =
  /(?<![\d.])(-?\d{1,3}\s*(?:°|deg(?:rees?)?\b)\s+(?:of\s+)?(?:(?:left|right|bilateral|Lt\.?|Rt\.?|(?<![0-9])L\.?(?!\d)|(?<![0-9])R\.?(?!\d)|B\/L)\s+)?(knee|hip|shoulder|ankle|foot|elbow|wrist|hand|forearm|lumbar|cervical|thoracic|sacroiliac|pelvic)\s+(?:(?:active|passive|AROM|PROM|AAROM|ROM)\s+)?(?:flex(?:ion)?|ext(?:ension)?|abd(?:uction)?|add(?:uction)?|IR|ER|internal\s+rotation|external\s+rotation|dorsiflexion|plantarflexion|DF|PF|pronation|supination|rotation|lateral\s+flexion|elevation)\b|-?\d{1,3}\s*(?:°|deg(?:rees?)?\b)\s+(?:of\s+)?(?:flex(?:ion)?|ext(?:ension)?|abd(?:uction)?|add(?:uction)?|IR|ER|internal\s+rotation|external\s+rotation|dorsiflexion|plantarflexion|DF|PF|pronation|supination|rotation|lateral\s+flexion|elevation)\s+(?:(?:at|in|of)\s+(?:the\s+)?)?(?:(?:left|right|bilateral|Lt\.?|Rt\.?|(?<![0-9])L\.?(?!\d)|(?<![0-9])R\.?(?!\d)|B\/L)\s+)?(knee|hip|shoulder|ankle|foot|elbow|wrist|hand|forearm|lumbar|cervical|thoracic|sacroiliac|pelvic)\b|\b(?:(?:left|right|bilateral|Lt\.?|Rt\.?|(?<![0-9])L\.?(?!\d)|(?<![0-9])R\.?(?!\d)|B\/L)\s+)?(knee|hip|shoulder|ankle|foot|elbow|wrist|hand|forearm|lumbar|cervical|thoracic|sacroiliac|pelvic)\s+(?:(?:active|passive|AROM|PROM|AAROM|ROM)\s+)?-?\d{1,3}\s*(?:°|deg(?:rees?)?\b)\s+(?:of\s+)?(?:flex(?:ion)?|ext(?:ension)?|abd(?:uction)?|add(?:uction)?|IR|ER|internal\s+rotation|external\s+rotation|dorsiflexion|plantarflexion|DF|PF|pronation|supination|rotation|lateral\s+flexion|elevation)\b)/gi;

const TREATMENT_PATTERNS = [
  /\b((?:(?:left|right|bilateral|Lt\.?|Rt\.?|(?<![0-9])L\.?(?!\d)|(?<![0-9])R\.?(?!\d)|B\/L)\s+)?(knee|patellar|hip|shoulder|rotator\s+cuff|glenohumeral|scapular|subacromial|ankle|achilles|foot|gastrocnemius|soleus|elbow|epicondylitis|epicondylalgia|wrist|carpal|radiocarpal|forearm|hand|lumbar|low\s+back|cervical|neck|thoracic|mid[\s-]?back|sacroiliac|sij|pelvic)\s+(?:(?:active|passive|gentle|manual|joint|banded|resisted|eccentric|isometric|grade\s+[iv1-5]+(?:[\s-]+[iv1-5]+)?)\s+)?(?:AROM|PROM|AAROM|ROM|range\s+of\s+motion|mobiliz(?:ation|ed|ing)?|mob(?:s)?|stretch(?:es|ing|ed)?|strengthen(?:ing)?|exercise(?:s)?|therapy|treatment|manual\s+therapy|massage|manipulation|traction|glide(?:s)?|rehab(?:ilitation)?|soft\s+tissue|STM|flexion(?:\s*(?:\/|and)\s*extension)?|extension|abduction|adduction|external\s+rotation|internal\s+rotation|retraction|stabilization))\b(?!\s+(?:control|mechanics|strategy|precaution|alignment))/gi,
  /\b((?:provided|performed|completed|delivered|administered|applied|initiated|treated|worked\s+on|focused\s+on|targeted|mobilized|stretched)\s+(?:[a-z0-9'/-]+\s+){0,5}(knee|patellar|hip|shoulder|rotator\s+cuff|glenohumeral|scapular|ankle|achilles|foot|elbow|wrist|carpal|radiocarpal|forearm|hand|lumbar|low\s+back|cervical|neck|thoracic|sacroiliac|pelvic)(?:\s+(?:AROM|PROM|AAROM|ROM|mobiliz(?:ation)?|stretch(?:es|ing)?|strengthen(?:ing)?|exercise(?:s)?|treatment|therapy|massage|glide(?:s)?|flexion(?:\s*(?:\/|and)\s*extension)?|extension|external\s+rotation|internal\s+rotation))?)\b(?!(?:\s+|-)(?:hinge|(?:internal\s+|external\s+)?rotator|abductor|adductor|flexor|extensor|stabil(?:ity|iz)|alignment|control|mechanics|strategy|precaution|pelvic|blade|and\s+pelvic))/gi,
];

const SUBJ_COMPLAINT_RE =
  /\b((?:(?:left|right|bilateral|Lt\.?|Rt\.?|(?<![0-9])L\.?(?!\d)|(?<![0-9])R\.?(?!\d)|B\/L)\s+)?(?:(?:anterior|posterior|medial|lateral|upper|lower)\s+)?(knee|hip|shoulder|ankle|foot|elbow|wrist|hand|forearm|lumbar|cervical|thoracic|low\s+back|mid[\s-]?back|neck|pelvic|sacroiliac)\s+(?:pain|stiffness|tightness|aching|ache|soreness|swelling|weakness|discomfort|tenderness|instability|giving\s+way|catching|locking|clicking|popping))\b/gi;

function hasAffirmativeRegionInClauses(clauses, regions) {
  for (const c of clauses) {
    if (c.section === 'pmh' || PMH_INLINE_RE.test(c.text || '')) continue;
    if (c.temporality === 'historical' && !/\b(?:reports?\s+new|new\s+(?:onset|[a-z]+\s+){0,3}(?:pain|stiffness|aching|swelling))\b/i.test(c.text || '')) {
      continue;
    }
    const text = c.text || '';
    for (const r of regions) {
      const globalRe = new RegExp(r.clinicalRe.source, 'gi');
      let m;
      while ((m = globalRe.exec(text)) !== null) {
        if (!isStrictlyDeniedInClause(text, m.index, m[0].length)) {
          return true;
        }
      }
    }
  }
  return false;
}

function maskIdiomsForRegionScan(text, pocIds) {
  let s = maskWithSpaces(text, COMPOUND_EXERCISE_IDIOM_RE);
  if (pocIds.has('knee') || pocIds.has('hip') || pocIds.has('lumbar') || pocIds.has('pelvis_sij')) {
    s = maskWithSpaces(s, ANKLE_PUMPS_RE);
  }
  return s;
}

function isClauseClearingScreen(clause) {
  if (!clause) return false;
  return Boolean(clause.isClearingScreen) || CLEARING_SCREEN_RE.test(clause.text || '');
}

/**
 * Detects Plan-of-Care vs documented anatomical region mismatches with full support for:
 *   - 10 canonical ANATOMICAL_REGIONS
 *   - Note-body Diagnosis: swap detection against pocContext.diagnosis
 *   - Unified REFERRED_NEURO_EDGES across Objective, Interventions, and Subjective
 *   - APTA CPG REGIONAL_INTERDEPENDENCE_EDGES when the primary POC region is acknowledged
 *   - Numeric pain-free clearing screens & deferred POC ROM acknowledgment
 *
 * @returns {null | { tier: number, pocLabels: string, pocDiagLabel: string, offLabels: string, evidenceParts: string[], sourceSpan: string }}
 */
export function detectPocRegionMismatch(
  parsedDoc,
  analyzedClauses,
  extraction = {},
  pocContext = {},
  grounding = {}
) {
  const doc = normalizeDoc(parsedDoc);
  const clauses = getClauses(doc, analyzedClauses);

  const { pocRegions, pocDiagLabel, fromContext, noteDiagText, noteDiagRegions } =
    resolvePocDiagnosisAndRegions(pocContext, doc);
  if (pocRegions.length === 0) return null;

  const pocIds = new Set(pocRegions.map((r) => r.id));
  const pocLabels = pocRegions.map((r) => r.label).join(' / ');

  // 1. Build REFERRED_NEURO_EDGES exemptions using RESOLVED pocDiagLabel (never empty diagText!)
  const allowedReferredIds = new Set();
  for (const [srcId, edge] of Object.entries(REFERRED_NEURO_EDGES)) {
    if (pocIds.has(srcId) && edge.triggerRe.test(pocDiagLabel)) {
      for (const targetId of edge.exemptRegions) allowedReferredIds.add(targetId);
    }
  }

  // 2. Build APTA CPG REGIONAL_INTERDEPENDENCE_EDGES set
  const allowedRiIds = new Set();
  for (const r of pocRegions) {
    for (const adjId of REGIONAL_INTERDEPENDENCE_EDGES[r.id] || []) {
      allowedRiIds.add(adjId);
    }
  }

  // Partition active non-PMH clauses by section (preserving acute new-onset Subjective reports
  // mentioning "yesterday" while excluding true PMH/historical clauses; span-level negation is
  // evaluated per match so mid-clause cues like "maintain neutral" or "avoid valgus" never erase
  // earlier clinical spans in the same sentence).
  const isActiveNonPmh = (c) => {
    if (c.section === 'pmh') return false;
    if (PMH_INLINE_RE.test(c.text || '')) return false;
    if (c.temporality === 'historical') {
      // Allow new acute Subjective chief complaints referencing a recent onset ("after lifting groceries yesterday")
      return (
        c.section === 'subjective' &&
        /\b(?:reports?\s+new|new\s+(?:onset|[a-z]+\s+){0,3}(?:pain|stiffness|aching|swelling|weakness))\b/i.test(
          c.text || ''
        )
      );
    }
    return true;
  };

  const activeClauses = clauses.filter(isActiveNonPmh);
  const objClauses = activeClauses.filter((c) => c.section === 'objective');
  const txClauses = activeClauses.filter((c) => c.section === 'interventions');
  const subjClauses = activeClauses.filter((c) => c.section === 'subjective');
  const unlabeledClauses = activeClauses.filter((c) => c.section === 'unlabeled');

  const effectiveObjClauses = objClauses.length > 0 ? objClauses : unlabeledClauses;
  const effectiveTxClauses =
    txClauses.length > 0
      ? txClauses
      : unlabeledClauses.filter(
          (c) =>
            c.temporality !== 'plan_or_goal' &&
            !/\b(?:post[\s-]?op|status\s+post|s\/p|\d{2}yo\s+post)\b/i.test(c.text) &&
            !/\b(?:flex(?:ion)?|ext(?:ension)?)\s*(?:[:=]|is|was|to|at|of)?\s*-?\d{1,3}\s*(?:°|deg)/i.test(c.text) &&
            !/\b-?\d{1,3}\s*(?:°|deg(?:rees?)?\b)[^.;\n]{0,28}\b(?:flex(?:ion)?|ext(?:ension)?|abd(?:uction)?|add(?:uction)?)\b/i.test(c.text)
        );
  const effectiveSubjClauses =
    subjClauses.length > 0
      ? subjClauses
      : unlabeledClauses.filter((c) =>
          /\b(?:reports?|complains?|c\/o|states?|presents?\s+with|pain|stiffness|tightness|soreness|aching)\b/i.test(
            c.text
          )
        );

  // 3. Determine primary POC region acknowledgment across Subjective, Objective (incl. deferred ROM!), and Interventions
  const romEntries =
    Array.isArray(grounding?.verifiedRom) && grounding.verifiedRom.length > 0
      ? grounding.verifiedRom.filter((r) => r && r.grounded !== false)
      : getRomEntries(extraction);

  const hasPocRomEntry = romEntries.some((entry) => {
    if (!entry || typeof entry !== 'object') return false;
    const romText = `${entry.joint || ''} ${entry.source_quote || ''}`;
    return pocRegions.some((r) => r.jointRe.test(romText) || r.clinicalRe.test(romText));
  });

  const hasPocObjRomMention =
    hasPocRomEntry ||
    effectiveObjClauses.some((c) => {
      const text = c.text || '';
      if (
        !/\b(?:arom|prom|aarom|rom|goniometr\w*|flex(?:ion)?|ext(?:ension)?|abd(?:uction)?|add(?:uction)?|dorsiflexion|plantarflexion|rotation)\b/i.test(
          text
        )
      ) {
        return false;
      }
      return pocRegions.some((r) => r.jointRe.test(text));
    });

  const hasPocSubjective = hasAffirmativeRegionInClauses(effectiveSubjClauses, pocRegions);
  const hasPocTreatment = hasAffirmativeRegionInClauses(effectiveTxClauses, pocRegions);

  const isExemptRegion = (regionId, sectionKind = 'rom') => {
    if (pocIds.has(regionId)) return true;
    if (allowedReferredIds.has(regionId)) return true;
    if (allowedRiIds.has(regionId)) {
      if (sectionKind === 'rom') return hasPocObjRomMention;
      if (sectionKind === 'tx') return hasPocTreatment;
      if (sectionKind === 'subj') return hasPocSubjective || (hasPocObjRomMention && hasPocTreatment);
    }
    return false;
  };

  const offRegionMap = new Map();
  const evidenceParts = [];
  const spans = [];
  const addSpan = (span) => {
    const clean = String(span ?? '').trim();
    if (clean && !spans.includes(clean)) spans.push(clean);
  };

  // 4. Note-body Diagnosis: header swap detection against pocContext.diagnosis
  let hasDiagnosisSwap = false;
  if (fromContext && noteDiagRegions.length > 0) {
    const overlapsPoc = noteDiagRegions.some((r) => pocIds.has(r.id));
    if (!overlapsPoc) {
      hasDiagnosisSwap = true;
      for (const r of noteDiagRegions) {
        offRegionMap.set(r.id, r.label);
      }
      addSpan(noteDiagText);
      evidenceParts.push(
        `Note Diagnosis ("${noteDiagText}") targets ${noteDiagRegions.map((r) => r.label).join('/')} instead of ${pocLabels}`
      );
    }
  }

  // 5. Objective / Measured ROM mismatch
  const offRomByRegion = new Map();
  for (const entry of romEntries) {
    if (!entry || typeof entry !== 'object' || typeof entry.degrees !== 'number') continue;
    const romText = `${entry.joint || ''} ${entry.source_quote || ''}`;
    if (pocRegions.some((r) => r.jointRe.test(romText))) continue;

    // Exempt clearing-screen ROM even when numeric degrees are documented
    const quote = String(entry.source_quote || entry.joint || '').trim();
    const matchingClause = clauses.find(
      (c) => quote && String(c.text ?? '').toLowerCase().includes(quote.toLowerCase())
    );
    if (matchingClause) {
      if (matchingClause.section === 'pmh' || matchingClause.temporality === 'historical') continue;
      if (isClauseClearingScreen(matchingClause)) continue;
      // SLR / neurodynamic screen on lumbar POC
      if (pocIds.has('lumbar') && /\b(?:slr|straight\s+leg\s+raise|slump|neurodynamic)\b/i.test(matchingClause.text)) {
        continue;
      }
    }

    const offRegion = ANATOMICAL_REGIONS.find((r) => !pocIds.has(r.id) && r.jointRe.test(romText));
    if (offRegion && !isExemptRegion(offRegion.id, 'rom') && !offRomByRegion.has(offRegion.id)) {
      offRomByRegion.set(offRegion.id, { region: offRegion, span: quote });
    }
  }

  for (const c of effectiveObjClauses) {
    if (isClauseClearingScreen(c)) continue;
    if (pocIds.has('lumbar') && /\b(?:slr|straight\s+leg\s+raise|slump|neurodynamic)\b/i.test(c.text)) {
      continue;
    }
    const rawClause = c.text || '';
    const scanText = maskIdiomsForRegionScan(rawClause, pocIds);
    for (const regionRomRe of [OBJ_ROM_REGION_RE, OBJ_ROM_DEG_FIRST_REGION_RE]) {
      regionRomRe.lastIndex = 0;
      let rm;
      while ((rm = regionRomRe.exec(scanText)) !== null) {
        if (isNegatedOrEducatedInClause(scanText, rm.index, rm[0].length)) continue;
        const prefix = scanText.slice(Math.max(0, rm.index - 36), rm.index);
        const suffix = scanText.slice(rm.index + rm[0].length, rm.index + rm[0].length + 28);
        if (GOAL_PREFIX_RE.test(prefix) || GOAL_SUFFIX_RE.test(suffix) || DEFERRED_SUFFIX_RE.test(suffix)) {
          continue;
        }
        const region = matchRegionByToken(rm[2] || rm[3] || rm[4]);
        if (!region || isExemptRegion(region.id, 'rom')) continue;
        if (!offRomByRegion.has(region.id)) {
          offRomByRegion.set(region.id, {
            region,
            span: rawClause.slice(rm.index, rm.index + rm[0].length).trim(),
          });
        }
      }
    }
  }

  const offRomHits = Array.from(offRomByRegion.values());
  const hasRomMismatch = offRomHits.length > 0 && !hasPocObjRomMention;
  if (hasRomMismatch) {
    for (const hit of offRomHits) {
      offRegionMap.set(hit.region.id, hit.region.label);
      addSpan(hit.span);
    }
    evidenceParts.push(
      `Objective ROM ("${offRomHits[0].span}") with no ${pocLabels} ROM documented`
    );
  }

  // 6. Skilled Interventions / Treatment mismatch (applies REFERRED_NEURO_EDGES + RI uniformly!)
  const offTxByRegion = new Map();
  for (const c of effectiveTxClauses) {
    const rawClause = c.text || '';
    const scanText = maskIdiomsForRegionScan(rawClause, pocIds);

    for (const re of TREATMENT_PATTERNS) {
      re.lastIndex = 0;
      let tm;
      while ((tm = re.exec(scanText)) !== null) {
        if (isNegatedOrEducatedInClause(scanText, tm.index, tm[0].length)) continue;
        const prefix = scanText.slice(Math.max(0, tm.index - 42), tm.index);
        if (REFERRAL_LANGUAGE_RE.test(prefix)) continue;

        const afterToken = scanText.slice(tm.index + tm[0].length, tm.index + tm[0].length + 28);
        if (
          /\b(?:squat|step[\s-]?down|gait|valgus)\b/i.test(afterToken) &&
          /\b(?:flexion|extension|abduction|adduction)\b/i.test(tm[1])
        ) {
          continue;
        }
        // Skip bare Objective-style ROM measurements when scanning unstructured unlabeled text
        if (
          txClauses.length === 0 &&
          /\b(?:flexion|extension|abduction|adduction)\s*(?:[:=]|to|at|of)?\s*-?\d/i.test(
            scanText.slice(tm.index, tm.index + tm[0].length + 14)
          )
        ) {
          continue;
        }

        const region = matchRegionByToken(tm[2]);
        if (!region || isExemptRegion(region.id, 'tx')) continue;

        const span = rawClause.slice(tm.index, tm.index + tm[0].length).trim();
        const prev = offTxByRegion.get(region.id);
        if (!prev || span.length > prev.span.length) {
          offTxByRegion.set(region.id, { region, span });
        }
      }
    }
  }

  const offTxHits = Array.from(offTxByRegion.values());
  const hasTreatmentMismatch = offTxHits.length > 0 && !hasPocTreatment;
  if (hasTreatmentMismatch) {
    for (const hit of offTxHits) {
      offRegionMap.set(hit.region.id, hit.region.label);
      addSpan(hit.span);
    }
    evidenceParts.push(
      `Skilled intervention ("${offTxHits[0].span}") without ${pocLabels} treatment`
    );
  }

  // 7. Subjective chief complaint mismatch
  const offSubjHits = [];
  for (const c of effectiveSubjClauses) {
    const rawClause = c.text || '';
    const scanText = maskWithSpaces(rawClause, CONTRALATERAL_COMPENSATION_RE);
    SUBJ_COMPLAINT_RE.lastIndex = 0;
    let sm;
    while ((sm = SUBJ_COMPLAINT_RE.exec(scanText)) !== null) {
      if (isNegatedOrEducatedInClause(scanText, sm.index, sm[0].length)) continue;
      const afterSubj = scanText.slice(sm.index + sm[0].length, sm.index + sm[0].length + 24);
      if (/^\s*(?:is|was)?\s*(?:resolved|improved|gone|pain[\s-]?free)\b/i.test(afterSubj)) {
        continue;
      }
      const region = matchRegionByToken(sm[2]);
      if (!region || isExemptRegion(region.id, 'subj')) continue;
      offSubjHits.push({ region, span: rawClause.slice(sm.index, sm.index + sm[0].length).trim() });
    }
  }

  const hasSubjectiveMismatch = offSubjHits.length > 0 && !hasPocSubjective;
  if (hasSubjectiveMismatch) {
    for (const hit of offSubjHits) {
      offRegionMap.set(hit.region.id, hit.region.label);
      addSpan(hit.span);
    }
    evidenceParts.push(
      `Subjective complaint ("${offSubjHits[0].span}") without ${pocLabels} subjective status`
    );
  }

  if (!hasDiagnosisSwap && !hasRomMismatch && !hasTreatmentMismatch && !hasSubjectiveMismatch) {
    return null;
  }

  const tier =
    hasDiagnosisSwap || hasRomMismatch || hasTreatmentMismatch
      ? TIERS.TIER_3_HARD_BLOCK
      : TIERS.TIER_2_CONFIRM_REQUIRED;

  return {
    tier,
    pocLabels,
    pocDiagLabel,
    offLabels: Array.from(offRegionMap.values()).join(' / '),
    evidenceParts,
    sourceSpan: spans.join(' | '),
  };
}
