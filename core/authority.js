/**
 * ClinicalGuard Copilot — Deterministic Clinical Authority & Pipeline Orchestrator (v2)
 * Pure zero-dependency ES module (Node.js v26+ and modern browsers; zero Node-only imports).
 *
 * Frozen v2 Exports:
 *  - extractDeterministicLocal(redactedText, mode, pocContext, retrievedChunks)
 *  - evaluateClinicalNote({ noteText, mode, pocContext, corpus, extractionOverride, engineMode, tieChoiceCode, signoffMeta })
 *  - computeOverrideMetrics(events)
 *  - Helpers: extractTimedCptMinutes, extractUntimedAndFlaggedCodes, extractHomeHealthGCodes,
 *             extractVisitCount, extractDaysSincePtReassessment
 */

import {
  HOME_HEALTH_G_CODES,
  MODES,
  OVERRIDE_REASONS,
  RAG_ABSTENTION_THRESHOLD,
  TIER_META,
  TIERS,
  TIMED_CPT_CODES,
  UNTIMED_CPT_CODES,
  validateExtractionPayload,
  validateFhirR4Bundle,
} from './schemas.js';
import { scanAndRedactPhi, scanPocContext } from './phi_guard.js';
import { extractStructuredRom, parseClinicalDocument } from './clinical_parser.js';
import { analyzeClauses, isSpanNegatedInClause } from './clinical_context.js';
import { detectClinicalRedFlags } from './safety_engine.js';
import { evaluateLaterality } from './anatomy_graph.js';
import { isOutOfScopePrimaryRequest, retrieveGuidelines } from './rag_retriever.js';
import {
  buildFhirR4Bundle,
  calculateEightMinuteRule,
  calculateHomeHealthGCodeUnits,
  runClinicalRules,
  verifyGrounding,
} from './validators.js';

const TIMED_CPT_PAT = TIMED_CPT_CODES.join('|');
const UNTIMED_CPT_PAT = UNTIMED_CPT_CODES.join('|');
const HH_G_CODE_PAT = HOME_HEALTH_G_CODES.join('|');
const CPT_MOD_PAT = '(?:-(?:GP|GO|GN|CQ|CO|59|95|KX|XE|XP|XS|XU|GT|CR|GA|GY|GZ|25)){0,3}';

// ============================================================================
// 1. Linear-Time O(n) Billing & Visit / Reassessment Extractors
// ============================================================================

function ensureParsedDoc(docOrText) {
  if (docOrText && typeof docOrText === 'object' && typeof docOrText.cleanText === 'string') {
    return docOrText;
  }
  return parseClinicalDocument(typeof docOrText === 'string' ? docOrText : String(docOrText ?? ''));
}

function overlapsRange(ranges, start, end) {
  for (let i = 0; i < ranges.length; i += 1) {
    if (start < ranges[i][1] && end > ranges[i][0]) return true;
  }
  return false;
}

const TOTAL_TIME_PREFIX_RE =
  /\btotal[ \t]{1,2}(?:treatment|timed|visit|session|therapy|direct|appointment)?[ \t]{0,2}(?:time|minutes?|mins?|duration)[ \t]{0,3}[:=-]?[ \t]{0,3}$/i;

const ANY_FIVE_CHAR_CODE_RE = /\b(?:9\d{4}|G\d{4})\b/i;

function extractTimedCptsFromSegment(segText) {
  const matches = [];
  const usedRanges = [];
  const text = String(segText ?? '');
  if (!text) return matches;

  // Split by hard clause/line boundaries so numbers NEVER bleed across sentences/semicolons/newlines
  // Note: preserve offsets relative to segText by scanning line/semicolon chunks
  const chunkRe = /[^;\r\n]+/g;
  let chunkMatch;
  while ((chunkMatch = chunkRe.exec(text)) !== null) {
    const chunk = chunkMatch[0];
    const base = chunkMatch.index;

    // Pattern A: Parenthesized code followed by minutes — WebPT style: "Therapeutic Exercise (97110): 23 mins"
    const parenCodeFirstRe = new RegExp(
      `\\((?:CPT[ \\t]+)?(${TIMED_CPT_PAT})(?:${CPT_MOD_PAT})?\\)[ \\t]*(?:[:\\-]|x|for)?[ \\t]*(?:\\d{1,2}[ \\t]*(?:units?|u)[ \\t]*(?:[/,\\-(][ \\t]*)?)?(\\d{1,3})[ \\t]*(?:(?:minutes?|mins?)\\b|'(?!\\w)|(?<=\\d)m\\b)`,
      'gi'
    );
    let m;
    while ((m = parenCodeFirstRe.exec(chunk)) !== null) {
      const start = base + m.index;
      const end = start + m[0].length;
      if (overlapsRange(usedRanges, start, end)) continue;
      const code = m[1];
      const minutes = Number(m[2]);
      if (Number.isInteger(minutes) && minutes > 0 && minutes <= 240) {
        usedRanges.push([start, end]);
        matches.push({ index: start, code, minutes, source_quote: m[0].trim() });
      }
    }

    // Pattern B: Code before minutes — "97110: 23 min", "97110-GP: 23 mins", "CPT 97110 x 23 min",
    // "97110 - 23'", "97110 (2 units / 30 min)", "97110 (23 min)", "97110 15 min"
    const codeFirstRe = new RegExp(
      `\\b(?:CPT[ \\t]+)?(${TIMED_CPT_PAT})(?:${CPT_MOD_PAT})?\\b[ \\t]*(?:[:\\-(x][ \\t]*|[ \\t]+)(?:\\d{1,2}[ \\t]*(?:units?|u)[ \\t]*(?:[/,\\-(][ \\t]*)?)?(\\d{1,3})[ \\t]*(?:(?:minutes?|mins?)\\b|'(?!\\w)|(?<=\\d)m\\b)(?:[ \\t]*\\/[ \\t]*\\d{1,2}[ \\t]*(?:units?|u)\\b)?\\)?`,
      'gi'
    );
    while ((m = codeFirstRe.exec(chunk)) !== null) {
      const start = base + m.index;
      const end = start + m[0].length;
      if (overlapsRange(usedRanges, start, end)) continue;
      const code = m[1];
      const minutes = Number(m[2]);
      if (Number.isInteger(minutes) && minutes > 0 && minutes <= 240) {
        usedRanges.push([start, end]);
        matches.push({ index: start, code, minutes, source_quote: m[0].trim() });
      }
    }

    // Pattern B2: Code followed by short procedure description then minutes —
    // e.g., "97116 gait training (15 min)", "97140 manual therapy: 15 min", "97110-GP therapeutic exercise - 20 mins"
    const codeDescMinRe = new RegExp(
      `\\b(?:CPT[ \\t]+)?(${TIMED_CPT_PAT})(?:${CPT_MOD_PAT})?\\b[ \\t]+(?:(?!(?:9\\d{4}|G\\d{4})\\b)[A-Za-z/'-]{1,22}[ \\t]+){1,5}(?:\\([ \\t]*(?:\\d{1,2}[ \\t]*(?:units?|u)[ \\t]*(?:[/,\\-][ \\t]*)?)?(\\d{1,3})[ \\t]*(?:(?:minutes?|mins?)\\b|'(?!\\w)|(?<=\\d)m\\b)(?:[ \\t]*\\/[ \\t]*\\d{1,2}[ \\t]*(?:units?|u)\\b)?[ \\t]*\\)|(?:[:\\-]|x|for)[ \\t]*(\\d{1,3})[ \\t]*(?:(?:minutes?|mins?)\\b|'(?!\\w)|(?<=\\d)m\\b))`,
      'gi'
    );
    while ((m = codeDescMinRe.exec(chunk)) !== null) {
      const start = base + m.index;
      const end = start + m[0].length;
      if (overlapsRange(usedRanges, start, end)) continue;
      const code = m[1];
      const minutes = Number(m[2] ?? m[3]);
      if (Number.isInteger(minutes) && minutes > 0 && minutes <= 240) {
        usedRanges.push([start, end]);
        matches.push({ index: start, code, minutes, source_quote: m[0].trim() });
      }
    }

    // Pattern C: Minutes before code — "23 min 97110", "10m 97110", "23 minutes of therapeutic exercise (97110)"
    // Strictly linear-time O(n): lazy bounded word count (0..6 non-code words), NEVER crosses ',', '.', '(', ')', ';',
    // NEVER matches space-separated meters ("30 m") or distant compact meters ("30m during 97116"),
    // NEVER jumps over another CPT/untimed code, and NEVER consumes "Total treatment/timed time: 50 min"
    const minFirstRe = new RegExp(
      `\\b(\\d{1,3})(?:[ \\t]{0,2}(?:minutes?|mins?)\\b(?:[ \\t]+(?:(?!(?:9\\d{4}|G\\d{4})\\b)[A-Za-z0-9/'-]{1,22}[ \\t]+){0,6}?)?|m\\b[ \\t]+)\\(?(?:CPT[ \\t]+)?(${TIMED_CPT_PAT})(?:${CPT_MOD_PAT})?\\b\\)?`,
      'gi'
    );
    while ((m = minFirstRe.exec(chunk)) !== null) {
      const start = base + m.index;
      const end = start + m[0].length;
      if (overlapsRange(usedRanges, start, end)) continue;

      const full = m[0];
      const prefixBefore = chunk.slice(Math.max(0, m.index - 42), m.index);
      if (TOTAL_TIME_PREFIX_RE.test(prefixBefore)) continue;

      // Reject if there is a comma/period or another CPT/HCPCS code between minutes and target code
      const codeOffsetInMatch = full.lastIndexOf(m[2]);
      const between = full.slice(0, Math.max(0, codeOffsetInMatch));
      if (/[,.;]/.test(between)) continue;
      if (ANY_FIVE_CHAR_CODE_RE.test(between)) continue;
      if (/\btotal[ \t]+(?:treatment|timed|visit|session)\b/i.test(between)) continue;

      const minutes = Number(m[1]);
      const code = m[2];
      if (Number.isInteger(minutes) && minutes > 0 && minutes <= 240) {
        usedRanges.push([start, end]);
        matches.push({ index: start, code, minutes, source_quote: full.trim() });
      }
    }
  }

  matches.sort((a, b) => a.index - b.index);
  return matches;
}

/**
 * Linear-time O(n) timed CPT minute extractor supporting WebPT, modifiers, prime notation,
 * unit-paired parens, strict delimiter isolation, and inline-vs-summary-footer deduplication
 * (while preserving genuinely distinct split blocks inside the same section).
 *
 * @param {object|string} parsedDoc
 * @returns {Array<{ code: string, minutes: number, source_quote: string }>}
 */
export function extractTimedCptMinutes(parsedDoc) {
  const doc = ensureParsedDoc(parsedDoc);
  const segments =
    Array.isArray(doc.sectionOrder) && doc.sectionOrder.length > 0
      ? doc.sectionOrder
      : [{ section: 'unlabeled', text: doc.cleanText, startIndex: 0 }];

  const bodyEntries = [];
  const footerEntries = [];

  for (const seg of segments) {
    if (!seg || !seg.text || seg.section === 'pmh') continue;
    const isFooter =
      seg.section === 'billing' ||
      /^\s*(?:billing\s+summary|cpt\s+summary|total\s+cpt|charges\s+summary)\s*:/i.test(seg.text);

    const found = extractTimedCptsFromSegment(seg.text);
    for (const item of found) {
      const record = {
        absIndex: (seg.startIndex || 0) + item.index,
        code: item.code,
        minutes: item.minutes,
        source_quote: item.source_quote,
        section: seg.section || 'unlabeled',
      };
      if (isFooter) footerEntries.push(record);
      else bodyEntries.push(record);
    }
  }

  // Deduplicate summary-footer entries that repeat an exact (code, minutes) or exact code-sum from body
  // while keeping genuinely distinct split blocks inside the same section intact!
  const bodyByCode = new Map();
  for (const b of bodyEntries) {
    const arr = bodyByCode.get(b.code) || [];
    arr.push(b.minutes);
    bodyByCode.set(b.code, arr);
  }

  const keptFooter = [];
  for (const f of footerEntries) {
    const bodyMins = bodyByCode.get(f.code);
    if (!bodyMins || bodyMins.length === 0) {
      keptFooter.push(f);
      continue;
    }
    const bodySum = bodyMins.reduce((s, n) => s + n, 0);
    if (bodyMins.includes(f.minutes) || bodySum === f.minutes) {
      continue; // Duplicate summary repeat of inline documentation
    }
    keptFooter.push(f);
  }

  const combined = [...bodyEntries, ...keptFooter].sort((a, b) => a.absIndex - b.absIndex);
  return combined.map(({ code, minutes, source_quote }) => ({ code, minutes, source_quote }));
}

/**
 * Extracts untimed/service-based PT CPT/HCPCS codes (97161-97164, 97150, G0283, 97010, 97014)
 * and billing compliance flags (invalid 97014, bundled 97010, distinct-service modifiers).
 *
 * @param {object|string} parsedDoc
 */
export function extractUntimedAndFlaggedCodes(parsedDoc) {
  const doc = ensureParsedDoc(parsedDoc);
  const clauses = analyzeClauses(doc);
  const codeRe = new RegExp(`\\b(${UNTIMED_CPT_PAT})(?:${CPT_MOD_PAT})?\\b`, 'gi');

  const untimedCodes = [];
  const rawMatches = [];
  const seen = new Set();

  for (const c of clauses) {
    if (!c || c.section === 'pmh' || c.temporality === 'historical') continue;
    const text = String(c.text ?? '');
    codeRe.lastIndex = 0;
    let m;
    while ((m = codeRe.exec(text)) !== null) {
      if (isSpanNegatedInClause(text, m.index, m[0].length)) continue;
      const code = m[1].toUpperCase();
      if (!seen.has(code)) {
        seen.add(code);
        untimedCodes.push(code);
      }
      rawMatches.push({ code, source_quote: m[0].trim() });
    }
  }

  const hasDistinctServiceModifier =
    /(?:-(?:59|XU|XE|XP|XS)\b|\bmod(?:ifier)?[ \t]+(?:59|XU|XE|XP|XS)\b)/i.test(doc.cleanText);

  return {
    untimedCodes,
    has97014: untimedCodes.includes('97014'),
    has97010: untimedCodes.includes('97010'),
    hasEvalCode: untimedCodes.some((c) => ['97161', '97162', '97163', '97164'].includes(c)),
    hasDistinctServiceModifier,
    rawMatches,
  };
}

/**
 * Extracts Home Health HCPCS G-codes (G0151, G0157, G0159, G2168) with optional minutes.
 *
 * @param {object|string} parsedDoc
 * @returns {Array<{ code: string, minutes: number|null, source_quote: string }>}
 */
export function extractHomeHealthGCodes(parsedDoc) {
  const doc = ensureParsedDoc(parsedDoc);
  const text = doc.cleanText;
  const results = [];
  const usedRanges = [];
  if (!text) return results;

  const chunkRe = /[^;\r\n]+/g;
  let cm;
  while ((cm = chunkRe.exec(text)) !== null) {
    const chunk = cm[0];
    const base = cm.index;

    // Code before minutes: "G0151: 45 min", "G0159 (30 mins)", "G0151 - 3 units / 45 min"
    const codeFirstRe = new RegExp(
      `\\b(${HH_G_CODE_PAT})\\b[ \\t]*(?:[:\\-(x][ \\t]*|[ \\t]+)(?:\\d{1,2}[ \\t]*(?:units?|u)[ \\t]*(?:[/,\\-(][ \\t]*)?)?(\\d{1,3})[ \\t]*(?:(?:minutes?|mins?)\\b|'(?!\\w))\\)?`,
      'gi'
    );
    let m;
    while ((m = codeFirstRe.exec(chunk)) !== null) {
      const start = base + m.index;
      const end = start + m[0].length;
      if (overlapsRange(usedRanges, start, end)) continue;
      const mins = Number(m[2]);
      if (Number.isInteger(mins) && mins > 0 && mins <= 240) {
        usedRanges.push([start, end]);
        results.push({ index: start, code: m[1].toUpperCase(), minutes: mins, source_quote: m[0].trim() });
      }
    }

    // Minutes before code: "45 min G0151", "30 minutes skilled maintenance (G0159)"
    const minFirstRe = new RegExp(
      `\\b(\\d{1,3})[ \\t]{0,2}(?:minutes?|mins?)\\b(?:[ \\t]+(?:(?!(?:9\\d{4}|G\\d{4})\\b)[A-Za-z0-9/'-]{1,22}[ \\t]+){0,6}?)?\\(?(${HH_G_CODE_PAT})\\b\\)?`,
      'gi'
    );
    while ((m = minFirstRe.exec(chunk)) !== null) {
      const start = base + m.index;
      const end = start + m[0].length;
      if (overlapsRange(usedRanges, start, end)) continue;
      const mins = Number(m[1]);
      if (Number.isInteger(mins) && mins > 0 && mins <= 240) {
        usedRanges.push([start, end]);
        results.push({ index: start, code: m[2].toUpperCase(), minutes: mins, source_quote: m[0].trim() });
      }
    }

    // Bare G-code mention without explicit minutes
    const bareRe = new RegExp(`\\b(${HH_G_CODE_PAT})\\b`, 'gi');
    while ((m = bareRe.exec(chunk)) !== null) {
      const start = base + m.index;
      const end = start + m[0].length;
      if (overlapsRange(usedRanges, start, end)) continue;
      if (isSpanNegatedInClause(chunk, m.index, m[0].length)) continue;
      usedRanges.push([start, end]);
      results.push({ index: start, code: m[1].toUpperCase(), minutes: null, source_quote: m[0].trim() });
    }
  }

  results.sort((a, b) => a.index - b.index);
  return results.map(({ code, minutes, source_quote }) => ({ code, minutes, source_quote }));
}

/**
 * Linear-time O(n) visit-count extractor:
 * - Prioritizes explicit "visits since progress note/report" over episode totals ("Visit #12 of 18")
 * - Takes MAX across body vs forward-charted header when explicitly "since progress note"
 * - Zero nested quantifiers (eliminates O(n^3) ReDoS)
 *
 * @param {object|string} parsedDoc
 * @returns {number|null}
 */
export function extractVisitCount(parsedDoc) {
  const doc = ensureParsedDoc(parsedDoc);
  const text = doc.cleanText;
  if (!text) return null;

  // Priority 1: Explicit "since (last) progress note/report" or "Nth treatment day" — take MAX
  const sincePatterns = [
    /\bvisits?[ \t]{1,2}since[ \t]{1,2}(?:last[ \t]{1,2})?progress[ \t]{1,2}(?:note|report)[ \t]{0,3}[:=#-]?[ \t]{0,3}(\d{1,3})\b/gi,
    /\b(?:visit[ \t]{0,2}(?:#|no\.?|number)?[ \t]{0,2})?(\d{1,3})(?:st|nd|rd|th)?[ \t]{1,2}(?:visits?[ \t]{1,2})?since[ \t]{1,2}(?:last[ \t]{1,2})?progress[ \t]{1,2}(?:note|report)\b/gi,
    /\b(\d{1,3})(?:st|nd|rd|th)[ \t]{1,2}treatment[ \t]{1,2}day\b/gi,
  ];
  let maxSince = -1;
  for (const re of sincePatterns) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      const n = Number(m[1]);
      if (Number.isInteger(n) && n >= 0 && n <= 200 && n > maxSince) {
        maxSince = n;
      }
    }
  }
  if (maxSince >= 0) return maxSince;

  // Priority 2: Ordinal visit ("10th visit", "tenth visit")
  const ordRe = /\b(\d{1,3})(?:st|nd|rd|th)[ \t]{1,2}visit\b/gi;
  let maxOrd = -1;
  let om;
  while ((om = ordRe.exec(text)) !== null) {
    const n = Number(om[1]);
    if (Number.isInteger(n) && n >= 0 && n <= 200 && n > maxOrd) maxOrd = n;
  }
  if (maxOrd >= 0) return maxOrd;
  if (/\btenth[ \t]{1,2}(?:visit|treatment[ \t]{1,2}day)\b/i.test(text)) return 10;

  // Priority 3: "Visit #12 of 18" — only compute delta if a prior completed PR visit is noted
  const visitOfMatch = text.match(
    /\bvisit[ \t]{0,2}(?:#|number|no\.?)?[ \t]{0,2}(\d{1,3})[ \t]{1,2}of[ \t]{1,2}\d{1,3}\b/i
  );
  if (visitOfMatch) {
    const priorPrMatch = text.match(
      /\b(?:last[ \t]{1,2})?(?:PR|progress[ \t]{1,2}(?:note|report))(?:[ \t]{1,2}(?:completed|written|signed))?[ \t]{1,2}(?:on|at)[ \t]{1,2}visit[ \t]{0,2}#?(\d{1,3})\b/i
    );
    if (priorPrMatch) {
      const delta = Number(visitOfMatch[1]) - Number(priorPrMatch[1]);
      if (Number.isInteger(delta) && delta >= 0 && delta <= 200) return delta;
    }
    return null;
  }

  // Priority 4: Standalone visit number ("visit 4", "Visit #3")
  const genericRe = /\bvisit[ \t]{0,2}(?:count|#|number|no\.?)?[ \t]{0,2}[:=#]?[ \t]{0,2}(\d{1,3})\b/i;
  const gm = text.match(genericRe);
  if (gm) {
    const n = Number(gm[1]);
    if (Number.isInteger(n) && n >= 0 && n <= 200) return n;
  }

  return null;
}

/**
 * Extracts days elapsed since the last qualified PT Home Health functional reassessment
 * (42 CFR §409.44(c)(2)(i)(B) 30-calendar-day threshold).
 *
 * @param {object|string} parsedDoc
 * @returns {number|null}
 */
export function extractDaysSincePtReassessment(parsedDoc) {
  const doc = ensureParsedDoc(parsedDoc);
  const text = doc.cleanText;
  if (!text) return null;

  const patterns = [
    /\b(\d{1,3})[ \t]{1,2}days?[ \t]{1,2}since[ \t]{1,2}(?:last[ \t]{1,2})?(?:qualified[ \t]{1,2})?(?:pt|physical[ \t]{1,2}therap(?:y|ist))?[ \t]{0,2}(?:functional[ \t]{1,2})?re-?(?:assessment|evaluation)\b/gi,
    /\bdays?[ \t]{1,2}since[ \t]{1,2}(?:last[ \t]{1,2})?(?:qualified[ \t]{1,2})?(?:pt|physical[ \t]{1,2}therap(?:y|ist))?[ \t]{0,2}(?:functional[ \t]{1,2})?re-?(?:assessment|evaluation)[ \t]{0,3}[:=#-]?[ \t]{0,3}(\d{1,3})\b/gi,
    /\bday[ \t]{1,2}(\d{1,3})[ \t]{1,2}(?:since[ \t]{1,2}(?:last[ \t]{1,2})?(?:pt[ \t]{1,2})?re-?(?:assessment|eval)|(?:of[ \t]{1,2}(?:episode|cert(?:ification)?|soc))[ \t,;]{1,4}(?:without|no|pending|overdue)[^.\n]{0,40}re-?(?:assessment|eval))\b/gi,
  ];
  let maxDays = -1;
  for (const re of patterns) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      const n = Number(m[1]);
      if (Number.isInteger(n) && n >= 0 && n <= 365 && n > maxDays) {
        maxDays = n;
      }
    }
  }
  if (maxDays >= 0) return maxDays;

  // Fallback for Home Health episode/cert/PTA day markers (never matches POD / post-op days)
  const hhDayPatterns = [
    /\b(?:home[ \t]{1,2}health|episode|cert(?:ification)?|soc)[ \t]{1,2}day[ \t]{0,2}#?(\d{1,3})\b/gi,
    /\bday[ \t]{0,2}#?(\d{1,3})[ \t]{1,2}(?:(?:of|into)[ \t]{1,2}(?:the[ \t]{1,2})?(?:episode|cert(?:ification)?|soc|care)|(?:pta|lpta)[ \t]{1,2}(?:visit|note|treatment))\b/gi,
  ];
  let episodeDay = -1;
  for (const re of hhDayPatterns) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      const n = Number(m[1]);
      if (Number.isInteger(n) && n >= 0 && n <= 365 && n > episodeDay) {
        episodeDay = n;
      }
    }
  }
  if (episodeDay >= 0) {
    const priorReassess = text.match(
      /\b(?:last[ \t]{1,2})?(?:qualified[ \t]{1,2})?(?:pt[ \t]{1,2})?(?:functional[ \t]{1,2})?re-?(?:assessment|evaluation)[ \t]{1,2}(?:completed|performed|signed|done)?[ \t]{0,2}(?:on|at)[ \t]{1,2}day[ \t]{0,2}#?(\d{1,3})\b/i
    );
    if (priorReassess) {
      const delta = episodeDay - Number(priorReassess[1]);
      if (Number.isInteger(delta) && delta >= 0 && delta <= 365) return delta;
    }
    return episodeDay;
  }

  return null;
}

// ============================================================================
// 2. Upgraded Homebound Evidence, Skilled Cues & Proposed Interventions
// ============================================================================

function extractHomeboundEvidence(analyzedClauses, _parsedDoc) {
  let criteria_1_span = null;
  let criteria_2_span = null;
  let contradiction_span = null;

  const c1DeviceRe =
    /\b(?:assistive\s+device|front[\s-]?wheeled\s+(?:rolling\s+)?walker|rolling\s+walker|wheeled\s+walker|\bfww\b|\brw\b|single[\s-]?point\s+cane|quad\s+cane|\bspc\b|walker|cane|wheelchair|\bwc\b|crutches|two[\s-]?person\s+assist|physical\s+assist(?:ance)?|stand[\s-]?by\s+assist|\bsba\b|contact\s+guard\s+assist|\bcga\b|\bmin(?:imal)?\s*a(?:ssist)?\b|\bmod(?:erate)?\s*a(?:ssist)?\b|\bmax(?:imal)?\s*a(?:ssist)?\b|assist(?:ance)?\s+of\s+(?:caregiver|spouse|wife|husband|daughter|son|family|another)|requires?\s+(?:assistance|assist)\s+(?:of\s+another\s+)?to\s+leave|needs?\s+(?:help|assistance)\s+to\s+exit|special\s+transportation)\b/i;

  const c1MedicalContraRe =
    /\b(?:medically?\s+contraindicated(?:\s+to\s+leave)?|medical\s+contraindication(?:\s+to\s+leaving)?|severe\s+neutropenia|neutropeni[ac]|immunocompromised|strict\s+(?:isolation|quarantine|post[\s-]?op\s+bedrest|bedrest|nwb\s+confinement)|dementia\s+(?:with\s+)?(?:wandering|elopement)|(?:wandering|elopement)\s+risk|psychiatric\s+(?:safety\s+risk|refusal\s+to\s+leave)|unsafe\s+to\s+leave\s+(?:home\s+)?unattended|confined\s+by\s+medical\s+order)\b/i;

  const c2Re =
    /\b(?:considerable\s+and\s+taxing(?:\s+effort)?|taxing\s+effort|normal\s+inability\s+to\s+leave(?:\s+(?:the\s+)?home)?|normally\s+unable\s+to\s+leave|unable\s+to\s+leave\s+(?:the\s+)?home(?:\s+without)?|rarely\s+leaves\s+(?:the\s+)?home|infrequent(?:ly)?\s+leaves\s+(?:the\s+)?home|leaves?\s+(?:the\s+)?home\s+(?:only\s+)?for\s+(?:medical|doctor|md|dialysis|healthcare)|medical\s+appointments?\s+only|absences?\s+from\s+(?:the\s+)?home\s+(?:are\s+)?infrequent)\b/i;

  const noTaxingContraRe =
    /\b(?:no\s+taxing\s+effort|(?:does|did)\s+not\s+require\s+(?:a\s+)?(?:considerable\s+and\s+)?taxing\s+effort|without\s+(?:any\s+)?taxing\s+effort|leaves?\s+(?:the\s+)?home\s+(?:easily|freely|regularly|daily|frequently|without\s+(?:difficulty|taxing\s+effort|assistance)))\b/i;

  const indepDrivingContraRe =
    /\b(?:drives?\s+(?:self|himself|herself|themselves|independently|daily|regularly|weekly|around\s+town|\d+\s+miles?|to\s+(?:the\s+)?(?:grocery|store|salon|gym|mall|errands?|work|golf|restaurant|friends?))|drove\s+(?:self|himself|herself|themselves|independently|\d+\s+miles?)|independent(?:ly)?\s+driving)\b/i;

  const regularOutingContraRe =
    /\b(?:walks?\s+(?:\d+(?:\.\d+)?\s*(?:miles?|mi\b)|over\s+a\s+mile|a\s+mile)\s+(?:daily|every\s+day|regularly|without\s+(?:an?\s+)?assistive\s+device)|takes?\s+(?:the\s+)?(?:city\s+)?bus\s+(?:downtown|regularly|daily|independently)|shops?\s+at\s+(?:costco|walmart|target|the\s+grocery|grocery\s+store|the\s+mall)\s+(?:independently|regularly|weekly|without)|(?:grocery\s+(?:store|shopping)|shopping\s+(?:mall|trip)|errands?)\s+(?:independently|twice\s+(?:a|this)\s+week|weekly|regularly|without\s+assistance)|(?:attends?|goes?\s+to)\s+(?:the\s+)?(?:gym|yoga|pilates|fitness\s+class|golf(?:ing)?)(?:\s+(?:regularly|weekly|\d+x|daily|independently))?|(?:regularly|frequently|independently)\s+(?:plays?\s+golf|golfing|attends?\s+gym|dines?\s+out|travels?|runs?\s+errands?)|gym\s+membership|traveling\s+independently|left\s+home\s+without\s+assistance)\b/i;

  const salonFrequentIndepRe =
    /\b(?:hair\s+salon|beauty\s+(?:salon|shop)|barber(?:\s+shop)?|restaurant)\b/i;
  const permittedOutingRe =
    /\b(?:church|synagogue|mosque|temple|religious\s+service|adult\s+day\s+care|wedding|funeral|graduation|family\s+reunion|dialysis|chemotherapy|radiation|wound\s+clinic|doctor'?s?\s+office|medical\s+(?:appointment|care|treatment))\b/i;
  const assistedOrInfrequentRe =
    /\b(?:occasional(?:ly)?|infrequent(?:ly)?|brief(?:ly)?|one[\s-]?time|rare(?:ly)?|accompanied|driven\s+by|taken\s+by|transported\s+by|wheelchair|walker|with\s+(?:spouse|wife|husband|daughter|son|family|caregiver|assist)|taxing\s+effort)\b/i;

  const list = Array.isArray(analyzedClauses) ? analyzedClauses : [];
  for (const clause of list) {
    if (!clause || clause.section === 'pmh' || clause.temporality === 'historical') continue;
    const text = String(clause.text ?? '').trim();
    if (!text) continue;

    // 1. Explicit negated taxing effort contradiction (evaluated even when polarity === 'negated')
    if (
      !contradiction_span &&
      clause.temporality !== 'plan_or_goal' &&
      clause.experiencer !== 'caregiver' &&
      noTaxingContraRe.test(text)
    ) {
      contradiction_span = text;
      continue;
    }

    // 2. Non-homebound independent activity contradictions (respects CMS Ch. 7 §30.1.1)
    if (
      !contradiction_span &&
      clause.polarity === 'affirmed' &&
      clause.temporality !== 'plan_or_goal' &&
      clause.experiencer !== 'caregiver'
    ) {
      const dm = text.match(indepDrivingContraRe);
      if (dm && !isSpanNegatedInClause(text, dm.index, dm[0].length)) {
        contradiction_span = text;
        continue;
      }

      const rm = text.match(regularOutingContraRe);
      if (rm && !isSpanNegatedInClause(text, rm.index, rm[0].length) && !permittedOutingRe.test(text)) {
        contradiction_span = text;
        continue;
      }

      const sm = text.match(salonFrequentIndepRe);
      if (
        sm &&
        !isSpanNegatedInClause(text, sm.index, sm[0].length) &&
        !permittedOutingRe.test(text) &&
        !assistedOrInfrequentRe.test(text) &&
        /\b(?:independently|without\s+assistance|twice|weekly|regularly|daily|drove|drives)\b/i.test(
          text
        )
      ) {
        contradiction_span = text;
        continue;
      }
    }

    if (clause.temporality === 'plan_or_goal') continue;

    // 3. Criterion 1 — Path A (device/assist/special transport) OR Path B (medical contraindication)
    if (!criteria_1_span) {
      const m1a = text.match(c1DeviceRe);
      if (m1a && !isSpanNegatedInClause(text, m1a.index, m1a[0].length)) {
        const before = text.slice(Math.max(0, m1a.index - 36), m1a.index);
        const isWithoutDevice =
          /\b(?:without|w\/o|no|independent(?:ly)?\s+(?:of|without)|does\s+not\s+(?:use|require|need))\s+(?:an?\s+)?$/i.test(
            before
          );
        if (!isWithoutDevice) {
          criteria_1_span = text;
        }
      }
      if (!criteria_1_span) {
        const m1b = text.match(c1MedicalContraRe);
        if (
          m1b &&
          clause.polarity === 'affirmed' &&
          !isSpanNegatedInClause(text, m1b.index, m1b[0].length)
        ) {
          criteria_1_span = text;
        }
      }
    }

    // 4. Criterion 2 — affirmed only; rejects bare conclusionary "homebound status confirmed" and exercise "short duration"
    if (!criteria_2_span && clause.polarity === 'affirmed') {
      const m2 = text.match(c2Re);
      if (m2 && !isSpanNegatedInClause(text, m2.index, m2[0].length)) {
        criteria_2_span = text;
      }
    }
  }

  return { criteria_1_span, criteria_2_span, contradiction_span };
}

const SKILLED_CUE_RE =
  /\b(?:verbal\s+cues?|tactile\s+cues?|manual\s+cues?|clinician\s+cueing|scapular\s+cueing|cueing|neuromuscular\s+re[\s-]?ed|dynamic\s+weight\s+shift|postural\s+correction|eccentric\s+(?:control|loading)|joint\s+mobiliz\w*|soft\s+tissue\s+mobiliz\w*|patellar\s+(?:mobiliz\w*|glide)|capsule\s+glide|gait\s+(?:deviation|mechanics|asymmetry)|progressed\s+(?:resistance|load|rep|weight|difficulty|balance|dynamic)|progressed[^.;\n]{0,40}\b(?:lbs?|pounds?|kg|weight|resistance|load)\b|modified\s+(?:task|exercise|activity|weight[\s-]?bearing)|(?:safe\s+)?(?:bathroom\s+|stair\s+|curb\s+)?transfer\s+modification|weight[\s-]?bearing\s+modification|assessed\s+(?:response|pain|fatigue|vitals|tolerance)|vitals\s+assessed|clinical\s+decision|skilled\s+(?:guard(?:ing)?|instruction|progression|intervention|assessment|gait|balance|transfer|maintenance|cueing)|facilitation|manual\s+guidance|biofeedback|precaution\s+(?:re[\s-]?)?education|weight[\s-]?shift\s+progression|perturbation|prevent\s+(?:contractures?|falls?|decline|extensor\s+lag|dynamic\s+knee\s+valgus)|slow(?:ing)?\s+(?:functional\s+)?decline|fluctuating\s+rigidity|maintenance\s+(?:program|therapy|thresholds?)|safety\s+guarding|jimmo|freezing\s+of\s+gait|spasticity\s+management|uhthoff|o2\s+recovery|pursed[\s-]?lip\s+breathing|throw\s+rugs?|fall[\s-]?hazard|nightlights?|grab\s+bars?|raised\s+toilet|sliding\s+board|hoyer\s+lift|caregiver\s+(?:training|instruction|education)|borg\s+rpe|energy\s+conservation|orthostatic|held\s+all\s+lower[\s-]?extremity|exercise\s+held|elevated\s+limb\s+in\s+neutral|\bstm\b|\bnmes\b|\bpnf\b|\btke\b|\bvmo\b|\bhvla\b|\bmwm\b|\bmet\b|mckenzie|\breil\b|centralization|nerve\s+glid(?:e|es|ing)|trendelenburg|reduced\s+assist[^.;\n]{0,30}\b(?:moda|mina|maxa|cga|sba)\b|cooling\s+vest|dry\s+needling|\bbfr\b|blood\s+flow\s+restriction)\b/i;

// Manual mobilization grades strictly require mobiliz/glide/thrust/manip/Maitland/PA context
// (guards "Grade 2 ankle sprain" and "Grade 3 Ashworth" from false positives!)
const MANUAL_GRADE_MOB_RE =
  /\bgrade\s+(?:i{1,3}|iv|v|[1-5])(?:[\s-](?:i{1,3}|iv|v|[1-5]))?\s+(?:[a-z/-]+\s+){0,4}(?:mobiliz\w*|glide\w*|thrust|manip\w*|pa\b|oscillat\w*)|\b(?:mobiliz\w*|glide\w*|maitland|pa\b)\s+(?:[a-z/-]+\s+){0,3}grade\s+(?:i{1,3}|iv|v|[1-5])\b/i;

const BARE_PLAN_SKILLED_BOILERPLATE_RE =
  /^\s*(?:continue|resume|will\s+continue|plan\s+to\s+continue)\s+(?:skilled\s+)?(?:home\s+health\s+)?(?:pt|physical\s+therapy|therapy|interventions?|care|visits?|services?)(?:\s+\d+\s*x\s*\/?\s*(?:wk|week|mo|month)?)?\.?\s*$/i;

function extractSkilledCues(analyzedClauses) {
  const cues = [];
  const seen = new Set();
  const list = Array.isArray(analyzedClauses) ? analyzedClauses : [];

  for (const clause of list) {
    if (
      !clause ||
      clause.section === 'pmh' ||
      clause.section === 'billing' ||
      clause.temporality === 'historical'
    ) {
      continue;
    }
    const text = String(clause.text ?? '').trim();
    if (!text || BARE_PLAN_SKILLED_BOILERPLATE_RE.test(text)) continue;

    const hasCue =
      SKILLED_CUE_RE.test(text) ||
      MANUAL_GRADE_MOB_RE.test(text) ||
      (/\bspo2\b/i.test(text) &&
        /\b(?:titrat\w*|pacing|recovery|monitor\w*|supplemental\s+o2)\b/i.test(text));

    if (hasCue) {
      const key = text.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        cues.push(text);
      }
    }
  }
  return cues;
}

function extractProposedInterventions(parsedDoc, analyzedClauses) {
  const interventions = [];
  const seen = new Set();
  const add = (val) => {
    const clean = String(val ?? '').trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      interventions.push(clean);
    }
  };

  const text = parsedDoc.cleanText || '';
  const list = Array.isArray(analyzedClauses) ? analyzedClauses : [];

  // 1. Capture Plan / Proposed section clauses
  for (const c of list) {
    if (c && c.section === 'plan' && c.text) {
      add(c.text);
    }
  }

  // 2. Capture high-signal intervention phrases across non-PMH, non-negated clauses
  const phraseRe =
    /\b(?:deep\s+(?:hip\s+flexion(?:\s+stretch)?|squats?(?:\s+progression)?)|low\s+(?:chair|stool|toilet|sofa|couch)(?:\s+(?:transfer|sit[\s-]to[\s-]stand))?|hip\s+flex(?:ion|ed|ing)?(?:\s+stretch|\s+exercise)?\s*(?:to|at|past|over|above|>)?\s*\d{2,3}\s*(?:°|deg(?:rees?)?)?|cross(?:ing|ed)?\s+legs?|adduct(?:ion|ed|ing)?\s+past\s+midline|hip\s+internal\s+rotation|quad\s+sets?|heel\s+slides?|step[\s-]?ups?|sit[\s-]?to[\s-]?stands?|stair\s+training|balance\s+training|gait\s+training|manual\s+therapy|therapeutic\s+exercise|therapeutic\s+activit(?:y|ies))\b/gi;

  for (const c of list) {
    if (
      !c ||
      c.section === 'pmh' ||
      c.section === 'objective' ||
      c.temporality === 'historical' ||
      c.experiencer !== 'patient_involved'
    ) {
      continue;
    }
    const cText = String(c.text ?? '');
    phraseRe.lastIndex = 0;
    let pm;
    while ((pm = phraseRe.exec(cText)) !== null) {
      if (!isSpanNegatedInClause(cText, pm.index, pm[0].length)) {
        add(pm[0]);
      }
    }
    const hm = cText.match(/\b(?:deep\s+squat|low\s+chair|low\s+stool|low\s+toilet|low\s+sofa)\b/i);
    if (hm && !isSpanNegatedInClause(cText, hm.index, hm[0].length)) {
      add(cText);
    }
  }

  // Fallback for unstructured single-line Plan: / Proposed: headers if not in clauses
  if (interventions.length === 0) {
    const sectionMatches = text.matchAll(/\b(?:Plan|Proposed|Interventions?)\s*:\s*([^\n]+)/gi);
    for (const m of sectionMatches) {
      if (m[1].trim()) add(m[1].trim());
    }
  }

  return interventions;
}

// ============================================================================
// 3. Deterministic Local Clinical Extractor
// ============================================================================

/**
 * Deterministic local clinical extractor producing a strict schema-valid
 * `extract_clinical_bundle` payload from redacted note text.
 *
 * @param {string} redactedText
 * @param {string} [mode=MODES.OUTPATIENT_ORTHO]
 * @param {object} [pocContext={}]
 * @param {Array<object>} [retrievedChunks=[]]
 * @param {object|null} [preParsedDoc=null]
 * @param {Array<object>|null} [preAnalyzedClauses=null]
 */
export function extractDeterministicLocal(
  redactedText,
  mode = MODES.OUTPATIENT_ORTHO,
  pocContext = {},
  retrievedChunks = [],
  preParsedDoc = null,
  preAnalyzedClauses = null
) {
  const text = typeof redactedText === 'string' ? redactedText : String(redactedText ?? '');
  const normalizedMode =
    mode === MODES.HOME_HEALTH_OASIS ? MODES.HOME_HEALTH_OASIS : MODES.OUTPATIENT_ORTHO;

  const doc = preParsedDoc || parseClinicalDocument(text);
  const clauses =
    Array.isArray(preAnalyzedClauses) && preAnalyzedClauses.length > 0
      ? preAnalyzedClauses
      : analyzeClauses(doc);

  const abstain = isOutOfScopePrimaryRequest(text);

  const statedRom = extractStructuredRom(doc);
  const laterality = evaluateLaterality(doc, clauses, pocContext, { stated_rom: statedRom });
  const safety = detectClinicalRedFlags(doc, clauses, pocContext, null, normalizedMode);

  const cited_chunk_ids = abstain
    ? []
    : (Array.isArray(retrievedChunks) ? retrievedChunks : [])
        .filter((c) => c && typeof c.id === 'string' && (c.score ?? 1) >= RAG_ABSTENTION_THRESHOLD)
        .map((c) => c.id);

  const hhGCodes =
    normalizedMode === MODES.HOME_HEALTH_OASIS ? extractHomeHealthGCodes(doc) : [];
  const daysSinceReassess =
    normalizedMode === MODES.HOME_HEALTH_OASIS ? extractDaysSincePtReassessment(doc) : null;

  const payload = {
    tool: 'extract_clinical_bundle',
    mode: normalizedMode,
    extracted_side: laterality.extractedSide || 'unclear',
    stated_rom: statedRom,
    timed_cpt_minutes: extractTimedCptMinutes(doc),
    visits_since_progress_note: extractVisitCount(doc),
    ...(daysSinceReassess !== null ? { days_since_pt_reassessment: daysSinceReassess } : {}),
    ...(hhGCodes.length > 0 ? { home_health_g_codes: hhGCodes } : {}),
    homebound_evidence:
      normalizedMode === MODES.HOME_HEALTH_OASIS
        ? extractHomeboundEvidence(clauses, doc)
        : { criteria_1_span: null, criteria_2_span: null, contradiction_span: null },
    skilled_cue_spans: extractSkilledCues(clauses),
    proposed_interventions: extractProposedInterventions(doc, clauses),
    red_flag_spans: safety.deterministicSpans,
    cited_chunk_ids: [...new Set(cited_chunk_ids)],
    abstain,
    abstain_reason: abstain ? 'INSUFFICIENT_GUIDELINE_SUPPORT' : null,
  };

  return payload;
}

// ============================================================================
// 4. Full Local Zero-PHI Evaluation Pipeline Orchestrator
// ============================================================================

/**
 * Orchestrates the full local zero-PHI ClinicalGuard v2 evaluation pipeline.
 */
export function evaluateClinicalNote(opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const {
    noteText = '',
    mode = MODES.OUTPATIENT_ORTHO,
    pocContext = {},
    corpus = [],
    extractionOverride = null,
    engineMode = 'deterministic_local',
    tieChoiceCode = null,
    signoffMeta = null,
  } = safeOpts;

  const normalizedMode =
    mode === MODES.HOME_HEALTH_OASIS ? MODES.HOME_HEALTH_OASIS : MODES.OUTPATIENT_ORTHO;

  // 1. Local PHI detection & redaction across BOTH noteText AND pocContext
  const notePhi = scanAndRedactPhi(noteText);
  const pocPhi = scanPocContext(pocContext);
  const combinedPhiFindings = [...notePhi.findings, ...pocPhi.findings];
  const phiCheck = {
    hasPhi: notePhi.hasPhi || pocPhi.hasPhi,
    blocked: notePhi.blocked || pocPhi.blocked,
    findings: combinedPhiFindings,
    noteFindings: notePhi.findings,
    pocFindings: pocPhi.findings,
    redactedText: notePhi.redactedText,
    redactedPocContext: pocPhi.redactedPocContext,
  };

  const safePocContext = pocPhi.redactedPocContext;

  // 2. Single-pass clinical document parsing & ConText/NegEx clause analysis
  const parsedDoc = parseClinicalDocument(phiCheck.redactedText);
  const analyzedClauses = analyzeClauses(parsedDoc);

  // 3. Lexical BM25F RAG retrieval against redacted text
  const rag = retrieveGuidelines(phiCheck.redactedText, corpus, { mode: normalizedMode });

  // 4. Extraction (override or deterministic local)
  const extraction =
    extractionOverride ??
    extractDeterministicLocal(
      phiCheck.redactedText,
      normalizedMode,
      safePocContext,
      rag.chunks,
      parsedDoc,
      analyzedClauses
    );

  // 5. Strict extraction schema validation
  const schemaValidation = validateExtractionPayload(extraction);

  // 6. Verbatim grounding, polarity & citation verification (BEFORE billing math!)
  const grounding = verifyGrounding(
    extraction,
    phiCheck.redactedText,
    rag.chunks,
    parsedDoc,
    analyzedClauses,
    normalizedMode
  );

  // 7. Deterministic billing math (ONLY grounded timed CPT entries feed 8-Minute Rule & FHIR!)
  const groundedCptEntries = Array.isArray(grounding?.verifiedCptMinutes)
    ? grounding.verifiedCptMinutes.filter((c) => c && c.grounded)
    : [];
  const billing = calculateEightMinuteRule(groundedCptEntries, tieChoiceCode);

  const hhGCodesInput =
    normalizedMode === MODES.HOME_HEALTH_OASIS
      ? Array.isArray(extraction?.home_health_g_codes)
        ? extraction.home_health_g_codes
        : extractHomeHealthGCodes(parsedDoc)
      : [];
  const hhBilling = calculateHomeHealthGCodeUnits(hhGCodesInput);

  // 8. Unified deterministic safety, compliance, grounding, and billing rules
  // (includes SCHEMA_VALIDATION_ERROR inside runClinicalRules before CLINICAL_DRAFT_GROUNDED)
  const findings = runClinicalRules({
    extraction,
    redactedText: phiCheck.redactedText,
    mode: normalizedMode,
    pocContext: safePocContext,
    billing,
    hhBilling,
    rag,
    phiCheck,
    grounding,
    parsedDoc,
    analyzedClauses,
    schemaValidation,
  });

  // 9. HL7 FHIR R4 Bundle assembly & strict conformance validation
  const fhirBundle = buildFhirR4Bundle({
    mode: normalizedMode,
    extraction,
    billing,
    hhBilling,
    findings,
    grounding,
    pocContext: safePocContext,
    signoffMeta,
  });
  const fhirValidation = validateFhirR4Bundle(fhirBundle);

  // 10. Overall tier & status
  const overallTier =
    findings.length > 0 ? Math.max(...findings.map((f) => f.tier)) : TIERS.TIER_1_AUTO_DRAFT;
  const overallStatus = TIER_META[overallTier].status;

  return {
    mode: normalizedMode,
    engineMode,
    overallTier,
    overallStatus,
    tierMeta: TIER_META[overallTier],
    phiCheck,
    rag,
    extraction,
    schemaValidation,
    billing,
    hhBilling,
    grounding,
    findings,
    fhirBundle,
    fhirValidation,
  };
}

// ============================================================================
// 5. Clinician Override Telemetry Metrics
// ============================================================================

/**
 * Computes clinician override telemetry metrics across review events.
 * Uses prototype-free Object.create(null) for reasonBreakdown and counts only valid event objects.
 *
 * @param {Array<object>} [events=[]]
 */
export function computeOverrideMetrics(events = []) {
  const list = Array.isArray(events) ? events : [];
  let validEventCount = 0;
  let approveCount = 0;
  let editCount = 0;
  let overrideCount = 0;
  let hardBlockCatchCount = 0;
  let reviewSecSum = 0;
  let reviewSecCount = 0;

  const reasonBreakdown = Object.create(null);
  for (const r of OVERRIDE_REASONS) {
    reasonBreakdown[r.id] = 0;
  }

  for (const ev of list) {
    if (!ev || typeof ev !== 'object' || Array.isArray(ev)) continue;
    validEventCount += 1;

    const action = ev.action || ev.actionType;
    if (action === 'approve') approveCount += 1;
    else if (action === 'edit') editCount += 1;
    else if (action === 'override') overrideCount += 1;

    if (
      ev.overallTier === TIERS.TIER_3_HARD_BLOCK ||
      ev.tier === TIERS.TIER_3_HARD_BLOCK ||
      ev.wasHardBlock === true ||
      ev.hadHardBlock === true ||
      ev.hardBlockCaught === true
    ) {
      hardBlockCatchCount += 1;
    }

    const sec =
      typeof ev.reviewSec === 'number'
        ? ev.reviewSec
        : typeof ev.reviewSeconds === 'number'
          ? ev.reviewSeconds
          : typeof ev.durationSec === 'number'
            ? ev.durationSec
            : typeof ev.reviewMs === 'number'
              ? ev.reviewMs / 1000
              : null;

    if (sec !== null && Number.isFinite(sec) && sec >= 0) {
      reviewSecSum += sec;
      reviewSecCount += 1;
    }

    const reason = ev.reason || ev.overrideReason;
    if (typeof reason === 'string' && reason.trim()) {
      const key = reason.trim();
      reasonBreakdown[key] = (reasonBreakdown[key] || 0) + 1;
    }
  }

  const totalReviews = validEventCount;
  const overrideRatePct =
    totalReviews === 0 ? 0 : Number(((overrideCount / totalReviews) * 100).toFixed(1));
  const avgReviewSec =
    reviewSecCount === 0 ? 0 : Number((reviewSecSum / reviewSecCount).toFixed(1));

  return {
    totalReviews,
    approveCount,
    editCount,
    overrideCount,
    overrideRatePct,
    hardBlockCatchCount,
    avgReviewSec,
    reasonBreakdown,
  };
}
