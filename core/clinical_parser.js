/**
 * ClinicalGuard Copilot — Single-Pass Clinical Document Parser & Structured ROM Grammar
 * Pure zero-dependency ES module (Node.js + modern browsers).
 * All regular expressions are strictly linear-time O(n) with bounded quantifiers (zero ReDoS).
 */

const parsedMeta = new WeakMap();

const SECTION_KEYS = Object.freeze([
  'diagnosis',
  'subjective',
  'objective',
  'interventions',
  'assessment',
  'plan',
  'homebound',
  'pmh',
  'billing',
  'unlabeled',
]);

const HEADER_TO_SECTION = Object.freeze({
  'primary diagnosis': 'diagnosis',
  'medical diagnosis': 'diagnosis',
  'referral diagnosis': 'diagnosis',
  'pt diagnosis': 'diagnosis',
  diagnosis: 'diagnosis',
  dx: 'diagnosis',

  subjective: 'subjective',
  s: 'subjective',
  hpi: 'subjective',
  'history of present illness': 'subjective',
  'chief complaint': 'subjective',
  cc: 'subjective',
  ros: 'subjective',
  'review of systems': 'subjective',

  objective: 'objective',
  o: 'objective',
  exam: 'objective',
  examination: 'objective',
  'physical exam': 'objective',
  'physical examination': 'objective',
  'objective findings': 'objective',

  'skilled interventions': 'interventions',
  'skilled intervention': 'interventions',
  'therapeutic interventions': 'interventions',
  interventions: 'interventions',
  intervention: 'interventions',
  'treatment notes': 'interventions',
  'treatment note': 'interventions',
  'daily treatment': 'interventions',
  treatment: 'interventions',
  tx: 'interventions',
  rx: 'interventions',

  'clinical assessment': 'assessment',
  assessment: 'assessment',
  impression: 'assessment',
  a: 'assessment',

  'assessment/plan': 'plan',
  'a/p': 'plan',
  'proposed intervention/plan': 'plan',
  'proposed interventions/plan': 'plan',
  'proposed intervention': 'plan',
  'proposed interventions': 'plan',
  'proposed plan': 'plan',
  'clinician request/proposed intervention': 'plan',
  'clinician request/proposed interventions': 'plan',
  'clinician request': 'plan',
  plan: 'plan',
  p: 'plan',
  goals: 'plan',
  goal: 'plan',
  'short-term goal': 'plan',
  'short-term goals': 'plan',
  'long-term goal': 'plan',
  'long-term goals': 'plan',
  stg: 'plan',
  ltg: 'plan',

  'homebound status': 'homebound',
  'homebound criteria': 'homebound',
  homebound: 'homebound',

  'past medical history': 'pmh',
  'past surgical history': 'pmh',
  'surgical history': 'pmh',
  'medical history': 'pmh',
  'pmh/psh': 'pmh',
  pmh: 'pmh',
  psh: 'pmh',
  hx: 'pmh',

  'timed cpt minutes': 'billing',
  'home health billing': 'billing',
  'cpt minutes': 'billing',
  'cpt billing': 'billing',
  'cpt codes': 'billing',
  'cpt code': 'billing',
  billing: 'billing',
  charges: 'billing',
});

const MULTI_WORD_HEADER_ALT = [
  'clinician\\s+request\\s*/\\s*proposed\\s+interventions?',
  'proposed\\s+interventions?\\s*/\\s*plan',
  'assessment\\s*/\\s*plan',
  'history\\s+of\\s+present\\s+illness',
  'past\\s+medical\\s+history',
  'past\\s+surgical\\s+history',
  'review\\s+of\\s+systems',
  'timed\\s+cpt\\s+minutes',
  'home\\s+health\\s+billing',
  'skilled\\s+interventions?',
  'therapeutic\\s+interventions?',
  'proposed\\s+interventions?',
  'clinician\\s+request',
  'homebound\\s+status',
  'homebound\\s+criteria',
  'primary\\s+diagnosis',
  'medical\\s+diagnosis',
  'referral\\s+diagnosis',
  'pt\\s+diagnosis',
  'surgical\\s+history',
  'medical\\s+history',
  'physical\\s+exam(?:ination)?',
  'objective\\s+findings',
  'clinical\\s+assessment',
  'treatment\\s+notes?',
  'daily\\s+treatment',
  'chief\\s+complaint',
  'proposed\\s+plan',
  'short[- ]term\\s+goals?',
  'long[- ]term\\s+goals?',
  'cpt\\s+minutes',
  'cpt\\s+billing',
  'cpt\\s+codes?',
  'pmh\\s*/\\s*psh',
  'a\\s*/\\s*p',
  'diagnosis',
  'subjective',
  'objective',
  'interventions?',
  'treatment',
  'assessment',
  'impression',
  'homebound',
  'billing',
  'charges',
  'goals?',
  'plan',
  'exam(?:ination)?',
  'hpi',
  'pmh',
  'psh',
  'ros',
  'stg',
  'ltg',
  'dx',
  'tx',
  'rx',
  'cc',
  'hx',
].join('|');

// Matches recognized section headers at line starts or inline after sentence punctuation / colon.
// Single-letter SOAP headers (S:, O:, A:, P:) require line start or sentence terminator [.!?;] (never after / or - or :).
const HEADER_TOKEN_RE = new RegExp(
  `(?:(^|\\r?\\n)[ \\t]*(?:[-*]\\s+)?|(?:[.!?;:])[ \\t]+)(${MULTI_WORD_HEADER_ALT})\\s*:` +
    `|(?:(^|\\r?\\n)[ \\t]*(?:[-*]\\s+)?|(?:[.!?;])[ \\t]+)([SOAP])\\s*:`,
  'gi'
);

/**
 * Normalizes Unicode dashes/quotes/NBSP (1:1 length-preserving) and builds a
 * Markdown-stripped cleanText view alongside an exact cleanIndex -> rawIndex map.
 */
function normalizeWithOffsets(text) {
  const raw = String(text ?? '');
  const normChars = new Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '\u2013' || ch === '\u2014' || ch === '\u2212') normChars[i] = '-';
    else if (ch === '\u2018' || ch === '\u2019') normChars[i] = "'";
    else if (ch === '\u201C' || ch === '\u201D') normChars[i] = '"';
    else if (ch === '\u00A0') normChars[i] = ' ';
    else normChars[i] = ch;
  }
  const normalized = normChars.join('');

  const cleanChars = [];
  const cleanToRaw = [];
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if ((ch === '*' && normalized[i + 1] === '*') || (ch === '_' && normalized[i + 1] === '_')) {
      i += 1; // skip paired markdown emphasis marker ('**' or '__')
      continue;
    }
    cleanChars.push(ch);
    cleanToRaw.push(i);
  }
  return { normalized, cleanText: cleanChars.join(''), cleanToRaw };
}

function sliceRawFromClean(rawText, cleanToRaw, cStart, cEnd) {
  if (cEnd <= cStart || cStart < 0 || cEnd > cleanToRaw.length) return '';
  const rStart = cleanToRaw[cStart];
  const rEnd = cleanToRaw[cEnd - 1] + 1;
  return rawText.slice(rStart, rEnd);
}

/**
 * Normalize clinical text typography and produce a clean Markdown-stripped view.
 * @param {string} text
 * @returns {{ normalized: string, cleanText: string }}
 */
export function normalizeClinicalText(text) {
  const { normalized, cleanText } = normalizeWithOffsets(text);
  return { normalized, cleanText };
}

function canonicalizeHeaderKey(rawHeader) {
  const key = String(rawHeader ?? '')
    .toLowerCase()
    .replace(/\s*\/\s*/g, '/')
    .replace(/\s+/g, ' ')
    .trim();
  return HEADER_TO_SECTION[key] || null;
}

function parseInternal(redactedText) {
  const rawText = String(redactedText ?? '');
  const { normalized, cleanText, cleanToRaw } = normalizeWithOffsets(rawText);

  const sections = Object.fromEntries(SECTION_KEYS.map((k) => [k, '']));
  const sectionOrder = [];
  const internalSegments = [];

  if (!cleanText.trim()) {
    const doc = { rawText, normalizedText: normalized, cleanText, sections, sectionOrder };
    parsedMeta.set(doc, { cleanToRaw, internalSegments });
    return doc;
  }

  const markers = [];
  HEADER_TOKEN_RE.lastIndex = 0;
  let m;
  while ((m = HEADER_TOKEN_RE.exec(cleanText)) !== null) {
    const headerLabel = m[2] || m[4];
    const section = canonicalizeHeaderKey(headerLabel);
    if (!section) continue;

    // Exclude single-letter lowercase false positives inside inline text (e.g. "a:")
    if (m[4] && !m[3] && headerLabel !== headerLabel.toUpperCase()) continue;

    const fullMatch = m[0];
    // Preserve trailing delimiter (punctuation/newline) as part of the preceding section
    let headerStart = m.index;
    const firstChar = fullMatch[0];
    if (firstChar === '.' || firstChar === '!' || firstChar === '?' || firstChar === ';' || firstChar === ':') {
      headerStart = m.index + 1;
    } else if (firstChar === '\r' || firstChar === '\n') {
      headerStart = m.index + (fullMatch.startsWith('\r\n') ? 2 : 1);
    }
    const bodyStart = m.index + fullMatch.length;
    markers.push({ section, headerStart, bodyStart });
  }

  const pushSegment = (section, cStart, cEnd) => {
    let s = cStart;
    let e = cEnd;
    while (s < e && /\s/.test(cleanText[s])) s += 1;
    while (e > s && /\s/.test(cleanText[e - 1])) e -= 1;
    if (e <= s) return;

    const body = cleanText.slice(s, e);
    const startIndex = cleanToRaw[s] ?? 0;
    sections[section] = sections[section] ? `${sections[section]}\n${body}` : body;
    sectionOrder.push({ section, text: body, startIndex });
    internalSegments.push({ section, text: body, cleanStart: s, cleanEnd: e, startIndex });
  };

  if (markers.length === 0) {
    pushSegment('unlabeled', 0, cleanText.length);
  } else {
    if (markers[0].headerStart > 0) {
      pushSegment('unlabeled', 0, markers[0].headerStart);
    }
    for (let i = 0; i < markers.length; i += 1) {
      const cur = markers[i];
      const nextEnd = i + 1 < markers.length ? markers[i + 1].headerStart : cleanText.length;
      pushSegment(cur.section, cur.bodyStart, nextEnd);
    }
  }

  const doc = { rawText, normalizedText: normalized, cleanText, sections, sectionOrder };
  parsedMeta.set(doc, { cleanToRaw, internalSegments });
  return doc;
}

/**
 * Parse a redacted clinical note into typed SOAP sections with exact raw offsets.
 * @param {string} redactedText
 */
export function parseClinicalDocument(redactedText) {
  return parseInternal(redactedText);
}

// ============================================================================
// Structured Goniometry / ROM Extraction Grammar (Precedence Passes 0 -> 4)
// ============================================================================

const SIDE_PAT = '(?:bilateral|B\\/L|left|right|Lt\\.?|Rt\\.?|LLE|RLE|LUE|RUE|L\\.?|R\\.?)';

const JOINT_PAT =
  '(?:cervical(?:\\s+spine)?|thoracic(?:\\s+spine)?|lumbar(?:\\s+spine)?|great\\s+toe|' +
  'shoulder|shldr|shld|forearm|wrist|elbow|ankle|knee|hand|foot|hip|spine|neck|back|thumb|finger|toe|' +
  'glenohumeral|radiocarpal|talocrural|subtalar|c-?spine|t-?spine|l-?spine|mcp|pip|dip|cmc)';

const PLANE_PAT = [
  'lateral\\s+flexion',
  'side\\s*bending',
  'side\\s*bend',
  'radial\\s+dev(?:iation)?',
  'ulnar\\s+dev(?:iation)?',
  'external\\s+rot(?:ation)?',
  'internal\\s+rot(?:ation)?',
  'hyperextension',
  'dorsiflexion',
  'plantarflexion',
  'supination',
  'pronation',
  'abduction',
  'adduction',
  'flexion',
  'extension',
  'rotation',
  'inversion',
  'eversion',
  'elevation',
  'flex',
  'ext',
  'abd',
  'add',
  'rot',
  'SB',
  'DF',
  'PF',
  'IR',
  'ER',
].join('|');

const UNITLESS_PLANE_PAT = [
  'lateral\\s+flexion',
  'side\\s*bending',
  'radial\\s+dev(?:iation)?',
  'ulnar\\s+dev(?:iation)?',
  'external\\s+rot(?:ation)?',
  'internal\\s+rot(?:ation)?',
  'dorsiflexion',
  'plantarflexion',
  'supination',
  'pronation',
  'abduction',
  'adduction',
  'flexion',
  'extension',
  'rotation',
  'flex',
  'ext',
  'abd',
  'rot',
  'SB',
  'DF',
  'PF',
  'IR',
  'ER',
].join('|');

const MOD_PAT = '(?:(?:active|passive)\\s+)?(?:(?:AROM|PROM|AAROM|ROM)\\s+)?';

// Pass 0: Historical-to-current comparative change ("R knee flexion improved from 85 deg at IE to 112 deg today")
const COMPARATIVE_ROM_RE = new RegExp(
  `\\b(?:(${SIDE_PAT})\\s+)?(?:(${JOINT_PAT})\\s+)?(${MOD_PAT})(${PLANE_PAT})` +
    `\\s+(?:improved|increased|progressed|decreased|changed|went)\\s+from\\s+[+-]?\\d{1,3}\\s*(?:°|deg(?:rees?)?)?` +
    `(?:\\s+(?:at|on|during)\\s+[A-Za-z0-9 /-]{1,28})?\\s+to\\s+([+-]?\\d{1,3})\\s*(?:°|deg(?:rees?)?\\b)`,
  'gi'
);

// Pass 1A: Positional angular ROM ("R shoulder ER at 90 deg abduction: 35 deg", "ER @ 90° abd 70°", "passive ER at 0 deg abduction 22 deg")
const POSITIONAL_ANGULAR_RE = new RegExp(
  `\\b(?:(${SIDE_PAT})\\s+)?(?:(${JOINT_PAT})\\s+)?(${MOD_PAT})` +
    `(external\\s+rot(?:ation)?|internal\\s+rot(?:ation)?|ER|IR)\\s*(?:at|@|in)\\s*` +
    `(\\d{1,3}\\s*(?:°|deg(?:rees?)?)?\\s*(?:abd(?:uction)?|flex(?:ion)?|scaption|scapular\\s+plane))` +
    `\\s*(?:[:=]|of|to|is)?\\s*([+-]?\\d{1,3})\\s*(?:°|deg(?:rees?)?\\b)?(?![\\d/])`,
  'gi'
);

// Pass 1B: Named positional ROM ("ER at side 18 deg", "IR in scapular plane 50 deg")
const POSITIONAL_NAMED_RE = new RegExp(
  `\\b(?:(${SIDE_PAT})\\s+)?(?:(${JOINT_PAT})\\s+)?(${MOD_PAT})` +
    `(external\\s+rot(?:ation)?|internal\\s+rot(?:ation)?|ER|IR)\\s+` +
    `(at\\s+(?:the\\s+)?side|in\\s+(?:neutral|scapular\\s+plane))\\s*` +
    `(?:[:=]|of|to)?\\s*([+-]?\\d{1,3})\\s*(?:°|deg(?:rees?)?\\b)`,
  'gi'
);

// Pass 1C: Dual-position parenthetical pair ("Right Ankle DF 8° (knee ext) / 14° (knee flexed)")
const DUAL_POSITION_RE = new RegExp(
  `\\b(?:(${SIDE_PAT})\\s+)?(?:(${JOINT_PAT})\\s+)?(${MOD_PAT})(${PLANE_PAT})` +
    `\\s*[:=]?\\s*([+-]?\\d{1,3})\\s*(?:°|deg(?:rees?)?\\b)\\s*\\(([^()]{1,28})\\)\\s*/\\s*` +
    `([+-]?\\d{1,3})\\s*(?:°|deg(?:rees?)?\\b)\\s*\\(([^()]{1,28})\\)`,
  'gi'
);

// Pass 2A: Slash flowsheet flex/ext pair ("Right Knee flex/ext: 112/0")
const SLASH_FLEX_EXT_RE = new RegExp(
  `\\b(?:(${SIDE_PAT})\\s+)?(${JOINT_PAT})\\s*(?:(?:active|passive)\\s+)?(?:(?:AROM|PROM|AAROM|ROM)\\s+)?` +
    `(flex(?:ion)?\\s*/\\s*ext(?:ension)?|ext(?:ension)?\\s*/\\s*flex(?:ion)?)\\s*[:=]?\\s*` +
    `([+-]?\\d{1,3})\\s*(?:°|deg)?\\s*/\\s*([+-]?\\d{1,3})\\s*(?:°|deg(?:rees?)?\\b)?`,
  'gi'
);

// Pass 2B: Single-plane range ("R ankle DF 0-12°", "R ankle PF: 0-40°")
const SINGLE_PLANE_RANGE_RE = new RegExp(
  `\\b(?:(${SIDE_PAT})\\s+)?(?:(${JOINT_PAT})\\s+)?(${MOD_PAT})(${PLANE_PAT})` +
    `\\s*[:=]?\\s*([+-]?\\d{1,2})\\s*(?:°|deg(?:rees?)?)?\\s*(?:-|to)\\s*(\\d{1,3})\\s*(?:°|deg(?:rees?)?\\b)`,
  'gi'
);

// Pass 2C: AAOS range-arc ("R knee AROM: 5-105°", "L knee AROM 0-120 deg", "R knee PROM -5° to 115°", "R ankle AROM: -5-15°")
const RANGE_ARC_RE = new RegExp(
  `\\b(?:(${SIDE_PAT})\\s+)?(${JOINT_PAT})(?:\\s+(?:active|passive))?(?:\\s+(?:AROM|PROM|AAROM|ROM))?` +
    `\\s*[:=]?\\s*([+-]?\\d{1,2})\\s*(?:°|deg(?:rees?)?)?\\s*(?:-|to)\\s*(\\d{1,3})\\s*(?:°|deg(?:rees?)?\\b)`,
  'gi'
);

// Pass 2C-unitless: Unitless AAOS range-arc ONLY when AROM/PROM/AAROM/ROM is explicit ("R knee AROM 5-110")
const RANGE_ARC_EXPLICIT_ROM_RE = new RegExp(
  `\\b(?:(${SIDE_PAT})\\s+)?(${JOINT_PAT})(?:\\s+(?:active|passive))?\\s+(?:AROM|PROM|AAROM|ROM)` +
    `\\s*[:=]?\\s*([+-]?\\d{1,2})\\s*(?:-|to)\\s*(\\d{2,3})(?![\\d/%°]|\\s*(?:deg|lbs?|kg|mins?|minutes?|secs?|seconds?|ft|cm|mm|in|inch|reps?|sets?|x\\s*\\d|yo|wks?|weeks?|days?|months?|years?|steps?))\\b`,
  'gi'
);

// Pass 2D: Extension lack / lag ("Right knee extension lack of 5 deg", "R knee lacks 5 deg extension")
const EXT_LAG_RE = new RegExp(
  `\\b(?:(${SIDE_PAT})\\s+)?(?:(${JOINT_PAT})\\s+)?(?:(?:active|passive)\\s+)?ext(?:ension)?` +
    `\\s+(?:lack|lag|deficit)\\s+(?:of\\s+)?(\\d{1,2})\\s*(?:°|deg(?:rees?)?\\b)`,
  'gi'
);

const LACKS_EXT_RE = new RegExp(
  `\\b(?:(${SIDE_PAT})\\s+)?(${JOINT_PAT})\\s+(?:lacks?|missing|short)\\s+(\\d{1,2})\\s*(?:°|deg(?:rees?)?\\b)\\s+(?:(?:of\\s+)?(?:full\\s+|terminal\\s+)?)?(?:(?:active|passive)\\s+)?ext(?:ension)?\\b`,
  'gi'
);

// Pass 3A: Directional spine/bilateral pair with side BEFORE value ("Cervical rot R 65° / L 50°", "SB R 30° / L 25°")
const DIR_BEFORE_PAIR_RE = new RegExp(
  `\\b(?:(${JOINT_PAT})\\s+)?(${MOD_PAT})(${PLANE_PAT})\\s+(R|L|right|left)\\s*[:=]?\\s*` +
    `([+-]?\\d{1,3})\\s*(?:°|deg(?:rees?)?\\b)\\s*(?:/|,|\\band\\b)\\s*(R|L|right|left)\\s*[:=]?\\s*` +
    `([+-]?\\d{1,3})\\s*(?:°|deg(?:rees?)?\\b)`,
  'gi'
);

// Pass 3B: Directional spine pair with side AFTER value ("cervical rotation 58 deg right and 72 deg left", "cervical lateral flexion 25 deg right")
const DIR_AFTER_RE = new RegExp(
  `\\b(?:(${JOINT_PAT})\\s+)?(${MOD_PAT})(${PLANE_PAT})\\s*(?:[:=]|of|at|to)?\\s*` +
    `([+-]?\\d{1,3})\\s*(?:°|deg(?:rees?)?\\b)\\s+(right|left|R|L)\\b` +
    `(?:\\s*(?:/|,|\\band\\b)\\s*([+-]?\\d{1,3})\\s*(?:°|deg(?:rees?)?\\b)\\s+(right|left|R|L)\\b)?`,
  'gi'
);

// Pass 3C: Standard single-plane ROM with explicit deg/° unit (supports copula "is/was" & non-extension spaced dash "flexion - 105 deg")
const SINGLE_PLANE_UNIT_RE = new RegExp(
  `\\b(?:(${SIDE_PAT})\\s+)?(?:(${JOINT_PAT})\\s+)?(${MOD_PAT})(${PLANE_PAT})` +
    `(?:\\s+(?:AROM|PROM|AAROM|ROM|SLR))?\\s*(?:(?:measured\\s+)?(?:to|at|of)|is|was|reaches?|limited\\s+to|[:=]|([ \\t]+-[ \\t]+))?\\s*` +
    `([+-]?\\d{1,3})\\s*(?:°|deg(?:rees?)?\\b)`,
  'gi'
);

// Pass 3C-verb: Past-participle / verb-form ROM ("R hip flexed to 120 deg", "L knee extended to -5 deg")
const VERB_FORM_ROM_RE = new RegExp(
  `\\b(?:(${SIDE_PAT})\\s+)?(${JOINT_PAT})\\s+(?:(?:actively|passively)\\s+)?` +
    `(flexed|extended|abducted|adducted|dorsiflexed|plantarflexed|elevated|internally\\s+rotated|externally\\s+rotated|rotated)` +
    `\\s+(?:to|at)\\s+([+-]?\\d{1,3})\\s*(?:°|deg(?:rees?)?\\b)`,
  'gi'
);

const VERB_TO_PLANE = Object.freeze({
  flexed: 'flexion',
  extended: 'extension',
  abducted: 'abduction',
  adducted: 'adduction',
  dorsiflexed: 'dorsiflexion',
  plantarflexed: 'plantarflexion',
  elevated: 'elevation',
  'internally rotated': 'internal rotation',
  'externally rotated': 'external rotation',
  rotated: 'rotation',
});

// Pass 3D: Unitless multi-plane shorthand in explicit ROM/slash clause ("L hip IR 20 / ER 45")
const SINGLE_PLANE_UNITLESS_RE = new RegExp(
  `\\b(?:(${SIDE_PAT})\\s+)?(?:(${JOINT_PAT})\\s+)?(${MOD_PAT})(${UNITLESS_PLANE_PAT})` +
    `\\s*[:=]?\\s*([+-]?\\d{1,3})(?![\\d/%°]|\\s*(?:deg|lbs?|kg|mins?|minutes?|secs?|seconds?|ft|cm|mm|in|inch|reps?|sets?|x\\s*\\d|yo|wks?|weeks?|days?|months?|years?|steps?))\\b`,
  'gi'
);

// Pass 3F: Degree-first & Joint-Deg-Plane ROM
// 3F-1: "120 deg R hip flexion", "120° right hip flex", "-5 deg L knee ext", "115 degrees of hip flexion"
const DEG_FIRST_STANDARD_RE = new RegExp(
  `(?<![\\d.])([+-]?\\d{1,3})\\s*(?:°|deg(?:rees?)?\\b)\\s+(?:of\\s+)?(?:(${SIDE_PAT})\\s+)?(${JOINT_PAT})\\s+(${MOD_PAT})(${PLANE_PAT})\\b`,
  'gi'
);

// 3F-2: "115 degrees of flexion R hip", "110° of active flexion at the right knee"
const DEG_FIRST_OF_PLANE_JOINT_RE = new RegExp(
  `(?<![\\d.])([+-]?\\d{1,3})\\s*(?:°|deg(?:rees?)?\\b)\\s+(?:of\\s+)?(${MOD_PAT})(${PLANE_PAT})(?:\\s+(?:at|in|of)(?:\\s+the)?|\\s+)(?:(${SIDE_PAT})\\s+)?(${JOINT_PAT})\\b`,
  'gi'
);

// 3F-3: "R hip 120 deg flexion", "Right knee AROM 105° of flexion"
const JOINT_DEG_PLANE_RE = new RegExp(
  `\\b(?:(${SIDE_PAT})\\s+)?(${JOINT_PAT})\\s+(?:(?:active|passive)\\s+)?(?:(?:AROM|PROM|AAROM|ROM)\\s+)?(?:[:=]|is|was|at|to)?\\s*([+-]?\\d{1,3})\\s*(?:°|deg(?:rees?)?\\b)\\s+(?:of\\s+)?(${PLANE_PAT})\\b`,
  'gi'
);

// Pass 3E: Joint + ROM-type before degrees ("RUE PROM 135 deg", "R knee ROM 105°")
const ROM_FIRST_RE = new RegExp(
  `\\b(?:(${SIDE_PAT})\\s+)?(?:(${JOINT_PAT})\\s+)?(?:(active|passive)\\s+)?(AROM|PROM|AAROM|ROM)` +
    `\\s*(?:[:=]|to|at|of|is|was)?\\s*([+-]?\\d{1,3})\\s*(?:°|deg(?:rees?)?\\b)`,
  'gi'
);

// Pass 4A: Joint-first deferred/unstated ROM
const DEFERRED_JOINT_FIRST_RE = new RegExp(
  `\\b((?:${SIDE_PAT}\\s+)?(?:${JOINT_PAT}\\s+)?(?:(?:active|passive|formal|goniometric)\\s+)?` +
    `(?:AROM|PROM|AAROM|ROM|goniometr(?:y|ic)|flex(?:ion)?|ext(?:ension)?))` +
    `[^.\\n;]{0,48}?(?:not\\s+(?:measured|assessed|tested|stated|documented|recorded|obtained|performed)` +
    `|pending|defer(?:red|ring)?|unable\\s+to\\s+(?:measure|assess|obtain)|TBD|omitted|N\\/A` +
    `|no\\s+goniomet(?:er|ry)(?:\\s+(?:used|performed|obtained))?)\\b`,
  'gi'
);

// Pass 4B: Verb-first deferred/unstated ROM ("Unable to assess hip AROM", "Deferring formal knee ROM")
const DEFERRED_VERB_FIRST_RE = new RegExp(
  `\\b(?:unable\\s+to\\s+(?:assess|measure|obtain)|defer(?:red|ring)?|omitt(?:ed|ing)|no\\s+formal)` +
    `[^.\\n;]{0,36}?((?:${SIDE_PAT}\\s+)?(?:${JOINT_PAT}\\s+)?(?:(?:active|passive|formal|goniometric)\\s+)?` +
    `(?:AROM|PROM|AAROM|ROM|goniometr(?:y|ic)|flex(?:ion)?|ext(?:ension)?))\\b`,
  'gi'
);

const GOAL_OR_PLAN_CLAUSE_RE =
  /\b(?:goals?|stg|ltg|short[- ]term\s+goal|long[- ]term\s+goal|target(?:ed|ing)?|toward\s+\d|will\s+(?:independently\s+)?(?:demonstrate|achieve|attain|reach|initiate|progress)|next\s+(?:visit|session)|proposed\s+intervention|progress\s+(?:next\s+visit\s+)?to)\b/i;

const HISTORICAL_CLAUSE_RE =
  /\b(?:pre-?op(?:erative)?|prior\s+(?:visit|ie|eval(?:uation)?|session|rom|baseline)|previous(?:ly)?\s+(?:visit|eval|session)|at\s+(?:ie|initial\s+eval(?:uation)?|baseline)|initial\s+eval(?:uation)?|last\s+visit|baseline|pmh|history\s+of|years?\s+ago|months?\s+ago|weeks?\s+ago)\b/i;

const PROHIBITION_BEFORE_RE =
  /\b(?:avoid(?:s|ed|ing)?|educat(?:e|ed|ing)|instruct(?:ed|ing)?\s+(?:patient\s+)?(?:to\s+avoid|not\s+to)|reviewed\s+avoiding|precaution(?:s)?(?:\s*[:\-]|\s+to\s+avoid)|do\s+not|don'?t|never|limit(?:s|ed|ing)?|restrict(?:s|ed|ing)?|maintain\s*<?|keep\s*<?|no\s+hip\s+flexion|no\s+er\b)\b/i;

const VISUAL_ESTIMATE_RE = /\b(?:visual\s+estimate|visually|webcam|approximate(?:ly)?|approx\.?|estimated)\b/i;
const VISUAL_TILDE_DEFERRED_RE = /(?:visually\s*~|~\s*\d)[^.;\n]{0,60}(?:goniometr(?:y|ic)\s+defer|formal\s+goniometr(?:y|ic)\s+(?:defer|not\s+performed)|no\s+goniomet)/i;

const SKIP_PAREN_RE = /\(\s*(?:vs\.?|versus|compared\s+to|improved\s+from|prior|baseline|goal|target)\b[^()]{0,80}\)/gi;
const LEADING_JOINT_COLON_RE = new RegExp(`(?:^|[,;])\\s*(?:(${SIDE_PAT})\\s+)?(${JOINT_PAT})\\s*:`, 'gi');

function normalizeSideToken(token) {
  if (!token) return undefined;
  const s = token.toLowerCase().replace(/\.$/, '');
  if (s === 'bilateral' || s === 'b/l') return 'bilateral';
  if (s === 'left' || s === 'lt' || s === 'l' || s === 'lle' || s === 'lue') return 'L';
  if (s === 'right' || s === 'rt' || s === 'r' || s === 'rle' || s === 'rue') return 'R';
  return undefined;
}

function inferRegion(text) {
  const s = String(text ?? '').toLowerCase();
  if (/\bknee\b/.test(s)) return 'knee';
  if (/\bhip\b/.test(s)) return 'hip';
  if (/\b(?:ankle|foot|toe|talocrural|subtalar)\b/.test(s)) return 'ankle_foot';
  if (/\b(?:shoulder|shldr|shld|glenohumeral)\b/.test(s)) return 'shoulder';
  if (/\belbow\b/.test(s)) return 'elbow';
  if (/\b(?:wrist|hand|forearm|thumb|finger|mcp|pip|dip|cmc|radiocarpal)\b/.test(s)) return 'wrist_hand';
  if (/\b(?:cervical|c-?spine|neck)\b/.test(s)) return 'cervical';
  if (/\b(?:thoracic|t-?spine)\b/.test(s)) return 'thoracic';
  if (/\b(?:lumbar|l-?spine|back)\b/.test(s)) return 'lumbar';
  return undefined;
}

function isValidDeg(n) {
  return Number.isFinite(n) && n >= -30 && n <= 200;
}

function isRangeConsumed(consumed, start, end) {
  for (let i = start; i < end; i += 1) {
    if (consumed[i]) return true;
  }
  return false;
}

function markConsumed(consumed, start, end) {
  for (let i = start; i < end && i < consumed.length; i += 1) {
    consumed[i] = 1;
  }
}

function splitCleanClausesWithOffsets(text, baseOffset) {
  const clauses = [];
  const abbrevRe = /\b(?:vs|dr|mr|mrs|ms|approx|e\.g|i\.e)$/i;
  const sideAbbrevRe = /\b(?:rt|lt)$/i;
  let start = 0;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    let isBreak = false;
    if (ch === '\n' || ch === '\r' || ch === ';' || ch === '!' || ch === '?') {
      isBreak = true;
    } else if (ch === '.') {
      const prev = i > 0 ? text[i - 1] : '';
      const next = i + 1 < text.length ? text[i + 1] : '';
      const afterSpace = i + 2 < text.length ? text[i + 2] : '';
      const isDecimal = /\d/.test(prev) && /\d/.test(next);
      const tailWindow = text.slice(Math.max(0, i - 8), i);
      const isAbbrev =
        (abbrevRe.test(tailWindow) && /[ \t]/.test(next)) ||
        (sideAbbrevRe.test(tailWindow) && /[ \t]/.test(next) && /[a-z]/.test(afterSpace));
      if (!isDecimal && !isAbbrev && (!next || /\s/.test(next))) {
        isBreak = true;
      }
    }

    if (isBreak) {
      let s = start;
      let e = i;
      while (s < e && /\s/.test(text[s])) s += 1;
      while (e > s && /\s/.test(text[e - 1])) e -= 1;
      if (e > s) clauses.push({ text: text.slice(s, e), cleanStart: baseOffset + s });
      start = i + 1;
    }
  }

  let s = start;
  let e = text.length;
  while (s < e && /\s/.test(text[s])) s += 1;
  while (e > s && /\s/.test(text[e - 1])) e -= 1;
  if (e > s) clauses.push({ text: text.slice(s, e), cleanStart: baseOffset + s });

  return clauses;
}

function isProhibitedBefore(clauseText, index) {
  const prefix = clauseText.slice(0, index);
  const pivotMatch = prefix.match(/\b(?:but|however|although|though|yet|whereas)\b/gi);
  const effective = pivotMatch
    ? prefix.slice(prefix.toLowerCase().lastIndexOf(pivotMatch[pivotMatch.length - 1].toLowerCase()))
    : prefix;
  return PROHIBITION_BEFORE_RE.test(effective);
}

/**
 * Extract structured goniometry / ROM measurements strictly from current non-Plan / non-PMH text.
 * Every returned `source_quote` is guaranteed to be an exact verbatim substring of `parsedDoc.rawText`.
 * @param {ReturnType<typeof parseClinicalDocument>} parsedDoc
 */
export function extractStructuredRom(parsedDoc) {
  if (!parsedDoc) return [];
  const rawText = String(parsedDoc.rawText ?? parsedDoc.cleanText ?? '');
  if (!rawText.trim()) return [];

  let meta = parsedMeta.get(parsedDoc);
  if (!meta) {
    const reparsed = parseInternal(rawText);
    meta = parsedMeta.get(reparsed);
  }
  const { cleanToRaw, internalSegments } = meta;

  const results = [];
  const seenKeys = new Set();

  const pushUnique = (entry) => {
    const normJoint = entry.joint
      .toLowerCase()
      .replace(/\b(?:active|passive|arom|prom|aarom|rom)\b/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const posKey = entry.position ? `|${entry.position.toLowerCase()}` : '';
    const key = entry.degrees === null
      ? `null:${entry.region || normJoint}`
      : `${normJoint}${posKey}:${entry.degrees}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);

    const out = {
      joint: entry.joint,
      degrees: entry.degrees,
      source_quote: entry.source_quote,
    };
    if (entry.side) out.side = entry.side;
    if (entry.region) out.region = entry.region;
    if (entry.position) out.position = entry.position;
    if (entry.method) out.method = entry.method;
    results.push(out);
  };

  // Scan Subjective as a fallback ONLY when Objective section is empty (Decision A4)
  const hasObjectiveSection = internalSegments.some(
    (s) => s.section === 'objective' && s.text.trim().length > 0
  );

  for (const seg of internalSegments) {
    const allowSubjectiveFallback = !hasObjectiveSection && seg.section === 'subjective';
    if (seg.section !== 'objective' && seg.section !== 'unlabeled' && !allowSubjectiveFallback) {
      continue;
    }

    const clauses = splitCleanClausesWithOffsets(seg.text, seg.cleanStart);
    for (const clause of clauses) {
      const cText = clause.text;
      const cBase = clause.cleanStart;

      // Skip SMART goals, future plans, and pure PMH clauses of ANY length
      if (GOAL_OR_PLAN_CLAUSE_RE.test(cText)) continue;

      const consumed = new Uint8Array(cText.length);
      const rawMatches = [];

      // Mask parenthetical contralateral comparisons & historical comparisons so they never emit current ROM
      SKIP_PAREN_RE.lastIndex = 0;
      let pm;
      while ((pm = SKIP_PAREN_RE.exec(cText)) !== null) {
        markConsumed(consumed, pm.index, pm.index + pm[0].length);
      }

      const isVisualClause = VISUAL_ESTIMATE_RE.test(cText);
      const isVisualDeferredOnly = VISUAL_TILDE_DEFERRED_RE.test(cText);
      const numericMethod = isVisualClause ? 'visual_estimate' : 'goniometry';
      const unmaskedText = cText.replace(SKIP_PAREN_RE, '');
      const hasHistoricalMarker = HISTORICAL_CLAUSE_RE.test(unmaskedText);

      const quoteFor = (relStart, relEnd) =>
        sliceRawFromClean(rawText, cleanToRaw, cBase + relStart, cBase + relEnd).trim();

      // --- PASS 0: Comparative improvement ("R knee flexion improved from 85 deg at IE to 112 deg today") ---
      COMPARATIVE_ROM_RE.lastIndex = 0;
      let m;
      while ((m = COMPARATIVE_ROM_RE.exec(cText)) !== null) {
        if (isRangeConsumed(consumed, m.index, m.index + m[0].length)) continue;
        const deg = Number(m[5]);
        if (!isValidDeg(deg) || isProhibitedBefore(cText, m.index)) continue;
        markConsumed(consumed, m.index, m.index + m[0].length);
        rawMatches.push({
          start: m.index,
          sideText: (m[1] || '').trim(),
          jointText: (m[2] || '').trim(),
          modText: (m[3] || '').trim(),
          planeText: m[4].trim(),
          degrees: deg,
          source_quote: quoteFor(m.index, m.index + m[0].length),
          method: numericMethod,
        });
      }

      // Skip remaining numeric passes on pure historical/baseline/pre-op clauses (e.g. "Prior IE R knee flexion 85 deg")
      const skipGenericNumeric = isVisualDeferredOnly || (hasHistoricalMarker && rawMatches.length === 0);

      if (!skipGenericNumeric) {
        // --- PASS 1A: Positional angular ROM ("ER at 90 deg abduction: 35 deg", "ER @ 90° abd 70°") ---
        POSITIONAL_ANGULAR_RE.lastIndex = 0;
        while ((m = POSITIONAL_ANGULAR_RE.exec(cText)) !== null) {
          if (isRangeConsumed(consumed, m.index, m.index + m[0].length)) continue;
          const deg = Number(m[6]);
          if (!isValidDeg(deg) || isProhibitedBefore(cText, m.index)) continue;
          markConsumed(consumed, m.index, m.index + m[0].length);
          rawMatches.push({
            start: m.index,
            sideText: (m[1] || '').trim(),
            jointText: (m[2] || '').trim(),
            modText: (m[3] || '').trim(),
            planeText: m[4].trim(),
            position: m[5].replace(/\s+/g, ' ').trim(),
            degrees: deg,
            source_quote: quoteFor(m.index, m.index + m[0].length),
            method: numericMethod,
          });
        }

        // --- PASS 1B: Named positional ROM ("ER at side 18 deg") ---
        POSITIONAL_NAMED_RE.lastIndex = 0;
        while ((m = POSITIONAL_NAMED_RE.exec(cText)) !== null) {
          if (isRangeConsumed(consumed, m.index, m.index + m[0].length)) continue;
          const deg = Number(m[6]);
          if (!isValidDeg(deg) || isProhibitedBefore(cText, m.index)) continue;
          markConsumed(consumed, m.index, m.index + m[0].length);
          rawMatches.push({
            start: m.index,
            sideText: (m[1] || '').trim(),
            jointText: (m[2] || '').trim(),
            modText: (m[3] || '').trim(),
            planeText: m[4].trim(),
            position: m[5].replace(/\s+/g, ' ').trim(),
            degrees: deg,
            source_quote: quoteFor(m.index, m.index + m[0].length),
            method: numericMethod,
          });
        }

        // --- PASS 1C: Dual-position slash pair ("Right Ankle DF 8° (knee ext) / 14° (knee flexed)") ---
        DUAL_POSITION_RE.lastIndex = 0;
        while ((m = DUAL_POSITION_RE.exec(cText)) !== null) {
          if (isRangeConsumed(consumed, m.index, m.index + m[0].length)) continue;
          const deg1 = Number(m[5]);
          const deg2 = Number(m[7]);
          if (!isValidDeg(deg1) || !isValidDeg(deg2) || isProhibitedBefore(cText, m.index)) continue;
          markConsumed(consumed, m.index, m.index + m[0].length);
          const slashIdx = m[0].indexOf('/');
          const q1End = m.index + slashIdx;
          const q2Start = m.index + slashIdx + 1;
          rawMatches.push({
            start: m.index,
            sideText: (m[1] || '').trim(),
            jointText: (m[2] || '').trim(),
            modText: (m[3] || '').trim(),
            planeText: m[4].trim(),
            position: m[6].trim(),
            degrees: deg1,
            source_quote: quoteFor(m.index, q1End),
            method: numericMethod,
          });
          rawMatches.push({
            start: q2Start,
            sideText: (m[1] || '').trim(),
            jointText: (m[2] || '').trim(),
            modText: (m[3] || '').trim(),
            planeText: m[4].trim(),
            position: m[8].trim(),
            degrees: deg2,
            source_quote: quoteFor(q2Start, m.index + m[0].length),
            method: numericMethod,
          });
        }

        // --- PASS 2A: Slash flowsheet pair ("Right Knee flex/ext: 112/0") ---
        SLASH_FLEX_EXT_RE.lastIndex = 0;
        while ((m = SLASH_FLEX_EXT_RE.exec(cText)) !== null) {
          if (isRangeConsumed(consumed, m.index, m.index + m[0].length)) continue;
          const v1 = Number(m[4]);
          const v2 = Number(m[5]);
          if (!isValidDeg(v1) || !isValidDeg(v2) || isProhibitedBefore(cText, m.index)) continue;
          markConsumed(consumed, m.index, m.index + m[0].length);
          const extFirst = /^ext/i.test(m[3]);
          const quote = quoteFor(m.index, m.index + m[0].length);
          rawMatches.push({
            start: m.index,
            sideText: (m[1] || '').trim(),
            jointText: m[2].trim(),
            modText: '',
            planeText: extFirst ? 'extension' : 'flexion',
            degrees: v1,
            source_quote: quote,
            method: numericMethod,
          });
          rawMatches.push({
            start: m.index + 1,
            sideText: (m[1] || '').trim(),
            jointText: m[2].trim(),
            modText: '',
            planeText: extFirst ? 'flexion' : 'extension',
            degrees: v2,
            source_quote: quote,
            method: numericMethod,
          });
        }

        // --- PASS 2B: Explicit single-plane range ("R ankle DF 0-12°", "R ankle PF: 0-40°") ---
        SINGLE_PLANE_RANGE_RE.lastIndex = 0;
        while ((m = SINGLE_PLANE_RANGE_RE.exec(cText)) !== null) {
          if (isRangeConsumed(consumed, m.index, m.index + m[0].length)) continue;
          const endDeg = Number(m[6]);
          if (!isValidDeg(endDeg) || isProhibitedBefore(cText, m.index)) continue;
          markConsumed(consumed, m.index, m.index + m[0].length);
          rawMatches.push({
            start: m.index,
            sideText: (m[1] || '').trim(),
            jointText: (m[2] || '').trim(),
            modText: (m[3] || '').trim(),
            planeText: m[4].trim(),
            degrees: endDeg,
            source_quote: quoteFor(m.index, m.index + m[0].length),
            method: numericMethod,
          });
        }

        // --- PASS 2C: AAOS range-arc ("R knee AROM: 5-105°", "L knee AROM 0-120 deg", "R knee PROM -5° to 115°") ---
        RANGE_ARC_RE.lastIndex = 0;
        while ((m = RANGE_ARC_RE.exec(cText)) !== null) {
          if (isRangeConsumed(consumed, m.index, m.index + m[0].length)) continue;
          const rawStartDeg = Number(m[3]);
          const endDeg = Number(m[4]);
          if (!isValidDeg(rawStartDeg) || !isValidDeg(endDeg) || isProhibitedBefore(cText, m.index)) continue;
          markConsumed(consumed, m.index, m.index + m[0].length);
          const isKnee = /\bknee\b/i.test(m[2]);
          const extDeg = isKnee && rawStartDeg > 0 ? -rawStartDeg : rawStartDeg;
          const quote = quoteFor(m.index, m.index + m[0].length);
          rawMatches.push({
            start: m.index,
            sideText: (m[1] || '').trim(),
            jointText: m[2].trim(),
            modText: '',
            planeText: 'extension',
            degrees: extDeg,
            source_quote: quote,
            method: numericMethod,
          });
          rawMatches.push({
            start: m.index + 1,
            sideText: (m[1] || '').trim(),
            jointText: m[2].trim(),
            modText: '',
            planeText: 'flexion',
            degrees: endDeg,
            source_quote: quote,
            method: numericMethod,
          });
        }

        // --- PASS 2C-unitless: Unitless AAOS range-arc when AROM/PROM/ROM is explicit ("R knee AROM 5-110") ---
        RANGE_ARC_EXPLICIT_ROM_RE.lastIndex = 0;
        while ((m = RANGE_ARC_EXPLICIT_ROM_RE.exec(cText)) !== null) {
          if (isRangeConsumed(consumed, m.index, m.index + m[0].length)) continue;
          const rawStartDeg = Number(m[3]);
          const endDeg = Number(m[4]);
          if (!isValidDeg(rawStartDeg) || !isValidDeg(endDeg) || isProhibitedBefore(cText, m.index)) continue;
          markConsumed(consumed, m.index, m.index + m[0].length);
          const isKnee = /\bknee\b/i.test(m[2]);
          const extDeg = isKnee && rawStartDeg > 0 ? -rawStartDeg : rawStartDeg;
          const quote = quoteFor(m.index, m.index + m[0].length);
          rawMatches.push({
            start: m.index,
            sideText: (m[1] || '').trim(),
            jointText: m[2].trim(),
            modText: '',
            planeText: 'extension',
            degrees: extDeg,
            source_quote: quote,
            method: numericMethod,
          });
          rawMatches.push({
            start: m.index + 1,
            sideText: (m[1] || '').trim(),
            jointText: m[2].trim(),
            modText: '',
            planeText: 'flexion',
            degrees: endDeg,
            source_quote: quote,
            method: numericMethod,
          });
        }

        // --- PASS 2D: Extension lack / lag ("Right knee extension lack of 5 deg", "R knee lacks 5 deg extension") ---
        EXT_LAG_RE.lastIndex = 0;
        while ((m = EXT_LAG_RE.exec(cText)) !== null) {
          if (isRangeConsumed(consumed, m.index, m.index + m[0].length)) continue;
          const lag = Number(m[3]);
          if (!isValidDeg(-lag) || isProhibitedBefore(cText, m.index)) continue;
          markConsumed(consumed, m.index, m.index + m[0].length);
          rawMatches.push({
            start: m.index,
            sideText: (m[1] || '').trim(),
            jointText: (m[2] || '').trim(),
            modText: '',
            planeText: 'extension',
            degrees: -Math.abs(lag),
            source_quote: quoteFor(m.index, m.index + m[0].length),
            method: numericMethod,
          });
        }

        LACKS_EXT_RE.lastIndex = 0;
        while ((m = LACKS_EXT_RE.exec(cText)) !== null) {
          if (isRangeConsumed(consumed, m.index, m.index + m[0].length)) continue;
          const lag = Number(m[3]);
          if (!isValidDeg(-lag) || isProhibitedBefore(cText, m.index)) continue;
          markConsumed(consumed, m.index, m.index + m[0].length);
          rawMatches.push({
            start: m.index,
            sideText: (m[1] || '').trim(),
            jointText: (m[2] || '').trim(),
            modText: '',
            planeText: 'extension',
            degrees: -Math.abs(lag),
            source_quote: quoteFor(m.index, m.index + m[0].length),
            method: numericMethod,
          });
        }

        // --- PASS 3A: Directional spine pair with side BEFORE degrees ("Cervical rot R 65° / L 50°") ---
        DIR_BEFORE_PAIR_RE.lastIndex = 0;
        while ((m = DIR_BEFORE_PAIR_RE.exec(cText)) !== null) {
          if (isRangeConsumed(consumed, m.index, m.index + m[0].length)) continue;
          const d1 = Number(m[5]);
          const d2 = Number(m[7]);
          if (!isValidDeg(d1) || !isValidDeg(d2) || isProhibitedBefore(cText, m.index)) continue;
          markConsumed(consumed, m.index, m.index + m[0].length);
          const sepRel = m[0].search(/\s*(?:\/|,|\band\b)\s*(?:R|L|right|left)\s*[:=]?\s*[+-]?\d/i);
          const q1End = sepRel > 0 ? m.index + sepRel : m.index + m[0].length;
          const secondRel = m[0].indexOf(m[6], Math.max(0, sepRel));
          const q2Start = secondRel >= 0 ? m.index + secondRel : m.index;
          rawMatches.push({
            start: m.index,
            sideText: '',
            jointText: (m[1] || '').trim(),
            modText: (m[2] || '').trim(),
            planeText: `${m[3].trim()} ${m[4].trim()}`,
            explicitSide: normalizeSideToken(m[4]),
            degrees: d1,
            source_quote: quoteFor(m.index, q1End),
            method: numericMethod,
          });
          rawMatches.push({
            start: q2Start,
            sideText: '',
            jointText: (m[1] || '').trim(),
            modText: (m[2] || '').trim(),
            planeText: `${m[3].trim()} ${m[6].trim()}`,
            explicitSide: normalizeSideToken(m[6]),
            degrees: d2,
            source_quote: quoteFor(q2Start, m.index + m[0].length),
            method: numericMethod,
          });
        }

        // --- PASS 3B: Directional spine measurements with side AFTER degrees ("cervical rotation 58 deg right and 72 deg left") ---
        DIR_AFTER_RE.lastIndex = 0;
        while ((m = DIR_AFTER_RE.exec(cText)) !== null) {
          if (isRangeConsumed(consumed, m.index, m.index + m[0].length)) continue;
          const d1 = Number(m[4]);
          if (!isValidDeg(d1) || isProhibitedBefore(cText, m.index)) continue;
          markConsumed(consumed, m.index, m.index + m[0].length);
          const hasSecond = m[6] !== undefined && m[7] !== undefined;
          const d2 = hasSecond ? Number(m[6]) : NaN;
          const firstDirEnd = m[0].indexOf(m[5]) + m[5].length;
          rawMatches.push({
            start: m.index,
            sideText: '',
            jointText: (m[1] || '').trim(),
            modText: (m[2] || '').trim(),
            planeText: `${m[3].trim()} ${m[5].trim()}`,
            explicitSide: normalizeSideToken(m[5]),
            degrees: d1,
            source_quote: quoteFor(m.index, m.index + firstDirEnd),
            method: numericMethod,
          });
          if (hasSecond && isValidDeg(d2)) {
            const secondStartRel = m[0].indexOf(m[6], firstDirEnd);
            const q2Start = secondStartRel >= 0 ? m.index + secondStartRel : m.index;
            rawMatches.push({
              start: q2Start,
              sideText: '',
              jointText: (m[1] || '').trim(),
              modText: (m[2] || '').trim(),
              planeText: `${m[3].trim()} ${m[7].trim()}`,
              explicitSide: normalizeSideToken(m[7]),
              degrees: d2,
              source_quote: quoteFor(q2Start, m.index + m[0].length),
              method: numericMethod,
            });
          }
        }

        // --- PASS 3C: Standard single-plane ROM with explicit deg/° unit ---
        SINGLE_PLANE_UNIT_RE.lastIndex = 0;
        while ((m = SINGLE_PLANE_UNIT_RE.exec(cText)) !== null) {
          if (isRangeConsumed(consumed, m.index, m.index + m[0].length)) continue;
          const spacedDashSep = Boolean(m[5]);
          const plane = m[4].trim();
          let deg = Number(m[6]);
          // Preserve spaced minus on extension deficits ("R knee extension - 10 deg" -> -10),
          // while treating spaced dash on non-extension planes ("R knee flexion - 105 deg") as a punctuation separator.
          if (spacedDashSep && /^ext(?:ension)?$/i.test(plane) && deg > 0) {
            deg = -deg;
          }
          if (!isValidDeg(deg) || isProhibitedBefore(cText, m.index)) continue;
          // Guard generic "add" or "elevation" without joint/ROM context
          if (/^elevation$/i.test(plane) && !m[2] && !m[3]) continue;
          markConsumed(consumed, m.index, m.index + m[0].length);
          rawMatches.push({
            start: m.index,
            sideText: (m[1] || '').trim(),
            jointText: (m[2] || '').trim(),
            modText: (m[3] || '').trim(),
            planeText: plane,
            degrees: deg,
            source_quote: quoteFor(m.index, m.index + m[0].length),
            method: numericMethod,
          });
        }

        // --- PASS 3C-verb: Verb-form ROM ("R hip flexed to 120 deg", "L knee extended to -5 deg") ---
        VERB_FORM_ROM_RE.lastIndex = 0;
        while ((m = VERB_FORM_ROM_RE.exec(cText)) !== null) {
          if (isRangeConsumed(consumed, m.index, m.index + m[0].length)) continue;
          const deg = Number(m[4]);
          if (!isValidDeg(deg) || isProhibitedBefore(cText, m.index)) continue;
          const verbKey = m[3].toLowerCase().replace(/\s+/g, ' ').trim();
          const plane = VERB_TO_PLANE[verbKey] || verbKey;
          markConsumed(consumed, m.index, m.index + m[0].length);
          rawMatches.push({
            start: m.index,
            sideText: (m[1] || '').trim(),
            jointText: (m[2] || '').trim(),
            modText: '',
            planeText: plane,
            degrees: deg,
            source_quote: quoteFor(m.index, m.index + m[0].length),
            method: numericMethod,
          });
        }

        // --- PASS 3F: Degree-first & Joint-Deg-Plane ROM (runs before Pass 3E so trailing plane is captured) ---
        DEG_FIRST_STANDARD_RE.lastIndex = 0;
        while ((m = DEG_FIRST_STANDARD_RE.exec(cText)) !== null) {
          if (isRangeConsumed(consumed, m.index, m.index + m[0].length)) continue;
          const deg = Number(m[1]);
          if (!isValidDeg(deg) || isProhibitedBefore(cText, m.index)) continue;
          markConsumed(consumed, m.index, m.index + m[0].length);
          rawMatches.push({
            start: m.index,
            sideText: (m[2] || '').trim(),
            jointText: (m[3] || '').trim(),
            modText: (m[4] || '').trim(),
            planeText: m[5].trim(),
            degrees: deg,
            source_quote: quoteFor(m.index, m.index + m[0].length),
            method: numericMethod,
          });
        }

        DEG_FIRST_OF_PLANE_JOINT_RE.lastIndex = 0;
        while ((m = DEG_FIRST_OF_PLANE_JOINT_RE.exec(cText)) !== null) {
          if (isRangeConsumed(consumed, m.index, m.index + m[0].length)) continue;
          const deg = Number(m[1]);
          if (!isValidDeg(deg) || isProhibitedBefore(cText, m.index)) continue;
          markConsumed(consumed, m.index, m.index + m[0].length);
          rawMatches.push({
            start: m.index,
            sideText: (m[4] || '').trim(),
            jointText: (m[5] || '').trim(),
            modText: (m[2] || '').trim(),
            planeText: m[3].trim(),
            degrees: deg,
            source_quote: quoteFor(m.index, m.index + m[0].length),
            method: numericMethod,
          });
        }

        JOINT_DEG_PLANE_RE.lastIndex = 0;
        while ((m = JOINT_DEG_PLANE_RE.exec(cText)) !== null) {
          if (isRangeConsumed(consumed, m.index, m.index + m[0].length)) continue;
          const deg = Number(m[3]);
          if (!isValidDeg(deg) || isProhibitedBefore(cText, m.index)) continue;
          markConsumed(consumed, m.index, m.index + m[0].length);
          rawMatches.push({
            start: m.index,
            sideText: (m[1] || '').trim(),
            jointText: (m[2] || '').trim(),
            modText: '',
            planeText: m[4].trim(),
            degrees: deg,
            source_quote: quoteFor(m.index, m.index + m[0].length),
            method: numericMethod,
          });
        }

        // --- PASS 3D: Unitless multi-plane shorthand in ROM/slash clauses ("L hip IR 20 / ER 45, flex 115 deg") ---
        const allowsUnitless =
          new RegExp(`\\b(?:${JOINT_PAT})\\b`, 'i').test(cText) &&
          (/(?:°|\bdeg(?:rees?)?\b|\b(?:AROM|PROM|AAROM|ROM)\b)/i.test(cText) ||
            /\b(?:IR|ER|flex|ext|abd|DF|PF|SB)\s+\d{1,3}\s*\//i.test(cText));
        if (allowsUnitless) {
          SINGLE_PLANE_UNITLESS_RE.lastIndex = 0;
          while ((m = SINGLE_PLANE_UNITLESS_RE.exec(cText)) !== null) {
            if (isRangeConsumed(consumed, m.index, m.index + m[0].length)) continue;
            const deg = Number(m[5]);
            if (!isValidDeg(deg) || isProhibitedBefore(cText, m.index)) continue;
            markConsumed(consumed, m.index, m.index + m[0].length);
            rawMatches.push({
              start: m.index,
              sideText: (m[1] || '').trim(),
              jointText: (m[2] || '').trim(),
              modText: (m[3] || '').trim(),
              planeText: m[4].trim(),
              degrees: deg,
              source_quote: quoteFor(m.index, m.index + m[0].length),
              method: numericMethod,
            });
          }
        }

        // --- PASS 3E: Joint + ROM-type before degrees ("RUE PROM 135 deg", "R knee ROM 105°") ---
        ROM_FIRST_RE.lastIndex = 0;
        while ((m = ROM_FIRST_RE.exec(cText)) !== null) {
          if (isRangeConsumed(consumed, m.index, m.index + m[0].length)) continue;
          const deg = Number(m[5]);
          if (!isValidDeg(deg) || isProhibitedBefore(cText, m.index)) continue;
          markConsumed(consumed, m.index, m.index + m[0].length);
          rawMatches.push({
            start: m.index,
            sideText: (m[1] || '').trim(),
            jointText: (m[2] || '').trim(),
            modText: (m[3] || '').trim(),
            planeText: m[4].trim(),
            degrees: deg,
            source_quote: quoteFor(m.index, m.index + m[0].length),
            method: numericMethod,
          });
        }
      }

      // Left-to-right intra-clause <side> <joint> inheritance across sorted matches
      rawMatches.sort((a, b) => a.start - b.start);

      let activeSideText = '';
      let activeJointText = '';

      // Seed from colon-prefixed joint header if present (e.g. "Right shoulder: flex 140°, abd 130°")
      LEADING_JOINT_COLON_RE.lastIndex = 0;
      const leadColon = LEADING_JOINT_COLON_RE.exec(cText);
      if (leadColon && (rawMatches.length === 0 || leadColon.index < rawMatches[0].start)) {
        activeSideText = (leadColon[1] || '').trim();
        activeJointText = (leadColon[2] || '').trim();
      }

      for (const item of rawMatches) {
        let sideText = item.sideText;
        let jointText = item.jointText;

        if (jointText) {
          activeJointText = jointText;
          activeSideText = sideText;
        } else if (sideText) {
          activeSideText = sideText;
          if (/^(?:LLE|RLE|LUE|RUE)$/i.test(sideText)) {
            activeJointText = '';
          } else if (activeJointText) {
            jointText = activeJointText;
          }
        } else {
          sideText = activeSideText;
          jointText = activeJointText;
        }

        const labelParts = [sideText, jointText, item.modText, item.planeText].filter(Boolean);
        const jointLabel = labelParts.join(' ').replace(/\s+/g, ' ').trim() || 'Joint ROM';
        const resolvedSide = item.explicitSide || normalizeSideToken(sideText);
        const resolvedRegion = inferRegion(`${jointText} ${jointLabel}`);

        pushUnique({
          joint: jointLabel,
          degrees: item.degrees,
          source_quote: item.source_quote,
          side: resolvedSide,
          region: resolvedRegion,
          position: item.position,
          method: item.method,
        });
      }

      // --- PASS 4: Deferred / Unstated ROM (joint-first AND verb-first) ---
      const deferredMatches = [];
      DEFERRED_JOINT_FIRST_RE.lastIndex = 0;
      while ((m = DEFERRED_JOINT_FIRST_RE.exec(cText)) !== null) {
        deferredMatches.push({ start: m.index, end: m.index + m[0].length, label: m[1].trim() });
      }
      DEFERRED_VERB_FIRST_RE.lastIndex = 0;
      while ((m = DEFERRED_VERB_FIRST_RE.exec(cText)) !== null) {
        const overlaps = deferredMatches.some((d) => m.index < d.end && m.index + m[0].length > d.start);
        if (!overlaps) {
          deferredMatches.push({ start: m.index, end: m.index + m[0].length, label: m[1].trim() });
        }
      }

      for (const d of deferredMatches) {
        let label = d.label.replace(/\s+/g, ' ').trim();
        // If visual-tilde-deferred clause ("R knee flexion visually ~100 deg, formal goniometry deferred"),
        // recover leading joint label for clean clinical attribution while preserving verbatim quote.
        if (isVisualDeferredOnly && !inferRegion(label)) {
          const leadJoint = cText.match(new RegExp(`^(${SIDE_PAT}\\s+)?(${JOINT_PAT})(?:\\s+(?:${PLANE_PAT}))?`, 'i'));
          if (leadJoint) label = leadJoint[0].replace(/\s+/g, ' ').trim();
        }
        const quote = isVisualDeferredOnly
          ? quoteFor(0, cText.length)
          : quoteFor(d.start, d.end);
        const sideMatch = label.match(new RegExp(`^(${SIDE_PAT})\\b`, 'i'));
        pushUnique({
          joint: label || 'Joint ROM',
          degrees: null,
          source_quote: quote,
          side: normalizeSideToken(sideMatch ? sideMatch[1] : ''),
          region: inferRegion(label),
          method: 'deferred',
        });
      }
    }
  }

  return results;
}
