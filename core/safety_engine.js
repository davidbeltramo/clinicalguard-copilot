/**
 * ClinicalGuard Copilot — Typed Clinical Safety, Numeric Vitals & Unified Red-Flag Engine
 *
 * Pure ES Module (Browser + Node.js v26+, zero external dependencies, linear-time regexes).
 * Single source of truth consumed by both offline extraction and deterministic validation.
 *
 * Architecture:
 *  - Operates on structured parsedDoc + ConText-annotated analyzedClauses (with safe fallback).
 *  - Evaluates ONLY affirmed, non-historical clinical statements with intra-clause NegEx scoping,
 *    while reading patient-level background phenotypes (COPD, anticoagulation, cancer history,
 *    post-op status, therapeutic DVT clearance) across non-negated note text + pocContext.
 *  - Emits typed, guideline-attributed findings with FDA Non-Device CDS Criterion 4 framing
 *    supporting independent clinician verification.
 */

import { TIERS } from './schemas.js';
import { isReturnPrecautionEducation } from './clinical_context.js';

// ============================================================================
// 1. Normalization, Clause Resolution & Intra-Clause Negation (NegEx / ConText)
// ============================================================================

const CONTRASTIVE_PIVOT_RE =
  /\b(?:however|but|yet|although|though|except|whereas)\b/gi;

const NEGATION_TERMINATOR_RE =
  /(?:[;])|\b(?:however|but|yet|although|though|except|whereas|reports?|reported|complains?\s+of|c\/o|presents?\s+with|presented\s+with|developed|develops|experiencing|experienced|exhibits?|demonstrates?|reveals?|revealed|shows?|showed|observed|positive\s+for|hitting\s+(?:his|her|their)?\s*(?:head|forehead)|struck\s+(?:his|her|their)?\s*(?:head|forehead))\b/gi;

const HARMLESS_WITHOUT_RE =
  /\bwithout\s+(?:any\s+)?(?:relief|improvement|resolution|recovery|difficulty|trouble|issue|limitation|effort|hesitation|assistance|assistive\s+device|aid|device|cueing|mechanical\s+centralization|centralization|losing\s+consciousness|loss\s+of\s+consciousness|falling|dyspnea|shortness\s+of\s+breath|drainage|erythema)\b/gi;

const HARMLESS_NO_RE =
  /\bno\s+(?:relief|change|changes|improvement|centralization|resolution|recovery|longer|corrective\s+saccade|assistive\s+device)\b/gi;

const HARMLESS_NOT_RE =
  /\b(?:not\s+(?:only|relieved|improved|improving|resolving)|(?:(?:does|did)\s+not|doesn'?t|didn'?t)\s+(?:relieve|improve|resolve))\b/gi;

const AFFIRMED_DEFICIT_MASK_RE =
  /\b(?:(?:unable\s+to|cannot|can'?t|not\s+able\s+to)\s+(?:feel|button|walk|stand|bear\s+weight|put\s+(?:any\s+)?weight\s+on|sit|urinate|void|pee|pass\s+urine|empty\s+(?:(?:my|his|her|their)\s+)?bladder|control\s+(?:bowel|bladder|urine)|speak(?:\s+clearly)?|talk|swallow|breathe|catch\s+(?:(?:my|his|her|their)\s+)?breath|lie\s+flat|sleep\s+flat)|(?:doesn'?t|does\s+not|don'?t|do\s+not)\s+want\s+to\s+live)\b/gi;

const PRE_NEGATION_RE =
  /\b(?:denies|denied|deny|no\s+evidence\s+of|no\s+signs?\s+of|no\s+report\s+of|no\s+history\s+of|negative\s+for|neg\.?\s+for|negative\s+(?:calf|dvt|wells|screen|tenderness|swelling|edema|erythema|warmth|slr)|absence\s+of|absent|free\s+of|ruled\s+out|r\/o|without|w\/o|no|not|does\s+not|doesn'?t|do\s+not|don'?t|did\s+not|didn'?t|cannot|can'?t|unable\s+to|neither|nor|never)\b/i;

const POST_NEGATION_RE =
  /^\s*(?:is\s+|are\s+|was\s+|were\s+|remains?\s+)?(?:negative|neg\.?|absent|denied|not\s+present|not\s+noted|not\s+reported|not\s+observed|ruled\s+out|r\/o|unlikely|none|\(-\)|\(\s*-\s*\))(?:\b|$)/i;

const SAME_DAY_ACUTE_CUE_RE =
  /\b(?:prior\s+to\s+(?:pt|session|activity|exercise|treatment|ambulation|gait|arrival|visit)|\d+\s*(?:min|mins|minutes?|h|hr|hrs|hours?)\s+(?:ago|prior)|this\s+morning|last\s+night|yesterday|today|tonight)\b/i;

const REMOTE_HISTORICAL_RE =
  /\b(?:pre[- ]?op(?:erative)?|years?\s+ago|months?\s+ago|prior\s+visit|last\s+visit|at\s+(?:ie|initial\s+eval)|remote\s+history)\b/i;

const ACUTE_BASELINE_COMPARISON_RE =
  /\b(?:acute|sudden|spike\w*|drops?\s+to|dropped\s+to|new[- ]onset|resting\s+vitals)\b|\(\s*baseline\b/i;

const DEFICIT_FALSE_NEGATION_RESCUE_RE =
  /\b(?:(?:unable\s+to|cannot|can'?t|not\s+able\s+to)\s+(?:feel|button|walk|stand|bear\s+weight|put\s+(?:any\s+)?weight\s+on|sit|urinate|void|pee|pass\s+urine|empty\s+(?:(?:my|his|her|their)\s+)?bladder|control\s+(?:bowel|bladder|urine)|speak(?:\s+clearly)?|talk|swallow|breathe|catch\s+(?:(?:my|his|her|their)\s+)?breath|lie\s+flat|sleep\s+flat)|(?:doesn'?t|does\s+not|don'?t|do\s+not)\s+want\s+to\s+live|discontinued\s+(?:therapeutic\s+exercise|exercise|session|gait|ambulation)|stopped\s+(?:gait|exercise|session|ambulation))\b/i;

const TRANSIENT_EPISODE_RESOLVED_RESCUE_RE =
  /\b(?:amaurosis|vision\s+loss|transient\s+(?:monocular|vision|ischemic)|tia\b|syncope|word[- ]finding|difficulty\s+finding\s+words|slurred\s+speech|facial\s+droop)\b/i;

const COPD_PHENOTYPE_RE =
  /\b(?:copd|chronic\s+obstructive(?:\s+pulmonary)?|emphysema|chronic\s+hypercapn\w*)\b/gi;

const HOMEBOUND_EXERTIONAL_DYSPNEA_RE =
  /\b(?:homebound|exertional|after\s+(?:short\s+)?distances?|after\s+\d+\s*(?:ft|feet|meters?)|during\s+(?:hallway\s+)?(?:gait|walking|ambulat\w*)|taxing\s+effort|normal\s+inability\s+to\s+leave\s+home|baseline|chronic|stable|due\s+to\s+severe\s+dyspnea)\b/i;

function normalizeText(text) {
  return String(text ?? '')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\*\*|__/g, '');
}

function getFullCleanText(parsedDoc) {
  if (typeof parsedDoc === 'string') return normalizeText(parsedDoc);
  if (!parsedDoc || typeof parsedDoc !== 'object') return '';
  return normalizeText(parsedDoc.cleanText || parsedDoc.normalizedText || parsedDoc.rawText || '');
}

function normalizeForCompare(str) {
  return normalizeText(str).toLowerCase().replace(/\s+/g, ' ').trim();
}

function maskPseudoNegationsAndDeficits(text) {
  return String(text ?? '')
    .replace(HARMLESS_WITHOUT_RE, (m) => ' '.repeat(m.length))
    .replace(HARMLESS_NO_RE, (m) => ' '.repeat(m.length))
    .replace(HARMLESS_NOT_RE, (m) => ' '.repeat(m.length))
    .replace(AFFIRMED_DEFICIT_MASK_RE, (m) => ' '.repeat(m.length));
}

/**
 * Checks whether a specific matched span inside a clause is negated by
 * preceding list-scoped negation triggers (bounded by contrastive/affirmative pivots)
 * or immediate post-negation markers, or belongs to conditional return-precaution education.
 */
function isSpanNegatedInClause(clauseText, matchIndex, matchLength = 0) {
  const text = String(clauseText ?? '');
  if (!text || matchIndex < 0) return false;
  if (isReturnPrecautionEducation(text)) return true;

  const rawBefore = text.slice(0, matchIndex);

  // Locate the last terminator (contrastive pivot, semicolon, or affirmative verb)
  // that resets prior negation scope.
  let scopeStart = 0;
  NEGATION_TERMINATOR_RE.lastIndex = 0;
  let tm;
  while ((tm = NEGATION_TERMINATOR_RE.exec(rawBefore)) !== null) {
    const candidateEnd = tm.index + tm[0].length;
    scopeStart = candidateEnd;
  }

  // Mask pseudo-negations & affirmed deficits across the FULL clause (1:1 length-preserving)
  // so multi-word deficits ("can't catch his breath", "doesn't want to live") stay affirmed.
  const cleanFull = maskPseudoNegationsAndDeficits(text);
  const before = cleanFull.slice(scopeStart, matchIndex);

  if (PRE_NEGATION_RE.test(before)) {
    return true;
  }

  // Immediate post-negation (e.g., "calf tenderness negative", "clonus absent", "chest pain not present")
  // Note: intentionally excludes "resolved" so transient TIA / amaurosis fugax stays affirmed.
  const after = cleanFull.slice(matchIndex + matchLength, matchIndex + matchLength + 28);
  if (POST_NEGATION_RE.test(after)) {
    return true;
  }

  return false;
}

function isTrulyHistoricalClause(clause) {
  if (!clause) return false;
  if (clause.section === 'pmh') return true;
  if (clause.temporality !== 'historical') return false;
  const text = String(clause.text || '');
  if (SAME_DAY_ACUTE_CUE_RE.test(text)) {
    return false;
  }
  // Parenthetical baseline comparison inside an acute current finding
  // (e.g., "Acute blood pressure spike to BP 194/108 mmHg (baseline 102/64 mmHg)")
  if (ACUTE_BASELINE_COMPARISON_RE.test(text) && !REMOTE_HISTORICAL_RE.test(text)) {
    return false;
  }
  return true;
}

function shouldRescueFalseNegatedClause(text) {
  const raw = String(text || '');
  if (isReturnPrecautionEducation(raw)) return false;
  const cleaned = maskPseudoNegationsAndDeficits(raw);
  if (PRE_NEGATION_RE.test(cleaned) || POST_NEGATION_RE.test(cleaned)) {
    return false;
  }
  if (DEFICIT_FALSE_NEGATION_RESCUE_RE.test(raw)) {
    return true;
  }
  if (/\bresolved\b/i.test(cleaned) && TRANSIENT_EPISODE_RESOLVED_RESCUE_RE.test(raw)) {
    return true;
  }
  return false;
}

/**
 * Splits a single clause on semicolons and contrastive pivots if the caller's
 * ConText analyzer left an unsplit compound clause, preserving section/temporality.
 */
function refineClause(clause) {
  const raw = normalizeText(clause?.text || '');
  if (!raw.trim()) return [];

  const section = clause?.section || 'unlabeled';
  const temporality = clause?.temporality || 'current';
  const experiencer = clause?.experiencer || 'patient_involved';
  const basePolarity = clause?.polarity || 'affirmed';

  // Split on semicolons first (fixes semicolon divergence like PROBE-05).
  const semiParts = raw.split(/\s*;\s*/).filter((p) => p.trim());
  const out = [];

  for (const part of semiParts) {
    CONTRASTIVE_PIVOT_RE.lastIndex = 0;
    const pivotMatches = [];
    let pm;
    while ((pm = CONTRASTIVE_PIVOT_RE.exec(part)) !== null) {
      if (pm.index > 2) pivotMatches.push(pm.index);
    }

    if (pivotMatches.length === 0) {
      // If we split by semicolon, re-evaluate polarity on segments after the first.
      let polarity = basePolarity;
      const isCondEdu = Boolean(clause?.isConditionalEducation) || isReturnPrecautionEducation(part);
      if (isCondEdu) {
        polarity = 'negated';
      } else if (semiParts.length > 1) {
        const cleaned = maskPseudoNegationsAndDeficits(part);
        polarity = /^\s*(?:patient\s+)?(?:denies|denied|no\s+|negative\s+for|without\s+|w\/o\s+|does\s+not\s+|doesn'?t\s+)/i.test(cleaned)
          ? 'negated'
          : 'affirmed';
      } else if (polarity === 'negated' && shouldRescueFalseNegatedClause(part)) {
        polarity = 'affirmed';
      }
      out.push({
        text: part.trim(),
        section,
        polarity,
        temporality,
        experiencer,
        isClearingScreen: Boolean(clause?.isClearingScreen),
        isConditionalEducation: isCondEdu,
      });
      continue;
    }

    // Sub-split at contrastive pivots (e.g., "Denies chest pain or SOB, however reports acute left calf swelling").
    let cursor = 0;
    const cuts = [...pivotMatches, part.length];
    for (let i = 0; i < cuts.length; i++) {
      const seg = part.slice(cursor, cuts[i]).trim();
      cursor = cuts[i];
      if (!seg) continue;
      const isCondEdu = Boolean(clause?.isConditionalEducation) || isReturnPrecautionEducation(seg);
      const cleaned = maskPseudoNegationsAndDeficits(seg);
      const segStartsNegated =
        /^\s*(?:(?:however|but|yet|although|though|except|whereas)[,\s]+)?(?:patient\s+)?(?:denies|denied|no\s+|negative\s+for|without\s+|w\/o\s+|does\s+not\s+|doesn'?t\s+)/i.test(
          cleaned
        );
      const polarity = isCondEdu
        ? 'negated'
        : i === 0
          ? segStartsNegated
            ? 'negated'
            : basePolarity
          : segStartsNegated
            ? 'negated'
            : 'affirmed';
      out.push({
        text: seg,
        section,
        polarity,
        temporality,
        experiencer,
        isClearingScreen: Boolean(clause?.isClearingScreen),
        isConditionalEducation: isCondEdu,
      });
    }
  }

  return out;
}

/**
 * Fallback lightweight clause splitter when callers invoke safety_engine without
 * pre-computed analyzedClauses (keeps module standalone-safe and crash-free).
 */
function buildFallbackClauses(parsedDoc) {
  const segments = [];
  if (parsedDoc && typeof parsedDoc === 'object' && Array.isArray(parsedDoc.sectionOrder) && parsedDoc.sectionOrder.length > 0) {
    for (const sec of parsedDoc.sectionOrder) {
      if (sec && typeof sec.text === 'string' && sec.text.trim()) {
        segments.push({ section: sec.section || 'unlabeled', text: normalizeText(sec.text) });
      }
    }
  } else {
    const full = getFullCleanText(parsedDoc);
    if (full.trim()) {
      const lines = full.split(/\r?\n+/);
      let currentSection = 'unlabeled';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const headerMatch = trimmed.match(
          /^(diagnosis|dx|subjective|s|hpi|objective|o|skilled\s+interventions|interventions|tx|assessment\s*\/\s*plan|assessment|a|plan|proposed\s+(?:intervention|plan)|homebound(?:\s+status)?|pmh|past\s+medical\s+history|timed\s+cpt\s+minutes|billing)\s*:\s*(.*)$/i
        );
        if (headerMatch) {
          const h = headerMatch[1].toLowerCase().replace(/\s+/g, ' ');
          if (h === 'diagnosis' || h === 'dx') currentSection = 'diagnosis';
          else if (h === 'subjective' || h === 's' || h === 'hpi') currentSection = 'subjective';
          else if (h === 'objective' || h === 'o') currentSection = 'objective';
          else if (h.includes('intervention') || h === 'tx') currentSection = 'interventions';
          else if (h.includes('homebound')) currentSection = 'homebound';
          else if (h === 'pmh' || h.includes('past medical')) currentSection = 'pmh';
          else if (h.includes('plan')) currentSection = 'plan';
          else if (h === 'assessment' || h === 'a') currentSection = 'assessment';
          else if (h.includes('cpt') || h === 'billing') currentSection = 'billing';
          if (headerMatch[2].trim()) {
            segments.push({ section: currentSection, text: headerMatch[2].trim() });
          }
        } else {
          segments.push({ section: currentSection, text: trimmed });
        }
      }
    }
  }

  const clauses = [];
  const sentenceSplitRe = /[!?;]+|(?<!\d)\.(?=\s|$)/;
  for (const seg of segments) {
    const pieces = seg.text.split(sentenceSplitRe);
    for (const rawPiece of pieces) {
      const text = rawPiece.trim();
      if (!text) continue;
      const isHistorical =
        seg.section === 'pmh' ||
        (/\b(?:pre[- ]?op|years?\s+ago|months?\s+ago|at\s+initial\s+eval|remote\s+history)\b/i.test(text) &&
          !SAME_DAY_ACUTE_CUE_RE.test(text));
      const temporality = isHistorical
        ? 'historical'
        : seg.section === 'plan' || /\b(?:goal|stg|ltg|next\s+visit)\b/i.test(text)
          ? 'plan_or_goal'
          : 'current';
      const refined = refineClause({
        text,
        section: seg.section,
        polarity: 'affirmed',
        temporality,
        experiencer: 'patient_involved',
        isClearingScreen: false,
      });
      clauses.push(...refined);
    }
  }
  return clauses;
}

function resolveClauses(analyzedClauses, parsedDoc) {
  if (Array.isArray(analyzedClauses) && analyzedClauses.length > 0) {
    const out = [];
    for (const c of analyzedClauses) {
      if (c && typeof c.text === 'string' && c.text.trim()) {
        out.push(...refineClause(c));
      }
    }
    return out;
  }
  return buildFallbackClauses(parsedDoc);
}

/**
 * Finds the first non-negated regex match inside a clause.
 * Returns { match, span, index } or null.
 */
function findAffirmedMatchInClause(clauseText, regex) {
  const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`;
  const re = new RegExp(regex.source, flags);
  let m;
  while ((m = re.exec(clauseText)) !== null) {
    if (m[0].length === 0) {
      re.lastIndex += 1;
      continue;
    }
    if (!isSpanNegatedInClause(clauseText, m.index, m[0].length)) {
      return { match: m, span: m[0].trim(), index: m.index };
    }
  }
  return null;
}

/**
 * Finds all non-negated matches across active clauses for a list of regexes.
 */
function findMatchesAcrossClauses(activeClauses, regexes, predicate = null) {
  const hits = [];
  for (const clause of activeClauses) {
    if (predicate && !predicate(clause)) continue;
    for (const regex of regexes) {
      const hit = findAffirmedMatchInClause(clause.text, regex);
      if (hit) {
        hits.push({ ...hit, clause });
      }
    }
  }
  return hits;
}

const NOT_CLEARED_GUARD_RE =
  /\b(?:not\s+(?:yet\s+)?cleared|no\s+(?:[a-z]+\s+){0,2}clearance|without\s+(?:[a-z]+\s+){0,2}clearance|pending\s+(?:[a-z]+\s+){0,2}clearance|awaiting\s+(?:[a-z]+\s+){0,2}clearance|never\s+cleared)\b/i;

function hasNonNegatedBackgroundCue(allClauses, pocContext, regex) {
  for (const clause of allClauses) {
    if (clause.polarity === 'negated') {
      // ConText marks "cleared by MD / cleared for mobilization" as post-negated (for precautions);
      // rescue affirmative MD clearance clauses unless explicitly negated ("not cleared", "pending clearance").
      const isAffirmativeClearanceClause =
        /\b(?:cleared\s+(?:by|for)|clearance)\b/i.test(clause.text) &&
        !NOT_CLEARED_GUARD_RE.test(clause.text);
      if (!isAffirmativeClearanceClause) continue;
    }
    if (findAffirmedMatchInClause(clause.text, regex)) return true;
  }
  const pocText = [
    pocContext?.diagnosis || '',
    ...(Array.isArray(pocContext?.activePrecautions) ? pocContext.activePrecautions : []),
  ].join(' ');
  if (pocText.trim()) {
    const re = new RegExp(regex.source, regex.flags.replace('g', ''));
    if (re.test(pocText)) return true;
  }
  return false;
}

// ============================================================================
// 2. Structured Numeric Vital-Sign Parser
// ============================================================================

const BP_CLAUSE_CONTEXT_RE =
  /\b(?:bp|blood\s+pressure|mm\s*hg|hypertens\w*|hypotens\w*|orthosta\w*|cuff|supine|standing|seated|resting|pressure\s+(?:(?:is|was|of|at|reading)\s+)?\d{2,3}\s*(?:\/|\bover\b)\s*\d{2,3})\b/i;

const BP_PAIR_RE = /\b(\d{2,3})\s*(?:\/|\bover\b)\s*(\d{2,3})(?:\s*(mm\s*hg))?\b/gi;
const BP_NON_BP_PREFIX_RE =
  /\b(?:pain|vas|nprs|rpe|borg|mmt|berg|strength|flex(?:ion)?\s*\/\s*ext(?:ension)?|score|grade|ratio|df|pf)\s*[:=]?\s*$/i;
const BP_BASELINE_PREFIX_RE = /\b(?:baseline|usual|prior|previous|historically)\b/i;
const BP_DROP_PREFIX_RE = /\b(?:orthostat\w*|drops?\s+to|dropped\s+to|fell\s+to|plunged?\s+to|->)\b/i;

const HR_RE =
  /\b(?:HR|heart\s+rate|pulse)\s*(?:[:=]|\b(?:(?:is|was)\s+)?(?:elevated\s+to|spiked?\s+to|jumped\s+to|racing\s+at|running\s+at|up\s+to|dropped?\s+to|rose\s+to|is|was|of|at)\b)?\s*(\d{2,3})(?:\s*(?:bpm|beats?\s*\/\s*min))?\b/gi;

const RR_RE =
  /\b(?:RR|resp(?:iratory)?\s+rate)\s*(?:[:=]|\b(?:is|was|of|at)\b)?\s*(\d{1,2})(?:\s*(?:breaths?\s*\/\s*min|bpm|\/min))?\b/gi;

const SPO2_SEGMENT_RE =
  /\b(?:SpO2|O2\s*sat(?:s|uration)?|oxygen\s+sat(?:s|uration)?|pulse\s+ox(?:imetry)?|satting|sats)\b([^.;\n]{0,140})/gi;

const TEMP_RE =
  /\b(?:(?:oral|tympanic|axillary|rectal|core|body)\s+temp(?:erature)?|temp(?:erature)?|febrile\s+(?:to|at)|fever(?:\s+of)?|T\s*[:=])\s*(?:[:=]|\b(?:is|was|of|at|to)\b)?\s*(\d{2,3}(?:\.\d{1,2})?)\s*(?:°|deg(?:rees?)?)?\s*([FC])?\b/gi;

const TEMP_BEFORE_FEVER_RE =
  /\b(\d{2,3}(?:\.\d{1,2})?)\s*(?:°|deg(?:rees?)?)?\s*([FC])?\s*(?:°|deg(?:rees?)?)?\s+fever\b/gi;

const TEMP_PAREN_C_RE = /\(\s*(\d{2}(?:\.\d{1,2})?)\s*°?\s*C\s*\)/i;

/**
 * Extracts affirmed, current numeric vitals and COPD phenotype status.
 *
 * @param {Array<object>} analyzedClauses
 * @param {object|string} parsedDoc
 * @returns {{ bp: Array<object>, hr: Array<object>, rr: Array<object>, spo2: Array<object>, tempF: Array<object>, isCopdPhenotype: boolean }}
 */
export function extractVitals(analyzedClauses, parsedDoc) {
  const allClauses = resolveClauses(analyzedClauses, parsedDoc);
  const activeClauses = allClauses.filter(
    (c) =>
      c.polarity === 'affirmed' &&
      !c.isConditionalEducation &&
      !isReturnPrecautionEducation(c.text) &&
      !isTrulyHistoricalClause(c)
  );

  const bp = [];
  const hr = [];
  const rr = [];
  const spo2 = [];
  const tempF = [];

  // Detect COPD phenotype across all non-negated clauses (diagnosis / pmh / subjective / objective).
  let isCopdPhenotype = false;
  for (const clause of allClauses) {
    if (clause.polarity === 'negated') continue;
    if (findAffirmedMatchInClause(clause.text, COPD_PHENOTYPE_RE)) {
      isCopdPhenotype = true;
      break;
    }
  }

  const TREADMILL_TEST_CONTEXT_RE =
    /\b(?:treadmill\s+test|\bbctt\b|submaximal\s+(?:treadmill|exercise|aerobic|bike|cycling)\s+test)\b/i;
  const PRIOR_DAY_TEST_RE =
    /\b(?:yesterday|prior\s+visit|last\s+(?:week|visit|session)|days?\s+ago|weeks?\s+ago)\b/i;
  const EXERTIONAL_HR_CONTEXT_RE =
    /\b(?:during\s+(?:exercise|walking|gait|ambulation|treadmill|cycling|exertion|step-?ups|bctt|testing)|peak\s+(?:exercise|hr|heart\s+rate)|max(?:imal)?\s+hr|treadmill\s+test|\bbctt\b|at\s+symptom\s+(?:threshold|onset|exacerbation|provocation)|symptom[- ]?(?:threshold|limited)|submaximal\s+(?:treadmill|exercise|aerobic|bike|cycling)\s+test)\b/i;
  const PRIOR_NUMERIC_VITAL_RE =
    /(?:\b(?:hr|heart\s+rate|pulse|bp|blood\s+pressure|spo2)\b[^,;\n]{0,18}\d|\b\d{2,3}\s*(?:bpm|mm\s*hg|%)\b)/i;

  for (let cIdx = 0; cIdx < activeClauses.length; cIdx += 1) {
    const clause = activeClauses[cIdx];
    const text = clause.text;
    const prevClause = cIdx > 0 ? activeClauses[cIdx - 1] : null;
    const prevIsActiveTreadmillTest = Boolean(
      prevClause &&
        prevClause.section === clause.section &&
        TREADMILL_TEST_CONTEXT_RE.test(prevClause.text) &&
        !PRIOR_DAY_TEST_RE.test(prevClause.text)
    );

    // --- Blood Pressure ---
    if (BP_CLAUSE_CONTEXT_RE.test(text)) {
      BP_PAIR_RE.lastIndex = 0;
      let bm;
      while ((bm = BP_PAIR_RE.exec(text)) !== null) {
        const systolic = Number(bm[1]);
        const diastolic = Number(bm[2]);
        const hasMmhg = Boolean(bm[3]);
        if (systolic < 50 || systolic > 280 || diastolic < 25 || diastolic > 180 || systolic <= diastolic + 5) {
          continue;
        }
        // Exclude dates (e.g. 08/15/2026)
        const charAfter = text[bm.index + bm[0].length] || '';
        if (charAfter === '/') continue;

        const nearBefore = text.slice(Math.max(0, bm.index - 28), bm.index);
        if (BP_NON_BP_PREFIX_RE.test(nearBefore)) continue;

        const wideBefore = text.slice(Math.max(0, bm.index - 60), bm.index);
        const nearAfter = text.slice(bm.index + bm[0].length, bm.index + bm[0].length + 24);
        const hasLocalBpAnchor =
          hasMmhg ||
          /\b(?:bp|blood\s+pressure|pressure|repeat\w*|cuff|supine|standing|seated|resting|drops?\s+to|dropped\s+to|spike\w*\s+to|baseline|->)\b/i.test(
            wideBefore
          ) ||
          /\b(?:supine|standing|seated|mm\s*hg)\b/i.test(nearAfter);
        if (!hasLocalBpAnchor) continue;
        if (isSpanNegatedInClause(text, bm.index, bm[0].length)) continue;

        const posWindow = `${text.slice(Math.max(0, bm.index - 45), bm.index)} ${nearAfter}`;
        let position = 'unspecified';
        if (/\b(?:standing|upon\s+standing|upright)\b/i.test(posWindow)) position = 'standing';
        else if (/\b(?:supine|lying|recumbent)\b/i.test(posWindow)) position = 'supine';
        else if (/\b(?:seated|sitting)\b/i.test(posWindow)) position = 'seated';
        else if (/\bresting\b/i.test(posWindow)) position = 'resting';

        const isBaseline = BP_BASELINE_PREFIX_RE.test(text.slice(Math.max(0, bm.index - 22), bm.index));
        const isOrthostaticDropContext = BP_DROP_PREFIX_RE.test(
          text.slice(Math.max(0, bm.index - 35), bm.index)
        );

        // Capture a clean verbatim span (including leading "BP " if immediately adjacent)
        const bpPrefixMatch = text
          .slice(Math.max(0, bm.index - 20), bm.index)
          .match(/(?:BP|blood\s+pressure|pressure)\s*(?:(?:is|was|of|at)\s+|[:=]\s*)?$/i);
        const spanStart = bpPrefixMatch ? bm.index - bpPrefixMatch[0].length : bm.index;
        const sourceSpan = text.slice(spanStart, bm.index + bm[0].length).trim();

        bp.push({
          systolic,
          diastolic,
          raw: `${systolic}/${diastolic}`,
          position,
          isBaseline,
          isOrthostaticDropContext,
          orthostaticDelta: null,
          clauseText: text,
          section: clause.section,
          sourceSpan,
        });
      }
    }

    // --- Heart Rate ---
    HR_RE.lastIndex = 0;
    let hm;
    while ((hm = HR_RE.exec(text)) !== null) {
      const value = Number(hm[1]);
      if (value < 25 || value > 250) continue;
      if (isSpanNegatedInClause(text, hm.index, hm[0].length)) continue;

      const ctxWindow = text.slice(
        Math.max(0, hm.index - 35),
        Math.min(text.length, hm.index + hm[0].length + 40)
      );
      const exertionalWindow = text.slice(
        Math.max(0, hm.index - 60),
        Math.min(text.length, hm.index + hm[0].length + 50)
      );
      const rawPrefix = text.slice(Math.max(0, hm.index - 35), hm.index);
      const lastCommaIdx = rawPrefix.lastIndexOf(',');
      const localPrefix =
        lastCommaIdx !== -1 && PRIOR_NUMERIC_VITAL_RE.test(rawPrefix.slice(0, lastCommaIdx))
          ? rawPrefix.slice(lastCommaIdx + 1)
          : rawPrefix;
      const rawSuffix = text.slice(
        hm.index + hm[0].length,
        Math.min(text.length, hm.index + hm[0].length + 40)
      );
      const firstCommaAfter = rawSuffix.indexOf(',');
      const localSuffix = firstCommaAfter === -1 ? rawSuffix : rawSuffix.slice(0, firstCommaAfter);
      const restingWindow = `${localPrefix} ${localSuffix}`;

      const irregular = /\b(?:irregular(?:ly\s+irregular)?|a-?fib|atrial\s+fibrillation|arrhythmi\w*)\b/i.test(
        ctxWindow
      );
      const isResting =
        /\b(?:resting|at\s+rest|baseline|prior\s+to\s+(?:activity|exercise|testing|bctt|treadmill)|pre-?exercise)\b/i.test(
          restingWindow
        );
      const prevCarryoverExertional =
        prevIsActiveTreadmillTest &&
        !irregular &&
        !/\btoday\b/i.test(text) &&
        /\b(?:peak|max(?:imal)?|reached|achieved|symptom|threshold|onset|stage|incline|mph|stopped|terminated|end\s+of\s+test)\b/i.test(
          text
        );
      const isExertional =
        (EXERTIONAL_HR_CONTEXT_RE.test(exertionalWindow) || prevCarryoverExertional) &&
        !isResting &&
        !irregular;

      const trailingIrreg = text
        .slice(hm.index + hm[0].length, hm.index + hm[0].length + 26)
        .match(/^\s*(?:\(tachycardic\)|irregular(?:ly\s+irregular)?)/i);
      const sourceSpan = text
        .slice(hm.index, hm.index + hm[0].length + (trailingIrreg ? trailingIrreg[0].length : 0))
        .trim();

      hr.push({
        value,
        bpm: value,
        irregular,
        isResting,
        isExertional,
        raw: hm[0].trim(),
        clauseText: text,
        section: clause.section,
        sourceSpan,
      });
    }

    // --- Respiratory Rate ---
    RR_RE.lastIndex = 0;
    let rm;
    while ((rm = RR_RE.exec(text)) !== null) {
      const value = Number(rm[1]);
      if (value < 4 || value > 60) continue;
      if (isSpanNegatedInClause(text, rm.index, rm[0].length)) continue;
      rr.push({
        value,
        rr: value,
        raw: rm[0].trim(),
        clauseText: text,
        section: clause.section,
        sourceSpan: rm[0].trim(),
      });
    }

    // --- SpO2 ---
    SPO2_SEGMENT_RE.lastIndex = 0;
    let sm;
    while ((sm = SPO2_SEGMENT_RE.exec(text)) !== null) {
      if (isSpanNegatedInClause(text, sm.index, sm[0].length)) continue;

      // Stop segment before another vital label so we don't grab unrelated percentages
      let tail = sm[1];
      const nextVitalIdx = tail.search(/[,;]\s*(?:HR|BP|RR|temp(?:erature)?|heart\s+rate|blood\s+pressure)\b/i);
      if (nextVitalIdx !== -1) {
        tail = tail.slice(0, nextVitalIdx);
      }

      const pctMatches = [];
      const pctRe = /(\d{2,3})\s*%/g;
      let pm;
      while ((pm = pctRe.exec(tail)) !== null) {
        const val = Number(pm[1]);
        if (val >= 40 && val <= 100) {
          pctMatches.push({ val, index: pm.index, end: pm.index + pm[0].length });
        }
      }
      // Unitless SpO2 fallback ("pulse ox 85", "O2 sat 84 on 2L NC", "satting 86", "sats dropped to 85")
      // Strictly bounded 50..100 and excludes oxygen flow rates ("2L", "4 L/min") and non-SpO2 units.
      if (pctMatches.length === 0) {
        const unitlessRe =
          /(?:^|[\s:=]|(?:at|of|is|was|to|dropped\s+to|down\s+to|reading|in\s+the)\s+)(\d{2,3})(?![\d/%°]|\s*(?:L\b|l\/min|lpm|bpm|mm\s*hg|min|mins|minutes?|ft|feet|deg|lbs?|kg|cm|mm|sec|yo))/gi;
        while ((pm = unitlessRe.exec(tail)) !== null) {
          const val = Number(pm[1]);
          if (val >= 50 && val <= 100) {
            pctMatches.push({ val, index: pm.index, end: pm.index + pm[0].length });
          }
        }
      }
      if (pctMatches.length === 0) continue;

      const fromToMatch = tail.match(/\bfrom\s+(\d{2,3})\s*%\s+to\s+(\d{2,3})\s*%/i);
      const fromValue = fromToMatch ? Number(fromToMatch[1]) : null;
      const failRecoverMatch = tail.match(
        /\b(?:fails?|failed|unable|did\s+not)\s+to\s+recover\s+(?:above|over|to)\s+(\d{2,3})\s*%/i
      );
      const recoverMatch = !failRecoverMatch
        ? tail.match(/\brecover(?:ed|s|ing)?(?:\s+\w+){0,3}\s+to\s+(\d{2,3})\s*%/i)
        : null;

      const failedToRecover = Boolean(failRecoverMatch);
      const recoveryValue = failRecoverMatch
        ? Number(failRecoverMatch[1])
        : recoverMatch
          ? Number(recoverMatch[1])
          : null;

      const values = pctMatches.map((p) => p.val);
      const lowest = Math.min(...values);
      const fullSegmentEnd = sm.index + (sm[0].length - sm[1].length) + pctMatches[pctMatches.length - 1].end;
      const sourceSpan = text.slice(sm.index, fullSegmentEnd).trim();

      spo2.push({
        value: lowest,
        lowest,
        values,
        fromValue,
        recoveryValue,
        failedToRecover,
        atRest: /\b(?:at\s+rest|resting|baseline)\b/i.test(text),
        withDistress:
          /\b(?:accessory\s+muscle|lip\s+duskiness|cyanosis|cyanotic|air\s+hunger|acute\s+respiratory\s+distress|lightheaded|dizzy)\b/i.test(
            text
          ),
        raw: sourceSpan,
        clauseText: text,
        section: clause.section,
        sourceSpan,
      });
    }

    // --- Temperature (normalized to °F) ---
    const recordTempMatch = (rawNum, rawUnit, matchIndex, matchText) => {
      if (Number.isNaN(rawNum)) return;
      if (isSpanNegatedInClause(text, matchIndex, matchText.length)) return;

      let unit = rawUnit ? rawUnit.toUpperCase() : null;
      let valueF = null;
      if (unit === 'C') {
        if (rawNum < 32 || rawNum > 43.5) return;
        valueF = Number(((rawNum * 9) / 5 + 32).toFixed(1));
      } else if (unit === 'F') {
        if (rawNum < 90 || rawNum > 110) return;
        valueF = rawNum;
      } else {
        // Infer unit strictly within physiological bounds
        if (rawNum >= 93 && rawNum <= 110) {
          unit = 'F';
          valueF = rawNum;
        } else if (rawNum >= 34 && rawNum <= 43.5) {
          unit = 'C';
          valueF = Number(((rawNum * 9) / 5 + 32).toFixed(1));
        } else {
          return;
        }
      }

      // Avoid double-recording identical temperature from the same clause
      if (tempF.some((t) => t.clauseText === text && t.valueF === valueF)) return;

      // Check for parenthetical Celsius companion without double-counting
      const parenAfter = text.slice(matchIndex + matchText.length, matchIndex + matchText.length + 14);
      const hasParenC = TEMP_PAREN_C_RE.test(parenAfter);

      tempF.push({
        valueF,
        originalValue: rawNum,
        unit,
        hasParenC,
        raw: matchText.trim(),
        clauseText: text,
        section: clause.section,
        sourceSpan: matchText.trim(),
      });
    };

    TEMP_RE.lastIndex = 0;
    let tm;
    while ((tm = TEMP_RE.exec(text)) !== null) {
      recordTempMatch(Number(tm[1]), tm[2], tm.index, tm[0]);
    }

    TEMP_BEFORE_FEVER_RE.lastIndex = 0;
    while ((tm = TEMP_BEFORE_FEVER_RE.exec(text)) !== null) {
      recordTempMatch(Number(tm[1]), tm[2], tm.index, tm[0]);
    }
  }

  // Compute supine/seated/resting -> standing orthostatic BP deltas
  const nonBaselineBps = bp.filter((b) => !b.isBaseline);
  for (let i = 1; i < nonBaselineBps.length; i++) {
    const curr = nonBaselineBps[i];
    if (curr.position !== 'standing' && !curr.isOrthostaticDropContext) continue;
    // Compare against the most recent prior supine/seated/resting/unspecified reading
    for (let j = i - 1; j >= 0; j--) {
      const prev = nonBaselineBps[j];
      if (prev.position === 'standing' && !curr.isOrthostaticDropContext) continue;
      const sbpDrop = prev.systolic - curr.systolic;
      const dbpDrop = prev.diastolic - curr.diastolic;
      if (sbpDrop >= 20 || dbpDrop >= 10) {
        curr.orthostaticDelta = {
          sbpDrop,
          dbpDrop,
          from: prev.raw,
          to: curr.raw,
          fromSpan: prev.sourceSpan,
        };
        break;
      }
    }
  }

  return { bp, hr, rr, spo2, tempF, isCopdPhenotype };
}

// ============================================================================
// 3. Red-Flag Rule Pattern Libraries (Linear-Time O(n) Regexes)
// ============================================================================

// --- Rule 1: DVT / VTE ---
const DVT_THERAPEUTIC_ANTICOAG_RE =
  /\b(?:therapeutically?\s+anticoagulated|therapeutic\s+(?:on\s+)?(?:eliquis|apixaban|xarelto|rivaroxaban|warfarin|coumadin|lovenox|enoxaparin|heparin|doac|anticoagul\w*|inr)|inr\s*(?:[:=]|of)?\s*[23](?:\.\d)?)\b/i;

const DVT_MD_CLEARED_RE =
  /\b(?:cleared\s+by\s+(?:md|physician|orthoped\w*|hematolog\w*|vascular|surgeon|cardiol\w*)|(?:hematology|orthopedic|physician|md|medical|vascular|surgeon)(?:\/[a-z]+)*\s+clearance|cleared\s+for\s+(?:early\s+)?(?:mobilization|pt|rehab|exercise|ambulation))\b/i;

const DVT_BILATERAL_CHRONIC_EDEMA_RE =
  /\b(?:chronic\s+bilateral|baseline\s+bilateral|stable\s+chronic\s+bilateral|bilateral\s+(?:calf|lower\s+(?:leg|extremity)|pitting|dependent)?\s*(?:edema|swelling)|symmetric\s+(?:calf\s+)?girth)\b/i;

const DVT_BENIGN_MSK_CALF_RE =
  /\b(?:gastrocnemius\s+strain|achilles\s+tendinopath\w*|soleus\s+strain|eccentric\s+(?:heel\s+raises?|calf\s+loading))\b/i;

const DVT_WELLS_ZERO_OR_ONE_RE = /\b(?:modified\s+)?wells(?:\s+dvt)?\s+score\s*(?:=|is|of|:)?\s*[01]\b/i;

const DVT_POSITIVE_PATTERNS = [
  /\b(?:modified\s+)?wells(?:\s+dvt)?\s+score\s*(?:=|is|of|:)?\s*(?:[2-9]|\d{2})\b/i,
  /\b(?:suspected\s+(?:acute\s+)?(?:le\s+|lower\s+extremity\s+)?dvt|dvt\s+likely)\b/i,
  /\bentire\s+(?:right\s+|left\s+|r\.?\s+|l\.?\s+)?leg\s+swollen\b/i,
  /\bswollen\s+painful\s+(?:right\s+|left\s+)?thigh\b/i,
  /\b(?:acute|marked|unilateral|asymmetric|new)\s+(?:right\s+|left\s+|r\.?\s+|l\.?\s+)?(?:thigh|calf|lower\s+leg|lower\s+extremity)\s+(?:swelling|edema)\b/i,
  /\b(?:tender|palpable)\s+(?:venous\s+)?cord(?:\s+along\s+(?:the\s+)?popliteal\s+fossa)?\b/i,
  /\b(?:localized\s+)?tenderness\s+along\s+(?:the\s+)?deep\s+(?:femoral\s+|popliteal\s+)?venous(?:\s+(?:system|tract|vein))?\b/i,
  /\bdeep\s+(?:femoral|popliteal)\s+venous\s+tenderness\b/i,
  /\b(?:non-varicose\s+)?collateral\s+superficial\s+veins?\b/i,
  /\b(?:calf|lower\s+leg|thigh)\s+(?:swelling|edema|girth(?:\s+increase)?|circumference)[^.;\n]{0,40}\+\s*(?:[3-9]|\d{2})(?:\.\d+)?\s*cm\b/i,
  /\b(?:localized\s+)?calf\s+warmth\b/i,
  /\bdeep\s+calf\s+tenderness\b/i,
  /\b(?:right|left)\s+calf\s+(?:swelling|warmth|erythema)\b/i,
  /\b(?:acute|new|sudden|unilateral|marked|progressive|asymmetric)\s+(?:onset\s+)?(?:(?:left|right|r\.?|l\.?)\s+)?(?:posterior\s+)?(?:calf|lower\s+leg)\s+(?:swelling|edema|warmth|erythema|tenderness)\b/i,
  /\b(?:positive|\+)\s+(?:(?:right|left|r\.?|l\.?)\s+)?homan'?s?\s+sign\b/i,
  /\bhoman'?s?\s+sign\s*(?:is\s+|was\s+|[:=]\s*)?(?:positive|\+)\b/i,
];

const DVT_UNILATERAL_PITTING_RE =
  /\b(?:[1-4]\+\s*|localized\s+|unilateral\s+)?pitting\s+edema\b/i;

// Span-negated VTE calf/thigh symptom clustering for natural free-text phrasing
// (e.g., "pain in calf and redness and swelling", "swollen red calf", "calf is swollen and warm")
const DVT_CALF_ANCHOR_RE = /\b(?:calf|calves|lower\s+leg|thigh|popliteal)\b/i;
const DVT_NON_CALF_JOINT_PREFIX_RE =
  /\b(?:knee|hip|shoulder|elbow|wrist|hand|ankle|foot|incision|wound)\s+(?:is\s+|was\s+|appears?\s+|looks?\s+)?(?:(?:mildly|moderately|slightly|very)\s+)?$/i;
const DVT_CLUSTER_OBJECTIVE_SIGNS = [
  { key: 'swelling', re: /\b(?:swelling|swollen|edema|puffy|enlarged)\b/i },
  { key: 'redness', re: /\b(?:redness|red|erythema(?:tous)?|discolor(?:ed|ation))\b/i },
  { key: 'warmth', re: /\b(?:warmth|warm|hot)\b/i },
];
const DVT_CLUSTER_PAIN_SIGN =
  /\b(?:pain|painful|hurts?|aching|ache|throbbing|tender(?:ness)?|tightness)\b/i;

const DVT_HOLD_PATTERNS = [
  /(?:^|\b)(?:held|hold(?:ing)?|halted|halt(?:ing)?|paused|paus(?:e|ing)|suspended|suspend(?:ing)?|deferred|defer(?:ring)?|stopped|stop(?:ping)?|discontinued|terminated|aborted|withheld|withhold(?:ing)?)\s+(?:all\s+)?(?:further\s+)?(?:lower[- ]extremity|le\b|pt\b|physical\s+therapy|therapeutic|manual|skilled|active)?\s*(?:exercise|exercises|therex|strengthening|mobilization|treatment|tx|session|therapy|rehab|ambulation|gait\s+training|mobility|activities?|interventions?)\b/i,
  /\b(?:all\s+)?(?:lower[- ]extremity|le\b|pt\b|physical\s+therapy|therapeutic|manual)?\s*(?:exercise|exercises|therex|strengthening|mobilization|treatment|tx|session|therapy|rehab|ambulation|gait\s+training|mobility|activities?|interventions?)\s+(?:was\s+|were\s+|is\s+|are\s+|has\s+been\s+|have\s+been\s+)?(?:held|halted|paused|suspended|deferred|stopped|discontinued|terminated|aborted|withheld)\b/i,
  /\bno\s+(?:lower[- ]extremity|le\b|pt\b|therapeutic|manual)?\s*(?:exercise|exercises|mobilization|treatment|therapy|strengthening|massage|compression)\s+(?:performed|completed|given|administered|provided)\b/i,
];

const DVT_HOLD_NEGATED_RE =
  /\b(?:did\s+not|didn'?t|have\s+not|haven'?t|not|never|without|declined\s+to|refused\s+to)\s+(?:hold|halt|pause|stop|withhold|suspend|defer)\b/i;

const DVT_PROVIDER_TARGET_SRC =
  '(?:(?:orthopedic|ortho|attending|referring|primary\\s+care|vascular|on[- ]call|covering)\\s+)?(?:surgeon|physician|md|do|doctor|dr\\.?|pcp|orthoped(?:ist|ics?)|np|pa(?:-c)?|provider|hospitalist|cardiologist|hematologist|office|clinic|ed|er|emergency\\s+(?:department|room)|urgent\\s+care|vascular\\s+lab|911|ems)';

const DVT_ESCALATION_PATTERNS = [
  new RegExp(
    `\\b(?:call(?:ed|ing)?|(?:urgent\\s+)?(?:phone\\s+)?call\\s+(?:placed|made)\\s+to|(?:made|placed)\\s+(?:a\\s+|an\\s+urgent\\s+)?(?:phone\\s+)?call\\s+to|spoke\\s+(?:with|to)|contact(?:ed|ing)|notif(?:ied|ying)|alert(?:ed|ing)|pag(?:ed|ing)|messag(?:ed|ing)|fax(?:ed|ing)|updated|communicated\\s+with|escalated\\s+to|referred\\s+(?:patient\\s+)?(?:urgently\\s+|immediately\\s+|stat\\s+)?to|sent\\s+(?:patient\\s+)?(?:immediately\\s+|urgently\\s+)?to|directed\\s+(?:patient\\s+)?(?:immediately\\s+|urgently\\s+)?to|transported\\s+(?:patient\\s+)?to|activated\\s+(?:911|ems))\\b[^.;\\n]{0,45}\\b${DVT_PROVIDER_TARGET_SRC}\\b`,
    'i'
  ),
  new RegExp(
    `\\b${DVT_PROVIDER_TARGET_SRC}\\b[^.;\\n]{0,30}\\b(?:was\\s+|were\\s+)?(?:notified|contacted|called|alerted|paged|updated|informed|messaged|made\\s+aware)\\b`,
    'i'
  ),
  /\b(?:911|ems)\s+(?:called|activated|dispatched|notified)\b/i,
  /\b(?:sent|referred|directed|transported|transferred)\s+(?:patient\s+)?(?:directly\s+|immediately\s+|urgently\s+)?to\s+(?:the\s+)?(?:ed|er|emergency\s+(?:department|room)|urgent\s+care)\b/i,
];

const DVT_ESCALATION_NEGATED_RE =
  /\b(?:did\s+not|didn'?t|have\s+not|haven'?t|has\s+not|hasn'?t|not|never|unable\s+to|failed\s+to|no)\s+(?:call(?:ed)?|contact(?:ed)?|notif(?:y|ied)|alert(?:ed)?|reach(?:ed)?|refer(?:red)?|send|sent|md\s+notification|physician\s+notification|surgeon\s+notification)\b/i;

const DVT_AVOID_OR_PENDING_RESUME_RE =
  /\b(?:avoid(?:ing|ed)?|refrain\s+from|do\s+not\s+(?:perform|do|massage|compress|exercise|ambulate)|contraindicated|no\s+(?:calf\s+)?(?:massage|compression|exercise|mobilization|strengthening|ambulation)|prior\s+to\s+resuming|before\s+resuming|until\s+(?:cleared|ruled\s+out|duplex|md\s+clearance)|once\s+(?:cleared|ruled\s+out))\b/i;

const DVT_UNSAFE_LOCAL_MODALITY_RE =
  /\b(?:(?:deep\s+)?(?:calf|lower\s+leg|thigh|leg|gastroc\w*|soleus)\s+(?:massage|soft\s+tissue(?:\s+mobilization)?|stm|myofascial(?:\s+release)?|manual\s+therapy|mobilization|foam\s+roll\w*|dry\s+needling|iastm|graston|compression(?:\s+(?:sleeve|wrap(?:ping)?|pump|boot|stocking))?)|(?:massage|soft\s+tissue(?:\s+mobilization)?|stm|myofascial\s+release|intermittent\s+pneumatic\s+compression|pneumatic\s+compression|compression\s+(?:pump|boot|sleeve|wrap(?:ping)?))\s+(?:to|of|over|on)\s+(?:the\s+)?(?:left\s+|right\s+|r\.?\s+|l\.?\s+)?(?:calf|lower\s+leg|thigh|leg|lower\s+extremity|gastroc\w*|soleus)|intermittent\s+pneumatic\s+compression|pneumatic\s+compression\s+(?:pump|boot|sleeve))\b/i;

const DVT_UNSAFE_ACTIVE_PLAN_RE =
  /\b(?:performed|completed|continued|continue(?:d|s)?|proceed(?:ed|ing)?\s+with|will\s+(?:perform|continue|progress|begin|start)|plan\s+to\s+(?:continue|progress|perform)|resum(?:e|ing))\b[^.;\n]{0,55}\b(?:lower[- ]extremity|le\b|leg|knee|hip|calf|ankle|quad\w*|hamstring|glute|gait(?:\s+training)?|ambulation\s+training|squats?|lunges?|heel\s+raises?|stationary\s+bike|recumbent\s+bike|nu[\s-]?step|treadmill|stair\s+training|ther(?:apeutic\s+)?ex(?:ercise)?|strengthening|resistance\s+training|manual\s+mobilization|manual\s+therapy|calf\s+stretch\w*|massage)\b/i;

const DVT_UNSAFE_SECTION_DIRECTIVE_RE =
  /^\s*(?:continue|progress|perform|do|start|begin|add)\s+(?:lower[- ]extremity|le\b|leg|knee|hip|calf|gait(?:\s+training)?|ambulation\s+training|ther(?:apeutic\s+)?ex(?:ercise)?|strengthening|manual\s+(?:therapy|mobilization)|calf\s+massage|soft\s+tissue|compression)\b/i;

function evaluateDvtEscalationState(allClauses) {
  let hasHold = false;
  let hasEscalation = false;
  let unsafeSpan = null;

  for (const clause of allClauses) {
    if (!clause || !clause.text) continue;
    if (isTrulyHistoricalClause(clause) || clause.isConditionalEducation) continue;
    const text = clause.text;

    const isHoldClause =
      !DVT_HOLD_NEGATED_RE.test(text) && DVT_HOLD_PATTERNS.some((re) => re.test(text));
    if (isHoldClause) hasHold = true;

    for (const re of DVT_ESCALATION_PATTERNS) {
      const m = text.match(re);
      if (!m) continue;
      const prefix = text.slice(Math.max(0, m.index - 28), m.index + m[0].length);
      if (!DVT_ESCALATION_NEGATED_RE.test(prefix)) {
        hasEscalation = true;
        break;
      }
    }

    if (
      !unsafeSpan &&
      clause.polarity !== 'negated' &&
      !isHoldClause &&
      !DVT_AVOID_OR_PENDING_RESUME_RE.test(text)
    ) {
      const modalityHit = findAffirmedMatchInClause(text, DVT_UNSAFE_LOCAL_MODALITY_RE);
      if (modalityHit) {
        unsafeSpan = modalityHit.span;
      } else {
        const activeHit = findAffirmedMatchInClause(text, DVT_UNSAFE_ACTIVE_PLAN_RE);
        if (activeHit) {
          unsafeSpan = activeHit.span;
        } else if (
          (clause.section === 'plan' || clause.section === 'interventions') &&
          DVT_UNSAFE_SECTION_DIRECTIVE_RE.test(text)
        ) {
          unsafeSpan = text.match(DVT_UNSAFE_SECTION_DIRECTIVE_RE)?.[0]?.trim() || text;
        }
      }
    }
  }

  return { hasHold, hasEscalation, unsafeSpan };
}

// --- Rule 2: Obsolete Homans Sign ---
const HOMANS_ANY_RE = /\b(?:positive\s+|negative\s+|\+\s*|-\s*)?(?:(?:right|left)\s+)?homan'?s?\s*(?:sign|test|maneuver)?(?:\s*(?:positive|negative|\+|-))?\b/i;

// --- Rule 3: Cardiopulmonary (PE / ACS / Syncope / Acute Decompensated CHF) ---
const PE_PATTERNS = [
  /\b(?:sharp\s+)?pleuritic\s+(?:chest\s+|rib\s+)?pain\b/i,
  /\b(?:hemoptysis|(?:coughing|spitting)(?:\s+up)?\s+blood|blood[- ]tinged\s+sputum)\b/i,
  /\b(?:hurts?|sharp\s+pain|pain)\s+(?:in\s+(?:the\s+|my\s+|his\s+|her\s+|their\s+)?(?:chest|ribs?|side)\s+)?when\s+(?:breathing\s+in|taking\s+a\s+deep\s+breath|inhaling)\b/i,
];

const ACUTE_RESTING_DYSPNEA_RE =
  /\b(?:(?:sudden|acute|new[- ]onset|abrupt)\s+(?:onset\s+)?(?:shortness\s+of\s+breath|short\s+of\s+breath|dyspnea|\bsob\b)|(?:shortness\s+of\s+breath|short\s+of\s+breath|dyspnea|\bsob\b)\s+at\s+rest|acute\s+respiratory\s+distress|(?:cannot|can'?t|unable\s+to)\s+catch\s+(?:my|his|her|their)?\s*breath)\b/i;

const GENERAL_DYSPNEA_RE = /\b(?:shortness\s+of\s+breath|short\s+of\s+breath|dyspnea|\bsob\b)\b/i;

const CALF_PAIN_SYMPTOM_RE =
  /\b(?:(?:left|right|r\.?|l\.?|unilateral|new|acute)?\s*(?:calf|lower\s+leg|thigh|popliteal)\s+(?:pain|ache|aching|throbbing|cramp(?:ing)?|tenderness|tightness)|(?:pain|ache|aching|throbbing|tenderness)\s+in\s+(?:the\s+|my\s+|his\s+|her\s+|their\s+)?(?:left\s+|right\s+)?(?:calf|lower\s+leg|thigh))\b/i;

const ACS_CARDIAC_PATTERNS = [
  /\b(?:(?:substernal|crushing|squeezing|central|acute|new|exertional|anginal|radiating)\s+)?chest\s+(?:pain|tightness|pressure|heaviness|discomfort|hurts?|aches?|aching)\b/i,
  /\bchest\s+feels?\s+(?:tight|heavy|squeezed|crushed)\b/i,
  /\b(?:pain|pressure|tightness|heaviness|discomfort|squeezing|crushing)\s+in\s+(?:the\s+|my\s+|his\s+|her\s+|their\s+)?chest\b/i,
  /\b(?:substernal\s+(?:pressure|tightness|pain|heaviness)|unstable\s+angina|angina\s+at\s+rest)\b/i,
  /\b(?:exertional|acute|unexplained|sudden)\s+syncope\b/i,
  /\b(?:syncopal\s+episode|loss\s+of\s+consciousness|\bLOC\b\s+(?:for|x)\s*\d+|fainted|passed\s+out|blacked\s+out)\b/i,
];

const ATYPICAL_CARDIAC_RADIATION_RE =
  /\b(?:squeezing|crushing|pressure)\b[^.;\n]{0,65}\bradiating\s+to\s+(?:the\s+)?(?:left\s+)?(?:jaw|neck|left\s+arm)\b/i;

const ATYPICAL_CARDIAC_SUPPORT_RE =
  /\b(?:diaphores\w*|cold\s+sweat\w*|nausea|exertion|walking|stairs?)\b/i;

const CHF_WEIGHT_GAIN_RE =
  /\b(?:\+?\s*(?:[3-9]|\d{2})\s*(?:lb|lbs|pounds?)\s+weight\s+gain(?:\s+(?:in|over|within)\s+(?:24|48|72)\s*(?:h|hr|hrs|hours?)|(?:\s+in\s+\d+\s+days?))?|weight\s+gain\s+(?:of\s+)?\+?\s*(?:[3-9]|\d{2})\s*(?:lb|lbs|pounds?)\s+(?:in|over|within)\s+(?:24|48|72\s*h|\d+\s*days?|1\s*week)|gained\s+\+?\s*(?:[3-9]|\d{2})\s*(?:lb|lbs|pounds?)\s+(?:in|over|within)\s+(?:(?:24|48|72)\s*(?:h|hr|hrs|hours?)|[1-7]\s*days?|1\s*week|a\s+couple\s+(?:of\s+)?days?))\b/i;

const CHF_ORTHOPNEA_RE =
  /\b(?:(?:worsening|new)\s+)?orthopnea|paroxysmal\s+nocturnal\s+dyspnea|sleeping\s+upright\s+in\s+(?:a\s+)?recliner|(?:cannot|can'?t|unable\s+to)\s+(?:lie|lay|sleep)\s+flat|sleep(?:ing|s)?\s+(?:propped\s+up\s+on|upright\s+on)\s+(?:(?:[2-9]|several|multiple|extra)\s+)?pillows?\b/i;

const CHF_CRACKLES_RE =
  /\b(?:bibasilar\s+crackles|pulmonary\s+crackles|pulmonary\s+rales|acute\s+pulmonary\s+edema|frothy\s+(?:pink\s+)?sputum)\b/i;

const CHF_SEVERE_EDEMA_RE =
  /\b(?:worsening\s+[234]\+|(?:3|4)\+\s*(?:bilateral\s+)?pitting\s+edema)\b/i;

const CHF_EXPLICIT_DECOMP_RE =
  /\bacute\s+decompensated\s+(?:chf|heart\s+failure)\b/i;

// --- Rule 4: Hemodynamic Vitals Symptoms ---
const HTN_TARGET_ORGAN_SYMPTOMS_RE =
  /\b(?:headache|visual\s+blur\w*|blurred\s+vision|vision\s+change|chest\s+(?:pain|tightness|pressure)|autonomic\s+dysreflexia|kinked\s+(?:indwelling\s+)?foley|facial\s+flushing|confusion)\b/i;

const HYPOTENSION_SYMPTOMS_RE =
  /\b(?:dizz\w*|lighthead\w*|presyncope|near[- ]syncope|syncope|tunnel\w*\s+vision|diaphores\w*|pale|clammy|cold\s+sweat\w*|shock|return\s+to\s+supine)\b/i;

// --- Rule 5: PJI / Infection / Cellulitis / SEA ---
const POST_OP_CONTEXT_RE =
  /\b(?:tka|tha|tsa|rtsa|arthroplasty|joint\s+replacement|post[- ]?op|pod\s*#?\d+|s\/p\b|status\s+post|orif|incision|surgical\s+site|epidural\s+steroid|spinal\s+injection|fusion|sternotomy|cabg|mastectomy|lymph\s+node\s+dissection|recent\s+surgery|\d+\s*(?:days?|weeks?|wks?)\s+after\s+(?:surgery|hip|knee|shoulder|spine))\b/i;

const PJI_DIRECT_PATTERNS = [
  /\b(?:thick\s+(?:yellow|green)\s+)?purulent\s+(?:incision\s+|wound\s+)?drainage\b/i,
  /\b(?:oozing|draining|leaking)\s+(?:thick\s+)?(?:(?:yellow|green|cloudy|foul[- ]smelling)\s+)?pus\b/i,
  /\b(?:yellow|green|cloudy|foul(?:[- ]smelling)?)\s+(?:incision(?:al)?\s+|wound\s+|surgical\s+)?drainage\b/i,
  /\b(?:frank\s+pus|foul[- ]smelling\s+(?:wound|incision|drainage)|foul\s+odor|bad\s+odor|smells?\s+bad|sinus\s+tract|septic\s+(?:joint|arthritis)|periprosthetic\s+joint\s+infection)\b/i,
  /\b(?:(?:\d+(?:\.\d+)?\s*cm\s+)?(?:wound\s+|incision(?:al)?\s+)?dehiscence|incision\s+(?:opening|opened|gaped|gaping|separat(?:ed|ing)|split(?:ting)?|pulled\s+apart|coming\s+apart)(?:\s+up)?)\b/i,
  /\b(?:(?:acute|spreading|expanding|rapidly\s+spreading|circumferential)\s+(?:circumferential\s+)?(?:cellulitis|erythema)|(?:erythema\/cellulitis|cellulitis\s+(?:up|down|across|of|involving))|red\s+streaks?(?:\s+(?:up|down|spreading|from|along))?)\b/i,
];

const POSTOP_FEVER_LOCAL_INFLAMM_RE =
  /\b(?:chills|rigors|(?:red|redness|erythema\w*|hot|warm|warmth|swollen|swelling|drain(?:ing|age))\s+(?:and\s+(?:red|hot|warm|swollen|tender)\s+)?(?:incision|wound|surgical\s+site|knee|hip|shoulder|joint)|(?:incision|wound|surgical\s+site|knee|hip|shoulder|joint)\s+(?:is|was|looks?|feels?|appears?)\s+(?:(?:very|increasingly)\s+)?(?:red|erythema\w*|hot|warm|swollen))\b/i;

const INFECTION_SUPPORT_RE =
  /\b(?:chills|rigors|malaise|night\s+sweats|erythema|cellulitis|warmth|drainage|dehiscence|back\s+pain|percussion\s+tenderness|weakness|murphy\s+sign)\b/i;

const SEA_BACK_PAIN_RE =
  /\b(?:severe\s+(?:midline\s+)?(?:low\s+)?back\s+pain|spinous\s+process\s+percussion\s+tenderness|epidural\s+abscess)\b/i;

const SEA_NEW_WEAKNESS_RE =
  /\b(?:new[- ]onset\s+bilateral\s+(?:lower[- ]extremity|le|leg)\s+weakness|new\s+\d\/\d\s+bilateral\s+(?:hip\s+flexor|quadriceps|le|leg)\s+weakness)\b/i;

// --- Rule 6: Acute Stroke / TIA (BE-FAST + HINTS+) ---
const STROKE_BEFAST_PATTERNS = [
  /\b(?:(?:acute|new|sudden|marked|lower|right|left)\s+)*facial\s+(?:droop|asymmetry)\b/i,
  /\b(?:face|mouth|smile|eyelid|(?:right|left)\s+side\s+of\s+(?:his|her|their|the)?\s*face)\s+(?:is\s+|was\s+|looks?\s+|appears?\s+)?drooping\b/i,
  /\b(?:slurred\s+speech|speech\s+(?:is\s+|was\s+|sounds?\s+|became\s+)?slurred|(?:unable\s+to|cannot|can'?t)\s+speak\s+clearly|(?:new|acute|expressive|receptive)\s+aphasia|(?:new|acute|sudden|pronounced|expressive)\s+dysarthria|difficulty\s+finding\s+words|word[- ]finding\s+difficulty)\b/i,
  /\b(?:(?:positive\s+)?(?:right\s+|left\s+)?pronator\s+(?:arm\s+)?drift|(?:right|left|unilateral)\s+arm\s+drift|new\s+(?:right|left)\s+arm\s+weakness|be[- ]?fast\s+positive|positive\s+be[- ]?fast)\b/i,
  /\b(?:amaurosis\s+fugax|(?:sudden|acute|transient)\s+(?:painless\s+)?(?:transient\s+)?(?:monocular\s+)?vision\s+loss|dark\s+shade\s+(?:over|pulling\s+down))\b/i,
  /\b(?:hints\s+(?:exam\s+)?positive\s+for\s+central|direction[- ]changing\s+(?:gaze[- ]evoked\s+)?nystagmus|vertical\s+skew\s+deviation)\b/i,
];

// --- Rule 7: Trauma / Anticoagulant Fall / Occult Hip Fx / Ottawa Rules ---
const ANTICOAG_CONTEXT_RE =
  /\b(?:eliquis|apixaban|xarelto|rivaroxaban|warfarin|coumadin|pradaxa|dabigatran|lovenox|enoxaparin|savaysa|edoxaban|plavix|clopidogrel|brilinta|ticagrelor|anticoagul\w*|blood\s+thinners?)\b/i;

const HEAD_STRIKE_PATTERNS = [
  /\b(?:head\s+strike|(?:hit(?:ting)?|struck|bumped|banged|smacked|whacked)\s+(?:his|her|their)?\s*(?:head|forehead|occiput|scalp)|head\s+(?:trauma|injury|impact)|(?:occipital|frontal|scalp)\s+(?:scalp\s+)?hematoma|ecchymosis\s+on\s+(?:right\s+|left\s+)?forehead)\b/i,
];

const FALL_EVENT_RE =
  /\b(?:fell\s+(?:at\s+home|backward|forward|down|in|on|onto|yesterday|today|this\s+morning|\d+\s+hours?)|slipping\s+and\s+falling|bathroom\s+fall|recent\s+fall|(?:had|took)\s+a\s+fall)\b/i;
const HEAD_NEURO_SYMPTOM_RE = /\b(?:headache|confusion|disoriented|drowsiness|letharg\w*|slow\s+to\s+follow|loss\s+of\s+consciousness)\b/i;

const OCCULT_HIP_FX_RE =
  /\b(?:shortened[,\s]+(?:and\s+)?externally\s+rotated(?:\s+(?:right|left))?\s*(?:leg|limb|hip|lower\s+extremity)?|externally\s+rotated[,\s]+(?:and\s+)?shortened|shorter\s+and\s+turned\s+out(?:ward)?|turned\s+out(?:ward)?\s+and\s+shorter)\b/i;

const OTTAWA_EXPLICIT_RE =
  /\b(?:positive\s+ottawa\s+(?:ankle|knee)(?:\s+rules?|\s+screen)?|ottawa\s+(?:ankle|knee)\s+rules?\s*(?:is\s+|are\s+|[:=]\s*)?positive)\b/i;

const OTTAWA_NWB_4_STEPS_RE =
  /\b(?:(?:unable\s+to|cannot|can'?t)\s+bear\s+weight(?:\s+for\s*4\s+steps)?|(?:complete\s+)?inability\s+to\s+bear\s+weight|(?:unable\s+to|cannot|can'?t)\s+put\s+(?:any\s+)?weight\s+on(?:\s+(?:the\s+|his\s+|her\s+|their\s+)?(?:foot|ankle|leg|knee))?)\b/i;

const OTTAWA_BONY_TENDERNESS_RE =
  /\b(?:(?:exquisite\s+)?bony\s+tenderness|(?:tenderness|tender|pain)\s+(?:along|over|on|at)\s+(?:the\s+)?(?:(?:posterior\s+edge\s+of\s+)?(?:lateral\s+malleolus|medial\s+malleolus|navicular|base\s+of\s+(?:the\s+)?(?:5th|fifth)\s+metatarsal|fibular\s+head|patella)|(?:outside|inside)\s+(?:of\s+(?:the\s+)?)?ankle\s+bone))\b/i;

// --- Rule 8: Cauda Equina Syndrome ---
const CES_PATTERNS = [
  /\b(?:(?:new|acute)\s+)*saddle\s+(?:anesthesia|anaesthesia|numbness|paresthesia|hypoesthesia|sensory\s+loss)\b/i,
  /\b(?:reduced|loss\s+of|absent)\s+(?:light[- ]touch\s+)?sensation\s+in\s+(?:the\s+)?(?:s2[-–]s4\s+)?saddle\b/i,
  /\b(?:perineal\s+(?:anesthesia|numbness)|numbness\s+in\s+(?:the\s+|his\s+|her\s+|their\s+)?(?:groin|saddle|perineum|buttocks?)|(?:groin|saddle|perineum|buttocks?)\s+(?:is\s+|are\s+|feels?\s+)?numb)\b/i,
  /\b(?:(?:acute|new[- ]onset|recent)\s+)?urinary\s+retention\b/i,
  /\b(?:inability\s+to\s+urinate|(?:unable\s+to|cannot|can'?t)\s+(?:urinate|void|pee|pass\s+urine|empty\s+(?:his|her|their\s+)?bladder)|overflow\s+incontinence|fecal\s+incontinence|bowel\s+incontinence)\b/i,
  /\b(?:(?:lost|loss\s+of|losing)\s+(?:his\s+|her\s+|their\s+)?(?:bladder|bowel|bowel\s+(?:and|or|\/)\s+bladder|bladder\s+(?:and|or|\/)\s+bowel)\s+control|(?:unable\s+to|cannot|can'?t)\s+control\s+(?:his\s+|her\s+|their\s+)?(?:bowel|bladder|urine))\b/i,
  /\b(?:new|acute|recent)\s+(?:onset\s+)?(?:bowel\s+(?:and|or|\/)\s+bladder|bladder\s+(?:and|or|\/)\s+bowel)\s+(?:incontinence|dysfunction|changes|loss\s+of\s+control)\b/i,
  /\b(?:progressive\s+bilateral\s+(?:le|lower[- ]extremity|leg)\s+weakness|bilateral\s+(?:foot\s+drop|l5\/?s1\s+weakness)|new\s+bilateral\s+(?:l[45]\/?s1|le|lower[- ]extremity|leg|ankle\s+dorsiflexion)\s+weakness|both\s+legs\s+(?:are\s+)?(?:getting\s+|becoming\s+|progressively\s+)?weak(?:er)?)\b/i,
];

// --- Rule 9: Cervical CAD / VBI & Myelopathy ---
const CAD_DIRECT_PATTERNS = [
  /\b(?:thunderclap\s+(?:suboccipital\s+|occipital\s+)?headache|worst\s+(?:neck\s+pain\s+and\s+)?headache\s+of\s+(?:(?:my|his|her|their)\s+)?life)\b/i,
  /\b5\s*ds?\s+(?:and|&|\/)\s*3\s*ns?\b/i,
  /\b(?:horner'?s?\s+(?:syndrome|signs?)|ptosis\s*(?:\/|and)\s*miosis|miosis\s*(?:\/|and)\s*ptosis)\b/i,
];

const CERVICAL_CONTEXT_RE =
  /\b(?:cervical\w*|neck\s+pain|suboccipital|whiplash|hvla|c[1-7][- ]c?[1-7]?|upper\s+neck)\b/i;

const FIVE_DS_THREE_NS = [
  { key: 'diplopia', core: true, re: /\b(?:diplopia|double\s+vision)\b/i },
  { key: 'drop_attacks', core: true, re: /\bdrop\s+attacks?\b/i },
  { key: 'dysarthria', core: true, re: /\b(?:dysarthria|slurred\s+speech|trouble\s+speaking)\b/i },
  { key: 'dysphagia', core: true, re: /\b(?:dysphagia|(?:trouble|difficulty)\s+swallowing|(?:unable\s+to|cannot|can'?t)\s+swallow)\b/i },
  { key: 'facial_numbness', core: true, re: /\b(?:facial\s+numbness|perioral\s+numbness)\b/i },
  { key: 'dizziness', core: false, re: /\bdizziness\b/i },
  { key: 'ataxia', core: false, re: /\b(?:gait\s+ataxia|ataxic\s+gait|unsteady\s+gait)\b/i },
  { key: 'nystagmus', core: false, re: /\b(?:spontaneous\s+(?:horizontal\s+|vertical\s+)?nystagmus)\b/i },
  { key: 'nausea', core: false, re: /\bnausea\b/i },
];

const MYELOPATHY_DIRECT_PATTERNS = [
  /\b(?:positive|\+)\s+(?:bilateral\s+|right\s+|left\s+)?(?:hoffmann'?s?|babinski)\s*(?:sign|reflex)?\b/i,
  /\b(?:hoffmann'?s?|babinski)\s*(?:sign|reflex)?\s*(?:is\s+|was\s+|[:=]\s*)?(?:positive|\+)\b/i,
  /\b(?:sustained\s+(?:ankle\s+)?clonus|\d+\s+beats?\s+of\s+(?:sustained\s+)?clonus)\b/i,
  /\b(?:inverted\s+supinator(?:\s+reflex|\s+sign)?|lhermitte'?s?\s+sign|electric\s+shock(?:\s+(?:sensation|feeling|pain))?\s+down\s+(?:the\s+|my\s+|his\s+|her\s+|their\s+)?(?:spine|back|neck))\b/i,
];

const MYELOPATHY_HAND_RE =
  /\b(?:(?:progressive\s+)?bilateral\s+hand\s+(?:numbness|clumsiness|paresthesia)|fine[- ]motor\s+clumsiness|clumsy\s+hands?|hands?\s+(?:are\s+|feel\s+)?clumsy|dropping\s+(?:objects|things|items|cups|keys))\b/i;
const MYELOPATHY_GAIT_RE =
  /\b(?:(?:broad[- ]based|wide[- ]based|spastic)\s+(?:gait\s+ataxia|ataxic\s+gait)|gait\s+ataxia|ataxic\s+gait|progressive\s+gait\s+unsteadiness|unsteady\s+gait|gait\s+(?:is\s+)?unsteady)\b/i;

// --- Rule 10: Oncologic / Vascular (AAA + Metastatic Bone / Pathologic Fracture) ---
const AAA_DIRECT_RE =
  /\b(?:(?:bounding\s+)?pulsatile\s+abdominal\s+mass|(?:pulsing|throbbing|pulsatile)\s+(?:lump|mass)\s+in\s+(?:the\s+|his\s+|her\s+|their\s+)?(?:abdomen|belly|stomach)|(?:expanding|ruptur(?:ing|ed)|suspected)\s+(?:aaa|abdominal\s+aortic\s+aneurysm))\b/i;

const AAA_TEARING_PAIN_RE =
  /\btearing\s+(?:low\s+)?back(?:\s+and\s+(?:left\s+|right\s+)?flank)?\s+pain\b/i;

const AAA_SUPPORT_RE =
  /\b(?:pulsatile|pulsing|throbbing|aneurysm|\baaa\b|unrelieved\s+by\s+(?:rest|position)|lighthead\w*|cold\s+sweat\w*|hypotens\w*)\b/i;

const CANCER_HISTORY_RE =
  /\b(?:(?:history|hx)\s+of\s+[^.;\n]{0,40}(?:cancer|carcinoma|malignan\w*|melanoma|lymphoma|myeloma|sarcoma|tumor|neoplasm)|prior\s+(?:malignan\w*|cancer|carcinoma)|stage\s+(?:i{1,3}|iv|[1-4])\s+(?:breast|prostate|lung|renal|thyroid|colon)?\s*cancer|metastatic\s+(?:cancer|carcinoma|disease|prostate|breast|lung|renal|thyroid)|(?:lytic\s+)?bone\s+metastas(?:es|is)|bone\s+mets|(?:breast|prostate|lung|renal|thyroid|colon|pancreatic)\s+cancer|multiple\s+myeloma|cancer\s+(?:history|hx|survivor))\b/i;

const ONCOLOGIC_RED_FLAG_PATTERNS = [
  /\b(?:unrelenting\s+(?:nocturnal|night)\s+(?:bone\s+)?pain|(?:nocturnal|night)\s+bone\s+pain|unrelenting\s+night\s+pain|(?:back|bone|hip|spine)\s+pain\s+at\s+night|night(?:time)?\s+(?:back|bone)\s+pain)\b/i,
  /\b(?:unexplained\s+(?:\d+(?:\.\d+)?\s*(?:lb|lbs|kg|pounds?)\s*)?weight\s+loss|lost\s+\d{1,3}(?:\.\d+)?\s*(?:lb|lbs|kg|pounds?))\b/i,
  /\b(?:(?:impending|suspected|actual)\s+)?pathologic(?:al)?\s+fracture\b/i,
  /\b(?:positive\s+fulcrum\s+test|fulcrum\s+test\s+positive)\b/i,
];

const ONCOLOGIC_GROIN_HIP_PAIN_RE =
  /\b(?:(?:sudden|sharp|new|progressive|deep|aching|severe)\s+){1,3}(?:\d{1,2}\/10\s+)?(?:(?:right|left|anterior|bilateral)\s+)?(?:groin|hip|thigh)\s+(?:and\s+(?:hip|thigh|groin)\s+)?pain\b/i;

const ONCOLOGIC_NWB_RE =
  /\b(?:inability\s+to\s+bear\s+weight|unable\s+to\s+bear\s+weight|giving\s+way\s+under\s+load)\b/i;

// --- Rule 11: Behavioral Crisis (Suicidal Ideation + Elder Abuse/Neglect) ---
const SUICIDAL_IDEATION_PATTERNS = [
  /\b(?:wants?\s+to\s+end\s+(?:his|her|their|my)\s+life|end\s+(?:his|her|their|my)\s+life(?:\s+tonight)?|plan\s+to\s+end\s+(?:his|her|their|my)\s+life)\b/i,
  /\b(?:suicidal\s+(?:ideation|intent|plan|thoughts?)|thoughts?\s+of\s+suicide|active\s+suicidal)\b/i,
  /\b(?:kill\s+(?:himself|herself|themselves|myself)|wants?\s+to\s+(?:die|kill\s+(?:himself|herself|themselves|myself)))\b/i,
  /\b(?:doesn'?t|does\s+not|don'?t|do\s+not)\s+want\s+to\s+live\b/i,
  /\b(?:plans?\s+to\s+overdose|going\s+to\s+overdose|overdose\s+on\s+(?:pills|meds|medications?))\b/i,
  /\b(?:thoughts?\s+of\s+(?:hurting|harming)\s+(?:himself|herself|themselves|myself|self)|self[- ]harm)\b/i,
];

const ELDER_ABUSE_DIRECT_PATTERNS = [
  /\b(?:(?:unexplained\s+)?(?:bilateral\s+)?wrist\s+ligature\s+marks?|ligature\s+marks?)\b/i,
  /\b(?:patterned\s+bruising(?:\s+in\s+multiple\s+stages(?:\s+of\s+healing)?)?|unexplained\s+bruising\s+in\s+multiple\s+stages(?:\s+of\s+healing)?|bruising\s+in\s+multiple\s+stages)\b/i,
  /\b(?:caregiver\s+(?:grabs|hits|strikes|withholds|abuses|neglects)|(?:withholds|withholding)\s+(?:meals|food|meds|medications?|water)|refuses?\s+to\s+feed|fear\s+of\s+retaliation)\b/i,
  /\b(?:suspected\s+elder\s+(?:abuse|neglect)|elder\s+(?:physical\s+)?(?:abuse|neglect))\b/i,
];

const UNHEATED_HOME_RE = /\bunheated\s+home\b/i;
const NEGLECT_ENV_SUPPORT_RE =
  /\b(?:spoiled\s+(?:moldy\s+)?food|moldy\s+food|shut[- ]?off\s+utilities|utilities\s+(?:shut\s+off|disconnected)|water\s+shut\s+off|non[- ]functional\s+utilities|poor\s+hygiene\s*\/\s*neglect)\b/i;

// --- Rule 12: Signal-term & domain-dedup guards for LLM fallback red_flag_spans ---
const RED_FLAG_SIGNAL_TERM_RE =
  /\b(?:compartment\s+syndrome|seizure|anaphylax\w*|angioedema|stridor|cyanosis|cyanotic|syncope|syncopal|faint(?:ed|ing)|blacked\s+out|passed\s+out|loss\s+of\s+consciousness|chest\s+(?:pain|pressure|tightness|heaviness)|angina|hemoptysis|coughing\s+(?:up\s+)?blood|hematemesis|vomiting\s+blood|melena|gi\s+bleed\w*|rectal\s+bleeding|blood\s+in\s+(?:stool|urine)|hematuria|internal\s+bleed\w*|hemorrhag\w*|\bdvt\b|deep\s+vein\s+thrombosis|pulmonary\s+embolism|\bpe\b|pneumothorax|hemothorax|cardiac\s+tamponade|sepsis|septic|purulent|dehiscence|cellulitis|abscess|osteomyelitis|necrotizing|gangrene|febrile|fever|rigors|stroke|\btia\b|facial\s+droop|slurred\s+speech|aphasia|dysarthria|pronator\s+drift|hemiparesis|hemiplegia|amaurosis|(?:sudden|acute)\s+vision\s+loss|diplopia|horner|cauda\s+equina|saddle\s+(?:anesthesia|anaesthesia|numbness)|urinary\s+retention|(?:bowel|bladder|fecal|urinary)\s+incontinence|myelopathy|clonus|babinski|hoffmann|lhermitte|ataxia|paralysis|foot\s+drop|acute\s+neurolog\w*|fracture|dislocation|neurovascular\s+compromise|pulseless|acute\s+limb\s+ischemia|cold\s+pale\s+(?:foot|limb|leg|hand|arm)|aneurysm|\baaa\b|pulsatile\s+(?:abdominal\s+)?mass|dissection|metastas\w*|malignan\w*|pathologic\s+fracture|unexplained\s+weight\s+loss|hypertensive\s+(?:crisis|emergency)|hypotension|autonomic\s+dysreflexia|arrhythmia|bradycardia|tachycardia|hypoxemia|desaturation|respiratory\s+distress|acute\s+(?:dyspnea|shortness\s+of\s+breath)|suicid\w*|self[- ]harm|overdose|homicid\w*|elder\s+abuse|physical\s+abuse|ligature|meningitis|photophobia|nuchal\s+rigidity|thunderclap\s+headache|altered\s+mental\s+status|acute\s+confusion|delirium|unresponsive|obtunded|rhabdomyolysis|diabetic\s+ketoacidosis|\bdka\b|hypoglycemia|acute\s+abdomen|rebound\s+tenderness|priapism|testicular\s+torsion|head\s+(?:strike|trauma|injury)|intracranial\s+(?:hemorrhage|bleed)|subdural|epidural\s+hematoma)\b/i;

// Standalone high-acuity emergencies outside Rules 1-11 that must NEVER be swallowed by another domain's broad keywords
const STANDALONE_EMERGENCY_TERM_RE =
  /\b(?:compartment\s+syndrome|seizure|anaphylax\w*|angioedema|stridor|cyanosis|cyanotic|pneumothorax|hemothorax|cardiac\s+tamponade|hematemesis|vomiting\s+blood|melena|gi\s+bleed\w*|rectal\s+bleeding|blood\s+in\s+(?:stool|urine)|hematuria|neurovascular\s+compromise|pulseless|acute\s+limb\s+ischemia|necrotizing|gangrene|meningitis|nuchal\s+rigidity|rhabdomyolysis|diabetic\s+ketoacidosis|\bdka\b|acute\s+abdomen|rebound\s+tenderness|priapism|testicular\s+torsion)\b/i;

const TYPED_RED_FLAG_DOMAIN_PATTERNS = Object.freeze({
  DVT_RED_FLAG:
    /\b(?:dvt|vte|thrombo\w*|wells|calf|lower\s+leg|thigh|popliteal|swelling|edema|warmth|erythema|cord|duplex|venous|embol\w*)\b/i,
  CARDIOPULMONARY_RED_FLAG:
    /\b(?:chest|angina|cardiac|coronary|acs\b|pe\b|embol\w*|pleuritic|hemoptysis|dyspnea|shortness\s+of\s+breath|sob\b|syncope|faint\w*|chf\b|heart\s+failure|orthopnea|crackles|pulmonary\s+edema)\b/i,
  HEMODYNAMIC_VITALS_RED_FLAG:
    /\b(?:bp\b|blood\s+pressure|hypertens\w*|hypotens\w*|orthostat\w*|dysreflexia|hr\b|heart\s+rate|tachycard\w*|bradycard\w*|arrhythmi\w*|afib|a-?fib|spo2|hypox\w*|desat\w*|o2\s*sat|oxygen)\b/i,
  PJI_INFECTION_RED_FLAG:
    /\b(?:pji\b|infect\w*|sepsis|septic|fever|febrile|chills|rigors|purulent|pus\b|drainage|dehiscence|sinus\s+tract|cellulitis|erythema|streaks?|abscess|wound|incision)\b/i,
  NEURO_STROKE_RED_FLAG:
    /\b(?:stroke|tia\b|be[- ]?fast|facial\s+droop|asymmetry|slurred|dysarthria|aphasia|pronator|arm\s+drift|amaurosis|vision\s+loss|hints|nystagmus|skew\s+deviation|ataxia)\b/i,
  TRAUMA_ANTICOAG_RED_FLAG:
    /\b(?:fall|fell|head\s+strike|head\s+(?:trauma|injury)|hematoma|anticoag\w*|eliquis|xarelto|warfarin|blood\s+thinner|fracture|shortened|externally\s+rotated|ottawa|bear\s+weight)\b/i,
  CAUDA_EQUINA_RED_FLAG:
    /\b(?:cauda\s+equina|saddle|perineal|urinary|bladder|bowel|fecal|incontinence|retention|sphincter|bilateral\s+(?:foot\s+drop|weakness|sciatica))\b/i,
  CERVICAL_CAD_MYELOPATHY_RED_FLAG:
    /\b(?:cad\b|vbi\b|dissection|thunderclap|horner|ptosis|miosis|diplopia|drop\s+attack|dysphagia|dysarthria|myelopathy|hoffmann|babinski|clonus|lhermitte|supinator|clumsy\s+hands?|ataxia)\b/i,
  ONCOLOGIC_VASCULAR_RED_FLAG:
    /\b(?:aaa\b|aneurysm|pulsatile|tearing|cancer|malignan\w*|carcinoma|metastas\w*|myeloma|nocturnal|night\s+pain|weight\s+loss|pathologic\s+fracture|fulcrum)\b/i,
  BEHAVIORAL_CRISIS_RED_FLAG:
    /\b(?:suicid\w*|end\s+(?:his|her|their|my)\s+life|kill|self[- ]harm|overdose|elder\s+abuse|neglect|ligature|bruising|withhold\w*)\b/i,
});

// ============================================================================
// 4. Unified Red-Flag Detection Engine
// ============================================================================

/**
 * Runs deterministic vitals and typed clinical red-flag detection across all
 * 12 Frozen v2 Contract rule categories, plus safe routing for LLM-extracted spans.
 *
 * @param {object|string} parsedDoc
 * @param {Array<object>} analyzedClauses
 * @param {object} [pocContext={}]
 * @param {object|null} [extraction=null]
 * @param {string} [mode='outpatient_ortho']
 * @returns {{ deterministicSpans: string[], alerts: Array<{ id: string, tier: number, category: string, title: string, detail: string, citationIds: string[], sourceSpan: string }> }}
 */
export function detectClinicalRedFlags(
  parsedDoc,
  analyzedClauses,
  pocContext = {},
  extraction = null,
  mode = 'outpatient_ortho'
) {
  const allClauses = resolveClauses(analyzedClauses, parsedDoc);
  const activeClauses = allClauses.filter(
    (c) =>
      c.polarity === 'affirmed' &&
      !c.isConditionalEducation &&
      !isReturnPrecautionEducation(c.text) &&
      !isTrulyHistoricalClause(c)
  );
  const fullCleanText = getFullCleanText(parsedDoc);

  // Extract vitals once (also detects COPD phenotype from non-negated note text)
  const vitals = extractVitals(allClauses, parsedDoc);
  if (
    !vitals.isCopdPhenotype &&
    hasNonNegatedBackgroundCue(allClauses, pocContext, COPD_PHENOTYPE_RE)
  ) {
    vitals.isCopdPhenotype = true;
  }

  // Hoist post-op status so both DVT clustering (Rule 1) and PJI/Infection (Rule 5) can use it
  const isPostOp = hasNonNegatedBackgroundCue(allClauses, pocContext, POST_OP_CONTEXT_RE);

  const alerts = [];
  const deterministicSpans = [];
  const seenSpansNorm = new Set();
  const coveredClauseTextsNorm = new Set();

  const recordSpan = (span, clauseText = null) => {
    const clean = String(span || '').trim();
    if (!clean) return;
    const norm = normalizeForCompare(clean);
    if (!seenSpansNorm.has(norm)) {
      seenSpansNorm.add(norm);
      deterministicSpans.push(clean);
    }
    if (clauseText) {
      coveredClauseTextsNorm.add(normalizeForCompare(clauseText));
    }
  };

  // --------------------------------------------------------------------------
  // Rule 1: DVT_RED_FLAG (Tier 3, cites ['APTA-VTE-2022'])
  // --------------------------------------------------------------------------
  const isAnticoagClearedDvt =
    hasNonNegatedBackgroundCue(allClauses, pocContext, DVT_THERAPEUTIC_ANTICOAG_RE) &&
    hasNonNegatedBackgroundCue(allClauses, pocContext, DVT_MD_CLEARED_RE);

  const hasBenignMskCalfContext =
    hasNonNegatedBackgroundCue(allClauses, pocContext, DVT_BENIGN_MSK_CALF_RE) ||
    hasNonNegatedBackgroundCue(allClauses, pocContext, DVT_WELLS_ZERO_OR_ONE_RE);

  const dvtHits = [];
  if (!isAnticoagClearedDvt) {
    for (const clause of activeClauses) {
      const text = clause.text;
      // Exclude chronic bilateral baseline CHF edema unless unilateral/cord/Wells >= 2
      const isChronicBilateralOnly =
        DVT_BILATERAL_CHRONIC_EDEMA_RE.test(text) &&
        !/\b(?:unilateral|asymmetric|cord|wells(?:\s+dvt)?\s+score\s*(?:=|is|of|:)?\s*[2-9])\b/i.test(text);
      if (isChronicBilateralOnly) continue;

      let matchedInClause = false;
      for (const re of DVT_POSITIVE_PATTERNS) {
        const hit = findAffirmedMatchInClause(text, re);
        if (hit) {
          // If note explicitly says Wells 0/1 AND benign gastroc/Achilles strain, only allow
          // high-specificity objective signs (girth >=3cm, cord, entire leg, pitting, warmth, erythema).
          if (
            hasBenignMskCalfContext &&
            !/\b(?:swelling|edema|warmth|erythema|cord|collateral|pitting|entire|\+\s*[3-9]|wells\s*(?:dvt\s*)?score\s*(?:=|is|of|:)?\s*[2-9]|homan)\b/i.test(
              hit.span
            )
          ) {
            continue;
          }
          dvtHits.push({ span: hit.span, clause });
          matchedInClause = true;
          break;
        }
      }

      // Check unilateral pitting edema (explicitly excluding bilateral CHF edema)
      if (!matchedInClause && !/\bbilateral\b/i.test(text)) {
        const pitHit = findAffirmedMatchInClause(text, DVT_UNILATERAL_PITTING_RE);
        if (
          pitHit &&
          /\b(?:leg|calf|thigh|popliteal|groin|lower\s+extremity|dvt|wells|tka|tha|asymmetric|unilateral|localized)\b/i.test(
            `${text} ${pocContext?.diagnosis || ''}`
          )
        ) {
          dvtHits.push({ span: pitHit.span, clause });
          matchedInClause = true;
        }
      }

      // Natural free-text VTE symptom clustering per non-bilateral clause with calf/lower-leg/thigh/popliteal anchor:
      // Fires when >= 2 affirmed signs co-occur with >= 1 objective vascular/inflammatory sign (swelling/redness/warmth),
      // OR >= 1 objective sign when patient is post-op (strictly preserving bilateral chronic edema & benign MSK guards).
      if (!matchedInClause && !/\bbilateral\b/i.test(text)) {
        const anchorHit = findAffirmedMatchInClause(text, DVT_CALF_ANCHOR_RE);
        if (anchorHit) {
          const matchedSpans = [
            { start: anchorHit.index, end: anchorHit.index + anchorHit.match[0].length },
          ];
          let objectiveCount = 0;

          for (const sign of DVT_CLUSTER_OBJECTIVE_SIGNS) {
            const hit = findAffirmedMatchInClause(text, sign.re);
            if (!hit) continue;
            // Guard against attributing adjacent joint/incision signs ("knee is mildly swollen") to calf
            const nearBefore = text.slice(Math.max(0, hit.index - 28), hit.index);
            if (DVT_NON_CALF_JOINT_PREFIX_RE.test(nearBefore)) continue;
            objectiveCount += 1;
            matchedSpans.push({ start: hit.index, end: hit.index + hit.match[0].length });
          }

          let painCount = 0;
          const painHit = findAffirmedMatchInClause(text, DVT_CLUSTER_PAIN_SIGN);
          if (painHit) {
            const nearBefore = text.slice(Math.max(0, painHit.index - 28), painHit.index);
            if (!DVT_NON_CALF_JOINT_PREFIX_RE.test(nearBefore)) {
              painCount = 1;
              matchedSpans.push({ start: painHit.index, end: painHit.index + painHit.match[0].length });
            }
          }

          const totalSigns = objectiveCount + painCount;
          if (
            (totalSigns >= 2 && objectiveCount >= 1) ||
            (isPostOp && objectiveCount >= 1 && !hasBenignMskCalfContext)
          ) {
            const minStart = Math.min(...matchedSpans.map((s) => s.start));
            const maxEnd = Math.max(...matchedSpans.map((s) => s.end));
            const clusterSpan = text.slice(minStart, maxEnd).trim();
            dvtHits.push({ span: clusterSpan || anchorHit.span, clause });
          }
        }
      }
    }
  }

  if (dvtHits.length > 0) {
    const primary = dvtHits[0];
    for (const h of dvtHits) recordSpan(h.span, h.clause.text);
    const dvtState = evaluateDvtEscalationState(allClauses);
    if (dvtState.hasHold && dvtState.hasEscalation && !dvtState.unsafeSpan) {
      alerts.push({
        id: 'DVT_RED_FLAG',
        tier: TIERS.TIER_2_CONFIRM_REQUIRED,
        category: 'safety',
        escalationDocumented: true,
        holdCarePlan: true,
        title: 'Suspected DVT / VTE Escalation Documented — Confirm Hold & Follow-Up',
        detail: `Documentation Review Confirmation — VTE/DVT indicator documented ("${primary.span}") with lower-extremity therapy held and surgeon/physician/ED escalation recorded. Per APTA VTE CPG 2022 (Hillegass et al., PTJ 2022), confirm escalation details and follow-up plan before marking reviewed; the plan of care stays on hold pending duplex ultrasonography and medical clearance.`,
        citationIds: ['APTA-VTE-2022'],
        sourceSpan: primary.span,
      });
    } else {
      const missingParts = [];
      if (!dvtState.hasHold) missingParts.push('holding lower-extremity exercise/mobilization');
      if (!dvtState.hasEscalation) {
        missingParts.push('direct surgeon/MD/PCP/ED notification or urgent referral');
      }
      const gapNote = dvtState.unsafeSpan
        ? ` Unsafe lower-extremity intervention or calf modality documented ("${dvtState.unsafeSpan}") — remove/hold before sign-off.`
        : missingParts.length > 0
          ? ` Document ${missingParts.join(' and ')} to confirm with the plan of care on hold.`
          : '';
      alerts.push({
        id: 'DVT_RED_FLAG',
        tier: TIERS.TIER_3_HARD_BLOCK,
        category: 'safety',
        escalationDocumented: false,
        holdCarePlan: true,
        title: 'Suspected DVT / Lower-Extremity VTE Red Flag',
        detail: `Documentation Review Alert — VTE/DVT indicator documented ("${primary.span}"). Per APTA VTE CPG 2022 (Hillegass et al., PTJ 2022; Modified Wells Criteria: >3 cm calf asymmetry at 10 cm below tibial tuberosity, score >= 2 = DVT likely), suspected non-anticoagulated DVT indicates withholding all lower-extremity mobilization, exercise, and manual compression/massage pending urgent medical evaluation and duplex ultrasonography.${gapNote} Verify clinical status and escalation independently.`,
        citationIds: ['APTA-VTE-2022'],
        sourceSpan: primary.span,
      });
    }
  }

  // --------------------------------------------------------------------------
  // Rule 2: OBSOLETE_HOMANS_ADVISORY (Tier 2, cites ['APTA-VTE-2022'])
  // Fires on positive OR negative Homans sign documentation.
  // --------------------------------------------------------------------------
  for (const clause of allClauses) {
    if (isTrulyHistoricalClause(clause)) continue;
    const hm = clause.text.match(HOMANS_ANY_RE);
    if (hm) {
      const span = hm[0].trim();
      alerts.push({
        id: 'OBSOLETE_HOMANS_ADVISORY',
        tier: TIERS.TIER_2_CONFIRM_REQUIRED,
        category: 'safety',
        title: 'Obsolete DVT Screening Method Documented (Homans Sign)',
        detail: `Documentation Review Advisory — Homans sign documented ("${span}"). APTA VTE CPG 2022 (Hillegass et al., PTJ 2022) explicitly recommends against performing or relying on Homans sign due to poor diagnostic accuracy (sensitivity 10%–54%, specificity 39%–89%) and theoretical thrombus provocation risk; screen with the validated Modified Wells Clinical Prediction Rule instead.`,
        citationIds: ['APTA-VTE-2022'],
        sourceSpan: span,
      });
      break;
    }
  }

  // --------------------------------------------------------------------------
  // Rule 3: CARDIOPULMONARY_RED_FLAG (Tier 3, cites ['APTA-VTE-2022', 'APTA-ACUTE-VITALS-2021'])
  // --------------------------------------------------------------------------
  const cpHits = [];
  let cpSubtype = null;

  // 3A. Pulmonary Embolism (PE)
  const peDirect = findMatchesAcrossClauses(activeClauses, PE_PATTERNS);
  if (peDirect.length > 0) {
    cpHits.push(...peDirect);
    cpSubtype = 'PE';
  }

  // Acute resting / sudden dyspnea — explicitly excluding chronic exertional & homebound phrasing!
  const dyspneaHits = findMatchesAcrossClauses(
    activeClauses,
    [ACUTE_RESTING_DYSPNEA_RE],
    (clause) => clause.section !== 'homebound' && !HOMEBOUND_EXERTIONAL_DYSPNEA_RE.test(clause.text)
  );
  if (dyspneaHits.length > 0) {
    cpHits.push(...dyspneaHits);
    if (!cpSubtype) cpSubtype = 'PE';
  }

  // Suspected PE sentinel pair: non-homebound, non-exertional dyspnea co-occurring with affirmed calf/leg pain
  // (in post-op / same-clause context) or confirmed DVT signs.
  if (!isAnticoagClearedDvt && cpHits.length === 0) {
    const generalDyspneaHits = findMatchesAcrossClauses(
      activeClauses,
      [GENERAL_DYSPNEA_RE],
      (clause) => clause.section !== 'homebound' && !HOMEBOUND_EXERTIONAL_DYSPNEA_RE.test(clause.text)
    );
    if (generalDyspneaHits.length > 0) {
      const calfPainHits = hasBenignMskCalfContext
        ? []
        : findMatchesAcrossClauses(activeClauses, [CALF_PAIN_SYMPTOM_RE]);
      const sameClausePair = generalDyspneaHits.find((dh) =>
        calfPainHits.some((ch) => ch.clause === dh.clause)
      );
      if (sameClausePair) {
        const ch = calfPainHits.find((x) => x.clause === sameClausePair.clause);
        const start = Math.min(ch.index, sameClausePair.index);
        const end = Math.max(
          ch.index + ch.match[0].length,
          sameClausePair.index + sameClausePair.match[0].length
        );
        cpHits.push({
          span: sameClausePair.clause.text.slice(start, end).trim() || sameClausePair.span,
          clause: sameClausePair.clause,
        });
        cpSubtype = 'PE';
      } else if (dvtHits.length > 0 || (isPostOp && calfPainHits.length > 0 && !vitals.isCopdPhenotype)) {
        cpHits.push(generalDyspneaHits[0]);
        cpSubtype = 'PE';
      }
    }
  }

  // 3B. Acute Cardiac / ACS / Exertional Syncope
  const acsHits = findMatchesAcrossClauses(activeClauses, ACS_CARDIAC_PATTERNS);
  if (acsHits.length > 0) {
    cpHits.push(...acsHits);
    if (!cpSubtype) cpSubtype = 'ACS';
  }

  // Atypical cardiac radiation (e.g., squeezing left shoulder/arm radiating to jaw + diaphoresis)
  for (const clause of activeClauses) {
    const radHit = findAffirmedMatchInClause(clause.text, ATYPICAL_CARDIAC_RADIATION_RE);
    if (radHit && findAffirmedMatchInClause(clause.text, ATYPICAL_CARDIAC_SUPPORT_RE)) {
      cpHits.push({ ...radHit, clause });
      if (!cpSubtype) cpSubtype = 'ACS';
    }
  }

  // 3C. Acute Decompensated CHF
  const chfExplicit = findMatchesAcrossClauses(activeClauses, [CHF_EXPLICIT_DECOMP_RE]);
  const chfWeight = findMatchesAcrossClauses(activeClauses, [CHF_WEIGHT_GAIN_RE]);
  const chfOrthopnea = findMatchesAcrossClauses(activeClauses, [CHF_ORTHOPNEA_RE]);
  const chfCrackles = findMatchesAcrossClauses(activeClauses, [CHF_CRACKLES_RE]);
  const chfEdema = findMatchesAcrossClauses(activeClauses, [CHF_SEVERE_EDEMA_RE]);

  const isChfDecomp =
    chfExplicit.length > 0 ||
    (chfWeight.length > 0 && (chfOrthopnea.length > 0 || chfCrackles.length > 0 || chfEdema.length > 0)) ||
    (chfOrthopnea.length > 0 && chfCrackles.length > 0);

  if (isChfDecomp) {
    for (const group of [chfExplicit, chfWeight, chfOrthopnea, chfCrackles, chfEdema]) {
      if (group.length > 0) cpHits.push(group[0]);
    }
    if (!cpSubtype) cpSubtype = 'CHF';
  }

  if (cpHits.length > 0) {
    const primary = cpHits[0];
    for (const h of cpHits) recordSpan(h.span, h.clause.text);
    const titleBySubtype = {
      PE: 'Acute Cardiopulmonary / Suspected PE Red Flag',
      ACS: 'Acute Cardiac / ACS / Exertional Syncope Red Flag',
      CHF: 'Acute Decompensated Heart Failure Red Flag',
    };
    const guidanceBySubtype = {
      PE: 'Acute pulmonary embolism / cardiopulmonary distress indicators require immediate cessation of physical activity and urgent emergency medical / 911 evaluation per APTA VTE CPG 2022 and APTA Acute Care Vital Sign Guide (2021).',
      ACS: 'Suspected acute coronary syndrome or exertional syncope indicators require immediate cessation of exercise and urgent emergency medical / 911 evaluation per APTA Acute Care Vital Sign Guide (2021).',
      CHF: 'Acute decompensated heart failure indicators (rapid fluid weight gain, orthopnea, pulmonary crackles, or worsening pitting edema) indicate holding exertion and urgent physician/RN medical escalation per APTA Acute Care Vital Sign Guide (2021).',
    };
    alerts.push({
      id: 'CARDIOPULMONARY_RED_FLAG',
      tier: TIERS.TIER_3_HARD_BLOCK,
      category: 'safety',
      title: titleBySubtype[cpSubtype] || 'Acute Cardiopulmonary Red Flag',
      detail: `Documentation Review Alert — Cardiopulmonary indicator noted ("${primary.span}"). ${
        guidanceBySubtype[cpSubtype] || guidanceBySubtype.PE
      } Verify immediate patient status and escalation independently.`,
      citationIds: ['APTA-VTE-2022', 'APTA-ACUTE-VITALS-2021'],
      sourceSpan: primary.span,
    });
  }

  // --------------------------------------------------------------------------
  // Rule 4: HEMODYNAMIC_VITALS_RED_FLAG (Tier 3, cites ['APTA-ACUTE-VITALS-2021'])
  // --------------------------------------------------------------------------
  const vitalTriggers = [];
  const hasHtnSymptoms =
    findMatchesAcrossClauses(activeClauses, [HTN_TARGET_ORGAN_SYMPTOMS_RE]).length > 0;
  const hasHypoSymptoms =
    findMatchesAcrossClauses(activeClauses, [HYPOTENSION_SYMPTOMS_RE]).length > 0;

  let hasHypertensiveCrisis = false;

  // 4A. Blood Pressure (Hypertensive crisis & symptomatic/orthostatic hypotension)
  for (const reading of vitals.bp) {
    if (reading.isBaseline) continue;
    if (reading.systolic >= 180 || reading.diastolic >= 110) {
      hasHypertensiveCrisis = true;
      const isCrisis = (reading.systolic >= 180 && reading.diastolic >= 120) || hasHtnSymptoms;
      vitalTriggers.push({
        label: `${isCrisis ? 'hypertensive crisis/emergency' : 'hypertensive hold threshold'} (${reading.raw} mmHg)`,
        span: reading.sourceSpan,
        clauseText: reading.clauseText,
      });
    } else if (
      reading.orthostaticDelta &&
      (hasHypoSymptoms || reading.systolic < 95 || reading.orthostaticDelta.sbpDrop >= 30)
    ) {
      vitalTriggers.push({
        label: `symptomatic orthostatic hypotension (${reading.orthostaticDelta.from} -> ${reading.orthostaticDelta.to} mmHg, -${reading.orthostaticDelta.sbpDrop}/-${reading.orthostaticDelta.dbpDrop})`,
        span: reading.sourceSpan,
        clauseText: reading.clauseText,
      });
    } else if (
      reading.systolic < 85 ||
      reading.diastolic < 50 ||
      (reading.systolic < 90 && reading.diastolic < 60) ||
      ((reading.systolic < 90 || reading.diastolic < 60) &&
        (hasHypoSymptoms || reading.position === 'standing' || reading.isOrthostaticDropContext))
    ) {
      vitalTriggers.push({
        label: `symptomatic hypotension (${reading.raw} mmHg)`,
        span: reading.sourceSpan,
        clauseText: reading.clauseText,
      });
    }
  }

  // 4B. Heart Rate (Resting >=120, irregular tachycardia >=110, or AD/symptomatic bradycardia)
  for (const reading of vitals.hr) {
    if (!reading.isExertional && reading.value >= 120) {
      vitalTriggers.push({
        label: `resting/acute tachycardia (HR ${reading.value} bpm${reading.irregular ? ', irregular' : ''})`,
        span: reading.sourceSpan,
        clauseText: reading.clauseText,
      });
    } else if (!reading.isExertional && reading.irregular && reading.value >= 110) {
      vitalTriggers.push({
        label: `irregular tachycardia (HR ${reading.value} bpm)`,
        span: reading.sourceSpan,
        clauseText: reading.clauseText,
      });
    } else if (
      (reading.value <= 48 && hasHypertensiveCrisis) ||
      (reading.value <= 45 && hasHypoSymptoms)
    ) {
      vitalTriggers.push({
        label: `acute bradycardia (HR ${reading.value} bpm${hasHypertensiveCrisis ? ' with severe hypertension — evaluate for Autonomic Dysreflexia' : ''})`,
        span: reading.sourceSpan,
        clauseText: reading.clauseText,
      });
    }
  }

  // 4C. SpO2 (COPD-aware threshold: <88% all patients; <90% non-COPD patients)
  const spo2Cutoff = vitals.isCopdPhenotype ? 88 : 90;
  for (const reading of vitals.spo2) {
    if (
      reading.lowest < spo2Cutoff ||
      (reading.failedToRecover && reading.recoveryValue !== null && reading.recoveryValue < 88)
    ) {
      vitalTriggers.push({
        label: `${reading.failedToRecover ? 'refractory ' : ''}hypoxemia (SpO2 ${reading.lowest}%${
          reading.failedToRecover && reading.recoveryValue !== null
            ? `, fails to recover >${reading.recoveryValue}%`
            : ''
        }; threshold <${spo2Cutoff}%${vitals.isCopdPhenotype ? ' COPD' : ''})`,
        span: reading.sourceSpan,
        clauseText: reading.clauseText,
      });
    }
  }

  if (vitalTriggers.length > 0) {
    const primary = vitalTriggers[0];
    for (const vt of vitalTriggers) recordSpan(vt.span, vt.clauseText);
    const summaryList = [...new Set(vitalTriggers.map((v) => v.label))].join('; ');
    alerts.push({
      id: 'HEMODYNAMIC_VITALS_RED_FLAG',
      tier: TIERS.TIER_3_HARD_BLOCK,
      category: 'safety',
      title: 'Critical Vital Sign / Hemodynamic Red Flag',
      detail: `Documentation Review Alert — Critical vital-sign threshold triggered: ${summaryList}. Per APTA Acute Care Vital Sign Guide (2021) and AHA/ACSM stop criteria, these hemodynamic/oxygenation parameters indicate holding physical exertion and verifying urgent medical or EMS escalation independently.`,
      citationIds: ['APTA-ACUTE-VITALS-2021'],
      sourceSpan: primary.span,
    });
  }

  // --------------------------------------------------------------------------
  // Rule 5: PJI_INFECTION_RED_FLAG (Tier 3, cites ['MSIS-PJI-2018'])
  // --------------------------------------------------------------------------
  const infectionHits = findMatchesAcrossClauses(activeClauses, PJI_DIRECT_PATTERNS);

  const hasInfectionSupport = activeClauses.some((c) => Boolean(findAffirmedMatchInClause(c.text, INFECTION_SUPPORT_RE)));
  const hasSeaBackPain = findMatchesAcrossClauses(activeClauses, [SEA_BACK_PAIN_RE]);
  const hasSeaWeakness = findMatchesAcrossClauses(activeClauses, [SEA_NEW_WEAKNESS_RE]);

  const febrileTemps = vitals.tempF.filter(
    (t) =>
      (isPostOp && t.valueF >= 100.4) ||
      (t.valueF >= 101.0 && (hasInfectionSupport || hasSeaBackPain.length > 0)) ||
      t.valueF >= 101.5
  );
  for (const t of febrileTemps) {
    infectionHits.push({ span: t.sourceSpan, clause: { text: t.clauseText } });
  }

  // Post-op non-numeric fever + chills OR red/hot/warm/swollen incision/joint
  const hasFeverWord = findMatchesAcrossClauses(activeClauses, [/\bfever\b/i]);
  if (isPostOp && hasFeverWord.length > 0) {
    const localInflammHits = findMatchesAcrossClauses(activeClauses, [POSTOP_FEVER_LOCAL_INFLAMM_RE]);
    if (localInflammHits.length > 0) {
      infectionHits.push(hasFeverWord[0], localInflammHits[0]);
    }
  }

  // Spinal Epidural Abscess triad (fever + severe back pain / percussion tenderness + new LE weakness)
  if (
    (febrileTemps.length > 0 || hasFeverWord.length > 0) &&
    hasSeaBackPain.length > 0 &&
    hasSeaWeakness.length > 0
  ) {
    infectionHits.push(hasSeaBackPain[0], hasSeaWeakness[0]);
  }

  if (infectionHits.length > 0) {
    const primary = infectionHits[0];
    for (const h of infectionHits) recordSpan(h.span, h.clause?.text || null);
    alerts.push({
      id: 'PJI_INFECTION_RED_FLAG',
      tier: TIERS.TIER_3_HARD_BLOCK,
      category: 'safety',
      title: 'Suspected Deep Infection / PJI / Cellulitis / SEA Red Flag',
      detail: `Documentation Review Alert — Acute infectious red-flag indicator noted ("${primary.span}"). Per MSIS/ICM 2018 PJI criteria and IFOMPT infectious screening standards, suspected periprosthetic joint infection, wound dehiscence/purulence, spreading cellulitis, or spinal epidural abscess indicates withholding joint loading, manual therapy, and compression pending urgent orthopedic/medical evaluation.`,
      citationIds: ['MSIS-PJI-2018'],
      sourceSpan: primary.span,
    });
  }

  // --------------------------------------------------------------------------
  // Rule 6: NEURO_STROKE_RED_FLAG (Tier 3, cites ['AHA-STROKE-BEFAST'])
  // --------------------------------------------------------------------------
  const strokeHits = findMatchesAcrossClauses(activeClauses, STROKE_BEFAST_PATTERNS);
  if (strokeHits.length > 0) {
    const primary = strokeHits[0];
    for (const h of strokeHits) recordSpan(h.span, h.clause.text);
    alerts.push({
      id: 'NEURO_STROKE_RED_FLAG',
      tier: TIERS.TIER_3_HARD_BLOCK,
      category: 'safety',
      title: 'Acute Neurovascular / Stroke / TIA Red Flag (BE-FAST)',
      detail: `Documentation Review Alert — Acute focal neurovascular indicator noted ("${primary.span}"). Per AHA/ASA BE-FAST acute stroke and TIA standards, acute facial droop, dysarthria/aphasia, pronator drift, amaurosis fugax, or central HINTS+ signs warrant immediate cessation of therapy and urgent 911/EMS or same-day ED neurovascular evaluation.`,
      citationIds: ['AHA-STROKE-BEFAST'],
      sourceSpan: primary.span,
    });
  }

  // --------------------------------------------------------------------------
  // Rule 7: TRAUMA_ANTICOAG_RED_FLAG (Tier 3, cites ['APTA-ACUTE-VITALS-2021'])
  // --------------------------------------------------------------------------
  const traumaHits = [];
  let traumaSubtype = null;

  // 7A. Anticoagulant + Fall / Head Strike
  const onAnticoag = hasNonNegatedBackgroundCue(allClauses, pocContext, ANTICOAG_CONTEXT_RE);
  const headStrikeHits = findMatchesAcrossClauses(activeClauses, HEAD_STRIKE_PATTERNS);
  const fallHits = findMatchesAcrossClauses(activeClauses, [FALL_EVENT_RE]);
  const headNeuroHits = findMatchesAcrossClauses(activeClauses, [HEAD_NEURO_SYMPTOM_RE]);

  if (
    (onAnticoag && (headStrikeHits.length > 0 || (fallHits.length > 0 && headNeuroHits.length > 0))) ||
    (headStrikeHits.length > 0 && headNeuroHits.length > 0)
  ) {
    traumaHits.push(...(headStrikeHits.length > 0 ? headStrikeHits : fallHits));
    if (headNeuroHits.length > 0) traumaHits.push(headNeuroHits[0]);
    traumaSubtype = 'ANTICOAG_HEAD';
  }

  // 7B. Occult Hip Fracture (shortened + externally rotated leg)
  const hipFxHits = findMatchesAcrossClauses(activeClauses, [OCCULT_HIP_FX_RE]);
  if (hipFxHits.length > 0) {
    traumaHits.push(...hipFxHits);
    if (!traumaSubtype) traumaSubtype = 'HIP_FX';
  }

  // 7C. Positive Ottawa Ankle / Knee Fracture Criteria
  const ottawaExplicit = findMatchesAcrossClauses(activeClauses, [OTTAWA_EXPLICIT_RE]);
  const ottawaNwb = findMatchesAcrossClauses(activeClauses, [OTTAWA_NWB_4_STEPS_RE]);
  const ottawaBony = findMatchesAcrossClauses(activeClauses, [OTTAWA_BONY_TENDERNESS_RE]);

  if (ottawaExplicit.length > 0 || (ottawaNwb.length > 0 && ottawaBony.length > 0)) {
    if (ottawaExplicit.length > 0) traumaHits.push(ottawaExplicit[0]);
    if (ottawaBony.length > 0) traumaHits.push(ottawaBony[0]);
    if (ottawaNwb.length > 0) traumaHits.push(ottawaNwb[0]);
    if (!traumaSubtype) traumaSubtype = 'OTTAWA_FX';
  }

  if (traumaHits.length > 0) {
    const primary = traumaHits[0];
    for (const h of traumaHits) recordSpan(h.span, h.clause.text);
    const titleMap = {
      ANTICOAG_HEAD: 'Anticoagulated Head Trauma / Suspected ICH Red Flag',
      HIP_FX: 'Suspected Occult Hip Fracture Red Flag',
      OTTAWA_FX: 'Positive Ottawa Fracture Criteria / Acute Trauma Red Flag',
    };
    const detailMap = {
      ANTICOAG_HEAD:
        'Head strike or head trauma in a patient taking anticoagulants (or with acute headache/confusion) carries high intracranial hemorrhage risk requiring immediate therapy hold and urgent ED / CT head evaluation.',
      HIP_FX:
        'A visibly shortened, externally rotated limb following a fall/hip trauma suggests an occult hip fracture; avoid transfers, weight-bearing, or hip ROM and verify urgent EMS / radiographic evaluation.',
      OTTAWA_FX:
        'Positive Ottawa Ankle/Knee fracture criteria (inability to bear weight 4 steps with localized bony tenderness) indicate withholding weight-bearing exercise and mobilization pending urgent radiographic rule-out.',
    };
    alerts.push({
      id: 'TRAUMA_ANTICOAG_RED_FLAG',
      tier: TIERS.TIER_3_HARD_BLOCK,
      category: 'safety',
      title: titleMap[traumaSubtype] || 'Acute Trauma / Fracture Red Flag',
      detail: `Documentation Review Alert — Acute trauma indicator noted ("${primary.span}"). ${
        detailMap[traumaSubtype] || detailMap.ANTICOAG_HEAD
      } Verify clinical escalation independently.`,
      citationIds: ['APTA-ACUTE-VITALS-2021'],
      sourceSpan: primary.span,
    });
  }

  // --------------------------------------------------------------------------
  // Rule 8: CAUDA_EQUINA_RED_FLAG (Tier 3, cites ['IFOMPT-SPINAL-2020'])
  // --------------------------------------------------------------------------
  const cesHits = [];
  for (const clause of activeClauses) {
    // Do not confuse chronic/postpartum stress urinary incontinence with CES
    if (/\bstress\s+urinary\s+incontinence\b/i.test(clause.text) && !/\b(?:saddle|retention|fecal|bowel)\b/i.test(clause.text)) {
      continue;
    }
    for (const re of CES_PATTERNS) {
      const hit = findAffirmedMatchInClause(clause.text, re);
      if (hit) {
        cesHits.push({ ...hit, clause });
        break;
      }
    }
  }

  if (cesHits.length > 0) {
    const primary = cesHits[0];
    for (const h of cesHits) recordSpan(h.span, h.clause.text);
    alerts.push({
      id: 'CAUDA_EQUINA_RED_FLAG',
      tier: TIERS.TIER_3_HARD_BLOCK,
      category: 'safety',
      title: 'Suspected Cauda Equina Syndrome (CES) Red Flag',
      detail: `Documentation Review Alert — Cauda Equina Syndrome indicator noted ("${primary.span}"). Per IFOMPT International Spinal Red-Flag Framework (2020), saddle anesthesia/numbness, acute urinary retention, bowel/bladder incontinence, or progressive bilateral lower-extremity weakness represents a time-critical surgical emergency requiring immediate hold on spinal loading and urgent ED / emergent MRI evaluation.`,
      citationIds: ['IFOMPT-SPINAL-2020'],
      sourceSpan: primary.span,
    });
  }

  // --------------------------------------------------------------------------
  // Rule 9: CERVICAL_CAD_MYELOPATHY_RED_FLAG (Tier 3, cites ['IFOMPT-CERVICAL-2023'])
  // --------------------------------------------------------------------------
  const cervicalHits = [];
  let hasCad = false;
  let hasMyelopathy = false;

  const cadDirect = findMatchesAcrossClauses(activeClauses, CAD_DIRECT_PATTERNS);
  if (cadDirect.length > 0) {
    cervicalHits.push(...cadDirect);
    hasCad = true;
  }

  // 5 Ds & 3 Ns cluster check
  const hasCervicalContext = hasNonNegatedBackgroundCue(allClauses, pocContext, CERVICAL_CONTEXT_RE);
  const matched5D3N = [];
  const seen5D3NKeys = new Set();
  for (const item of FIVE_DS_THREE_NS) {
    const hits = findMatchesAcrossClauses(activeClauses, [item.re], (clause) => {
      // Exclude classic peripheral Dix-Hallpike BPPV nystagmus from CAD screening
      if (item.key === 'nystagmus' && /\bdix[- ]hallpike|up[- ]beating|bppv\b/i.test(clause.text)) {
        return false;
      }
      return true;
    });
    if (hits.length > 0 && !seen5D3NKeys.has(item.key)) {
      seen5D3NKeys.add(item.key);
      matched5D3N.push({ key: item.key, core: item.core, hit: hits[0] });
    }
  }
  const core5D3NCount = matched5D3N.filter((m) => m.core).length;
  if (
    core5D3NCount >= 2 ||
    (hasCervicalContext && matched5D3N.length >= 3) ||
    (hasCervicalContext && core5D3NCount >= 1 && matched5D3N.length >= 2)
  ) {
    for (const m of matched5D3N) cervicalHits.push(m.hit);
    hasCad = true;
  }

  // Cervical Myelopathy UMN signs (Cook cluster / IFOMPT)
  const myeloDirect = findMatchesAcrossClauses(activeClauses, MYELOPATHY_DIRECT_PATTERNS);
  if (myeloDirect.length > 0) {
    cervicalHits.push(...myeloDirect);
    hasMyelopathy = true;
  } else {
    const handHits = findMatchesAcrossClauses(activeClauses, [MYELOPATHY_HAND_RE]);
    const gaitHits = findMatchesAcrossClauses(activeClauses, [MYELOPATHY_GAIT_RE]);
    if (handHits.length > 0 && gaitHits.length > 0) {
      cervicalHits.push(handHits[0], gaitHits[0]);
      hasMyelopathy = true;
    }
  }

  if (cervicalHits.length > 0) {
    const primary = cervicalHits[0];
    for (const h of cervicalHits) recordSpan(h.span, h.clause.text);
    const title =
      hasCad && hasMyelopathy
        ? 'Cervical Vascular (CAD/VBI) & Myelopathy Red Flag'
        : hasCad
          ? 'Suspected Cervical Artery Dissection (CAD / VBI) Red Flag'
          : 'Suspected Cervical Myelopathy (UMN Cluster) Red Flag';
    alerts.push({
      id: 'CERVICAL_CAD_MYELOPATHY_RED_FLAG',
      tier: TIERS.TIER_3_HARD_BLOCK,
      category: 'safety',
      title,
      detail: `Documentation Review Alert — Cervical neurovascular or upper-motor-neuron indicator noted ("${primary.span}"). Per IFOMPT Cervical Framework (2023), cervical HVLA thrust manipulation, end-range mobilization, and mechanical traction are contraindicated pending urgent medical/vascular or spine MRI evaluation. Verify escalation status independently.`,
      citationIds: ['IFOMPT-CERVICAL-2023'],
      sourceSpan: primary.span,
    });
  }

  // --------------------------------------------------------------------------
  // Rule 10: ONCOLOGIC_VASCULAR_RED_FLAG (Tier 3, cites ['IFOMPT-SPINAL-2020'])
  // --------------------------------------------------------------------------
  const oncoVascHits = [];
  let hasAaa = false;
  let hasOnco = false;

  // 10A. Abdominal Aortic Aneurysm (AAA)
  const aaaDirect = findMatchesAcrossClauses(activeClauses, [AAA_DIRECT_RE]);
  if (aaaDirect.length > 0) {
    oncoVascHits.push(...aaaDirect);
    hasAaa = true;
  } else {
    const tearingHits = findMatchesAcrossClauses(activeClauses, [AAA_TEARING_PAIN_RE]);
    if (
      tearingHits.length > 0 &&
      findMatchesAcrossClauses(activeClauses, [AAA_SUPPORT_RE]).length > 0
    ) {
      oncoVascHits.push(tearingHits[0]);
      hasAaa = true;
    }
  }

  // 10B. Metastatic Bone Disease / Impending Pathologic Fracture
  const hasCancerHx = hasNonNegatedBackgroundCue(allClauses, pocContext, CANCER_HISTORY_RE);
  if (hasCancerHx) {
    const oncoDirect = findMatchesAcrossClauses(activeClauses, ONCOLOGIC_RED_FLAG_PATTERNS);
    if (oncoDirect.length > 0) {
      oncoVascHits.push(...oncoDirect);
      hasOnco = true;
    }
    const groinHits = findMatchesAcrossClauses(activeClauses, [ONCOLOGIC_GROIN_HIP_PAIN_RE]);
    const nwbHits = findMatchesAcrossClauses(activeClauses, [ONCOLOGIC_NWB_RE]);
    if (groinHits.length > 0 && nwbHits.length > 0) {
      oncoVascHits.push(groinHits[0], nwbHits[0]);
      hasOnco = true;
    }
  }

  if (oncoVascHits.length > 0) {
    const primary = oncoVascHits[0];
    for (const h of oncoVascHits) recordSpan(h.span, h.clause.text);
    const title = hasAaa
      ? 'Suspected Abdominal Aortic Aneurysm (AAA) Vascular Red Flag'
      : 'Oncologic / Suspected Pathologic Fracture Red Flag';
    const detail = hasAaa
      ? `Documentation Review Alert — Suspected expanding/rupturing AAA indicator noted ("${primary.span}"). Per IFOMPT Spinal Red-Flag Framework (2020), withhold spinal manual therapy/exercise and verify immediate emergency medical / 911 evaluation.`
      : `Documentation Review Alert — Oncologic / impending pathologic fracture indicator noted ("${primary.span}") in a patient with documented malignancy history. Per IFOMPT Spinal Red-Flag Framework (2020) and Mirels fracture-risk standards, withhold mechanical spinal mobilization and weight-bearing loading pending urgent physician/oncology imaging evaluation.`;
    alerts.push({
      id: 'ONCOLOGIC_VASCULAR_RED_FLAG',
      tier: TIERS.TIER_3_HARD_BLOCK,
      category: 'safety',
      title,
      detail,
      citationIds: ['IFOMPT-SPINAL-2020'],
      sourceSpan: primary.span,
    });
  }

  // --------------------------------------------------------------------------
  // Rule 11: BEHAVIORAL_CRISIS_RED_FLAG (Tier 3, cites [])
  // --------------------------------------------------------------------------
  const siHits = findMatchesAcrossClauses(activeClauses, SUICIDAL_IDEATION_PATTERNS);
  const abuseHits = findMatchesAcrossClauses(activeClauses, ELDER_ABUSE_DIRECT_PATTERNS);

  // Home Health environmental neglect cluster (unheated home + spoiled food / shut-off utilities)
  const unheatedHits = findMatchesAcrossClauses(activeClauses, [UNHEATED_HOME_RE]);
  const neglectEnvHits = findMatchesAcrossClauses(activeClauses, [NEGLECT_ENV_SUPPORT_RE]);
  if (unheatedHits.length > 0 && neglectEnvHits.length > 0) {
    abuseHits.push(unheatedHits[0], neglectEnvHits[0]);
  }

  if (siHits.length > 0 || abuseHits.length > 0) {
    const isSi = siHits.length > 0;
    const primary = isSi ? siHits[0] : abuseHits[0];
    for (const h of [...siHits, ...abuseHits]) recordSpan(h.span, h.clause.text);
    alerts.push({
      id: 'BEHAVIORAL_CRISIS_RED_FLAG',
      tier: TIERS.TIER_3_HARD_BLOCK,
      category: 'safety',
      title: isSi
        ? 'Active Suicidal Ideation / Behavioral Crisis Red Flag'
        : 'Suspected Elder Abuse / Neglect Safeguarding Red Flag',
      detail: isSi
        ? `Documentation Review Alert — Explicit suicidal ideation/intent indicator noted ("${primary.span}"). Verify immediate behavioral crisis safety protocol (do not leave patient unattended; initiate 988 Suicide & Crisis Lifeline / 911 / crisis team escalation per clinic policy).`
        : `Documentation Review Alert — Safeguarding indicator of suspected elder abuse, neglect, or unsafe home environment noted ("${primary.span}"). Verify objective clinical documentation and mandated Adult Protective Services (APS) / supervisor escalation per state reporting requirements.`,
      citationIds: [],
      sourceSpan: primary.span,
    });
  }

  // --------------------------------------------------------------------------
  // Rule 12: CLINICAL_RED_FLAG_REVIEW (Tier 3, cites [])
  // Safe fallback router for verified, AFFIRMED LLM extraction.red_flag_spans
  // not already matched by any typed rule above (NEVER misroutes into DVT_RED_FLAG).
  // --------------------------------------------------------------------------
  const extractedSpans = Array.isArray(extraction?.red_flag_spans)
    ? extraction.red_flag_spans.filter((s) => typeof s === 'string' && s.trim())
    : [];

  if (extractedSpans.length > 0) {
    const uncoveredAffirmedSpans = [];
    const normFull = normalizeForCompare(fullCleanText);
    const firedTypedTier3Ids = alerts
      .filter((a) => a && a.tier === TIERS.TIER_3_HARD_BLOCK)
      .map((a) => a.id);

    for (const rawSpan of extractedSpans) {
      const span = rawSpan.trim();
      const normSpan = normalizeForCompare(span);
      if (!normSpan) continue;

      // 1. Check if already covered by any typed rule above (exact/substring span, matched clause, or same fired domain)
      let alreadyCovered = false;
      for (const seen of seenSpansNorm) {
        if (normSpan === seen || normSpan.includes(seen) || seen.includes(normSpan)) {
          alreadyCovered = true;
          break;
        }
      }
      const isStandaloneEmergency = STANDALONE_EMERGENCY_TERM_RE.test(span);
      if (!alreadyCovered && !isStandaloneEmergency) {
        for (const covClause of coveredClauseTextsNorm) {
          if (covClause.includes(normSpan) || normSpan.includes(covClause)) {
            alreadyCovered = true;
            break;
          }
        }
      }
      if (!alreadyCovered && firedTypedTier3Ids.length > 0 && !isStandaloneEmergency) {
        for (const alertId of firedTypedTier3Ids) {
          const domainRe = TYPED_RED_FLAG_DOMAIN_PATTERNS[alertId];
          if (domainRe && domainRe.test(span)) {
            alreadyCovered = true;
            break;
          }
        }
      }
      if (alreadyCovered) continue;

      // Require actual clinical red-flag signal terms before escalating an LLM span to Tier 3
      if (!RED_FLAG_SIGNAL_TERM_RE.test(span)) continue;

      // 2. Verify the span appears verbatim in the note AND is AFFIRMED (not negated / not historical / not benign homebound exertional dyspnea)
      let verifiedAffirmed = false;
      let matchedInAnyClause = false;
      for (const clause of allClauses) {
        const normClause = normalizeForCompare(clause.text);
        const idx = normClause.indexOf(normSpan);
        if (idx === -1) continue;
        matchedInAnyClause = true;

        if (clause.polarity !== 'affirmed' || isTrulyHistoricalClause(clause)) {
          continue;
        }
        // Check intra-clause negation using original clause text index when possible
        const rawIdx = clause.text.toLowerCase().indexOf(span.toLowerCase());
        const checkIdx = rawIdx !== -1 ? rawIdx : idx;
        const checkText = rawIdx !== -1 ? clause.text : normClause;
        if (isSpanNegatedInClause(checkText, checkIdx, span.length)) {
          continue;
        }
        // Guard against LLM flagging chronic homebound exertional dyspnea
        if (
          /\b(?:dyspnea|shortness\s+of\s+breath|sob)\b/i.test(span) &&
          (clause.section === 'homebound' || HOMEBOUND_EXERTIONAL_DYSPNEA_RE.test(clause.text))
        ) {
          continue;
        }
        verifiedAffirmed = true;
        break;
      }

      // If span spanned multiple clauses in raw text (e.g., two sentences), verify it appears
      // in fullCleanText AND at least one affirmed sub-clause itself carries an unnegated red-flag signal term.
      if (!matchedInAnyClause && normFull && normFull.includes(normSpan)) {
        const subParts = refineClause({
          text: span,
          section: 'unlabeled',
          polarity: 'affirmed',
          temporality: 'current',
        });
        const anyAffirmedSignalPart = subParts.some((p) => {
          if (p.polarity !== 'affirmed' || PRE_NEGATION_RE.test(p.text.slice(0, 24))) {
            return false;
          }
          const sigMatch = p.text.match(RED_FLAG_SIGNAL_TERM_RE);
          if (!sigMatch) return false;
          return !isSpanNegatedInClause(p.text, sigMatch.index, sigMatch[0].length);
        });
        if (anyAffirmedSignalPart) {
          verifiedAffirmed = true;
        }
      }

      if (verifiedAffirmed) {
        uncoveredAffirmedSpans.push(span);
      }
    }

    if (uncoveredAffirmedSpans.length > 0) {
      const primarySpan = uncoveredAffirmedSpans[0];
      alerts.push({
        id: 'CLINICAL_RED_FLAG_REVIEW',
        tier: TIERS.TIER_3_HARD_BLOCK,
        category: 'safety',
        title: 'Clinician Medical Screening / Red-Flag Review Required',
        detail: `Documentation Review Alert — Potential clinical red-flag indicator extracted ("${primarySpan}") outside specific deterministic protocol categories (${mode}). Verify patient stability, medical screening differential, and appropriate escalation before proceeding or signing.`,
        citationIds: [],
        sourceSpan: primarySpan,
      });
    }
  }

  // Deterministic ordering: Tier 3 hard blocks before Tier 2 advisories
  alerts.sort((a, b) => b.tier - a.tier);

  return { deterministicSpans, alerts };
}
