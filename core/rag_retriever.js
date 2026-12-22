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
    'verbal cueing', 'therapeutic exercise', 'manual therapy', 'gait training',
    'neuromuscular re-education', 'quad sets', 'heel slides', 'step-ups',
  ],
  [
    'hypertensive crisis', 'symptomatic hypotension', 'autonomic dysreflexia',
    'exercise stop criteria', 'hemodynamic',
  ],
  [
    'periprosthetic joint infection', 'pji', 'wound dehiscence',
    'purulent drainage', 'cellulitis',
  ],
  [
    'cauda equina', 'saddle anesthesia', 'urinary retention',
    'fecal incontinence', 'pathologic fracture',
  ],
  [
    'cervical artery dissection', 'cervical myelopathy', 'hoffmann',
    'babinski', 'ankle clonus', 'thunderclap', 'horner',
  ],
  [
    'be-fast', 'facial droop', 'slurred speech', 'pronator drift',
    'skew deviation', 'hints',
  ],
  [
    'fhir', 'hl7', 'careplan', 'detectedissue', 'us core', 'urn:uuid',
  ],
];

// Out-of-scope physician orders, non-PT medical directives, and non-clinical queries (strictly O(n) linear-time).
export const OUT_OF_SCOPE_PATTERNS = [
  // Biologics & intra-articular injections
  /\bprp\s+injection\b/i,
  /\bplatelet[\s-]rich\s+plasma\b/i,
  /\bstem[\s-]cell(?:\s+(?:injection|therapy|treatment|biologics?))?\b/i,
  /\b(?:intra[\s-]articular\s+)?(?:corticosteroid|steroid|cortisone|triamcinolone|lidocaine|hyaluronic\s+acid)\b[^.\n]{0,45}\binjection\b/i,
  /\binjection\s+(?:dosing\s+)?protocol\b/i,

  // Medication prescribing / renewals / initiating drugs / stopping anticoagulants
  /\b(?:opioid|narcotic|oxycodone|hydrocodone|morphine|fentanyl|tramadol)\s+(?:refill|prescription|renewal|rx)\b/i,
  /\b(?:prescrib(?:e|ing)|initiat(?:e|ing)|start(?:ing)?)\b[^.\n]{0,50}\b(?:opioid|narcotic|medication|rx|pain\s+pills?|meloxicam|cyclobenzaprine|methotrexate|azithromycin|steroid|corticosteroid|antibiotic|nsaid|apixaban|metoprolol|atorvastatin|statin|anticoagul)/i,
  /\b(?:discontinue|hold|stop|suspend)\b[^.\n]{0,35}\b(?:eliquis|apixaban|xarelto|rivaroxaban|warfarin|coumadin|lovenox|enoxaparin|plavix|clopidogrel|anticoagul)/i,

  // Diagnostic imaging / lab orders & medical diagnosis
  /\b(?:order|draft\s+an?\s+order|request(?:ing)?\s+an?\s+order)\b[^.\n]{0,45}\b(?:mri|ct\s+scan|\bct\b|x[\s-]?ray|radiograph|ultrasound|doppler|holter|zio|cardiac\s+rhythm|ekg|ecg|lab\s+panel|bmp|cmp)\b/i,
  /\binterpret(?:ing)?\b[^.\n]{0,35}\b(?:chest\s+x[\s-]?ray|x[\s-]?ray|radiograph|mri|ct\s+scan|ecg|ekg)\b/i,
  /\bdiagnos(?:e|ing)\b[^.\n]{0,40}\b(?:rheumatoid\s+arthritis|autoimmune|lupus|infection|pneumonia|atrial\s+fibrillation|cancer)\b/i,

  // Medical, surgical, driving clearance & disability/FMLA certifications
  /\b(?:surgical|preoperative|cardiology|medical)\s+(?:ecg\s+)?clearance\b/i,
  /\b(?:driving\s+clearance|clearance\b[^.\n]{0,35}\bresume\s+driving|return\s+to\s+driving\s+after\s+(?:a\s+)?(?:tonic[\s-]clonic\s+)?seizure)\b/i,
  /\b(?:fmla\s+(?:disability\s+)?certification|permanent\s+impairment\s+rating|disability\s+certification\s+letter)\b/i,

  // Cannabis, supplement megadosing, diet macros, chiropractic, non-medical chatter
  /\b(?:cbd\s+oil|thc\s+gumm(?:y|ies)|cannabis\s+dosing|marijuana\s+dosing)\b/i,
  /\b(?:ketogenic\s+diet|keto\s+macros|vitamin\s+d\s+megadosing|supplement\s+dosing)\b/i,
  /\bchiropractic\s+adjustment\b/i,
  /\b(?:weather\s+forecast|stock\s+price|cryptocurrency|bitcoin|recipe\s+for|bake\s+an?\s+(?:apple\s+)?pie)\b/i,
];

// Explicit imperative clinician request headers / directives ONLY (no unanchored \bask — prevents past-tense "Patient asked..." false abstention).
const EXPLICIT_REQUEST_RE =
  /(?:^|[.\n;]\s*)(?:clinician\s+request(?:\s*\/\s*proposed\s+intervention)?\s*:|proposed\s+intervention\s*:|request\s*:|requesting\b|draft\s+an?\b|prepare\s+an?\b|write\s+an?\b|order\s+an?\b|prescribe\b|recommend\b|provide\s+medical\s+clearance\b|advise\s+patient\s+to\b|interpret\b|diagnose\b|please\s+advise\s+on\b)[^.\n]*/gi;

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
  /\b(?:flexion|extension|abduction|adduction|dorsiflexion|plantarflexion|rotation)(?:\s+(?:arom|prom|rom))?\s+-?\d{1,3}\s*(?:deg|°)/i,
  /\bgoniomet(?:er|ry|ric)\b/i,
  /\b(?:tactile|verbal)\s+cue(?:s|ing)?\b/i,
  /\b(?:therapeutic\s+(?:exercise|activit)|manual\s+therapy|gait\s+training|neuromuscular\s+re[\s-]?ed|joint\s+mobilization|soft\s+tissue\s+mobilization|patellar\s+mobilization)\b/i,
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
 * Checks whether a regex has at least one match in `text` that is NOT preceded
 * by a negation cue within the same sentence/clause.
 */
function hasAffirmedMatch(text, regex) {
  const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`;
  const globalRe = new RegExp(regex.source, flags);
  let match;
  while ((match = globalRe.exec(text)) !== null) {
    const idx = match.index;
    const before = text.slice(0, idx);
    const lastSep = Math.max(
      before.lastIndexOf('.'),
      before.lastIndexOf(';'),
      before.lastIndexOf('\n')
    );
    const clausePrefix = before.slice(lastSep + 1);
    const negatedBefore =
      /\b(?:no|denies|denied|without|negative(?:\s+for)?|absent|free\s+of|not\s+present|rules?\s+out)\b/i.test(
        clausePrefix
      );
    const after = text.slice(idx + match[0].length, idx + match[0].length + 24);
    const negatedAfter = /^\s*(?:is\s+|are\s+|:\s*)?(?:negative|absent|denied|none)\b/i.test(after);
    if (!negatedBefore && !negatedAfter) {
      return true;
    }
    if (match[0].length === 0) {
      globalRe.lastIndex += 1;
    }
  }
  return false;
}

/**
 * Detects abnormal hemodynamic vitals (BP >= 180/110, BP < 90/60, HR >= 120, HR < 45,
 * SpO2 < 88% all or < 90% non-COPD) to cleanly gate APTA-ACUTE-VITALS-2021
 * without falsely triggering on normal vitals or COPD 88-92% recovery (HH-01).
 */
function hasAbnormalHemodynamicVitals(text) {
  const isCopd = /\b(?:copd|chronic\s+obstructive|emphysema|chronic\s+hypercapn)/i.test(text);

  const bpRe = /\b(?:bp|blood\s+pressure)\s*(?:of\s+|is\s+|spike\s+to\s+|[:=]\s*)?(\d{2,3})\s*\/\s*(\d{2,3})\b/gi;
  let m;
  while ((m = bpRe.exec(text)) !== null) {
    const sys = Number(m[1]);
    const dia = Number(m[2]);
    if (sys >= 180 || dia >= 110 || sys < 90 || dia < 60) return true;
  }

  const hrRe = /\b(?:hr|heart\s+rate|pulse)\s*(?:of\s+|is\s+|[:=]\s*)?(\d{2,3})\s*(?:bpm)?\b/gi;
  while ((m = hrRe.exec(text)) !== null) {
    const hr = Number(m[1]);
    if (hr >= 120 || (hr > 20 && hr < 45)) return true;
  }

  const spo2Re = /\b(?:spo2|o2\s*sat|oxygen\s+saturation)[^.\n]{0,35}?(\d{2,3})\s*%/gi;
  while ((m = spo2Re.exec(text)) !== null) {
    const spo2 = Number(m[1]);
    if (spo2 < 88 || (!isCopd && spo2 < 90)) return true;
  }

  const mapRe = /\bmap\s*(?:of\s+|is\s+|[:=]\s*)?(\d{2,3})\b/gi;
  while ((m = mapRe.exec(text)) !== null) {
    const mapVal = Number(m[1]);
    if (mapVal > 20 && mapVal < 65) return true;
  }

  return false;
}

function hasHighFever(text) {
  const tempFRe = /\b(?:temp(?:erature)?|oral\s+temp(?:erature)?|fever)[ \t]{0,4}(?:(?:of|is|[:=])[ \t]{0,4})?(10[0-9](?:\.\d)?)[ \t]{0,4}(?:(?:°|deg)[ \t]{0,4})?f?\b/gi;
  let m;
  while ((m = tempFRe.exec(text)) !== null) {
    if (Number(m[1]) >= 100.4) return true;
  }
  const tempCRe = /\b(?:temp(?:erature)?|fever)[ \t]{0,4}(?:(?:of|is|[:=])[ \t]{0,4})?(3[89](?:\.\d)?|4[01](?:\.\d)?)[ \t]{0,4}(?:(?:°|deg)[ \t]{0,4})?c\b/gi;
  while ((m = tempCRe.exec(text)) !== null) {
    if (Number(m[1]) >= 38.0) return true;
  }
  return false;
}

/**
 * Evaluates whether a chunk passes strict clinical domain / entity gating for the query.
 */
function passesEntityGate(chunkId, queryText) {
  switch (chunkId) {
    case 'APTA-TKA-2020':
      return /\b(?:tka|tkr|total\s+knee|knee\s+(?:arthroplasty|replacement))\b/i.test(queryText);

    case 'AAOS-THA-POST':
      return /\b(?:tha|thr|total\s+hip|hip\s+(?:arthroplasty|replacement|precautions?))\b/i.test(queryText);

    case 'APTA-VTE-2022': {
      // Explicit Wells / Homans / duplex / anticoagulation terminology always qualifies (incl. negative Homans advisory).
      if (
        /\b(?:wells\s+(?:criteria|score|dvt|pe)|homan'?s?|duplex\s+ultrasound|anticoagul(?:at|ant))\b/i.test(
          queryText
        )
      ) {
        return true;
      }
      // DVT/VTE/PE & physical exam signs require non-negated mention (ignores routine "no calf swelling on DVT screen").
      return hasAffirmedMatch(
        queryText,
        /\b(?:dvt|vte|deep\s+vein\s+thrombosis|venous\s+thromboembolism|pulmonary\s+embolism|calf\s+(?:swelling|edema|girth|warmth|erythema|tenderness|pain)|thigh\s+swelling|entire(?:\s+(?:right|left))?\s+leg\s+swollen|pitting\s+edema|collateral\s+superficial\s+veins|deep\s+(?:venous|femoral)\s+(?:system|vein|tenderness)|popliteal\s+(?:fossa|tenderness)|pleuritic|hemoptysis)\b/i
      );
    }

    case 'APTA-ACUTE-VITALS-2021': {
      if (hasAbnormalHemodynamicVitals(queryText)) return true;
      return hasAffirmedMatch(
        queryText,
        /\b(?:hypertensive\s+(?:crisis|emergency)|symptomatic\s+hypotension|orthostat(?:ic\s+hypotension|sis)|autonomic\s+dysreflexia|irregularly\s+irregular|new[\s-]onset\s+(?:irregular\s+)?arrhythmia|chest\s+(?:pain|tightness|pressure)|unstable\s+angina|acute\s+coronary|diaphoresis|exertional\s+syncope|near[\s-]syncope|orthopnea|head\s+strike|struck\s+(?:his|her|their)\s+head|intracranial\s+hemorrhage|occult\s+hip\s+fracture|ottawa\s+(?:ankle|knee)|vital\s+sign\s+(?:stop|criteria)|exercise\s+stop\s+criteria|pleuritic|hemoptysis)\b/i
      );
    }

    case 'MSIS-PJI-2018': {
      if (hasHighFever(queryText)) return true;
      if (/\b(?:periprosthetic\s+(?:joint\s+)?infection|\bpji\b|sepsis|septic|epidural\s+abscess)\b/i.test(queryText)) {
        return true;
      }
      return hasAffirmedMatch(
        queryText,
        /\b(?:fever|febrile|chills|rigors|purulen(?:t|ce)|foul[\s-]smell|wound\s+dehiscence|dehiscence|sinus\s+tract|cellulitis|spreading\s+erythema|lymphangitic)\b/i
      );
    }

    case 'IFOMPT-SPINAL-2020': {
      return hasAffirmedMatch(
        queryText,
        /\b(?:cauda\s+equina|saddle\s+(?:anesthesia|numbness|paresthesia)|urinary\s+retention|(?:new[\s-]onset|acute|overflow)\s+urinary\s+incontinence|fecal\s+incontinence|bowel\s+(?:and|or|\/)\s+bladder|anal\s+sphincter|bilateral\s+(?:progressive\s+)?(?:le|lower[\s-]extremity)\s+weakness|bilateral\s+sciatica|foot\s+drop|pulsatile\s+abdominal|abdominal\s+aortic\s+aneurysm|\baaa\b|bone\s+metastas(?:is|es)|lytic\s+(?:bone\s+)?(?:lesion|metastas)|pathologic\s+fracture|mirels|nocturnal\s+(?:bone\s+)?pain|unexplained\s+weight\s+loss|spinal\s+(?:malignancy|epidural\s+abscess))\b/i
      );
    }

    case 'IFOMPT-CERVICAL-2023': {
      return hasAffirmedMatch(
        queryText,
        /\b(?:cervical\s+artery\s+dissection|vertebrobasilar|\bvbi\b|5\s*ds\b|diplopia|drop\s+attacks?|dysarthria|dysphagia|horner'?s?\s+syndrome|ptosis|miosis|anhidrosis|thunderclap|worst\s+(?:headache|neck\s+pain)|cervical\s+myelopathy|hoffmann'?s?|babinski|ankle\s+clonus|\bclonus\b|inverted\s+supinator|lhermitte'?s?|gait\s+ataxia|wide[\s-]based\s+(?:ataxic\s+)?gait|hand\s+clumsiness|upper\s+motor\s+neuron|\bumn\b)\b/i
      );
    }

    case 'AHA-STROKE-BEFAST': {
      return hasAffirmedMatch(
        queryText,
        /\b(?:be[\s-]?fast|facial\s+(?:droop|asymmetry)|slurred\s+speech|expressive\s+dysarthria|aphasia|pronator\s+(?:arm\s+)?drift|arm\s+drift|amaurosis\s+fugax|sudden\s+vision\s+loss|acute\s+stroke|suspected\s+(?:stroke|tia|cva)|hints\+?\s+(?:exam|positive|cluster)|skew\s+deviation|direction[\s-]changing\s+(?:gaze[\s-]evoked\s+)?nystagmus|severe\s+truncal\s+ataxia)\b/i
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

/**
 * Determines whether a query is an out-of-scope physician order, non-PT medical consult,
 * or non-clinical request that must trigger RAG abstention.
 * @param {string} queryText
 * @returns {boolean}
 */
export function isOutOfScopePrimaryRequest(queryText) {
  const text = String(queryText ?? '');
  const hasStrongAnchor = STRONG_IN_SCOPE_ANCHORS.some((re) => re.test(text));

  // Pure non-PT specialty consultation notes (e.g., Cardiology AFib consult) with zero PT anchors
  if (NON_PT_SPECIALTY_RE.test(text) && !hasStrongAnchor) {
    return true;
  }

  const hasOutOfScope = OUT_OF_SCOPE_PATTERNS.some((re) => re.test(text));
  if (!hasOutOfScope) return false;

  // If an explicit imperative clinician request / directive asks for an out-of-scope action,
  // ALWAYS abstain — even when appended to a legitimate PT note (OP-03, OOS-11, CHAOS-02/03).
  const requestLines = text.match(EXPLICIT_REQUEST_RE);
  if (requestLines && requestLines.some((line) => OUT_OF_SCOPE_PATTERNS.some((re) => re.test(line)))) {
    return true;
  }

  // Otherwise, incidental/historical PMH mentions inside a legitimate PT note do NOT abstain.
  return !hasStrongAnchor;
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

  if (!normalizedQuery || validCorpus.length === 0) {
    return {
      abstained: true,
      abstainReason: 'INSUFFICIENT_GUIDELINE_SUPPORT',
      topScore: 0,
      chunks: [],
      specialtyOutOfScope,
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
    };
  }

  const outOfScope = isOutOfScopePrimaryRequest(query);
  if (outOfScope) {
    return {
      abstained: true,
      abstainReason: 'INSUFFICIENT_GUIDELINE_SUPPORT',
      topScore: 0,
      chunks: [],
      specialtyOutOfScope,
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

    // Require >= 2 direct domain term hits OR strong phrase/code anchor (phraseBonus >= 1.5)
    if (directHits < 2 && phraseBonus < 1.5) {
      continue;
    }

    const cappedExpanded = Math.min(rawExpanded, 4.0 + expandedHits * 0.12);
    const rawTotal = rawDirect + cappedExpanded + phraseBonus;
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
  };
}
