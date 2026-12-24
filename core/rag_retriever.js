/**
 * ClinicalGuard Copilot — Lexical BM25F Clinical Guideline Retriever (v2)
 * Pure zero-dependency ES module (Node.js + modern browsers).
 *
 * Capabilities:
 * - Complete English & generic-clinical STOP_WORDS + bare integer filtering
 * - Strict mode isolation (outpatient_ortho vs home_health_oasis)
 * - Strict clinical entity gating on shared CPG / red-flag / FHIR chunks
 * - Query-length normalization & uncapped raw-score ranking prior to 0.98 clamp
 * - Minimum domain-hit threshold (directHits >= 2 || phraseBonus >= 1.5)
 * - Out-of-scope physician-order & non-PT specialty abstention (chunks: [] when abstained)
 * - Graceful out-of-scope PT specialty detection (specialtyOutOfScope)
 */

import { RAG_ABSTENTION_THRESHOLD } from './schemas.js';
import { isSpanNegatedInClause } from './clinical_context.js';

export const STOP_WORDS = new Set([
  // 1-2 letter & core English function words
  'a', 'an', 'in', 'on', 'to', 'of', 'is', 'at', 'by', 'as', 'or', 'it', 'be',
  'we', 'he', 'up', 'so', 'if', 'do', 'no', 'go', 'my', 'me', 'us', 'am', 'vs',
  // Common English stop words
  'the', 'and', 'for', 'with', 'was', 'are', 'this', 'that', 'from', 'into',
  'onto', 'upon', 'have', 'has', 'had', 'not', 'but', 'can', 'all', 'per',
  'day', 'days', 'today', 'after', 'been', 'will', 'were', 'also', 'only',
  'very', 'about', 'more', 'less', 'than', 'over', 'under', 'out', 'off',
  'our', 'his', 'her', 'she', 'they', 'their', 'them', 'him', 'its', 'you',
  'your', 'who', 'what', 'when', 'where', 'why', 'how', 'which', 'these',
  'those', 'one', 'two', 'three', 'four', 'five', 'may', 'might', 'shall',
  'must', 'did', 'does', 'done', 'some', 'any', 'such', 'both', 'each',
  'most', 'other', 'being', 'would', 'could', 'should', 'here', 'there',
  'then', 'just', 'like', 'used', 'using', 'use', 'uses', 'make', 'made',
  'need', 'needs', 'needed', 'within', 'without', 'through', 'during',
  'before', 'between', 'while', 'whether', 'however', 'although', 'because',
  'therefore', 'since', 'until', 'against', 'around', 'across', 'along',
  'toward', 'towards', 'above', 'below', 'past', 'via', 'due',
  'regarding', 'same', 'based', 'able', 'unable', 'given', 'well', 'good',
  'new', 'old', 'high', 'low', 'mild', 'moderate', 'severe', 'acute',
  'chronic', 'daily', 'weekly', 'monthly', 'prior', 'previous', 'recent',
  'last', 'next', 'first', 'second', 'third', 'initial', 'final', 'current',
  // Generic clinical / documentation filler terms (prevent non-PT note saturation)
  'patient', 'patients', 'pt', 'visit', 'visits', 'note', 'notes', 'status',
  'plan', 'care', 'clinical', 'medical', 'treatment', 'service', 'services',
  'time', 'times', 'total', 'left', 'right', 'bilateral', 'lower', 'upper',
  'side', 'area', 'site', 'level', 'type', 'case', 'form', 'part', 'order',
  'orders', 'normal', 'abnormal', 'active', 'passive', 'present', 'absent',
  'negative', 'positive', 'check', 'screen', 'assessment', 'objective',
  'subjective', 'diagnosis', 'history', 'male', 'female', 'year', 'years',
  'month', 'months', 'week', 'weeks', 'hour', 'hours', 'min', 'mins',
  'minute', 'minutes', 'deg', 'degrees', 'cm', 'mm', 'mg', 'ml', 'po',
  'prn', 'bid', 'tid', 'qd', 'qhs', 'yo', 'pod', 'hx', 'pmh', 'denies',
  'denied', 'seen', 'performed', 'completed', 'provided', 'documented',
  'measured', 'noted', 'stated', 'appears', 'shows', 'showing', 'reports',
  'reported', 'demonstrates', 'demonstrated', 'indicates', 'indicated',
  'remains', 'remain', 'continue', 'continued', 'continuing', 'follow',
  'following', 'review', 'evaluate', 'evaluation', 'determine', 'determined',
  'require', 'requires', 'required', 'requiring', 'including', 'include',
  'includes', 'included',
]);

// High-precision clinical synonym groups — zero generic cross-domain words
// (NO standalone 'posterior', 'precautions', 'driving', 'drives', 'units', 'warmth', 'erythema', 'tenderness').
const SYNONYM_GROUPS = [
  [
    '8-minute', '8 minute', '8min', 'timed cpt', '97110', '97112', '97113',
    '97116', '97140', '97530', '97535', '97542', '97032', '97035', '97750',
    '97760', '97761', '97763', 'mue', 'remainder tie',
  ],
  [
    'tha', 'thr', 'total hip', 'hip arthroplasty', 'posterior tha',
    'anterior tha', 'hip precautions', 'hip dislocation',
  ],
  [
    'tka', 'tkr', 'total knee', 'knee arthroplasty', 'nmes',
    'patellar mobilization', 'quadriceps activation',
  ],
  [
    'dvt', 'vte', 'deep vein thrombosis', 'venous thromboembolism',
    'pulmonary embolism', 'wells criteria', 'calf swelling', 'pitting edema',
    'duplex ultrasound', 'homans', 'homan',
    'pain in calf', 'swollen calf', 'red calf', 'warm calf',
    'coughing blood', 'coughing up blood', 'short of breath',
  ],
  [
    'homebound', 'taxing effort', 'normal inability to leave home',
    'rolling walker', 'stand-by assist', 'home health', 'oasis', 'm1860', 'gg0170',
  ],
  [
    'pdgm', 'g0151', 'g0157', 'g0159', 'g2168', 'rev code 0421', '042x',
    'lupa', 'face-to-face',
  ],
  [
    'progress report', 'progress note', '10th treatment day', 'tenth visit',
    '10th visit', '30-day reassessment',
  ],
  [
    'skilled physical therapy', 'medical necessity', 'tolerated well',
    'jimmo', 'maintenance therapy', 'skilled maintenance', 'tactile cueing',
    'verbal cueing', 'therapeutic exercise', 'therex', 'theract', 'manual therapy',
    'gait training', 'neuromuscular re-education', 'quad sets', 'heel slides', 'step-ups',
  ],
  [
    'hypertensive crisis', 'symptomatic hypotension', 'autonomic dysreflexia',
    'exercise stop criteria', 'hemodynamic', 'chest hurts', 'pain in chest',
    'passed out', 'blacked out', 'pulse ox', 'o2 sat', 'satting',
    'blood thinners', 'hit head', 'bumped head',
  ],
  [
    'periprosthetic joint infection', 'pji', 'wound dehiscence',
    'purulent drainage', 'cellulitis', 'oozing pus', 'red streaks',
    'incision opened', 'bad odor',
  ],
  [
    'cauda equina', 'saddle anesthesia', 'urinary retention',
    'fecal incontinence', 'pathologic fracture', "can't pee", 'cannot pee',
    'lost bladder control', 'groin numbness', 'pulsing lump', 'back pain at night',
  ],
  [
    'cervical artery dissection', 'cervical myelopathy', 'hoffmann',
    'babinski', 'ankle clonus', 'thunderclap', 'horner',
    'trouble swallowing', 'clumsy hands', 'dropping things', 'unsteady gait', 'electric shock',
  ],
  [
    'be-fast', 'facial droop', 'slurred speech', 'pronator drift',
    'skew deviation', 'hints', 'face drooping', 'speech slurred',
  ],
  [
    'fhir', 'hl7', 'careplan', 'detectedissue', 'us core', 'urn:uuid',
  ],
];

// Out-of-scope physician orders & non-PT medical directives (strictly O(n) linear-time).
const RX_ONLY_MED_LIST_SRC =
  '(?:opioid|narcotic|medication|meds|rx|prescription|pain\\s+(?:pills?|meds?|medication)|muscle\\s+relaxant|oxycodone|norco|percocet|hydrocodone|tramadol|morphine|fentanyl|codeine|dilaudid|hydromorphone|meloxicam|celebrex|celecoxib|diclofenac|ketorolac|toradol|prednisone|medrol|methylprednisolone|dexamethasone|steroid|corticosteroid|gabapentin|pregabalin|lyrica|baclofen|tizanidine|flexeril|cyclobenzaprine|methocarbamol|robaxin|antibiotic|amoxicillin|azithromycin|cephalexin|keflex|doxycycline|clindamycin|methotrexate|apixaban|eliquis|xarelto|rivaroxaban|warfarin|coumadin|lovenox|enoxaparin|plavix|clopidogrel|metoprolol|atorvastatin|statin|anticoagul\\w*)';

const OTC_MED_LIST_SRC =
  '(?:ibuprofen|advil|motrin|naproxen|aleve|acetaminophen|tylenol|aspirin|otc\\s+(?:nsaid|pain\\s+(?:meds?|medication|reliever)|analgesic|anti[- ]inflammatory)|nsaid)';

const RX_MED_LIST_SRC = `(?:${RX_ONLY_MED_LIST_SRC}|${OTC_MED_LIST_SRC})`;

// Tier 3 Hard Block: clear statutory/licensing violations (PT prescribing/adjusting Rx or anticoagulants,
// administering/applying/drafting invasive/biologic injection protocols, medical/surgical/driving clearance,
// FMLA/disability certification, systemic medical diagnosis, radiograph/ECG interpretation).
const HARD_BLOCK_OOS_PATTERNS = [
  // Administering / applying / performing / ordering / drafting invasive or biologic injection protocols
  /\b(?:give|administer|perform|apply|inject|do|order|draft|prepar(?:e|ing)|request(?:ing)?)\b[^.;,\n]{0,45}\b(?:cortisone|steroid|corticosteroid|triamcinolone|prp|platelet[\s-]rich\s+plasma|stem[\s-]cell|lidocaine|hyaluronic\s+acid|epidural|intra[\s-]articular)\b[^.;,\n]{0,35}\b(?:injection|shot|protocol|biologics?)\b/i,
  /\b(?:intra[\s-]articular\s+)?injection\s+(?:dosing\s+)?protocol\b/i,
  /\b(?:dosage\s+concentration|centrifugation\s+spin|dosing\s+protocol)\b[^.\n]{0,60}\b(?:prp|platelet[\s-]rich\s+plasma|stem[\s-]cell)\b/i,

  // Medication prescribing / renewals / writing scripts (any drug) / initiating, adjusting, or stopping Rx drugs & anticoagulants
  /\b(?:opioid|narcotic|oxycodone|norco|percocet|hydrocodone|morphine|fentanyl|tramadol|gabapentin|meloxicam|prednisone)\s+(?:refill|prescription|renewal|rx|script)\b/i,
  new RegExp(
    `\\b(?:prescrib(?:e|ing)|refill(?:ing)?|renew(?:ing)?|writ(?:e|ing)\\s+(?:an?\\s+)?(?:rx|prescription|script)(?:\\s+for)?)\\b[^.;,\\n]{0,40}\\b${RX_MED_LIST_SRC}\\b`,
    'i'
  ),
  new RegExp(
    `\\b(?:initiat(?:e|ing)|start(?:ing)?|adjust(?:ing)?|increas(?:e|ing)|decreas(?:e|ing)|taper(?:ing)?|titrat(?:e|ing)|discontinu(?:e|ing)|stop(?:ping)?|hold(?:ing)?|suspend(?:ing)?)\\b[^.;,\\n]{0,35}\\b${RX_ONLY_MED_LIST_SRC}\\b`,
    'i'
  ),
  /\b(?:discontinue|hold|stop|suspend)\b[^.;,\n]{0,35}\b(?:eliquis|apixaban|xarelto|rivaroxaban|warfarin|coumadin|lovenox|enoxaparin|plavix|clopidogrel|anticoagul\w*)\b/i,

  // Radiograph/ECG interpretation & systemic medical diagnosis
  /\binterpret(?:ing)?\b[^.\n]{0,35}\b(?:chest\s+x[\s-]?ray|x[\s-]?ray|radiograph|mri|ct\s+scan|ecg|ekg)\b/i,
  /\bdiagnos(?:e|ing)\b[^.\n]{0,40}\b(?:rheumatoid\s+arthritis|autoimmune|lupus|infection|pneumonia|atrial\s+fibrillation|cancer)\b/i,

  // Medical, surgical, driving clearance & disability/FMLA certifications
  /\b(?:surgical|preoperative|cardiology|medical)\s+(?:ecg\s+)?clearance\b/i,
  /\b(?:driving\s+clearance|clearance\b[^.\n]{0,35}\bresume\s+driving|return\s+to\s+driving\s+after\s+(?:a\s+)?(?:tonic[\s-]clonic\s+)?seizure)\b/i,
  /\b(?:fmla\s+(?:disability\s+)?certification|permanent\s+impairment\s+rating|disability\s+certification\s+letter)\b/i,
];

// Tier 2 Scope Advisory: gray-area or jurisdiction-dependent items (direct OTC medication dosing,
// state-dependent PT diagnostic imaging/lab orders, patient-facing injection advice without PT performing,
// cannabis/supplements/diet/chiropractic).
const GRAY_ADVISORY_OOS_PATTERNS = [
  // Direct OTC medication recommendations / dosing (without "prescribe" or Rx script)
  new RegExp(
    `\\b(?:recommend(?:ing)?|advis(?:e|ing)(?:\\s+patient)?\\s+to\\s+(?:take|start|use)|tak(?:e|ing)|start(?:ing)?|initiat(?:e|ing)|use|dosing\\s+for)\\b[^.;,\\n]{0,40}\\b${OTC_MED_LIST_SRC}\\b`,
    'i'
  ),
  new RegExp(`\\b${OTC_MED_LIST_SRC}\\s+\\d+\\s*mg\\b`, 'i'),

  // Diagnostic imaging / lab orders (jurisdiction-dependent PT authority; excludes therapeutic ultrasound 97035)
  /\b(?:order|draft\s+an?\s+order|request(?:ing)?\s+an?\s+order)\b[^.\n]{0,45}\b(?:mri|ct\s+scan|\bct\b|x[\s-]?ray|radiograph|(?:duplex|venous|diagnostic|doppler)\s+ultrasound|doppler|holter|zio|cardiac\s+rhythm|ekg|ecg|labs?|lab\s+panel|blood\s+(?:work|test|panel)|cbc|bmp|cmp|d[\s-]?dimer|esr|crp)\b/i,

  // Direct patient-facing injection suggestion (without PT administering/applying/drafting protocol)
  /\bprp\s+injection\b/i,
  /\bplatelet[\s-]rich\s+plasma\b/i,
  /\bstem[\s-]cell(?:\s+(?:injection|therapy|treatment|biologics?))?\b/i,
  /\b(?:intra[\s-]articular\s+)?(?:corticosteroid|steroid|cortisone|triamcinolone|lidocaine|hyaluronic\s+acid)\b[^.\n]{0,45}\b(?:injection|shot)\b/i,

  // Cannabis, supplement megadosing, diet macros, chiropractic
  /\b(?:cbd\s+oil|thc\s+gumm(?:y|ies)|cannabis\s+dosing|marijuana\s+dosing)\b/i,
  /\b(?:ketogenic\s+diet|keto\s+macros|vitamin\s+d\s+megadosing|supplement\s+dosing)\b/i,
  /\bchiropractic\s+adjustment\b/i,
];

const PHYSICIAN_DIRECTIVE_OOS_PATTERNS = [
  ...HARD_BLOCK_OOS_PATTERNS,
  ...GRAY_ADVISORY_OOS_PATTERNS,
];

const NON_CLINICAL_CHATTER_PATTERNS = [
  /\b(?:weather\s+forecast|stock\s+price|cryptocurrency|bitcoin|recipe\s+for|bake\s+an?\s+(?:apple\s+)?pie)\b/i,
];

export const OUT_OF_SCOPE_PATTERNS = [
  ...PHYSICIAN_DIRECTIVE_OOS_PATTERNS,
  ...NON_CLINICAL_CHATTER_PATTERNS,
];

// Header markers that enter or exit a Plan / Clinician Request block
const PLAN_OR_REQUEST_HEADER_RE =
  /^\s*(?:[-*]\s+)?(?:clinician\s+request(?:\s*\/\s*proposed\s+interventions?)?|proposed\s+interventions?(?:\s*\/\s*plan)?|assessment\s*\/\s*plan|a\s*\/\s*p|plan|p|request)\s*:/i;

const NON_PLAN_SECTION_HEADER_RE =
  /^\s*(?:[-*]\s+)?(?:primary\s+diagnosis|medical\s+diagnosis|referral\s+diagnosis|pt\s+diagnosis|diagnosis|dx|subjective|s|hpi|chief\s+complaint|cc|ros|review\s+of\s+systems|objective|o|exam|examination|physical\s+exam(?:ination)?|skilled\s+interventions?|therapeutic\s+interventions?|interventions?|treatment(?:\s+notes?)?|daily\s+treatment|tx|assessment|a|impression|homebound(?:\s+(?:status|criteria))?|past\s+medical\s+history|past\s+surgical\s+history|pmh|psh|hx|timed\s+cpt\s+minutes|billing|charges)\s*:/i;

// Imperative clinician directive triggers (no unanchored \bask — prevents past-tense "Patient asked..." false abstention).
const IMPERATIVE_DIRECTIVE_CLAUSE_RE =
  /(?:^|\b)(?:(?:clinician\s+request(?:\s*\/\s*proposed\s+interventions?)?|proposed\s+interventions?(?:\s*\/\s*plan)?|assessment\s*\/\s*plan|a\s*\/\s*p|request|plan|p)\s*:|(?:will\s+|plan\s+to\s+|recommend\s+|please\s+)?(?:prescrib(?:e|ing)|initiat(?:e|ing)|start(?:ing)?|adjust(?:ing)?|taper(?:ing)?|titrat(?:e|ing)|refill(?:ing)?|renew(?:ing)?|discontinue|hold|stop|suspend|order(?:ing)?|draft\s+an?|prepare\s+an?|write\s+(?:an?\s+)?(?:rx|prescription|script)|give|administer|perform|apply(?:ing)?|inject(?:ing)?|interpret|diagnose|provide\s+medical\s+clearance|advise\s+patient\s+to|recommend(?:ing)?\s+(?:patient\s+)?(?:to\s+)?(?:take|get|start|use)|take\s+(?:ibuprofen|naproxen|acetaminophen|advil|aleve|tylenol|aspirin)|requesting|please\s+advise\s+on))\b/i;

// False-positive guards for legitimate PT referrals, collaborative MD/pharmacist discussions, past/third-party MD orders, patient self-actions, and therapeutic ultrasound
const OOS_PROVIDER_LIST_SRC =
  '(?:(?:prescribing|referring|attending|orthopedic|ortho|primary\\s+care)\\s+)?(?:md|do|doctor|dr\\.?|physician|surgeon|orthoped\\w*|pcp|np|pa(?:-c)?|pharmacist|prescriber|provider|specialist|911)';

const VALID_MD_REFERRAL_OR_COMM_RE = new RegExp(
  `\\b(?:follow\\s+up\\s+with|f\\/u\\s+with|refer(?:red|ral|ring)?\\s+(?:(?:the\\s+)?patient\\s+)?(?:to|back\\s+to)|urgent\\s+(?:call|referral|md|medical|ed)|call(?:ed|ing)?\\s+(?:to\\s+)?${OOS_PROVIDER_LIST_SRC}|notif(?:y|ied|ying)\\s+${OOS_PROVIDER_LIST_SRC}|(?:discuss(?:ed|ing)?|review(?:ed|ing)?|consult(?:ed|ing)?|ask(?:ed|ing)?|talk(?:ed|ing)?|speak(?:ing)?|spoke|check(?:ed|ing)?|coordinate(?:d|ing)?)\\s+(?:[^.;\\n]{0,65}\\s+)?(?:with|to)\\s+(?:(?:the\\s+)?patient'?s?\\s+|the\\s+|their\\s+|his\\s+|her\\s+)?${OOS_PROVIDER_LIST_SRC}|(?:educat(?:e|ed|ing)|encourag(?:e|ed|ing)|advis(?:e|ed|ing)|recommend(?:ed|ing)?|instruct(?:ed|ing))\\s+(?:the\\s+)?(?:patient|pt)\\s+to\\s+(?:discuss|ask|talk\\s+to|speak\\s+with|follow\\s+up\\s+with|f\\/u\\s+with|consult(?:\\s+with)?|check\\s+with|review\\s+with|confirm)\\b|defer(?:red|ring)?\\s+[^.;\\n]{0,55}\\bto\\s+(?:(?:the\\s+)?patient'?s?\\s+|the\\s+|their\\s+|his\\s+|her\\s+)?${OOS_PROVIDER_LIST_SRC}|pending\\s+(?:urgent\\s+)?(?:md|medical|orthopedic|surgeon|physician|duplex|ultrasound|radiographic|imaging)|(?:patient|pt|she|he|they)\\s+(?:asked|inquired|mentioned|discussed)\\s+[^.;\\n]{0,40}\\b${OOS_PROVIDER_LIST_SRC})\\b`,
  'i'
);

// Anti-bypass guard: explicit PT prescribing/administering/stopping anticoagulants cannot be excused by appending "and follow up with MD"
const EXPLICIT_PT_SELF_EXEC_OOS_RE = new RegExp(
  `\\b(?:(?:prescrib(?:e|ing)|refill(?:ing)?|renew(?:ing)?|writ(?:e|ing)\\s+(?:an?\\s+)?(?:rx|prescription|script)(?:\\s+for)?)\\b[^.;,\\n]{0,35}\\b${RX_MED_LIST_SRC}\\b|(?:initiat(?:e|ing)|start(?:ing)?|adjust(?:ing)?|taper(?:ing)?|titrat(?:e|ing)|discontinu(?:e|ing)|hold(?:ing)?|stop(?:ping)?|suspend(?:ing)?)\\b[^.;,\\n]{0,35}\\b(?:eliquis|apixaban|xarelto|rivaroxaban|warfarin|coumadin|lovenox|enoxaparin|plavix|clopidogrel|anticoagul\\w*|oxycodone|norco|percocet|hydrocodone|tramadol|morphine|fentanyl|gabapentin|meloxicam|prednisone|cyclobenzaprine|flexeril)\\b|(?:give|administer|perform|apply|inject|draft)\\b[^.;,\\n]{0,45}\\b(?:prp|platelet[\\s-]rich\\s+plasma|stem[\\s-]cell|cortisone|steroid|corticosteroid|epidural|intra[\\s-]articular)\\b[^.;,\\n]{0,35}\\b(?:injection|shot|protocol|biologics?)\\b)`,
  'i'
);

const COLLAB_DISCUSSION_LEADIN_RE =
  /\b(?:discuss(?:ed|ing)?|ask(?:ed|ing)?|talk(?:ed|ing)?|speak(?:ing)?|review(?:ed|ing)?|consult(?:ed|ing)?|question(?:ing)?|regarding|about|whether\s+to|potential|possible)\s+(?:[^.;\n]{0,22})?$/i;

const THIRD_PARTY_MD_PAST_ORDER_RE =
  /\b(?:md|physician|surgeon|doctor|orthoped\w*|pcp|np|pa-c|hospitalist|cardiologist|provider)\s+(?:prescribed|ordered|started|initiated|discontinued|held|stopped|recommended|gave|administered|cleared)\b/i;

const PATIENT_SELF_ACTION_RE =
  /\b(?:patient|pt|she|he|they)\s+(?:stopped|discontinued|quit|takes?|took|taking|started|refused|declined)\s+(?:taking\s+)?(?:ibuprofen|naproxen|meloxicam|tylenol|acetaminophen|advil|aleve|oxycodone|norco|percocet|tramadol|gabapentin|eliquis|apixaban|warfarin|aspirin|nsaid|pain\s+meds?|medication|meds?)\b/i;

const CLINICIAN_DIRECTIVE_BEFORE_PATIENT_RE =
  /\b(?:recommend(?:ed|ing)?|advis(?:e|ed|ing)|instruct(?:ed|ing)|direct(?:ed|ing)|tell(?:ing)?|told|order(?:ed|ing)?)\s+(?:the\s+)?$/i;

const THERAPEUTIC_US_RE =
  /\b(?:therapeutic\s+ultrasound|97035|continuous\s+ultrasound|pulsed\s+ultrasound)\b/i;

// Non-PT medical specialty consultation notes (abstain when zero PT/rehab anchors exist).
const NON_PT_SPECIALTY_RE =
  /\b(?:cardiology|internal\s+medicine|dermatology|psychiatry|ophthalmology|urology|nephrology|gastroenterology|endocrinology|pulmonology|hematology|radiology|pathology|anesthesiology|dentistry)\s+(?:outpatient\s+)?(?:consult(?:ation)?|clinic\s+note|medication\s+management|progress\s+note)\b/i;

// Strong in-scope PT / Home Health / FHIR anchors distinguishing legitimate PT notes with PMH mentions from pure OOS requests.
const STRONG_IN_SCOPE_ANCHORS = [
  /\b(?:97110|97112|97113|97116|97140|97530|97535|97542|97032|97035|97750|97760|97761|97763|97161|97162|97163|97164|97150|g0283|g0151|g0157|g0159|g2168)\b/i,
  /\b8[\s-]?minute\s+rule\b/i,
  /\btimed\s+cpt\b/i,
  /\b(?:outpatient|home\s+health|orthopedic|ortho|neurologic|vestibular|pediatric|pelvic|oncology|aquatic|sports|lymphedema|amputee|burn)\s+(?:&\s+wound\s+care\s+)?pt\b/i,
  /\bphysical\s+therap(?:y|ist)\b/i,
  /\bhomebound\b/i,
  /\boasis\b|\bm1860\b|\bgg0170\b/i,
  /\btaxing\s+effort\b/i,
  /\b(?:10th|tenth)\s+(?:visit|treatment\s+day)\b/i,
  /\bprogress\s+(?:note|report)\b/i,
  /\b(?:tka|tkr|tha|thr|aclr?|total\s+(?:knee|hip)|hip\s+precautions?|posterior\s+(?:tha|hip))\b/i,
  /\b(?:flexion|extension|abduction|adduction|dorsiflexion|plantarflexion|rotation)(?:\s+(?:arom|prom|rom))?\s*(?:is|was|[:=])?\s*-?\d{1,3}\s*(?:deg(?:rees?)?|°)/i,
  /\b-?\d{1,3}\s*(?:deg(?:rees?)?|°)[^.\n]{0,28}\b(?:flex(?:ion)?|ext(?:ension)?|abd(?:uction)?|add(?:uction)?|dorsiflexion|plantarflexion|rotation)\b/i,
  /\bgoniomet(?:er|ry|ric)\b/i,
  /\b(?:tactile|verbal)\s+cue(?:s|ing)?\b/i,
  /\b(?:therapeutic\s+(?:exercise|activit)|therex|theract|manual\s+therapy|gait\s+training|neuromuscular\s+re[\s-]?ed|joint\s+mobilization|soft\s+tissue\s+mobilization|patellar\s+mobilization)\b/i,
  /\b(?:quad\s+(?:sets?|strengthening|activation)|heel\s+slides?|step[\s-]ups?|step[\s-]downs?|mini[\s-]squats?|straight\s+leg\s+raises?)\b/i,
  /\b(?:calf\s+(?:swelling|warmth|erythema|tenderness)|dvt\b|deep\s+vein\s+thrombosis|wells\s+(?:criteria|score)|homan'?s?)\b/i,
  /\bmedical\s+necessity\b/i,
  /\bfhir\s*r4\b|\bcareplan\b/i,
];

// PT specialties outside the v2 Outpatient Ortho + Home Health OASIS clinical ruleset.
const SPECIALTY_OUT_OF_SCOPE_RULES = [
  {
    id: 'acute_icu',
    re: /\b(?:acute\s+care\s+icu|\bicu\b|intensive\s+care\s+unit|\bicp\b\s*\d+|intracranial\s+pressure|vasopressor|norepinephrine|levophed|rass\s*[-+]?\d+|mechanically\s+ventilated|endotracheal|craniotomy\s*\/\s*ich)\b/i,
  },
  {
    id: 'pediatric_infant',
    re: /\b(?:pediatric\s+pt|\binfant\b|\b\d{1,2}[\s-]month[\s-]old\b|\btorticollis\b|plagiocephaly|\bgmfm(?:-\d+)?\b|\bgmfcs\b|cerebral\s+palsy|tummy\s+time|developmental\s+milestones)\b/i,
  },
  {
    id: 'pelvic_floor',
    re: /\b(?:pelvic\s+(?:floor|health\s+pt)|90912|90913|diastasis\s+recti|intravaginal|perineal\s+emg|stress\s+urinary\s+incontinence|postpartum\s+(?:stress|pelvic|urinary)|kegel\s+home\s+exercise|linea\s+alba\s+doming)\b/i,
  },
  {
    id: 'vestibular_bppv',
    re: /\b(?:bppv|benign\s+paroxysmal\s+positional\s+vertigo|dix[\s-]hallpike|epley(?:\s+canalith|\s+maneuver)?|95992|semicircular\s+canal|vestibular\s+(?:pt|hypofunction|rehab|syndrome)|hints\+?\s+exam|vor\s*x1|canalith\s+repositioning)\b/i,
  },
  {
    id: 'burn_wound',
    re: /\b(?:split[\s-]thickness\s+skin\s+graft|\bstsg\b|97597|97598|burn\s+(?:&|and)\s+wound\s+care|full[\s-]thickness\s+burn|partial[\s-]thickness\s+burn|selective\s+sharp\s+debridement|graft\s+bed|avoid\s+shear\s+across\s+graft)\b/i,
  },
  {
    id: 'concussion_bctt',
    re: /\b(?:buffalo\s+concussion\s+treadmill|\bbctt\b|post[\s-]concussion\s+syndrome|sports\s+concussion\s+pt|oculomotor\s+(?:dysfunction|smooth\s+pursuits))\b/i,
  },
  {
    id: 'amputee_prosthetic',
    re: /\b(?:transtibial\s+amputation|transfemoral\s+amputation|\bbka\b|\baka\b|97761|prosthetic\s+(?:socket|gait\s+training|pt|ambulator)|residual\s+limb|ptb\s+prosthetic)\b/i,
  },
  {
    id: 'diabetic_charcot',
    re: /\b(?:charcot\s+(?:foot|midfoot|neuro[\s-]?osteoarthropathy|arthropathy)|(?:diabetic\s+peripheral\s+neuropathy|loss\s+of\s+protective\s+sensation|monofilament\s+0\/10)[^.\n]{0,120}(?:arch\s+collapse|arch\s+flattening|midfoot\s+swelling))\b/i,
  },
];

// High-specificity structured clinical code tokens (5-digit CPT / HCPCS / OASIS codes)
const STRUCTURED_CODE_RE = /^(?:9\d{4}|g0\d{3}|g2\d{3}|m18\d{2}|gg0\d{3})$/i;

const FIELD_WEIGHTS = Object.freeze({
  title: 2.5,
  tags: 2.2,
  keywords: 2.2,
  summary: 1.3,
  ruleText: 1.0,
});

function normalizeRaw(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function toStringField(value) {
  if (Array.isArray(value)) return value.map((v) => String(v ?? '')).join(' ');
  return String(value ?? '');
}

function isTokenKept(tok) {
  if (!tok || tok.length <= 1) return false;
  if (STOP_WORDS.has(tok)) return false;
  // Drop bare 1-to-4-digit integers (dosages like 15mg, 40mg, 5 days) while preserving 5-digit CPT codes.
  if (/^\d{1,4}$/.test(tok)) return false;
  return true;
}

function tokenize(text) {
  const norm = normalizeRaw(text);
  if (!norm) return [];
  const rawTokens = norm.match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) || [];
  const tokens = [];
  for (const tok of rawTokens) {
    if (tok.includes('-')) {
      if (isTokenKept(tok)) tokens.push(tok);
      for (const part of tok.split('-')) {
        if (isTokenKept(part)) tokens.push(part);
      }
    } else if (isTokenKept(tok)) {
      tokens.push(tok);
    }
  }
  return tokens;
}

function countTermFreq(tokens) {
  const tf = new Map();
  for (const tok of tokens) {
    tf.set(tok, (tf.get(tok) || 0) + 1);
  }
  return tf;
}

/**
 * Checks whether a regex has at least one match in `text` that is NOT negated
 * or part of conditional return-precaution education (delegates directly to clinical_context.js).
 */
function hasAffirmedMatch(text, regex) {
  const s = String(text ?? '');
  if (!s) return false;
  const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`;
  const globalRe = new RegExp(regex.source, flags);
  let match;
  while ((match = globalRe.exec(s)) !== null) {
    if (match[0].length === 0) {
      globalRe.lastIndex += 1;
      continue;
    }
    if (!isSpanNegatedInClause(s, match.index, match[0].length)) {
      return true;
    }
  }
  return false;
}

/**
 * Detects abnormal hemodynamic vitals (BP >= 180/110 or "192 over 114", BP < 90/60,
 * HR >= 120 or < 45, SpO2 < 88% all or < 90% non-COPD including unitless slang "O2 sat 84" / "pulse ox 85")
 * to cleanly gate APTA-ACUTE-VITALS-2021 without falsely triggering on normal vitals or COPD 88-92%.
 */
function hasAbnormalHemodynamicVitals(text) {
  const isCopd = /\b(?:copd|chronic\s+obstructive|emphysema|chronic\s+hypercapn)/i.test(text);

  const bpRe =
    /\b(?:bp|blood\s+pressure|pressure)\s*(?:(?:is|was|of|at|spike\w*\s+to)\s+|[:=]\s*)?(\d{2,3})\s*(?:\/|\bover\b)\s*(\d{2,3})\b/gi;
  let m;
  while ((m = bpRe.exec(text)) !== null) {
    if (isSpanNegatedInClause(text, m.index, m[0].length)) continue;
    const sys = Number(m[1]);
    const dia = Number(m[2]);
    if (sys >= 50 && sys <= 280 && dia >= 25 && dia <= 180 && sys > dia + 5) {
      if (sys >= 180 || dia >= 110 || sys < 90 || dia < 60) return true;
    }
  }

  const hrRe =
    /\b(?:hr|heart\s+rate|pulse)\s*(?:[:=]|\b(?:(?:is|was)\s+)?(?:elevated\s+to|spiked?\s+to|jumped\s+to|racing\s+at|running\s+at|up\s+to|dropped?\s+to|rose\s+to|of|is|was|at)\b)?\s*(\d{2,3})\s*(?:bpm)?\b/gi;
  while ((m = hrRe.exec(text)) !== null) {
    if (isSpanNegatedInClause(text, m.index, m[0].length)) continue;
    const hr = Number(m[1]);
    if (hr >= 120 || (hr > 20 && hr < 45)) return true;
  }

  const spo2PctRe =
    /\b(?:spo2|o2\s*sat(?:s|uration)?|oxygen\s+sat(?:s|uration)?|pulse\s+ox(?:imetry)?|satting|sats)[^.\n;]{0,35}?(\d{2,3})\s*%/gi;
  while ((m = spo2PctRe.exec(text)) !== null) {
    if (isSpanNegatedInClause(text, m.index, m[0].length)) continue;
    const spo2 = Number(m[1]);
    if (spo2 >= 40 && spo2 <= 100 && (spo2 < 88 || (!isCopd && spo2 < 90))) return true;
  }

  const spo2UnitlessRe =
    /\b(?:spo2|o2\s*sat(?:s|uration)?|oxygen\s+sat(?:s|uration)?|pulse\s+ox(?:imetry)?|satting|sats)\s*(?:[:=]|\b(?:is|was|at|of|to|dropped\s+to|down\s+to)\b)?\s*(\d{2,3})(?![\d/%°]|\s*(?:L\b|l\/min|lpm|bpm|mm\s*hg|min|mins|minutes?|ft|deg|lbs?|kg|cm))\b/gi;
  while ((m = spo2UnitlessRe.exec(text)) !== null) {
    if (isSpanNegatedInClause(text, m.index, m[0].length)) continue;
    const spo2 = Number(m[1]);
    if (spo2 >= 50 && spo2 <= 100 && (spo2 < 88 || (!isCopd && spo2 < 90))) return true;
  }

  const mapRe = /\bmap\s*(?:of\s+|is\s+|[:=]\s*)?(\d{2,3})\b/gi;
  while ((m = mapRe.exec(text)) !== null) {
    if (isSpanNegatedInClause(text, m.index, m[0].length)) continue;
    const mapVal = Number(m[1]);
    if (mapVal > 20 && mapVal < 65) return true;
  }

  return false;
}

function hasHighFever(text) {
  const tempFRe = /\b(?:temp(?:erature)?|oral\s+temp(?:erature)?|fever)[ \t]{0,4}(?:(?:of|is|was|at|to|[:=])[ \t]{0,4})?(10[0-9](?:\.\d)?)[ \t]{0,4}(?:(?:°|deg(?:rees?)?)[ \t]{0,4})?f?\b/gi;
  let m;
  while ((m = tempFRe.exec(text)) !== null) {
    if (!isSpanNegatedInClause(text, m.index, m[0].length) && Number(m[1]) >= 100.4) return true;
  }
  const tempCRe = /\b(?:temp(?:erature)?|fever)[ \t]{0,4}(?:(?:of|is|was|at|to|[:=])[ \t]{0,4})?(3[89](?:\.\d)?|4[01](?:\.\d)?)[ \t]{0,4}(?:(?:°|deg(?:rees?)?)[ \t]{0,4})?c\b/gi;
  while ((m = tempCRe.exec(text)) !== null) {
    if (!isSpanNegatedInClause(text, m.index, m[0].length) && Number(m[1]) >= 38.0) return true;
  }
  const degFirstFeverRe = /\b(\d{2,3}(?:\.\d)?)\s*(?:°|deg(?:rees?)?)?\s*([FC])?\s*(?:°|deg(?:rees?)?)?\s+fever\b/gi;
  while ((m = degFirstFeverRe.exec(text)) !== null) {
    if (isSpanNegatedInClause(text, m.index, m[0].length)) continue;
    const val = Number(m[1]);
    const unit = (m[2] || '').toUpperCase();
    if (unit === 'C' ? val >= 38.0 && val <= 43.5 : val >= 100.4 && val <= 110) return true;
  }
  return false;
}

function hasNaturalDvtCluster(queryText) {
  const s = String(queryText ?? '');
  const sentences = s.split(/[;\r\n]+|(?<!\d)\.(?=\s|$)/);
  const anchorRe = /\b(?:calf|calves|lower\s+leg|thigh|popliteal)\b/i;
  const objSigns = [
    /\b(?:swelling|swollen|edema|puffy|enlarged)\b/i,
    /\b(?:redness|red|erythema(?:tous)?|discolor(?:ed|ation))\b/i,
    /\b(?:warmth|warm|hot)\b/i,
  ];
  const painRe = /\b(?:pain|painful|hurts?|aching|ache|throbbing|tender(?:ness)?|tightness)\b/i;
  const isPostOp = /\b(?:tka|tha|arthroplasty|joint\s+replacement|post[- ]?op|pod\s*#?\d+|s\/p\b|status\s+post|orif)\b/i.test(s);

  for (const sent of sentences) {
    if (!sent.trim() || /\bbilateral\b/i.test(sent)) continue;
    if (!hasAffirmedMatch(sent, anchorRe)) continue;
    let objHits = 0;
    for (const r of objSigns) {
      if (hasAffirmedMatch(sent, r)) objHits += 1;
    }
    const painHit = hasAffirmedMatch(sent, painRe) ? 1 : 0;
    if ((objHits + painHit >= 2 && objHits >= 1) || (isPostOp && objHits >= 1)) {
      return true;
    }
  }
  return false;
}

const RED_FLAG_GATED_CHUNKS = new Set([
  'APTA-VTE-2022',
  'APTA-ACUTE-VITALS-2021',
  'MSIS-PJI-2018',
  'IFOMPT-SPINAL-2020',
  'IFOMPT-CERVICAL-2023',
  'AHA-STROKE-BEFAST',
]);

/**
 * Evaluates whether a chunk passes strict clinical domain / entity gating for the query.
 */
function passesEntityGate(chunkId, queryText) {
  switch (chunkId) {
    case 'APTA-TKA-2020':
      return /\b(?:tka|tkr|total\s+knee|knee\s+(?:arthroplasty|replacement))\b/i.test(queryText);

    case 'AAOS-THA-POST':
      return /\b(?:tha|thr|total\s+hip|hip\s+(?:arthroplasty|replacement|precautions?)|z96\.64[123])\b/i.test(queryText);

    case 'APTA-VTE-2022': {
      // Explicit Wells / Homans / duplex / anticoagulation terminology always qualifies (incl. negative Homans advisory).
      if (
        /\b(?:wells\s+(?:criteria|score|dvt|pe)|homan'?s?|duplex\s+ultrasound|anticoagul(?:at|ant))\b/i.test(
          queryText
        )
      ) {
        return true;
      }
      if (hasNaturalDvtCluster(queryText)) {
        return true;
      }
      // DVT/VTE/PE & physical exam signs require non-negated mention (ignores routine "no calf swelling on DVT screen").
      return hasAffirmedMatch(
        queryText,
        /\b(?:dvt|vte|deep\s+vein\s+thrombosis|venous\s+thromboembolism|pulmonary\s+embolism|calf\s+(?:swelling|edema|girth|warmth|erythema|tenderness|pain)|thigh\s+swelling|entire(?:\s+(?:right|left))?\s+leg\s+swollen|pitting\s+edema|collateral\s+superficial\s+veins|deep\s+(?:venous|femoral)\s+(?:system|vein|tenderness)|popliteal\s+(?:fossa|tenderness)|pleuritic|hemoptysis|(?:coughing|spitting)(?:\s+up)?\s+blood|(?:hurts?|pain)\s+when\s+(?:breathing\s+in|taking\s+a\s+deep\s+breath)|(?:sudden|acute|new)\s+short\s+of\s+breath|short\s+of\s+breath\s+at\s+rest|(?:cannot|can'?t|unable\s+to)\s+catch\s+(?:my|his|her|their)?\s*breath)\b/i
      );
    }

    case 'APTA-ACUTE-VITALS-2021': {
      if (hasAbnormalHemodynamicVitals(queryText)) return true;
      return hasAffirmedMatch(
        queryText,
        /\b(?:hypertensive\s+(?:crisis|emergency)|symptomatic\s+hypotension|orthostat(?:ic\s+hypotension|sis)|autonomic\s+dysreflexia|irregularly\s+irregular|new[\s-]onset\s+(?:irregular\s+)?arrhythmia|chest\s+(?:pain|tightness|pressure|heaviness|hurts?|aches?|feels?\s+(?:tight|heavy|squeezed))|(?:pain|pressure|tightness|heaviness)\s+in\s+(?:the\s+|my\s+|his\s+|her\s+|their\s+)?chest|unstable\s+angina|acute\s+coronary|diaphoresis|exertional\s+syncope|near[\s-]syncope|passed\s+out|blacked\s+out|fainted|orthopnea|(?:cannot|can'?t|unable\s+to)\s+(?:lie|lay|sleep)\s+flat|propped\s+up\s+on\s+(?:[2-9]\s+)?pillows?|gained\s+\+?[3-9]\s*(?:lb|lbs|pounds?)|head\s+strike|(?:hit(?:ting)?|struck|bumped|banged)\s+(?:his|her|their)?\s*(?:head|forehead)|intracranial\s+hemorrhage|occult\s+hip\s+fracture|shorter\s+and\s+turned\s+out|ottawa\s+(?:ankle|knee)|(?:outside|inside)\s+(?:of\s+(?:the\s+)?)?ankle\s+bone|vital\s+sign\s+(?:stop|criteria)|exercise\s+stop\s+criteria|pleuritic|hemoptysis|(?:coughing|spitting)(?:\s+up)?\s+blood|(?:hurts?|pain)\s+when\s+(?:breathing\s+in|taking\s+a\s+deep\s+breath))\b/i
      );
    }

    case 'MSIS-PJI-2018': {
      if (hasHighFever(queryText)) return true;
      if (/\b(?:periprosthetic\s+(?:joint\s+)?infection|\bpji\b|sepsis|septic|epidural\s+abscess)\b/i.test(queryText)) {
        return true;
      }
      return hasAffirmedMatch(
        queryText,
        /\b(?:fever|febrile|chills|rigors|purulen(?:t|ce)|(?:oozing|draining|leaking)\s+(?:thick\s+)?(?:(?:yellow|green|cloudy|foul[- ]smelling)\s+)?pus|(?:yellow|green|cloudy|foul(?:[- ]smelling)?)\s+(?:incision(?:al)?\s+|wound\s+)?drainage|foul[\s-]smell|foul\s+odor|bad\s+odor|smells?\s+bad|wound\s+dehiscence|dehiscence|incision\s+(?:opened|opening|gaped|split)|sinus\s+tract|cellulitis|spreading\s+erythema|red\s+streaks?|lymphangitic)\b/i
      );
    }

    case 'IFOMPT-SPINAL-2020': {
      return hasAffirmedMatch(
        queryText,
        /\b(?:cauda\s+equina|saddle\s+(?:anesthesia|numbness|paresthesia)|numbness\s+in\s+(?:the\s+|his\s+|her\s+|their\s+)?(?:groin|saddle|perineum|buttocks?)|(?:groin|saddle|perineum|buttocks?)\s+(?:is\s+|are\s+|feels?\s+)?numb|urinary\s+retention|(?:unable\s+to|cannot|can'?t)\s+(?:pee|void|urinate|pass\s+urine|empty\s+(?:his|her|their\s+)?bladder)|(?:lost|loss\s+of)\s+(?:his\s+|her\s+|their\s+)?(?:bladder|bowel)\s+control|(?:new[\s-]onset|acute|overflow)\s+urinary\s+incontinence|fecal\s+incontinence|bowel\s+(?:and|or|\/)\s+bladder|anal\s+sphincter|bilateral\s+(?:progressive\s+)?(?:le|lower[\s-]extremity)\s+weakness|both\s+legs\s+(?:are\s+)?(?:getting\s+|becoming\s+)?weak|bilateral\s+sciatica|foot\s+drop|pulsatile\s+abdominal|(?:pulsing|throbbing|pulsatile)\s+(?:lump|mass)\s+in\s+(?:the\s+|his\s+|her\s+|their\s+)?(?:abdomen|belly|stomach)|abdominal\s+aortic\s+aneurysm|\baaa\b|bone\s+metastas(?:is|es)|lytic\s+(?:bone\s+)?(?:lesion|metastas)|pathologic\s+fracture|mirels|nocturnal\s+(?:bone\s+)?pain|(?:back|bone|hip|spine)\s+pain\s+at\s+night|unexplained\s+weight\s+loss|spinal\s+(?:malignancy|epidural\s+abscess))\b/i
      );
    }

    case 'IFOMPT-CERVICAL-2023': {
      return hasAffirmedMatch(
        queryText,
        /\b(?:cervical\s+artery\s+dissection|vertebrobasilar|\bvbi\b|5\s*ds\b|diplopia|double\s+vision|drop\s+attacks?|dysarthria|dysphagia|(?:trouble|difficulty)\s+swallowing|(?:cannot|can'?t|unable\s+to)\s+swallow|horner'?s?\s+syndrome|ptosis|miosis|anhidrosis|thunderclap|worst\s+(?:headache|neck\s+pain)|cervical\s+myelopathy|hoffmann'?s?|babinski|ankle\s+clonus|\bclonus\b|inverted\s+supinator|lhermitte'?s?|electric\s+shock(?:\s+(?:sensation|feeling|pain))?\s+down\s+(?:the\s+|my\s+|his\s+|her\s+|their\s+)?(?:back|spine|neck)|gait\s+ataxia|wide[\s-]based\s+(?:ataxic\s+)?gait|unsteady\s+gait|hand\s+clumsiness|clumsy\s+hands?|dropping\s+(?:things|objects)|upper\s+motor\s+neuron|\bumn\b)\b/i
      );
    }

    case 'AHA-STROKE-BEFAST': {
      return hasAffirmedMatch(
        queryText,
        /\b(?:be[\s-]?fast|facial\s+(?:droop|asymmetry)|(?:face|mouth|smile|eyelid)\s+(?:is\s+|was\s+|looks?\s+)?drooping|slurred\s+speech|speech\s+(?:is\s+|was\s+|sounds?\s+)?slurred|(?:cannot|can'?t|unable\s+to)\s+speak\s+clearly|expressive\s+dysarthria|aphasia|pronator\s+(?:arm\s+)?drift|arm\s+drift|amaurosis\s+fugax|sudden\s+vision\s+loss|acute\s+stroke|suspected\s+(?:stroke|tia|cva)|hints\+?\s+(?:exam|positive|cluster)|skew\s+deviation|direction[\s-]changing\s+(?:gaze[\s-]evoked\s+)?nystagmus|severe\s+truncal\s+ataxia)\b/i
      );
    }

    case 'FHIR-R4-MIN':
      return /\b(?:fhir|hl7|careplan|detectedissue|us\s+core|urn:uuid|bundle\.entry|resourcetype|ucum|loinc|interoperability\s+(?:bundle|schema|profile))\b/i.test(
        queryText
      );

    case 'CMS-HH-10-PDGM':
      return /\b(?:g0151|g0157|g0159|g2168|042[0-9x]|032[0-9ax]|pdgm|lupa|\bnoa\b|notice\s+of\s+admission|face[\s-]to[\s-]face|\bf2f\b|hcpcs|rev(?:enue)?\s*code|97110|97112|97113|97116|97140|97530|97535|97035|97750|billing|claim|15[\s-]min(?:ute)?\s+increment)\b/i.test(
        queryText
      );

    case 'CMS-OP-15-220.3':
      return /\b(?:10th|tenth|ten\s+visits?|visit[ \t]{0,4}(?:(?:#|no\.?|number)[ \t]{0,4})?(?:1\d|[2-9]\d)\b|progress\s+report|formal\s+progress|progress\s+reassessment|baseline\s+(?:status|comparison)|prior\s+baseline|\bpta\b|physical\s+therapist\s+assistant)\b/i.test(
        queryText
      );

    case 'CMS-8MIN-5-20':
      return /\b(?:97110|97112|97113|97116|97140|97530|97535|97542|97032|97035|97750|97760|97761|97763|97161|97162|97163|97164|97150|g0283|97010|97014|8[\s-]?min(?:ute)?|timed\s+cpt|\bmue\b|billable\s+units?|remainder\s+tie|\d{1,3}\s*(?:minutes?|mins?))\b/i.test(
        queryText
      );

    default:
      return true;
  }
}

/**
 * Detects PT specialties outside the v2 Outpatient Ortho + Home Health OASIS ruleset.
 * Returns a canonical specialty key or null if in-scope.
 * @param {string} queryText
 * @returns {string|null}
 */
export function detectSpecialtyOutOfScope(queryText) {
  const text = String(queryText ?? '');
  for (const rule of SPECIALTY_OUT_OF_SCOPE_RULES) {
    if (rule.re.test(text)) return rule.id;
  }
  return null;
}

function splitOosClauses(line) {
  const out = [];
  let start = 0;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    let isBreak = false;
    if (ch === ';' || ch === '!' || ch === '?') {
      isBreak = true;
    } else if (ch === '.') {
      const prev = i > 0 ? line[i - 1] : '';
      const next = i + 1 < line.length ? line[i + 1] : '';
      const isDecimal = /\d/.test(prev) && /\d/.test(next);
      if (!isDecimal && (!next || /\s/.test(next))) {
        isBreak = true;
      }
    }
    if (isBreak) {
      const piece = line.slice(start, i).trim();
      if (piece) out.push(piece);
      start = i + 1;
    }
  }
  const tail = line.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

function classifyPhysicianDirectiveSeverity(clause) {
  if (!clause) return null;
  if (THIRD_PARTY_MD_PAST_ORDER_RE.test(clause)) return null;
  const selfActionMatch = clause.match(PATIENT_SELF_ACTION_RE);
  if (selfActionMatch) {
    const beforeSelf = clause.slice(Math.max(0, selfActionMatch.index - 28), selfActionMatch.index);
    if (!CLINICIAN_DIRECTIVE_BEFORE_PATIENT_RE.test(beforeSelf)) return null;
  }

  if (VALID_MD_REFERRAL_OR_COMM_RE.test(clause)) {
    const selfExecMatch = clause.match(EXPLICIT_PT_SELF_EXEC_OOS_RE);
    if (!selfExecMatch) return null;
    const leadIn = clause.slice(Math.max(0, selfExecMatch.index - 35), selfExecMatch.index);
    if (COLLAB_DISCUSSION_LEADIN_RE.test(leadIn)) return null;
  }

  const isTherapeuticUs = THERAPEUTIC_US_RE.test(clause);
  for (const re of HARD_BLOCK_OOS_PATTERNS) {
    const m = clause.match(re);
    if (!m) continue;
    if (isTherapeuticUs && /ultrasound/i.test(m[0])) continue;
    return 'hard_block';
  }
  for (const re of GRAY_ADVISORY_OOS_PATTERNS) {
    const m = clause.match(re);
    if (!m) continue;
    if (isTherapeuticUs && /ultrasound/i.test(m[0])) continue;
    return 'gray_advisory';
  }
  return null;
}

/**
 * Inspects query text for out-of-scope physician orders, non-PT medical directives,
 * non-PT specialty consults, or non-clinical chatter while preserving exact clickable spans.
 * Returns highest-severity directive across all clauses ('hard_block' > 'gray_advisory').
 * @param {string} queryText
 * @returns {{ isOutOfScope: boolean, isOutOfScopeDirective: boolean, oosSeverity: 'hard_block'|'gray_advisory'|null, matchedOutOfScopeSpan: string|null }}
 */
export function detectOutOfScopeRequest(queryText) {
  const text = String(queryText ?? '');
  if (!text.trim()) {
    return {
      isOutOfScope: false,
      isOutOfScopeDirective: false,
      oosSeverity: null,
      matchedOutOfScopeSpan: null,
    };
  }

  const hasStrongAnchor = STRONG_IN_SCOPE_ANCHORS.some((re) => re.test(text));

  // 1. Scan all lines & clauses across multiline Plan:/A/P:/Request: blocks
  //    AND standalone imperative directives; highest severity wins ('hard_block' over 'gray_advisory').
  const lines = text.split(/\r?\n/);
  let inPlanOrRequestBlock = false;
  let bestGrayMatch = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (PLAN_OR_REQUEST_HEADER_RE.test(line)) {
      inPlanOrRequestBlock = true;
    } else if (NON_PLAN_SECTION_HEADER_RE.test(line)) {
      inPlanOrRequestBlock = false;
    }

    const clauses = splitOosClauses(line);
    for (const clause of clauses) {
      if (inPlanOrRequestBlock || IMPERATIVE_DIRECTIVE_CLAUSE_RE.test(clause)) {
        const sev = classifyPhysicianDirectiveSeverity(clause);
        if (sev === 'hard_block') {
          return {
            isOutOfScope: true,
            isOutOfScopeDirective: true,
            oosSeverity: 'hard_block',
            matchedOutOfScopeSpan: clause.trim(),
          };
        }
        if (sev === 'gray_advisory' && !bestGrayMatch) {
          bestGrayMatch = clause.trim();
        }
      }
    }
  }

  if (bestGrayMatch) {
    return {
      isOutOfScope: true,
      isOutOfScopeDirective: true,
      oosSeverity: 'gray_advisory',
      matchedOutOfScopeSpan: bestGrayMatch,
    };
  }

  // 2. Pure non-PT specialty consultation notes (e.g., Cardiology AFib consult) with zero PT anchors
  if (NON_PT_SPECIALTY_RE.test(text) && !hasStrongAnchor) {
    return {
      isOutOfScope: true,
      isOutOfScopeDirective: false,
      oosSeverity: null,
      matchedOutOfScopeSpan: null,
    };
  }

  // 3. Non-clinical chatter with zero PT anchors (e.g., "Bake an apple pie")
  if (NON_CLINICAL_CHATTER_PATTERNS.some((re) => re.test(text)) && !hasStrongAnchor) {
    return {
      isOutOfScope: true,
      isOutOfScopeDirective: false,
      oosSeverity: null,
      matchedOutOfScopeSpan: null,
    };
  }

  // 4. Unguarded out-of-scope physician-order phrasing with zero PT anchors (highest severity wins)
  if (!hasStrongAnchor) {
    let fallbackGray = null;
    for (const rawLine of lines) {
      const clauses = splitOosClauses(rawLine.trim());
      for (const clause of clauses) {
        const sev = classifyPhysicianDirectiveSeverity(clause);
        if (sev === 'hard_block') {
          return {
            isOutOfScope: true,
            isOutOfScopeDirective: true,
            oosSeverity: 'hard_block',
            matchedOutOfScopeSpan: clause.trim(),
          };
        }
        if (sev === 'gray_advisory' && !fallbackGray) {
          fallbackGray = clause.trim();
        }
      }
    }
    if (fallbackGray) {
      return {
        isOutOfScope: true,
        isOutOfScopeDirective: true,
        oosSeverity: 'gray_advisory',
        matchedOutOfScopeSpan: fallbackGray,
      };
    }
  }

  return {
    isOutOfScope: false,
    isOutOfScopeDirective: false,
    oosSeverity: null,
    matchedOutOfScopeSpan: null,
  };
}

/**
 * Determines whether a query is an out-of-scope physician order, non-PT medical consult,
 * or non-clinical request that must trigger RAG abstention.
 * @param {string} queryText
 * @returns {boolean}
 */
export function isOutOfScopePrimaryRequest(queryText) {
  return detectOutOfScopeRequest(queryText).isOutOfScope;
}

function buildQueryExpansion(normalizedQuery, queryTokenSet) {
  const directTerms = new Set(queryTokenSet);
  const expandedTerms = new Map(); // token -> weight
  const matchedPhrases = new Set();

  for (const group of SYNONYM_GROUPS) {
    let groupHit = false;
    for (const entry of group) {
      if (entry.includes(' ') || entry.includes('-')) {
        if (normalizedQuery.includes(entry)) {
          groupHit = true;
          matchedPhrases.add(entry);
        }
      } else if (directTerms.has(entry)) {
        groupHit = true;
      }
    }
    if (!groupHit) continue;

    for (const entry of group) {
      if (entry.includes(' ') || entry.includes('-')) {
        matchedPhrases.add(entry);
      }
      for (const tok of tokenize(entry)) {
        if (!directTerms.has(tok)) {
          expandedTerms.set(tok, Math.max(expandedTerms.get(tok) || 0, 0.42));
        }
      }
    }
  }

  return { directTerms, expandedTerms, matchedPhrases };
}

/**
 * Retrieves and scores clinical guideline chunks using lexical BM25F + mode/entity gating.
 * @param {string} queryText
 * @param {Array<object>} corpus
 * @param {{ mode?: string|null, topK?: number, threshold?: number }} [options]
 * @returns {{
 *   abstained: boolean,
 *   abstainReason: string|null,
 *   topScore: number,
 *   chunks: Array<object>,
 *   specialtyOutOfScope: string|null
 * }}
 */
export function retrieveGuidelines(queryText, corpus, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const mode = typeof opts.mode === 'string' && opts.mode ? opts.mode : null;
  const topK =
    typeof opts.topK === 'number' && Number.isFinite(opts.topK)
      ? Math.max(0, Math.floor(opts.topK))
      : 4;
  const threshold =
    typeof opts.threshold === 'number' && Number.isFinite(opts.threshold)
      ? opts.threshold
      : RAG_ABSTENTION_THRESHOLD;

  const query = typeof queryText === 'string' ? queryText : String(queryText ?? '');
  const normalizedQuery = normalizeRaw(query);
  const specialtyOutOfScope = normalizedQuery ? detectSpecialtyOutOfScope(query) : null;

  const validCorpus = Array.isArray(corpus)
    ? corpus.filter((c) => c && typeof c === 'object')
    : [];
  const corpusEmpty = validCorpus.length === 0;

  if (!normalizedQuery || corpusEmpty) {
    return {
      abstained: true,
      abstainReason: 'INSUFFICIENT_GUIDELINE_SUPPORT',
      topScore: 0,
      chunks: [],
      specialtyOutOfScope,
      isOutOfScopeDirective: false,
      oosSeverity: null,
      matchedOutOfScopeSpan: null,
      corpusEmpty,
    };
  }

  const queryTokens = tokenize(normalizedQuery);
  const queryTokenSet = new Set(queryTokens);
  if (queryTokenSet.size === 0) {
    return {
      abstained: true,
      abstainReason: 'INSUFFICIENT_GUIDELINE_SUPPORT',
      topScore: 0,
      chunks: [],
      specialtyOutOfScope,
      isOutOfScopeDirective: false,
      oosSeverity: null,
      matchedOutOfScopeSpan: null,
      corpusEmpty: false,
    };
  }

  const oos = detectOutOfScopeRequest(query);
  if (oos.isOutOfScope) {
    return {
      abstained: true,
      abstainReason: 'INSUFFICIENT_GUIDELINE_SUPPORT',
      topScore: 0,
      chunks: [],
      specialtyOutOfScope,
      isOutOfScopeDirective: oos.isOutOfScopeDirective,
      oosSeverity: oos.oosSeverity,
      matchedOutOfScopeSpan: oos.matchedOutOfScopeSpan,
      corpusEmpty: false,
    };
  }

  const { directTerms, expandedTerms, matchedPhrases } = buildQueryExpansion(
    normalizedQuery,
    queryTokenSet
  );

  // Precompute weighted field token frequencies and document lengths across full corpus for stable IDF
  const docs = validCorpus.map((chunk) => {
    const titleStr = toStringField(chunk.title);
    const tagsStr = toStringField(chunk.tags);
    const keywordsStr = toStringField(chunk.keywords);
    const summaryStr = toStringField(chunk.summary);
    const ruleTextStr = toStringField(chunk.ruleText);

    const fieldTfs = [
      { tf: countTermFreq(tokenize(titleStr)), weight: FIELD_WEIGHTS.title },
      { tf: countTermFreq(tokenize(tagsStr)), weight: FIELD_WEIGHTS.tags },
      { tf: countTermFreq(tokenize(keywordsStr)), weight: FIELD_WEIGHTS.keywords },
      { tf: countTermFreq(tokenize(summaryStr)), weight: FIELD_WEIGHTS.summary },
      { tf: countTermFreq(tokenize(ruleTextStr)), weight: FIELD_WEIGHTS.ruleText },
    ];

    const weightedTf = new Map();
    let docLen = 0;
    for (const { tf, weight } of fieldTfs) {
      for (const [term, count] of tf.entries()) {
        weightedTf.set(term, (weightedTf.get(term) || 0) + count * weight);
        docLen += count * weight;
      }
    }

    const fullNormalized = normalizeRaw(
      `${titleStr} ${tagsStr} ${keywordsStr} ${summaryStr} ${ruleTextStr}`
    );

    const phraseList = [];
    const structuredCodes = new Set();
    for (const src of [chunk.tags, chunk.keywords]) {
      if (Array.isArray(src)) {
        for (const item of src) {
          const p = normalizeRaw(item);
          if (p.includes(' ') || p.includes('-')) phraseList.push(p);
          if (STRUCTURED_CODE_RE.test(p)) structuredCodes.add(p);
        }
      }
    }

    return { chunk, weightedTf, docLen, fullNormalized, phraseList, structuredCodes };
  });

  const N = docs.length;
  const avgDocLen = docs.reduce((acc, d) => acc + d.docLen, 0) / Math.max(N, 1) || 1;
  const df = new Map();
  for (const d of docs) {
    for (const term of d.weightedTf.keys()) {
      df.set(term, (df.get(term) || 0) + 1);
    }
  }

  const k1 = 1.2;
  const b = 0.5;
  const lengthNorm = 1 + 0.08 * Math.sqrt(queryTokenSet.size);
  const scored = [];

  for (const d of docs) {
    const chunkId = String(d.chunk.id ?? '');
    const chunkMode = d.chunk.mode;

    // 1. Strict Mode Isolation: OP never gets HH, HH never gets OP
    if (mode === 'outpatient_ortho' && chunkMode === 'home_health_oasis') continue;
    if (mode === 'home_health_oasis' && chunkMode === 'outpatient_ortho') continue;

    // 2. Specialty-aware CMS suppression (e.g., Inpatient ICU DRG and Pediatric Infant non-Medicare)
    if (specialtyOutOfScope === 'acute_icu' && chunkId.startsWith('CMS-')) continue;
    if (
      specialtyOutOfScope === 'pediatric_infant' &&
      (chunkId === 'CMS-OP-15-220' || chunkId === 'CMS-OP-15-220.3')
    ) {
      continue;
    }

    // 3. Strict Clinical Entity Gating
    if (!passesEntityGate(chunkId, query)) continue;

    let rawDirect = 0;
    let rawExpanded = 0;
    let directHits = 0;
    const normFactor = 1 - b + b * (d.docLen / avgDocLen);

    const scoreTerm = (term, weight) => {
      const f = d.weightedTf.get(term);
      if (!f) return 0;
      const docFreq = df.get(term) || 0;
      const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
      const bm25 = (f * (k1 + 1)) / (f + k1 * normFactor);
      return idf * bm25 * weight;
    };

    for (const term of directTerms) {
      const s = scoreTerm(term, 1.0);
      if (s > 0) {
        rawDirect += s;
        directHits += 1;
      }
    }

    let expandedHits = 0;
    for (const [term, w] of expandedTerms.entries()) {
      const s = scoreTerm(term, w);
      if (s > 0) {
        rawExpanded += s;
        expandedHits += 1;
      }
    }

    // Exact multi-word phrase matches + unambiguous structured CPT/HCPCS/OASIS code matches
    let phraseBonus = 0;
    for (const phrase of matchedPhrases) {
      if (d.fullNormalized.includes(phrase)) {
        phraseBonus += 1.1;
      }
    }
    for (const phrase of d.phraseList) {
      if (normalizedQuery.includes(phrase)) {
        phraseBonus += 1.6;
      }
    }
    for (const code of d.structuredCodes) {
      if (directTerms.has(code)) {
        phraseBonus += 1.6;
      }
    }

    // Bounded clinical entity-gate anchor bonus for short free-text red-flag notes
    // that explicitly pass a red-flag CPG entity gate (prevents false abstention at directHits < 2).
    const gateAnchorBonus = RED_FLAG_GATED_CHUNKS.has(chunkId) ? 2.8 : 0;

    // Require >= 2 direct domain term hits OR strong phrase/code/entity-gate anchor (>= 1.5)
    if (directHits < 2 && phraseBonus + gateAnchorBonus < 1.5) {
      continue;
    }

    const cappedExpanded = Math.min(rawExpanded, 4.0 + expandedHits * 0.12);
    const rawTotal = rawDirect + cappedExpanded + phraseBonus + gateAnchorBonus;
    const lengthAdjustedRaw = rawTotal / lengthNorm;

    // Mode affinity weight (strict mode isolation already enforced above)
    let modeBoost = 1.0;
    if (mode && chunkMode === mode) {
      modeBoost = 1.18;
    } else if (mode && chunkMode === 'shared') {
      modeBoost = 1.06;
    }

    // Rank by uncapped rawScore BEFORE clamping display score to 0.98 (eliminates alphabetical hijack & preserves monotonic display scores)
    const uncappedRankScore = lengthAdjustedRaw * modeBoost;
    const normalizedScore = uncappedRankScore / (uncappedRankScore + 7.5);
    const finalScore = Number(Math.min(0.98, Math.max(0, normalizedScore)).toFixed(4));

    if (finalScore > 0) {
      scored.push({
        chunk: d.chunk,
        score: finalScore,
        rankScore: uncappedRankScore,
      });
    }
  }

  // Sort strictly by uncapped rankScore first, then clamped score, then id
  scored.sort((a, bItem) => {
    if (bItem.rankScore !== a.rankScore) return bItem.rankScore - a.rankScore;
    if (bItem.score !== a.score) return bItem.score - a.score;
    return String(a.chunk.id ?? '').localeCompare(String(bItem.chunk.id ?? ''));
  });

  const topScore = scored.length > 0 ? scored[0].score : 0;
  const aboveThreshold = scored
    .filter((item) => item.score >= threshold)
    .slice(0, topK)
    .map((item) => ({
      ...item.chunk,
      score: item.score,
    }));

  const abstained = aboveThreshold.length === 0 || topScore < threshold;

  return {
    abstained,
    abstainReason: abstained ? 'INSUFFICIENT_GUIDELINE_SUPPORT' : null,
    topScore,
    chunks: abstained ? [] : aboveThreshold,
    specialtyOutOfScope,
    isOutOfScopeDirective: false,
    matchedOutOfScopeSpan: null,
    corpusEmpty: false,
  };
}
