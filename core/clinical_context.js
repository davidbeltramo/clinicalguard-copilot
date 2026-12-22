/**
 * ClinicalGuard Copilot — Deterministic ConText / NegEx Clause Context Engine
 * Pure zero-dependency ES module (Node.js + modern browsers).
 * All regular expressions are strictly linear-time O(n) with zero catastrophic backtracking.
 */

// Adversative conjunctions & temporal contrast shifts that terminate prior negation scope.
const CONJUNCTION_PIVOT_RE =
  /(?:,\s*)?\b(?:but|however|although|though|yet|whereas|except(?:\s+for)?)\b\s*,?\s*/gi;

const TEMPORAL_SHIFT_PIVOT_RE = /,\s*(?=(?:now|today|this\s+morning|tonight|currently)\b)/gi;

const VERB_PIVOT_RE = /\b(?:presents\s+with|developed|reports\s+new|onset\s+of|new\s+onset)\b/gi;

const ANY_CONTRASTIVE_PIVOT_RE =
  /\b(?:but|however|although|though|yet|whereas|except(?:\s+for)?|presents\s+with|developed|reports\s+new|onset\s+of|new\s+onset)\b|,\s*(?:now|today|this\s+morning|tonight|currently)\b/i;

// Trailing symptom/finding negation introduced mid-clause by "w/o" or "without"
// (deliberately excludes equipment/assistance phrases like "without assistance" or "without raised seat cushion").
// Uses single-space/bounded-comma prefix so consecutive spaces stay strictly O(n) with zero backtracking.
const INLINE_SYMPTOM_WITHOUT_RE =
  /(?:,[ \t]{0,4}|[ \t])(?=(?:w\/o|without)\s+(?:any\s+)?(?:calf|leg|thigh|swelling|edema|warmth|erythema|redness|tenderness|pain|ache|drainage|purulen\w*|fever|chills|dyspnea|sob|shortness|chest|dizziness|syncope|numbness|tingling|weakness|radiculopathy|radicular|effusion|signs?|symptoms?|bleeding|bruising|guarding|reproduction|centralization|dvt|pe\b|clot|infection|deficit|claudication|headache|diplopia|dysarthria|ataxia|incontinence|retention|saddle)\b)/gi;

// Trailing inline symptom denials mid-clause ("Acute calf swelling, denies chest pain", "Calf swollen, no chest pain").
const INLINE_DENIAL_SPLIT_RE =
  /(?:,[ \t]{0,4}|[ \t])(?=(?:denies|denied|negative\s+for|no\s+(?:chest|calf|leg|thigh|fever|chills|sob|shortness|dyspnea|headache|drainage|swelling|redness|erythema|warmth|pain|tenderness|numbness|weakness|incontinence|falls?|signs?|symptoms?))\b)/gi;

// Conditional return-precaution / ED warning-sign patient education (hypothetical future symptoms, NOT current red flags).
const CONDITIONAL_RETURN_PRECAUTION_RE =
  /\b(?:(?:go\s+to\s+(?:the\s+)?(?:er|ed|emergency\s+(?:room|department))|call\s+911|seek\s+(?:(?:immediate|urgent|emergency|prompt)\s+)?(?:emergency|urgent|medical)\s+(?:care|attention|evaluation)|return\s+to\s+(?:the\s+)?(?:er|ed|clinic|md|doctor)|notify\s+(?:md|doctor|physician|surgeon|clinic))\s+(?:if|should|for\s+(?:any\s+)?(?:new|worsening|warning|red\s+flag))|(?:educat(?:ed|ing|ion)|instruct(?:ed|ing)?|advis(?:ed|ing)|counsel(?:ed|ing)|caution(?:ed|ing)|reviewed)\s+(?:(?:patient|pt|family|caregiver|spouse)\s+)?(?:on\s+|regarding\s+|about\s+|to\s+)?(?:(?:return|ed|er|emergency|safety)\s+precautions?|warning\s+signs?|red\s+flag\s+(?:symptoms?|signs?|precautions?)|(?:go\s+to\s+(?:the\s+)?(?:er|ed|emergency\s+(?:room|department))|call\s+911|seek\s+(?:(?:immediate|urgent|emergency|prompt)\s+)?(?:emergency|urgent|medical)\s+(?:care|attention|evaluation))[^.;\n]{0,80}\bif\b)|(?:return|emergency)\s+precautions?\s+(?:reviewed|provided|discussed|given)|(?:watch|monitor)\s+for\s+(?:warning\s+signs?|red\s+flags?|signs?\s+of)\b|if\s+[^.;\n]{0,120}\b(?:develops?|occurs?|worsens?|appears?|starts?)\b[^.;\n]{0,60}\b(?:go\s+to\s+(?:the\s+)?(?:er|ed|emergency\s+(?:room|department))|call\s+911|seek\s+(?:(?:immediate|urgent|emergency|prompt)\s+)?(?:emergency|urgent|medical)\s+(?:care|attention|evaluation))\b)/i;

// Inline parenthetical contralateral comparison ("(vs L shoulder flexion 165 deg WNL)") —
// excludes involved-limb girth deltas such as "(+3 cm vs left)" or "(+3 cm girth increase compared to right calf)".
const INLINE_CONTRALATERAL_PAREN_RE =
  /\(\s*((?:vs\.?|versus|compared\s+to)\s+(?:the\s+)?(?:left|right|L|R|Lt\.?|Rt\.?|contralateral|uninvolved|unaffected)\b[^()]{0,90})\)/gi;

// Pseudo-negations (NegEx): phrases containing "no"/"not"/"without" that do NOT negate a clinical condition.
const PSEUDO_NEGATION_RE =
  /\b(?:not\s+(?:only|relieved|improved|improving|resolving)|(?:(?:does|did)\s+not|doesn'?t|didn'?t)\s+(?:relieve|improve|resolve)|no\s+(?:relief|improvement|changes?)|without\s+(?:any\s+)?(?:relief|improvement|difficulty|trouble|issue|limitation|effort|hesitation|assistance|assistive\s+device|raised\s+seat(?:\s+cushion)?|sock\s+aid|riser|walker|cane|sling|brace))\b/gi;

// Clinical deficits & suicidal-ideation negations that are AFFIRMED red flags/impairments, not negated symptoms.
const AFFIRMED_UNABLE_DEFICIT_RE =
  /\b(?:(?:unable\s+to|cannot|can'?t|not\s+able\s+to)\s+(?:bear\s+weight|put\s+(?:any\s+)?weight\s+on|void|urinate|pee|pass\s+urine|empty\s+(?:(?:my|his|her|their)\s+)?bladder|control\s+(?:bowel|bladder|urine)|speak(?:\s+clearly)?|talk|swallow|breathe|catch\s+(?:(?:my|his|her|their)\s+)?breath|lie\s+flat|sleep\s+flat)|(?:doesn'?t|does\s+not|don'?t|do\s+not)\s+want\s+to\s+live)\b/gi;

// Pre-negation triggers (full clause scope — zero arbitrary 36/44/55-character cutoffs).
const PRE_NEGATION_RE =
  /\b(?:no\s+longer|no|not|never|denies|denied|deny|negative(?:\s+(?:for|on))?(?!\s+pressure)|without|w\/o|absent|avoid(?:s|ed|ing)?|educat(?:e|ed|ing)\s+[^.;\n]{0,45}?\b(?:avoid(?:ing)?|not\s+to)|instruct(?:ed|ing)?\s+[^.;\n]{0,45}?\b(?:avoid(?:ing)?|not\s+to)|reviewed\s+avoiding|advised\s+against|ruled\s+out|free\s+of|lifted|discontinued|cleared(?:\s+from|\s+of)?|stopped|gave\s+up|quit|unable\s+to|do\s+not|don'?t|does\s+not|doesn'?t|did\s+not|didn'?t|cannot|can'?t|limit(?:s|ed|ing)?|restrict(?:s|ed|ing)?|maintain\s*<?|keep\s*<?)\b/i;

// Post-negation triggers appearing immediately after a target finding within the same clause.
const POST_NEGATION_RE =
  /^\s*(?:(?:is|was|are|were|remains?|has\s+been|have\s+been|sign\s+is|sign\s+was|sign)\s+|[:\-]\s*){0,3}(?:all\s+)?(?:negative|absent|none|not\s+present|ruled\s+out|denied|resolved|lifted|discontinued|cleared)\b|^\s*\(\s*-\s*\)/i;

// Whole-clause post-negation check (e.g., "Homans sign negative", "Posterior THA precautions lifted at 12 weeks", "Calf swelling (-)").
const CLAUSE_POST_NEGATION_RE =
  /(?:\b(?:is|was|are|were|remains?|has\s+been|have\s+been|sign|:|-)\s*(?:all\s+)?|\b)(?:negative|absent|none|not\s+present|ruled\s+out|denied|resolved|lifted|discontinued|cleared\s+(?:by|from|at))\b|\(\s*-\s*\)/i;

// Temporality cues
const HISTORICAL_CUES_RE =
  /\b(?:pre-?op(?:erative)?|prior\s+(?:visit|ie|eval(?:uation)?|session|rom|baseline|knee|hip|tka|tha|surgery|history|fall|dvt)|previous(?:ly)?\s+(?:visit|eval|session|surgery|tka|tha)|at\s+(?:ie|initial\s+eval(?:uation)?|baseline)|initial\s+eval(?:uation)?|last\s+visit|baseline|\d+\s+(?:years?|yrs?|months?|mos?|weeks?|wks?)\s+ago|years?\s+ago|months?\s+ago|weeks?\s+ago|history\s+of|hx\s+of|pmh|psh|remote\s+(?:history|surgery|tka|tha)|resolved(?:\s+\d+)?\s+(?:years?|months?|weeks?)?\s*ago)\b/i;

const ACTIVE_CURRENT_REPORT_RE =
  /\b(?:today|currently|this\s+morning|tonight|reports\s+(?:new|acute|constant|unexplained|sudden|worsening|severe))\b/i;

const PLAN_OR_GOAL_CUES_RE =
  /\b(?:goals?|stg|ltg|short[- ]term\s+goal|long[- ]term\s+goal|target(?:ed|ing)?|toward\s+\d|next\s+(?:session|visit)|will\s+(?:independently\s+)?(?:initiate|progress|advance|demonstrate|achieve|attain|resume|begin)|proposed\s+(?:intervention|plan|treatment)|plan\s+to\b|continue\s+(?:skilled\s+)?pt\b)\b/i;

// Experiencer cues
const CONTRALATERAL_SUBJECT_RE =
  /\b(?:uninvolved|unaffected|contralateral|non-?operative|non-?surgical|sound\s+(?:limb|side|leg|arm|knee|hip|shoulder))\b|^\s*(?:vs\.?|versus|compared\s+to)\s+(?:the\s+)?(?:left|right|L|R|Lt\.?|Rt\.?)\b/i;

const CAREGIVER_ACTION_RE =
  /\b(?:spouse|wife|husband|daughter|son|caregiver|aide|family(?:\s+member)?)\s+(?:drives|drove|driving|transports?|transported|shops?|shopped|takes|took|brings|brought|does\s+all\s+(?:the\s+)?driving|handles\s+driving)\b/i;

// Clearing screen cues
const CLEARING_SCREEN_RE =
  /\b(?:clearing\s+screen|cleared|wnl|within\s+normal\s+limits|pain-?\s*free|unremarkable|symmetric(?:al)?)\b|\bfull\b(?!\s*[- ]?(?:weight|thickness|squat|time|extension\s+lag|code))/i;

const SHORT_OF_FULL_RE = /\bshort\s+of\s+full\b/i;

/**
 * Returns true if `text` is conditional return-precaution / warning-sign patient education
 * (hypothetical future symptoms like "Educated patient to go to ER if chest pain develops").
 * @param {string} text
 * @returns {boolean}
 */
export function isReturnPrecautionEducation(text) {
  return CONDITIONAL_RETURN_PRECAUTION_RE.test(String(text ?? ''));
}

/**
 * Returns true if `text` contains an adversative or temporal-contrast pivot
 * that breaks prior negation scope.
 * @param {string} text
 * @returns {boolean}
 */
export function hasContrastivePivot(text) {
  return ANY_CONTRASTIVE_PIVOT_RE.test(String(text ?? ''));
}

function stripPseudoNegations(text) {
  let out = String(text ?? '').replace(PSEUDO_NEGATION_RE, (m) => ' '.repeat(m.length));
  out = out.replace(AFFIRMED_UNABLE_DEFICIT_RE, (m) => ' '.repeat(m.length));
  return out;
}

function lastPivotEndIndex(prefix) {
  let lastEnd = 0;
  const scan = (re) => {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(prefix)) !== null) {
      const end = m.index + m[0].length;
      if (end > lastEnd) lastEnd = end;
    }
  };
  scan(CONJUNCTION_PIVOT_RE);
  scan(TEMPORAL_SHIFT_PIVOT_RE);
  scan(VERB_PIVOT_RE);
  return lastEnd;
}

/**
 * Fine-grained intra-clause negation check for a span `[matchIndex, matchIndex + matchLength)`
 * inside `clauseText`. Enforces full clause scope (zero arbitrary char cutoffs) while
 * cleanly terminating scope at contrastive/temporal pivots.
 * @param {string} clauseText
 * @param {number} matchIndex
 * @param {number} [matchLength=0]
 * @returns {boolean}
 */
export function isSpanNegatedInClause(clauseText, matchIndex, matchLength = 0) {
  const s = String(clauseText ?? '');
  if (!s) return false;

  const idx = Math.max(0, Math.min(s.length, Number(matchIndex) || 0));
  const len = Math.max(0, Number(matchLength) || 0);
  const end = Math.min(s.length, idx + len);

  // Restrict to the local sentence/semicolon/newline boundary containing `idx`
  let sentStart = 0;
  for (let i = idx - 1; i >= 0; i -= 1) {
    const ch = s[i];
    if (ch === '\n' || ch === '\r' || ch === ';' || ch === '!' || ch === '?') {
      sentStart = i + 1;
      break;
    }
    if (ch === '.' && (i + 1 >= s.length || /\s/.test(s[i + 1])) && !(i > 0 && /\d/.test(s[i - 1]) && /\d/.test(s[i + 1] || ''))) {
      sentStart = i + 1;
      break;
    }
  }

  let sentEnd = s.length;
  for (let i = end; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === '\n' || ch === '\r' || ch === ';' || ch === '!' || ch === '?') {
      sentEnd = i;
      break;
    }
    if (ch === '.' && (i + 1 >= s.length || /\s/.test(s[i + 1])) && !(i > 0 && /\d/.test(s[i - 1]) && /\d/.test(s[i + 1] || ''))) {
      sentEnd = i;
      break;
    }
  }

  const sentSlice = s.slice(sentStart, sentEnd);
  if (isReturnPrecautionEducation(sentSlice)) {
    return true;
  }

  const rawPrefix = s.slice(sentStart, idx);
  const pivotEnd = lastPivotEndIndex(rawPrefix);

  // Strip pseudo-negations & affirmed deficits across the full sentence (1:1 length-preserving)
  // so multi-word deficits spanning the match boundary ("can't catch his breath", "doesn't want to live") stay affirmed.
  const cleanSent = stripPseudoNegations(sentSlice);
  const cleanPrefix = cleanSent.slice(pivotEnd, idx - sentStart);
  if (PRE_NEGATION_RE.test(cleanPrefix)) {
    // Terminate prepositional "without X, patient reports Y" if a new subject-verb reporting clause intervened
    const hasOnlyWithout = /\b(?:w\/o|without)\b/i.test(cleanPrefix) &&
      !PRE_NEGATION_RE.test(cleanPrefix.replace(/\b(?:w\/o|without)\b/gi, ''));
    if (!hasOnlyWithout || !/,\s*(?:patient|pt)\s+(?:reports|has|presents|notes|demonstrates)\b/i.test(cleanPrefix)) {
      return true;
    }
  }

  // Check post-negation triggers immediately following the target span (bounded before any contrastive pivot)
  const rawSuffix = s.slice(end, sentEnd);
  const suffixPivot = rawSuffix.search(ANY_CONTRASTIVE_PIVOT_RE);
  const effectiveSuffix = suffixPivot >= 0 ? rawSuffix.slice(0, suffixPivot) : rawSuffix;
  if (POST_NEGATION_RE.test(effectiveSuffix)) {
    return true;
  }

  return false;
}

function splitMajorClauses(text) {
  const s = String(text ?? '');
  const abbrevRe = /\b(?:vs|dr|mr|mrs|ms|approx|e\.g|i\.e)$/i;
  const sideAbbrevRe = /\b(?:rt|lt)$/i;
  const out = [];
  let start = 0;

  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    let isBreak = false;
    if (ch === '\n' || ch === '\r' || ch === ';' || ch === '!' || ch === '?') {
      isBreak = true;
    } else if (ch === '.') {
      const prev = i > 0 ? s[i - 1] : '';
      const next = i + 1 < s.length ? s[i + 1] : '';
      const afterSpace = i + 2 < s.length ? s[i + 2] : '';
      const isDecimal = /\d/.test(prev) && /\d/.test(next);
      const tailWindow = s.slice(Math.max(0, i - 8), i);
      const isAbbrev =
        (abbrevRe.test(tailWindow) && /[ \t]/.test(next)) ||
        (sideAbbrevRe.test(tailWindow) && /[ \t]/.test(next) && /[a-z]/.test(afterSpace));
      if (!isDecimal && !isAbbrev && (!next || /\s/.test(next))) {
        isBreak = true;
      }
    }
    if (isBreak) {
      const piece = s.slice(start, i).trim();
      if (piece) out.push(piece);
      start = i + 1;
    }
  }
  const tail = s.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

function splitOnPivots(clauseText) {
  // Stage 1: Split parenthetical contralateral ROM comparisons ("R shoulder flexion 105 deg (vs L shoulder flexion 165 deg WNL)")
  const stage1 = [];
  let remaining = clauseText;
  INLINE_CONTRALATERAL_PAREN_RE.lastIndex = 0;
  const extractedContralateral = [];
  remaining = remaining
    .replace(INLINE_CONTRALATERAL_PAREN_RE, (_, inner) => {
      extractedContralateral.push(inner.trim());
      return ' ';
    })
    .replace(/\s+/g, ' ')
    .trim();
  if (remaining) stage1.push(remaining);
  for (const c of extractedContralateral) stage1.push(c);

  // Stage 2: Split on adversative conjunctions (stripping the pivot conjunction cleanly)
  const stage2 = [];
  for (const seg of stage1) {
    const parts = seg.split(CONJUNCTION_PIVOT_RE).map((p) => p.trim()).filter(Boolean);
    stage2.push(...parts);
  }

  // Stage 3: Split on comma-preceded temporal contrast (", now ..." / ", today ...") keeping the temporal word
  const stage3 = [];
  for (const seg of stage2) {
    const parts = seg.split(TEMPORAL_SHIFT_PIVOT_RE).map((p) => p.trim()).filter(Boolean);
    stage3.push(...parts);
  }

  // Stage 4: Split before verb pivots ("presents with" / "developed" / "reports new") when preceded by a negation or >=3 words
  const stage4 = [];
  for (const seg of stage3) {
    VERB_PIVOT_RE.lastIndex = 0;
    let lastCut = 0;
    let m;
    while ((m = VERB_PIVOT_RE.exec(seg)) !== null) {
      const before = seg.slice(lastCut, m.index).trim();
      const wordCount = before ? before.split(/\s+/).length : 0;
      if (wordCount >= 3 || (wordCount >= 1 && PRE_NEGATION_RE.test(stripPseudoNegations(before)))) {
        const left = before.replace(/,\s*$/, '').trim();
        if (left) stage4.push(left);
        lastCut = m.index;
      }
    }
    const tail = seg.slice(lastCut).trim();
    if (tail) stage4.push(tail);
  }

  // Stage 5: Isolate trailing symptom negation ("..., w/o calf pain" / "... without erythema")
  const stage5 = [];
  for (const seg of stage4) {
    INLINE_SYMPTOM_WITHOUT_RE.lastIndex = 0;
    let lastCut = 0;
    let m;
    while ((m = INLINE_SYMPTOM_WITHOUT_RE.exec(seg)) !== null) {
      const before = seg.slice(lastCut, m.index).trim();
      if (before && before.split(/\s+/).length >= 2) {
        stage5.push(before.replace(/,\s*$/, '').trim());
        lastCut = m.index + m[0].length;
      }
    }
    const tail = seg.slice(lastCut).trim();
    if (tail) stage5.push(tail);
  }

  // Stage 6: Isolate trailing inline denials ("Acute calf swelling, denies chest pain" / "Calf swollen, no chest pain")
  const stage6 = [];
  for (const seg of stage5) {
    INLINE_DENIAL_SPLIT_RE.lastIndex = 0;
    let lastCut = 0;
    let m;
    while ((m = INLINE_DENIAL_SPLIT_RE.exec(seg)) !== null) {
      const before = seg.slice(lastCut, m.index).trim();
      if (before && before.split(/\s+/).length >= 2) {
        stage6.push(before.replace(/,\s*$/, '').trim());
        lastCut = m.index + m[0].length;
      }
    }
    const tail = seg.slice(lastCut).trim();
    if (tail) stage6.push(tail);
  }

  return stage6.filter(Boolean);
}

function classifyPolarity(text) {
  if (isReturnPrecautionEducation(text)) return 'negated';
  const cleaned = stripPseudoNegations(text);
  if (PRE_NEGATION_RE.test(cleaned)) return 'negated';
  if (CLAUSE_POST_NEGATION_RE.test(cleaned)) return 'negated';
  return 'affirmed';
}

const YESTERDAY_PRIOR_BASELINE_RE =
  /\b(?:prior\s+(?:visit|session|rom|baseline)|previous\s+(?:visit|session)|measured\s+yesterday|rom\s+yesterday|at\s+yesterday'?s\s+(?:visit|session)|(?:no|denies|denied|without|negative\s+for)\s+[^.;\n]{0,36}\byesterday)\b/i;

function classifyTemporality(text, section) {
  if (section === 'pmh') return 'historical';
  if (section === 'plan') return 'plan_or_goal';

  const isYesterdayOnly =
    /\byesterday\b/i.test(text) &&
    !/\bsince\s+yesterday\b/i.test(text) &&
    !/\b(?:today|now|this\s+morning|currently|ongoing|acute)\b/i.test(text) &&
    YESTERDAY_PRIOR_BASELINE_RE.test(text);

  if (isYesterdayOnly) return 'historical';

  if (HISTORICAL_CUES_RE.test(text) && !ACTIVE_CURRENT_REPORT_RE.test(text)) {
    return 'historical';
  }

  if (PLAN_OR_GOAL_CUES_RE.test(text)) return 'plan_or_goal';
  return 'current';
}

function classifyExperiencer(text) {
  if (CONTRALATERAL_SUBJECT_RE.test(text)) return 'contralateral_comparison';
  if (CAREGIVER_ACTION_RE.test(text)) return 'caregiver';
  return 'patient_involved';
}

function classifyClearingScreen(text) {
  if (SHORT_OF_FULL_RE.test(text)) {
    const stripped = text.replace(SHORT_OF_FULL_RE, '');
    return CLEARING_SCREEN_RE.test(stripped);
  }
  return CLEARING_SCREEN_RE.test(text);
}

/**
 * Annotates every clause in a parsed clinical document with ConText attributes:
 * polarity, temporality, experiencer, and isClearingScreen.
 * @param {object} parsedDoc
 * @returns {Array<{
 *   text: string,
 *   section: string,
 *   polarity: 'affirmed' | 'negated',
 *   temporality: 'current' | 'historical' | 'plan_or_goal',
 *   experiencer: 'patient_involved' | 'contralateral_comparison' | 'caregiver',
 *   isClearingScreen: boolean
 * }>}
 */
export function analyzeClauses(parsedDoc) {
  if (!parsedDoc) return [];

  let segments;
  if (typeof parsedDoc === 'string') {
    segments = [{ section: 'unlabeled', text: parsedDoc }];
  } else if (Array.isArray(parsedDoc.sectionOrder)) {
    segments = parsedDoc.sectionOrder;
  } else if (parsedDoc.sections && typeof parsedDoc.sections === 'object') {
    segments = Object.entries(parsedDoc.sections)
      .filter(([, text]) => Boolean(text))
      .map(([section, text]) => ({ section, text }));
  } else {
    segments = [{ section: 'unlabeled', text: String(parsedDoc.cleanText ?? parsedDoc.rawText ?? '') }];
  }

  const analyzed = [];
  for (const seg of segments) {
    const section = seg.section || 'unlabeled';
    const majorClauses = splitMajorClauses(seg.text || '');
    for (const major of majorClauses) {
      const subClauses = splitOnPivots(major);
      for (const text of subClauses) {
        analyzed.push({
          text,
          section,
          polarity: classifyPolarity(text),
          temporality: classifyTemporality(text, section),
          experiencer: classifyExperiencer(text),
          isClearingScreen: classifyClearingScreen(text),
          isConditionalEducation: isReturnPrecautionEducation(text),
        });
      }
    }
  }

  return analyzed;
}
