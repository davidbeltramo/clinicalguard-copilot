/**
 * ClinicalGuard Copilot — Deterministic Billing, Grounding, Safety Rules & HL7 FHIR R4 Builders (v2)
 * Pure zero-dependency ES module (Node.js v26+ and modern browsers; zero Node-only imports).
 *
 * Frozen v2 Exports:
 *  - deterministicUuidV4(seedString)
 *  - calculateEightMinuteRule(timedCptMinutes, tieChoiceCode = null)
 *  - calculateHomeHealthGCodeUnits(gCodeMinutes)
 *  - verifyGrounding(extraction, redactedText, retrievedChunks, parsedDoc, analyzedClauses)
 *  - runClinicalRules({ extraction, redactedText, mode, pocContext, billing, hhBilling, rag, phiCheck, grounding, parsedDoc, analyzedClauses, schemaValidation })
 *  - buildFhirR4Bundle({ mode, extraction, billing, hhBilling, findings, grounding, pocContext, signoffMeta })
 */

import {
  CPT_DESCRIPTIONS,
  CPT_MUE_LIMITS,
  HOME_HEALTH_G_CODES,
  MODES,
  RAG_ABSTENTION_THRESHOLD,
  TIERS,
  TIMED_CPT_CODES,
  UNTIMED_CPT_CODES,
  validateFhirR4Bundle,
} from './schemas.js';
import { scanAndRedactPhi } from './phi_guard.js';
import { parseClinicalDocument } from './clinical_parser.js';
import { analyzeClauses, isSpanNegatedInClause } from './clinical_context.js';
import { detectClinicalRedFlags } from './safety_engine.js';
import {
  detectPocRegionMismatch,
  evaluateLaterality,
  evaluatePrecautions,
} from './anatomy_graph.js';
import { isOutOfScopePrimaryRequest } from './rag_retriever.js';

const TIMED_CPT_SET = new Set(TIMED_CPT_CODES);
const UNTIMED_CPT_SET = new Set(UNTIMED_CPT_CODES);
const HH_G_CODE_SET = new Set(HOME_HEALTH_G_CODES);

const FHIR_ID_RE = /^[A-Za-z0-9\-.]{1,64}$/;
const FHIR_INSTANT_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

const SPECIALTY_LABELS = Object.freeze({
  acute_icu: 'Acute Care / ICU PT',
  pediatric_infant: 'Pediatric / Infant PT',
  pelvic_floor: 'Pelvic Health / Pelvic Floor PT',
  vestibular_bppv: 'Vestibular / BPPV PT',
  burn_wound: 'Burn & Wound Care PT',
  concussion_bctt: 'Concussion / Vestibulo-Ocular PT',
  amputee_prosthetic: 'Amputee / Prosthetic Gait PT',
  diabetic_charcot: 'Diabetic Foot / Charcot Neuro-Osteoarthropathy',
});

// ============================================================================
// 1. Pure-JS Deterministic RFC 4122 UUID v4 Generator
// ============================================================================

function fnv1a32(str, seed) {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  // Murmur3-style final avalanche mix
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Generates a deterministic, valid lowercase RFC 4122 v4 UUID URN (`urn:uuid:...`)
 * using pure standard JavaScript (zero Node-only crypto dependencies).
 * @param {string} seedString
 * @returns {string}
 */
export function deterministicUuidV4(seedString) {
  const input = String(seedString ?? '');
  const w0 = fnv1a32(`cg:v2:0:${input}`, 0x811c9dc5);
  const w1 = fnv1a32(`cg:v2:1:${input}:${w0}`, 0x9e3779b9);
  const w2 = fnv1a32(`cg:v2:2:${input}:${w1}`, 0x243f6a88);
  const w3 = fnv1a32(`cg:v2:3:${input}:${w2}`, 0xb7e15162);

  const bytes = new Uint8Array(16);
  const words = [w0, w1, w2, w3];
  for (let i = 0; i < 4; i += 1) {
    const w = words[i];
    bytes[i * 4] = (w >>> 24) & 0xff;
    bytes[i * 4 + 1] = (w >>> 16) & 0xff;
    bytes[i * 4 + 2] = (w >>> 8) & 0xff;
    bytes[i * 4 + 3] = w & 0xff;
  }

  // RFC 4122 version 4 (0100xxxx) and variant 1 (10xxxxxx -> [89ab])
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `urn:uuid:${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(
    16,
    20
  )}-${hex.slice(20, 32)}`;
}

// ============================================================================
// 2. Shared Text Normalization & Grounding Matchers
// ============================================================================

function normalizeForMatch(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\u00a0/g, ' ')
    .replace(/\*\*|__/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const ONES_WORDS = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine',
  'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen',
  'seventeen', 'eighteen', 'nineteen',
];
const TENS_WORDS = [
  '', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety',
];

function buildEnglishWordPatterns(n) {
  const abs = Math.abs(Math.trunc(n));
  if (!Number.isInteger(abs) || abs > 200) return [];
  const phrases = [];

  if (abs < 20) {
    phrases.push(ONES_WORDS[abs]);
  } else if (abs < 100) {
    const t = Math.floor(abs / 10);
    const o = abs % 10;
    if (o === 0) {
      phrases.push(TENS_WORDS[t]);
    } else {
      phrases.push(`${TENS_WORDS[t]}[\\s-]+${ONES_WORDS[o]}`);
    }
  } else if (abs === 100) {
    phrases.push('(?:one|a)\\s+hundred');
  } else if (abs < 200) {
    const rem = abs - 100;
    const sub = buildEnglishWordPatterns(rem);
    for (const s of sub) {
      phrases.push(`(?:one|a)\\s+hundred(?:\\s+and)?\\s+${s}`);
    }
  } else if (abs === 200) {
    phrases.push('two\\s+hundred');
  }

  return phrases;
}

function englishWordNumberAppearsInText(num, text) {
  if (typeof num !== 'number' || !Number.isInteger(num) || num < -20 || num > 200) return false;
  const norm = normalizeForMatch(text);
  const patterns = buildEnglishWordPatterns(num);
  if (patterns.length === 0) return false;

  if (num < 0) {
    for (const p of patterns) {
      const re = new RegExp(`\\b(?:negative|minus)\\s+${p}\\b`, 'i');
      if (re.test(norm)) return true;
    }
    return false;
  }

  for (const p of patterns) {
    const re = new RegExp(`(?<!\\b(?:negative|minus)\\s)\\b${p}\\b`, 'i');
    if (re.test(norm)) return true;
  }
  return false;
}

/**
 * Signed whole-token numeric grounding matcher:
 * - Disallows "110" inside "97110", "10" inside "10:00" or "10/10", "80" inside "120/80"
 * - Disallows +10 matching against "-10 deg"
 * - Supports AAOS range-arc ("5-105°"), extension lag ("lack of 5 deg"), slash flowsheet ("flex/ext: 112/0"),
 *   and spoken English word-numbers ("one hundred five", "twenty three")
 */
function numberAppearsInText(num, text, options = {}) {
  if (typeof num !== 'number' || !Number.isFinite(num)) return false;
  const norm = normalizeForMatch(text);
  if (!norm) return false;

  const allowUnsignedDash = Boolean(options.allowUnsignedDash);
  const allowFlexExtSlash =
    Boolean(options.allowFlexExtSlash) ||
    /\b(?:flex(?:ion)?\s*\/\s*ext(?:ension)?|ext(?:ension)?\s*\/\s*flex(?:ion)?)\b/i.test(norm);

  const absStr = escapeRegex(String(Math.abs(num)));
  const leftGuard = allowFlexExtSlash ? '(?:^|[^\\d.:])' : '(?:^|[^\\d.:/])';
  const rightGuard = allowFlexExtSlash ? '(?:$|[^\\d.:])' : '(?:$|[^\\d.:/])';

  if (num < 0) {
    // 1. Explicit signed negative token ("-3 deg", "-10°", "-5-15°")
    const negRe = new RegExp(`${leftGuard}-\\s*${absStr}(?:\\.0+)?${rightGuard}`);
    if (negRe.test(norm)) return true;

    // 2. Clinical extension lag/lack/deficit phrasing ("extension lack of 5 deg", "lacks 5 deg extension")
    const lagRe = new RegExp(
      `\\b(?:lacks?|lag|deficit|missing|short)\\s+(?:of\\s+)?${absStr}(?:\\.0+)?\\s*(?:°|deg(?:rees?)?\\b)`,
      'i'
    );
    if (lagRe.test(norm)) return true;

    // 3. AAOS knee range-arc notation ("R knee AROM: 5-105°" or unitless "R knee AROM 5-110")
    if (/\bknee\b/i.test(norm)) {
      const hasExplicitRomCue = /\b(?:arom|prom|aarom|rom)\b/i.test(norm);
      const arcRe = hasExplicitRomCue
        ? new RegExp(
            `(?:^|[^\\d.:/-])${absStr}(?:\\.0+)?\\s*(?:°|deg(?:rees?)?)?\\s*(?:-|to)\\s*\\d{2,3}(?:\\s*(?:°|deg(?:rees?)?\\b)|(?=$|[^\\d.:/]))`,
            'i'
          )
        : new RegExp(
            `(?:^|[^\\d.:/-])${absStr}(?:\\.0+)?\\s*(?:°|deg(?:rees?)?)?\\s*(?:-|to)\\s*\\d{2,3}\\s*(?:°|deg(?:rees?)?\\b)`,
            'i'
          );
      if (arcRe.test(norm)) return true;
    }

    return englishWordNumberAppearsInText(num, norm);
  }

  if (num === 0) {
    const zeroRe = new RegExp(`${leftGuard}0(?:\\.0+)?${rightGuard}`);
    if (zeroRe.test(norm)) return true;
    return englishWordNumberAppearsInText(0, norm);
  }

  // Positive num > 0: scan every whole-token match and reject unary minus ("-10 deg")
  // while allowing numeric range dashes ("0-12°", "5-105°", "-5-15°"), non-extension dash separators
  // ("R knee flexion - 105 deg"), and CPT dash separators when allowUnsignedDash is true ("97110-20 min", "97110 - 20 min").
  const posRe = new RegExp(`${absStr}(?:\\.0+)?`, 'g');
  let m;
  while ((m = posRe.exec(norm)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    const prev = start > 0 ? norm[start - 1] : '';
    const next = end < norm.length ? norm[end] : '';

    if (prev && /[\d.:]/.test(prev)) continue;
    if (prev === '/' && !allowFlexExtSlash) continue;
    if (next && /[\d.:]/.test(next)) continue;
    if (next === '/' && !allowFlexExtSlash) continue;

    if (!allowUnsignedDash) {
      // Explicit unary minus check (allows only range-dash "<digit>-<num>" not followed by another "-<digit>")
      if (prev === '-') {
        const beforeDash = start >= 2 ? norm[start - 2] : '';
        const isRangeDash =
          /\d/.test(beforeDash) &&
          !(next === '-' && /\d/.test(norm[end + 1] || '')) &&
          /(?:°|\bdeg(?:rees?)?\b|\b(?:arom|prom|aarom|rom|flex|ext|df|pf)\b)/i.test(norm);
        if (!isRangeDash) continue;
      } else if (prev === ' ') {
        // Guard "- 10 deg" at start, after punctuation, or after extension keywords while allowing "R knee flexion - 105 deg"
        const beforeSpace = norm.slice(Math.max(0, start - 20), start);
        if (/(?:^|\bext(?:ension)?\s*|\bminus\s*|[(:=,;]\s*)-\s+$/.test(beforeSpace)) continue;
      }
    }

    return true;
  }

  return englishWordNumberAppearsInText(num, norm);
}

const BARE_NUMBER_RE = /^[+-]?\d+(?:\.\d+)?$/;
const NON_ROM_METRIC_PREFIX_RE =
  /\b(?:bp|blood\s+pressure|hr|heart\s+rate|pulse|rr|spo2|o2\s*sat|temp(?:erature)?|pain|vas|nprs|cpt|icd|mrn|ssn|dob|visit|age)\s*[:=#]?\s*$/i;

/**
 * Finds a token-boundary-safe occurrence of `normQuote` inside `normNote`.
 * Rejects bare-substring matches inside CPT codes ("110" in "97110"), clocks ("10" in "10:00"),
 * BP readings ("120" in "120/80"), or opposite-sign tokens ("10" in "-10").
 */
function findGroundedQuoteIndex(normQuote, normNote, options = {}) {
  if (!normQuote || !normNote) return -1;
  const isBareNum = BARE_NUMBER_RE.test(normQuote);
  const expectedNum = typeof options.expectedNum === 'number' ? options.expectedNum : null;
  const allowFlexExtSlash =
    Boolean(options.allowFlexExtSlash) ||
    /\b(?:flex(?:ion)?\s*\/\s*ext(?:ension)?|ext(?:ension)?\s*\/\s*flex(?:ion)?)\b/i.test(normQuote);

  const startsWord = /[a-z0-9]/.test(normQuote[0]);
  const endsWord = /[a-z0-9]/.test(normQuote[normQuote.length - 1]);

  let searchFrom = 0;
  while (searchFrom <= normNote.length - normQuote.length) {
    const idx = normNote.indexOf(normQuote, searchFrom);
    if (idx === -1) return -1;
    searchFrom = idx + 1;

    const end = idx + normQuote.length;
    const prev = idx > 0 ? normNote[idx - 1] : '';
    const next = end < normNote.length ? normNote[end] : '';

    if (startsWord && prev && /[a-z0-9]/.test(prev)) continue;
    if (endsWord && next && /[a-z0-9]/.test(next)) continue;

    if (isBareNum) {
      if (prev && /[:/.]/.test(prev) && !(prev === '/' && allowFlexExtSlash)) continue;
      if (next && /[:/.]/.test(next) && !(next === '/' && allowFlexExtSlash)) continue;
      if (expectedNum !== null && expectedNum > 0 && prev === '-') {
        const beforeDash = idx >= 2 ? normNote[idx - 2] : '';
        if (!/\d/.test(beforeDash)) continue;
      }
      const prefixWindow = normNote.slice(Math.max(0, idx - 24), idx);
      if (NON_ROM_METRIC_PREFIX_RE.test(prefixWindow)) continue;
    }

    return idx;
  }

  return -1;
}

// ============================================================================
// 3. Deterministic Billing Engines (Outpatient 8-Minute Rule & Home Health G-Codes)
// ============================================================================

/**
 * Computes CMS Pub. 100-04 Ch. 5 §20.2 Outpatient 8-Minute Rule timed CPT units
 * with strict timed-code filtering, overflow guard, and interactive clinician tie resolution
 * (supporting both single-unit string and multi-unit string[] tie choices).
 *
 * @param {Array<{ code: string, minutes: number, source_quote?: string }>} timedCptMinutes
 * @param {string|string[]|null} [tieChoice=null]
 */
export function calculateEightMinuteRule(timedCptMinutes, tieChoice = null) {
  const aggregated = new Map();
  const invalidEntries = [];

  if (Array.isArray(timedCptMinutes)) {
    for (const item of timedCptMinutes) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const code = String(item.code ?? '').trim();
      const minutes = item.minutes;

      const isValidCode = TIMED_CPT_SET.has(code);
      const isValidMinutes =
        typeof minutes === 'number' &&
        Number.isInteger(minutes) &&
        minutes > 0 &&
        minutes <= 240;

      if (!isValidCode || !isValidMinutes) {
        invalidEntries.push({
          code,
          minutes,
          reason: !isValidCode
            ? `Unsupported or non-timed CPT code "${code}"`
            : `Invalid timed minutes (${String(minutes)}; must be integer 1..240)`,
        });
        continue;
      }

      const prev = aggregated.get(code);
      if (prev) {
        prev.minutes += minutes;
        if (typeof item.source_quote === 'string' && item.source_quote.trim()) {
          prev.sourceQuotes.push(item.source_quote.trim());
        }
      } else {
        aggregated.set(code, {
          code,
          description: CPT_DESCRIPTIONS[code] || 'Timed PT Service',
          minutes,
          sourceQuotes:
            typeof item.source_quote === 'string' && item.source_quote.trim()
              ? [item.source_quote.trim()]
              : [],
        });
      }
    }
  }

  const entries = Array.from(aggregated.values());
  const totalMinutes = entries.reduce((sum, e) => sum + e.minutes, 0);

  if (totalMinutes === 0) {
    return {
      applicable: false,
      totalMinutes: 0,
      totalUnits: 0,
      allocations: [],
      hasTie: false,
      tiedCodes: [],
      tieUnitsToAllocate: 0,
      tieResolvedByClinician: false,
      tieNeedsConfirmation: false,
      resolvedTieCode: null,
      resolvedTieCodes: [],
      overflow: false,
      invalidEntries,
      formulaExplanation: 'No timed CPT minutes documented.',
    };
  }

  if (totalMinutes > 1440) {
    return {
      applicable: true,
      totalMinutes,
      totalUnits: 0,
      allocations: [],
      hasTie: false,
      tiedCodes: [],
      tieUnitsToAllocate: 0,
      tieResolvedByClinician: false,
      tieNeedsConfirmation: false,
      resolvedTieCode: null,
      resolvedTieCodes: [],
      overflow: true,
      invalidEntries,
      formulaExplanation: `Total timed minutes (${totalMinutes}) exceeds the 1440-minute daily maximum; unit calculation halted for billing review.`,
    };
  }

  if (totalMinutes < 8) {
    const allocations = entries
      .sort((a, b) => a.code.localeCompare(b.code))
      .map((e) => ({
        code: e.code,
        description: e.description,
        minutes: e.minutes,
        baseUnits: 0,
        remainder: e.minutes,
        units: 0,
        remainderUnitAwarded: false,
        isTied: false,
      }));
    return {
      applicable: true,
      totalMinutes,
      totalUnits: 0,
      allocations,
      hasTie: false,
      tiedCodes: [],
      tieUnitsToAllocate: 0,
      tieResolvedByClinician: false,
      tieNeedsConfirmation: false,
      resolvedTieCode: null,
      resolvedTieCodes: [],
      overflow: false,
      invalidEntries,
      formulaExplanation: `Total timed minutes (${totalMinutes}) is below the 8-minute threshold; floor((${totalMinutes} + 7) / 15) = 0 billable units.`,
    };
  }

  const totalUnits = Math.floor((totalMinutes + 7) / 15);
  const working = entries.map((e) => {
    const baseUnits = Math.floor(e.minutes / 15);
    const remainder = e.minutes % 15;
    return {
      code: e.code,
      description: e.description,
      minutes: e.minutes,
      baseUnits,
      remainder,
      units: baseUnits,
      remainderUnitAwarded: false,
      isTied: false,
    };
  });

  const sumBase = working.reduce((sum, e) => sum + e.baseUnits, 0);
  const remainingUnits = totalUnits - sumBase;

  const baseSort = (a, b) => {
    if (b.remainder !== a.remainder) return b.remainder - a.remainder;
    if (b.minutes !== a.minutes) return b.minutes - a.minutes;
    return a.code.localeCompare(b.code);
  };

  const sorted = [...working].sort(baseSort);

  let hasTie = false;
  let tiedCodes = [];
  let tieUnitsToAllocate = 0;
  let tieResolvedByClinician = false;
  let tieNeedsConfirmation = false;
  let resolvedTieCode = null;
  let resolvedTieCodes = [];

  if (remainingUnits > 0 && sorted.length >= remainingUnits) {
    const cutoff = sorted[remainingUnits - 1].remainder;
    if (cutoff > 0) {
      const strictlyAbove = sorted.filter((e) => e.remainder > cutoff).length;
      const atCutoff = sorted.filter((e) => e.remainder === cutoff);
      if (strictlyAbove + atCutoff.length > remainingUnits) {
        hasTie = true;
        tieUnitsToAllocate = remainingUnits - strictlyAbove;
        tiedCodes = atCutoff.map((e) => e.code).sort();
        const tiedSet = new Set(tiedCodes);
        for (const item of working) {
          if (tiedSet.has(item.code)) item.isTied = true;
        }

        const rawChoices = Array.isArray(tieChoice)
          ? tieChoice
          : typeof tieChoice === 'string' && tieChoice.trim()
            ? [tieChoice]
            : [];
        const chosenDedup = [];
        for (const raw of rawChoices) {
          const code = typeof raw === 'string' ? raw.trim() : '';
          if (code && tiedSet.has(code) && !chosenDedup.includes(code)) {
            chosenDedup.push(code);
          }
        }
        resolvedTieCodes = chosenDedup.slice(0, tieUnitsToAllocate);
        resolvedTieCode = resolvedTieCodes[0] || null;
        tieResolvedByClinician = resolvedTieCodes.length >= tieUnitsToAllocate;
        tieNeedsConfirmation = !tieResolvedByClinician;

        if (resolvedTieCodes.length > 0) {
          const choiceOrder = new Map(resolvedTieCodes.map((c, idx) => [c, idx]));
          // Prioritize clinician-selected code(s) strictly within the tied-at-cutoff tier
          sorted.sort((a, b) => {
            if (b.remainder !== a.remainder) return b.remainder - a.remainder;
            if (a.remainder === cutoff && b.remainder === cutoff) {
              const aOrder = choiceOrder.has(a.code) ? choiceOrder.get(a.code) : Number.POSITIVE_INFINITY;
              const bOrder = choiceOrder.has(b.code) ? choiceOrder.get(b.code) : Number.POSITIVE_INFINITY;
              if (aOrder !== bOrder) return aOrder - bOrder;
            }
            if (b.minutes !== a.minutes) return b.minutes - a.minutes;
            return a.code.localeCompare(b.code);
          });
        }
      }
    }

    for (let i = 0; i < remainingUnits; i += 1) {
      sorted[i].units += 1;
      sorted[i].remainderUnitAwarded = true;
    }
  }

  const breakdown = sorted
    .map(
      (e) =>
        `${e.code}: ${e.minutes}m -> base ${e.baseUnits}, rem ${e.remainder}, bill ${e.units}u${
          e.remainderUnitAwarded ? ' (+1 rem)' : ''
        }`
    )
    .join('; ');

  const tieNote = hasTie
    ? tieResolvedByClinician
      ? ` REMAINDER TIE among ${tiedCodes.join(
          ', '
        )} (equal remainder minutes) resolved by clinician in favor of ${resolvedTieCodes.join(
          ', '
        )} for ${tieUnitsToAllocate} remaining unit(s).`
      : resolvedTieCodes.length > 0
        ? ` REMAINDER TIE detected among ${tiedCodes.join(
            ', '
          )} (equal remainder minutes; ${resolvedTieCodes.length}/${tieUnitsToAllocate} code(s) selected: ${resolvedTieCodes.join(
            ', '
          )}); clinician must select ${tieUnitsToAllocate} tied code(s) to confirm.`
        : ` REMAINDER TIE detected among ${tiedCodes.join(
            ', '
          )} (equal remainder minutes; ${tieUnitsToAllocate} remaining unit(s) to assign); provisional allocation assigned deterministically — clinician must confirm.`
    : '';

  return {
    applicable: true,
    totalMinutes,
    totalUnits,
    allocations: sorted,
    hasTie,
    tiedCodes,
    tieUnitsToAllocate,
    tieResolvedByClinician,
    tieNeedsConfirmation,
    resolvedTieCode,
    resolvedTieCodes,
    overflow: false,
    invalidEntries,
    formulaExplanation: `floor((${totalMinutes} + 7) / 15) = ${totalUnits} total billable unit(s); base sum = ${sumBase}, remaining unit(s) = ${remainingUnits}. [${breakdown}].${tieNote}`,
  };
}

/**
 * Computes Medicare Part A Home Health HCPCS G-code units (Rev Code 0421)
 * using CMS Pub. 100-04 Ch. 10 nearest 15-minute increment rounding:
 * `Math.max(1, Math.round(minutes / 15))` for `minutes > 0`.
 *
 * @param {Array<string | { code: string, minutes?: number|null, source_quote?: string }>} gCodeMinutes
 */
export function calculateHomeHealthGCodeUnits(gCodeMinutes) {
  const aggregated = new Map();

  if (Array.isArray(gCodeMinutes)) {
    for (const item of gCodeMinutes) {
      if (typeof item === 'string') {
        const code = item.trim().toUpperCase();
        if (!HH_G_CODE_SET.has(code)) continue;
        if (!aggregated.has(code)) {
          aggregated.set(code, {
            code,
            description: CPT_DESCRIPTIONS[code] || 'Home Health PT Service',
            minutes: 0,
            hasMinutes: false,
            sourceQuotes: [],
          });
        }
        continue;
      }
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const code = String(item.code ?? '').trim().toUpperCase();
      if (!HH_G_CODE_SET.has(code)) continue;

      const hasValidMin =
        typeof item.minutes === 'number' &&
        Number.isInteger(item.minutes) &&
        item.minutes > 0 &&
        item.minutes <= 240;

      const prev = aggregated.get(code);
      if (prev) {
        if (hasValidMin) {
          prev.minutes += item.minutes;
          prev.hasMinutes = true;
        }
        if (typeof item.source_quote === 'string' && item.source_quote.trim()) {
          prev.sourceQuotes.push(item.source_quote.trim());
        }
      } else {
        aggregated.set(code, {
          code,
          description: CPT_DESCRIPTIONS[code] || 'Home Health PT Service',
          minutes: hasValidMin ? item.minutes : 0,
          hasMinutes: hasValidMin,
          sourceQuotes:
            typeof item.source_quote === 'string' && item.source_quote.trim()
              ? [item.source_quote.trim()]
              : [],
        });
      }
    }
  }

  const entries = Array.from(aggregated.values()).sort((a, b) => a.code.localeCompare(b.code));
  if (entries.length === 0) {
    return {
      applicable: false,
      revenueCode: '0421',
      totalMinutes: 0,
      totalUnits: 0,
      allocations: [],
      formulaExplanation: 'No Home Health HCPCS G-codes (G0151/G0157/G0159/G2168) documented.',
    };
  }

  let totalMinutes = 0;
  let totalUnits = 0;
  const allocations = entries.map((e) => {
    const units = e.hasMinutes && e.minutes > 0 ? Math.max(1, Math.round(e.minutes / 15)) : 0;
    totalMinutes += e.minutes;
    totalUnits += units;
    return {
      code: e.code,
      description: e.description,
      minutes: e.hasMinutes ? e.minutes : null,
      units,
    };
  });

  const breakdown = allocations
    .map((a) =>
      a.minutes !== null
        ? `${a.code}: ${a.minutes}m -> ${a.units}u (nearest 15-min increment)`
        : `${a.code}: documented (minutes not stated)`
    )
    .join('; ');

  return {
    applicable: true,
    revenueCode: '0421',
    totalMinutes,
    totalUnits,
    allocations,
    formulaExplanation: `CMS Pub. 100-04 Ch. 10 Home Health Rev Code 0421 nearest 15-minute increment: ${totalUnits} total unit(s) across ${totalMinutes} min. [${breakdown}].`,
  };
}

// ============================================================================
// 4. Verbatim Grounding, Polarity & Citation Verifier
// ============================================================================

const INTERVENTION_STOP_WORDS = new Set([
  'a', 'an', 'the', 'to', 'of', 'for', 'with', 'in', 'on', 'at', 'by', 'as', 'or', 'and',
  'is', 'are', 'was', 'were', 'be', 'been', 'will', 'may', 'can', 'from', 'into', 'via',
  'per', 'due', 'next', 'this', 'that', 'his', 'her', 'their', 'all', 'not', 'no',
  'patient', 'pt', 'continue', 'continued', 'initiate', 'initiated', 'perform', 'performed',
  'completed', 'provided', 'plan', 'session', 'visit', 'visits', 'weekly', 'daily',
]);

function extractContentTokens(str) {
  return (normalizeForMatch(str).match(/[a-z0-9]+/g) || []).filter(
    (t) => t.length >= 3 && !INTERVENTION_STOP_WORDS.has(t)
  );
}

function isInterventionGrounded(span, normNote) {
  const normSpan = normalizeForMatch(span);
  if (!normSpan) return true;
  if (findGroundedQuoteIndex(normSpan, normNote) !== -1) return true;

  const tokens = [...new Set(extractContentTokens(normSpan))];
  if (tokens.length === 0) return false;
  const matched = tokens.filter((tok) => new RegExp(`\\b${escapeRegex(tok)}\\b`).test(normNote));

  if (tokens.length <= 2) {
    return matched.length === tokens.length;
  }
  return matched.length / tokens.length >= 0.65;
}

function verifyCptEntryGrounded(item, normNote) {
  const code = String(item?.code ?? '').trim();
  const minutes = item?.minutes;
  const rawQuote = typeof item?.source_quote === 'string' ? item.source_quote : '';
  const normQuote = normalizeForMatch(rawQuote);

  if (!TIMED_CPT_SET.has(code)) return false;
  if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 0 || minutes > 240) {
    return false;
  }

  const codeRe = new RegExp(`\\b${escapeRegex(code.toLowerCase())}\\b`);

  if (normQuote) {
    const qIdx = findGroundedQuoteIndex(normQuote, normNote);
    if (qIdx === -1) return false;
    if (!numberAppearsInText(minutes, normQuote, { allowUnsignedDash: true })) return false;

    if (codeRe.test(normQuote)) {
      return true;
    }

    // Quote omitted CPT code (e.g., "23 min"): verify exact code sits within the same clause/±48 chars
    const winStart = Math.max(0, qIdx - 48);
    const winEnd = Math.min(normNote.length, qIdx + normQuote.length + 48);
    const localWindow = normNote.slice(winStart, winEnd);
    return codeRe.test(localWindow);
  }

  // Empty source_quote: verify exact (code, minutes) pair within the same delimited clause
  const segments = normNote.split(/[;\n.]/);
  for (const seg of segments) {
    if (!codeRe.test(seg)) continue;
    if (numberAppearsInText(minutes, seg, { allowUnsignedDash: true })) {
      const codeMatch = codeRe.exec(seg);
      if (codeMatch) {
        const winStart = Math.max(0, codeMatch.index - 42);
        const winEnd = Math.min(seg.length, codeMatch.index + codeMatch[0].length + 42);
        const local = seg.slice(winStart, winEnd);
        if (numberAppearsInText(minutes, local, { allowUnsignedDash: true })) return true;
      }
    }
  }
  return false;
}

function minutesAppearInText(minutes, text) {
  if (numberAppearsInText(minutes, text, { allowUnsignedDash: true })) return true;
  if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 0) return false;
  const norm = normalizeForMatch(text);
  const absStr = escapeRegex(String(minutes));
  const unitSlashMinRe = new RegExp(
    `(?:^|[^\\d])\\d+\\s*(?:u|units?)\\s*\\/\\s*${absStr}\\s*(?:min|mins|minutes?)\\b`,
    'i'
  );
  return unitSlashMinRe.test(norm);
}

function verifyHhGCodeEntryGrounded(item, normNote) {
  if (typeof item === 'string') {
    const code = item.trim().toUpperCase();
    if (!HH_G_CODE_SET.has(code)) return false;
    const codeRe = new RegExp(`\\b${escapeRegex(code.toLowerCase())}\\b`);
    return codeRe.test(normNote);
  }
  const code = String(item?.code ?? '').trim().toUpperCase();
  if (!HH_G_CODE_SET.has(code)) return false;

  const hasMinutes = item?.minutes !== undefined && item?.minutes !== null;
  const minutes = item?.minutes;
  if (
    hasMinutes &&
    (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 0 || minutes > 240)
  ) {
    return false;
  }

  const rawQuote = typeof item?.source_quote === 'string' ? item.source_quote : '';
  const normQuote = normalizeForMatch(rawQuote);
  const codeRe = new RegExp(`\\b${escapeRegex(code.toLowerCase())}\\b`);

  if (normQuote) {
    const qIdx = findGroundedQuoteIndex(normQuote, normNote);
    if (qIdx === -1) return false;
    if (hasMinutes && !minutesAppearInText(minutes, normQuote)) {
      return false;
    }
    if (codeRe.test(normQuote)) {
      return true;
    }
    const winStart = Math.max(0, qIdx - 48);
    const winEnd = Math.min(normNote.length, qIdx + normQuote.length + 48);
    const localWindow = normNote.slice(winStart, winEnd);
    return codeRe.test(localWindow);
  }

  if (!hasMinutes) {
    return codeRe.test(normNote);
  }

  const segments = normNote.split(/[;\n.]/);
  for (const seg of segments) {
    if (!codeRe.test(seg)) continue;
    if (minutesAppearInText(minutes, seg)) {
      const codeMatch = codeRe.exec(seg);
      if (codeMatch) {
        const winStart = Math.max(0, codeMatch.index - 42);
        const winEnd = Math.min(seg.length, codeMatch.index + codeMatch[0].length + 42);
        const local = seg.slice(winStart, winEnd);
        if (minutesAppearInText(minutes, local)) return true;
      }
    }
  }
  return false;
}

const DEFERRED_ROM_QUOTE_RE =
  /\b(?:defer(?:red|ring)?|(?:could\s+|was\s+|were\s+|is\s+|are\s+|will\s+)?not\s+(?:be\s+)?(?:measured|assessed|tested|stated|documented|recorded|obtained|performed|checked|evaluated|taken)|(?:did|could)\s+not\s+(?:measure|assess|test|obtain|perform|check|evaluate|take)|(?:didn'?t|couldn'?t)\s+(?:measure|assess|test|obtain|perform|check|evaluate|take)|no\s+(?:formal\s+)?(?:[a-z]+[ \t]+){0,2}(?:rom|arom|prom|aarom|goniometr\w*|degrees?\s+measured)|no\s+goniomet\w*|(?:unable|not\s+able)\s+to\s+(?:be\s+)?(?:measure[d]?|assess(?:ed)?|obtain(?:ed)?|test(?:ed)?|evaluat(?:e|ed))|unobtainable|omitt(?:ed|ing)|skipped|pending|unstated|tbd|n\/a|visual\s+check\s+only|(?:rom|goniometr\w*)\s+(?:was\s+)?held\b)\b/i;

const GOAL_OR_PLAN_ROM_QUOTE_RE =
  /\b(?:goal|target|stg|ltg|progressing\s+(?:steadily\s+)?toward|working\s+toward|aim(?:ing)?\s+for|prior\s+visit|at\s+(?:ie|initial\s+eval)|baseline)\b/i;

function isGenuineDeferredRomEntry(entry) {
  if (!entry || entry.degrees !== null || entry.grounded === false) return false;
  const normQ = normalizeForMatch(entry.source_quote || '');
  if (!normQ) {
    return !GOAL_OR_PLAN_ROM_QUOTE_RE.test(String(entry.joint || ''));
  }
  if (DEFERRED_ROM_QUOTE_RE.test(normQ)) return true;
  if (GOAL_OR_PLAN_ROM_QUOTE_RE.test(normQ) || /\b\d{1,3}\s*(?:°|deg(?:rees?)?)\b/i.test(normQ)) {
    return false;
  }
  return entry.method === 'deferred';
}

const NON_ACTUAL_ROM_RECOVERY_RE =
  /\b(?:goal|target|stg|ltg|progressing\s+(?:steadily\s+)?toward|working\s+toward|aim(?:ing)?\s+for|toward|prior\s+visit|at\s+(?:ie|initial\s+eval(?:uation)?)|baseline|pre-?op|avoid|limit(?:ed|ing)?|restrict(?:ed|ing)?|precaution|do\s+not\s+exceed|maintain|keep|no\s+more\s+than|at\s+least|up\s+to|max(?:imum)?|min(?:imum)?|vs\.?|versus|compared\s+to|from|unable\s+to\s+(?:reach|achieve)|not\s+(?:reaching|achieving)|lacks?|lag|deficit|missing|short\s+of)\b|[<>≤≥]/i;

const NON_ROM_DEGREE_CONTEXT_RE =
  /\b(?:temp(?:erature)?|fever|afebrile|febrile|celsius|fahrenheit|hob|head\s+of\s+bed|bed\s+elevat\w*|table\s+tilt|tilt\s+table|incline|decline|ramp|slope|brace\s+lock\w*|locked\s+at)\b|\d\s*(?:°|deg(?:rees?|s)?)\s*[fc]\b/i;

const NON_ACTUAL_ROM_CLAUSE_RE =
  /\b(?:precaution|do\s+not\s+exceed|must\s+not\s+exceed|avoid|restrict(?:ed|ing)?|limit(?:ed|ing)?\s+to|no\s+more\s+than|max(?:imum)?\s+(?:allowed|permitted|hip|knee|shoulder|ankle|flex(?:ion)?|ext(?:ension)?)|min(?:imum)?\s+(?:required|target))\b|[<>≤≥]/i;

const NON_ACTUAL_ROM_LOCAL_BEFORE_RE =
  /\b(?:lacks?|lag|deficit|missing|short\s+of|reduce|reducing|max(?:imum)?|min(?:imum)?|up\s+to|at\s+least|toward|vs\.?|versus|compared\s+to|from|past|beyond|under|below|above|exceed(?:ing)?|stretch\s+to|protocol|goal|target|keep|maintain)\b/i;

const NON_ACTUAL_ROM_LOCAL_AFTER_RE =
  /\b(?:lacks?|lag|deficit|short\s+of|goal|target|precaution|max(?:imum)?|min(?:imum)?|limit)\b/i;

function recoverSingleSignedRomDegrees(entry, normQuote, rawQuote, clauses) {
  if (!entry || entry.degrees !== null || entry.method === 'deferred' || !normQuote) return null;
  if (
    DEFERRED_ROM_QUOTE_RE.test(normQuote) ||
    GOAL_OR_PLAN_ROM_QUOTE_RE.test(normQuote) ||
    GOAL_OR_PLAN_ROM_QUOTE_RE.test(String(entry.joint || '')) ||
    NON_ACTUAL_ROM_RECOVERY_RE.test(normQuote) ||
    NON_ROM_DEGREE_CONTEXT_RE.test(normQuote)
  ) {
    return null;
  }
  if (/(?:\d\s*(?:-|to|\/)\s*[+-]?\d)/i.test(normQuote)) return null;

  const allNumbers = normQuote.match(/[+-]?\d+(?:\.\d+)?/g) || [];
  if (allNumbers.length !== 1) return null;

  const degMatches = [
    ...normQuote.matchAll(
      /(?:^|[^\d.:/])([+-]?\d{1,3}(?:\.\d+)?)\s*(?:°|deg(?:rees?|s)?\b)(?!\s*[fc]\b)/gi
    ),
  ];
  if (degMatches.length !== 1) return null;

  const parsed = Number(degMatches[0][1]);
  if (!Number.isFinite(parsed) || parsed < -45 || parsed > 200) return null;

  const hasClauses = Array.isArray(clauses) && clauses.length > 0;
  let hasEligibleClause = false;
  if (hasClauses) {
    const rawTrim = String(rawQuote ?? '').trim();
    const rawLower = rawTrim.toLowerCase();
    const startsWord = /[a-z0-9]/.test(normQuote[0]);
    const endsWord = /[a-z0-9]/.test(normQuote[normQuote.length - 1]);
    const quoteStartsSigned = /^[+-]/.test(normQuote);

    for (const c of clauses) {
      if (!c) continue;
      const rawClause = String(c.text ?? '');
      const normClause = normalizeForMatch(rawClause);
      if (!normClause.includes(normQuote)) continue;
      if (
        c.section === 'pmh' ||
        c.section === 'plan' ||
        c.temporality !== 'current' ||
        c.experiencer !== 'patient_involved' ||
        c.isConditionalEducation ||
        DEFERRED_ROM_QUOTE_RE.test(rawClause) ||
        GOAL_OR_PLAN_ROM_QUOTE_RE.test(rawClause) ||
        NON_ROM_DEGREE_CONTEXT_RE.test(rawClause) ||
        NON_ACTUAL_ROM_CLAUSE_RE.test(rawClause)
      ) {
        continue;
      }

      let searchFrom = 0;
      while (searchFrom <= normClause.length - normQuote.length) {
        const normIdx = normClause.indexOf(normQuote, searchFrom);
        if (normIdx === -1) break;
        searchFrom = normIdx + 1;

        const normEnd = normIdx + normQuote.length;
        const prevCh = normIdx > 0 ? normClause[normIdx - 1] : '';
        const nextCh = normEnd < normClause.length ? normClause[normEnd] : '';
        if (startsWord && prevCh && /[a-z0-9]/.test(prevCh)) continue;
        if (endsWord && nextCh && /[a-z0-9]/.test(nextCh)) continue;

        // Reject truncated halves of numeric ranges (e.g. "-40 deg" or "110 deg" inside "0-40 deg" / "0 deg to 110 deg")
        // and reject unsigned quotes matching inside a unary-minus measurement (e.g. "5 deg" inside "-5 deg")
        if (quoteStartsSigned && prevCh && /\d/.test(prevCh)) continue;
        const immediateBefore = normClause.slice(Math.max(0, normIdx - 16), normIdx);
        const immediateAfter = normClause.slice(normEnd, Math.min(normClause.length, normEnd + 10));
        if (/^\d/.test(normQuote) && (prevCh === '-' || /(?:^|\bext(?:ension)?\s*|\bminus\s*|[(:=,;]\s*)-\s+$/.test(immediateBefore))) {
          continue;
        }
        if (/\d\s*(?:°|deg(?:rees?|s)?)?\s*(?:-|to|\/)\s*$/i.test(immediateBefore)) continue;
        if (/^\s*(?:-|to|\/)\s*[+-]?\d/i.test(immediateAfter)) continue;
        if (/^\s*[fc]\b/i.test(immediateAfter)) continue;

        // Check local directional window around the matched quote for lag/deficit/goal/limit/comparison phrasing
        const rawLocalBefore = normClause.slice(Math.max(0, normIdx - 32), normIdx);
        const lastBeforeBreak = Math.max(rawLocalBefore.lastIndexOf(','), rawLocalBefore.lastIndexOf(';'));
        const localBefore = lastBeforeBreak !== -1 ? rawLocalBefore.slice(lastBeforeBreak + 1) : rawLocalBefore;
        const rawLocalAfter = normClause.slice(normEnd, Math.min(normClause.length, normEnd + 28));
        const afterBreakIdx = rawLocalAfter.search(/[,;(]/);
        const localAfter = afterBreakIdx !== -1 ? rawLocalAfter.slice(0, afterBreakIdx) : rawLocalAfter;
        if (
          NON_ACTUAL_ROM_LOCAL_BEFORE_RE.test(localBefore) ||
          NON_ACTUAL_ROM_LOCAL_AFTER_RE.test(localAfter)
        ) {
          continue;
        }

        const rawIdx = rawLower ? rawClause.toLowerCase().indexOf(rawLower) : -1;
        const checkText = rawIdx !== -1 ? rawClause : normClause;
        const spanOffset = rawIdx !== -1 ? rawIdx : normIdx;
        const spanLen = rawIdx !== -1 ? rawTrim.length : normQuote.length;
        if (!isSpanNegatedInClause(checkText, spanOffset, spanLen)) {
          hasEligibleClause = true;
          break;
        }
      }
      if (hasEligibleClause) break;
    }
  }
  if (hasClauses && !hasEligibleClause) return null;

  return parsed === 0 ? 0 : parsed;
}

const HB_C1_DEVICE_RE =
  /\b(?:assistive\s+device|front[\s-]?wheeled\s+(?:rolling\s+)?walker|rolling\s+walker|wheeled\s+walker|\bfww\b|\brw\b|single[\s-]?point\s+cane|quad\s+cane|\bspc\b|walker|cane|wheelchair|\bwc\b|crutches|two[\s-]?person\s+assist|physical\s+assist(?:ance)?|stand[\s-]?by\s+assist|\bsba\b|contact\s+guard\s+assist|\bcga\b|\bmin(?:imal)?\s*a(?:ssist)?\b|\bmod(?:erate)?\s*a(?:ssist)?\b|\bmax(?:imal)?\s*a(?:ssist)?\b|assist(?:ance)?\s+of\s+(?:caregiver|spouse|wife|husband|daughter|son|family|another)|requires?\s+(?:assistance|assist)\s+(?:of\s+another\s+)?to\s+leave|needs?\s+(?:help|assistance)\s+to\s+exit|special\s+transportation)\b/i;

const HB_C1_MEDICAL_CONTRA_RE =
  /\b(?:medically?\s+contraindicated(?:\s+to\s+leave)?|medical\s+contraindication(?:\s+to\s+leaving)?|severe\s+neutropenia|neutropeni[ac]|immunocompromised|strict\s+(?:isolation|quarantine|post[\s-]?op\s+bedrest|bedrest|nwb\s+confinement)|dementia\s+(?:with\s+)?(?:wandering|elopement)|(?:wandering|elopement)\s+risk|psychiatric\s+(?:safety\s+risk|refusal\s+to\s+leave)|unsafe\s+to\s+leave\s+(?:(?:the\s+)?(?:home|house)\s+)?unattended|confined\s+by\s+medical\s+order)\b/i;

const HB_C2_RE =
  /\b(?:considerable\s+and\s+taxing(?:\s+effort)?|taxing\s+effort|normal\s+inability\s+to\s+leave(?:\s+(?:the\s+)?(?:home|house))?|normally\s+unable\s+to\s+leave|unable\s+to\s+leave\s+(?:the\s+)?(?:home|house)(?:\s+without)?|rarely\s+leaves\s+(?:the\s+)?(?:home|house)|infrequent(?:ly)?\s+leaves\s+(?:the\s+)?(?:home|house)|only\s+leaves?\s+(?:the\s+)?(?:home|house)\s+for\s+(?:medical|doctor|md|dialysis|healthcare)|leaves?\s+(?:the\s+)?(?:home|house)\s+(?:only\s+)?for\s+(?:medical|doctor|md|dialysis|healthcare)|(?:very\s+)?(?:exhausting|difficult|hard|taxing)\s+to\s+leave\s+(?:the\s+)?(?:home|house)|leaving\s+(?:the\s+)?(?:home|house)\s+(?:is|requires|takes)\s+(?:a\s+)?(?:very\s+)?(?:exhausting|difficult|hard|taxing|considerable\s+effort)|medical\s+appointments?\s+only|absences?\s+from\s+(?:the\s+)?(?:home|house)\s+(?:are\s+)?infrequent)\b/i;

const HB_TAXING_TERM_PAT =
  '(?:considerable(?:\\s*(?:and|or|\\/)\\s*taxing)?\\s+effort|considerable\\s*\\/\\s*taxing|taxing(?:\\s+effort)?)';

const HB_NO_TAXING_CONTRA_RE = new RegExp(
  `\\b(?:(?:does|did)\\s+not\\s+require\\s+(?:a\\s+)?(?:considerable\\s*(?:and|or|\\/)\\s*)?taxing\\s+effort|denies?\\s+(?:any\\s+)?${HB_TAXING_TERM_PAT}|leaves?\\s+(?:the\\s+)?(?:home|house)\\s+(?:easily|freely|regularly|daily|frequently|without\\s+(?:difficulty|taxing\\s+effort|assistance)))\\b`,
  'i'
);

const HB_NEG_TO_TAXING_RE = new RegExp(
  `\\b(no|not|without|w\\/o|denies|denied)\\b([^.\\n;]{0,60}?)\\b${HB_TAXING_TERM_PAT}\\b`,
  'gi'
);

const HB_BETWEEN_CAUSAL_OR_PIVOT_RE =
  /\b(?:due\s+to|because|secondary\s+to|given|since|with|from|except|but|however|although|though|yet|whereas|as\s+(?:leaving|exiting|it)|(?:improvement|relief|reduction|changes?)\s+(?:in|of|with))\b/i;

const HB_COMMA_LIST_COORD_RE = /^\s*(?:or|nor|\/)\s*(?:(?:any|a|the|significant|much)\s+)?$/i;

const HB_DOUBLE_NEG_TAXING_RE = new RegExp(
  `\\b(?:(?:unable\\s+to|cannot|can'?t|not\\s+able\\s+to|(?:does|did)\\s+not|doesn'?t|didn'?t)\\s+(?:(?:safely|independently|physically)\\s+)?(?:leave|exit)|(?:never|rarely)\\s+(?:leaves?|exits?))\\s+(?:(?:the\\s+)?(?:home|house)\\s+)?without\\b[^.\\n;]{0,60}\\b${HB_TAXING_TERM_PAT}\\b`,
  'gi'
);

const HB_DOUBLE_NEG_TAXING_SINGLE_RE = new RegExp(HB_DOUBLE_NEG_TAXING_RE.source, 'i');

function matchesDoubleNegTaxingC2(text, checkText = null, baseOffset = 0) {
  const s = String(text ?? '');
  const dm = s.match(HB_DOUBLE_NEG_TAXING_SINGLE_RE);
  if (!dm) return false;
  const full = checkText !== null ? String(checkText) : s;
  return !isSpanNegatedInClause(full, baseOffset + dm.index, dm[0].length);
}

function matchesNoTaxingContradiction(text) {
  const s = String(text ?? '');
  if (!s) return false;
  const stripped = s.replace(HB_DOUBLE_NEG_TAXING_RE, '');
  if (HB_NO_TAXING_CONTRA_RE.test(stripped)) return true;

  HB_NEG_TO_TAXING_RE.lastIndex = 0;
  let m;
  while ((m = HB_NEG_TO_TAXING_RE.exec(stripped)) !== null) {
    const negWord = (m[1] || '').toLowerCase();
    const between = m[2] || '';
    if (
      (negWord === 'not' && /^\s*only\s*$/i.test(between)) ||
      HB_BETWEEN_CAUSAL_OR_PIVOT_RE.test(between)
    ) {
      HB_NEG_TO_TAXING_RE.lastIndex = m.index + m[1].length;
      continue;
    }
    if (between.includes(',')) {
      const afterLastComma = between.slice(between.lastIndexOf(',') + 1);
      if (!HB_COMMA_LIST_COORD_RE.test(afterLastComma)) {
        HB_NEG_TO_TAXING_RE.lastIndex = m.index + m[1].length;
        continue;
      }
    }
    return true;
  }
  return false;
}

const HB_INDEP_DRIVING_CONTRA_RE =
  /\b(?:drives?\s+(?:self|himself|herself|themselves|independently|daily|regularly|weekly|around\s+town|\d+\s+miles?|to\s+(?:the\s+)?(?:walmart|costco|target|grocery|store|salon|gym|mall|lunch|dinner|restaurant|friends?|errands?|work|golf))|drove\s+(?:self|himself|herself|themselves|independently|\d+\s+miles?|to\s+(?:the\s+)?(?:walmart|costco|target|grocery|store|salon|gym|mall|lunch|dinner|restaurant|friends?|errands?|work|golf))|independent(?:ly)?\s+driving)\b/i;

const HB_CAREGIVER_DRIVEN_RE =
  /\b(?:driven\s+by|taken\s+by|transported\s+by|with\s+(?:caregiver|spouse|wife|husband|daughter|son|family|neighbor|friend|aide)\s+driving|(?:caregiver|spouse|wife|husband|daughter|son|family|neighbor|friend|aide)\s+(?:drove|drives|driving))\b/i;

const HB_REGULAR_OUTING_CONTRA_RE =
  /\b(?:walks?\s+(?:\d+(?:\.\d+)?\s*(?:miles?|mi\b)|over\s+a\s+mile|a\s+mile)\s+(?:daily|every\s+day|regularly|without\s+(?:an?\s+)?assistive\s+device)|takes?\s+(?:the\s+)?(?:city\s+)?bus\s+(?:downtown|regularly|daily|independently)|shops?\s+at\s+(?:costco|walmart|target|the\s+grocery|grocery\s+store|the\s+mall)\s+(?:independently|regularly|weekly|without)|(?:grocery\s+(?:store|shopping)|shopping\s+(?:mall|trip)|errands?)\s+(?:independently|twice\s+(?:a|this)\s+week|weekly|regularly|without\s+assistance)|(?:attends?|goes?\s+to)\s+(?:the\s+)?(?:gym|yoga|pilates|fitness\s+class|golf(?:ing)?)(?:\s+(?:regularly|weekly|\d+x|daily|independently))?|(?:regularly|frequently|independently)\s+(?:plays?\s+golf|golfing|attends?\s+gym|dines?\s+out|travels?|runs?\s+errands?)|gym\s+membership|traveling\s+independently|left\s+(?:the\s+)?(?:home|house)\s+without\s+assistance)\b/i;

const HB_SALON_FREQUENT_INDEP_RE =
  /\b(?:hair\s+salon|beauty\s+(?:salon|shop)|barber(?:\s+shop)?|restaurant)\b/i;

const HB_PERMITTED_OUTING_RE =
  /\b(?:church|synagogue|mosque|temple|religious\s+service|adult\s+day\s+care|wedding|funeral|graduation|family\s+reunion|dialysis|chemotherapy|radiation|wound\s+clinic|doctor'?s?\s+office|medical\s+(?:appointment|care|treatment))\b/i;

const HB_ASSISTED_OR_INFREQUENT_RE =
  /\b(?:occasional(?:ly)?|infrequent(?:ly)?|brief(?:ly)?|one[\s-]?time|rare(?:ly)?|accompanied|driven\s+by|taken\s+by|transported\s+by|wheelchair|walker|with\s+(?:spouse|wife|husband|daughter|son|family|caregiver|assist)|taxing\s+effort)\b/i;

const HB_WITHOUT_DEVICE_PREFIX_RE =
  /\b(?:without|w\/o|no|independent(?:ly)?\s+(?:of|without)|does\s+not\s+(?:use|require|need))\s+(?:an?\s+)?$/i;

function findEnclosingHomeboundClause(span, clauses) {
  const normSpan = normalizeForMatch(span);
  if (!normSpan || !Array.isArray(clauses)) return null;
  for (const c of clauses) {
    if (!c) continue;
    const rawClause = String(c.text ?? '');
    const normClause = normalizeForMatch(rawClause);
    const normIdx = normClause.indexOf(normSpan);
    if (normIdx === -1) continue;
    const rawIdx = rawClause.toLowerCase().indexOf(span.trim().toLowerCase());
    return {
      clause: c,
      clauseText: rawIdx !== -1 ? rawClause : normClause,
      spanOffset: rawIdx !== -1 ? rawIdx : normIdx,
    };
  }
  return null;
}

function resolveVerifiedHomebound(extraction, clauses, normNote, resolvedMode) {
  if (resolvedMode !== MODES.HOME_HEALTH_OASIS) {
    return { criteria_1_span: null, criteria_2_span: null, contradiction_span: null };
  }
  const hb = extraction?.homebound_evidence && typeof extraction.homebound_evidence === 'object'
    ? extraction.homebound_evidence
    : {};
  const detHb = extractHomeboundEvidenceFromClauses(clauses);

  const groundedSpanOrNull = (val) => {
    if (typeof val !== 'string' || !val.trim()) return null;
    return findGroundedQuoteIndex(normalizeForMatch(val), normNote) !== -1 ? val.trim() : null;
  };

  let extC1 = null;
  const rawExtC1 = groundedSpanOrNull(hb.criteria_1_span);
  if (rawExtC1) {
    const enc = findEnclosingHomeboundClause(rawExtC1, clauses);
    const c = enc?.clause || null;
    const eligibleClause =
      !c || (c.section !== 'pmh' && c.temporality !== 'historical' && c.temporality !== 'plan_or_goal' && !c.isConditionalEducation);
    if (eligibleClause) {
      const checkText = enc ? enc.clauseText : rawExtC1;
      const baseOffset = enc ? enc.spanOffset : 0;
      const m1a = rawExtC1.match(HB_C1_DEVICE_RE);
      if (m1a) {
        const matchIdx = baseOffset + m1a.index;
        const before = checkText.slice(Math.max(0, matchIdx - 36), matchIdx);
        if (
          !isSpanNegatedInClause(checkText, matchIdx, m1a[0].length) &&
          !HB_WITHOUT_DEVICE_PREFIX_RE.test(before)
        ) {
          extC1 = rawExtC1;
        }
      }
      if (!extC1) {
        const m1b = rawExtC1.match(HB_C1_MEDICAL_CONTRA_RE);
        if (m1b) {
          const matchIdx = baseOffset + m1b.index;
          if (!isSpanNegatedInClause(checkText, matchIdx, m1b[0].length)) {
            extC1 = rawExtC1;
          }
        }
      }
    }
  }

  let extC2 = null;
  const rawExtC2 = groundedSpanOrNull(hb.criteria_2_span);
  if (rawExtC2 && !/^\s*homebound\s+(?:status\s+)?confirmed\.?\s*$/i.test(rawExtC2)) {
    const enc = findEnclosingHomeboundClause(rawExtC2, clauses);
    const c = enc?.clause || null;
    const eligibleClause =
      !c || (c.section !== 'pmh' && c.temporality !== 'historical' && c.temporality !== 'plan_or_goal' && !c.isConditionalEducation);
    const checkText = enc ? enc.clauseText : rawExtC2;
    const baseOffset = enc ? enc.spanOffset : 0;
    if (eligibleClause && !matchesNoTaxingContradiction(checkText) && !matchesNoTaxingContradiction(rawExtC2)) {
      const m2 = rawExtC2.match(HB_C2_RE);
      if (m2) {
        const matchIdx = baseOffset + m2.index;
        if (!isSpanNegatedInClause(checkText, matchIdx, m2[0].length)) {
          extC2 = rawExtC2;
        }
      }
      if (!extC2 && matchesDoubleNegTaxingC2(rawExtC2, checkText, baseOffset)) {
        extC2 = rawExtC2;
      }
    }
  }

  let extContra = null;
  const rawExtContra = groundedSpanOrNull(hb.contradiction_span);
  if (rawExtContra) {
    const enc = findEnclosingHomeboundClause(rawExtContra, clauses);
    const c = enc?.clause || null;
    const eligibleClause =
      !c ||
      (c.section !== 'pmh' &&
        c.temporality !== 'historical' &&
        c.temporality !== 'plan_or_goal' &&
        c.experiencer !== 'caregiver' &&
        !c.isConditionalEducation);
    const checkText = enc ? enc.clauseText : rawExtContra;
    const baseOffset = enc ? enc.spanOffset : 0;
    if (eligibleClause) {
      if (matchesNoTaxingContradiction(rawExtContra)) {
        extContra = rawExtContra;
      } else {
        const dm = rawExtContra.match(HB_INDEP_DRIVING_CONTRA_RE);
        if (
          dm &&
          !HB_CAREGIVER_DRIVEN_RE.test(checkText) &&
          !isSpanNegatedInClause(checkText, baseOffset + dm.index, dm[0].length)
        ) {
          extContra = rawExtContra;
        }
        if (!extContra) {
          const rm = rawExtContra.match(HB_REGULAR_OUTING_CONTRA_RE);
          if (
            rm &&
            !HB_PERMITTED_OUTING_RE.test(checkText) &&
            !isSpanNegatedInClause(checkText, baseOffset + rm.index, rm[0].length)
          ) {
            extContra = rawExtContra;
          }
        }
        if (!extContra) {
          const sm = rawExtContra.match(HB_SALON_FREQUENT_INDEP_RE);
          if (
            sm &&
            !HB_PERMITTED_OUTING_RE.test(checkText) &&
            !HB_ASSISTED_OR_INFREQUENT_RE.test(checkText) &&
            !HB_CAREGIVER_DRIVEN_RE.test(checkText) &&
            !isSpanNegatedInClause(checkText, baseOffset + sm.index, sm[0].length) &&
            /\b(?:independently|without\s+assistance|twice|weekly|regularly|daily|drove|drives)\b/i.test(checkText)
          ) {
            extContra = rawExtContra;
          }
        }
      }
    }
  }

  return {
    criteria_1_span: extC1 || detHb.criteria_1_span || null,
    criteria_2_span: extC2 || detHb.criteria_2_span || null,
    contradiction_span: detHb.contradiction_span || extContra || null,
  };
}

const SPAN_OWN_AFFIRMED_DEFICIT_RE =
  /^\s*(?:(?:unable\s+to|cannot|can'?t|not\s+able\s+to)\s+(?:bear\s+weight|put\s+(?:any\s+)?weight\s+on|void|urinate|pee|pass\s+urine|empty\s+(?:his|her|their\s+)?bladder|control\s+(?:bowel|bladder|urine)|speak(?:\s+clearly)?|talk|swallow|breathe|catch\s+(?:his|her|their\s+)?breath|lie\s+flat|sleep\s+flat)|(?:doesn'?t|does\s+not|don'?t|do\s+not)\s+want\s+to\s+live)\b/i;

const SPAN_LEADING_NEGATION_RE =
  /^\s*(?:no|not|never|denies|denied|deny|without|w\/o|negative(?:\s+for)?)\b/i;

function isSpanAffirmedInClauses(span, clauses) {
  const normSpan = normalizeForMatch(span);
  if (!normSpan || !Array.isArray(clauses) || clauses.length === 0) return true;

  // Reject spans that themselves start with a negation trigger (unless whitelisted affirmed deficit)
  if (SPAN_LEADING_NEGATION_RE.test(normSpan) && !SPAN_OWN_AFFIRMED_DEFICIT_RE.test(normSpan)) {
    return false;
  }

  let foundInAnyClause = false;
  for (const clause of clauses) {
    const rawClause = String(clause?.text ?? '');
    const normClause = normalizeForMatch(rawClause);
    const normIdx = normClause.indexOf(normSpan);
    if (normIdx === -1) continue;
    foundInAnyClause = true;

    if (clause.isConditionalEducation) continue;
    const rawIdx = rawClause.toLowerCase().indexOf(String(span).trim().toLowerCase());
    const checkIdx = rawIdx !== -1 ? rawIdx : normIdx;
    const checkText = rawIdx !== -1 ? rawClause : normClause;
    if (!isSpanNegatedInClause(checkText, checkIdx, String(span).trim().length)) {
      return true;
    }
  }

  // Multi-clause span fallback (not contained within a single clause)
  if (!foundInAnyClause) {
    return !SPAN_LEADING_NEGATION_RE.test(normSpan) || SPAN_OWN_AFFIRMED_DEFICIT_RE.test(normSpan);
  }

  return false;
}

/**
 * Verifies verbatim grounding of extracted ROM, timed CPT minutes, clinical spans,
 * red-flag polarity, proposed interventions, and cited guideline IDs.
 */
export function verifyGrounding(
  extraction,
  redactedText,
  retrievedChunks = [],
  parsedDoc = null,
  analyzedClauses = null,
  effectiveMode = null
) {
  const rawNote = String(redactedText ?? '');
  const normNote = normalizeForMatch(rawNote);
  const doc = parsedDoc || parseClinicalDocument(rawNote);
  const clauses =
    Array.isArray(analyzedClauses) && analyzedClauses.length > 0
      ? analyzedClauses
      : analyzeClauses(doc);
  const resolvedMode = effectiveMode || extraction?.mode || MODES.OUTPATIENT_ORTHO;

  const ungroundedQuotes = [];

  // 1. Verify stated_rom (NO ±25-char digitless fallback; strict signed whole-token grounding!)
  const statedRom = Array.isArray(extraction?.stated_rom) ? extraction.stated_rom : [];
  const verifiedRom = [];
  for (const entry of statedRom) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      ungroundedQuotes.push('stated_rom: malformed entry');
      verifiedRom.push({
        joint: 'unknown',
        degrees: null,
        source_quote: '',
        grounded: false,
        displayValue: '[NOT STATED IN VISIT]',
      });
      continue;
    }

    const rawQuote = typeof entry.source_quote === 'string' ? entry.source_quote : '';
    const normQuote = normalizeForMatch(rawQuote);

    // Degrees === null: verify any non-empty source_quote verbatim in note, and only keep genuine deferred/unstated ROM
    if (entry.degrees === null) {
      if (normQuote) {
        const qIdx = findGroundedQuoteIndex(normQuote, normNote);
        if (qIdx === -1) {
          ungroundedQuotes.push(
            `stated_rom (${entry.joint || 'joint'}): deferred quote "${rawQuote}" not found verbatim in redacted note`
          );
          verifiedRom.push({
            ...entry,
            displayValue: '[NOT STATED IN VISIT]',
            grounded: false,
          });
          continue;
        }
        const recoveredDeg = recoverSingleSignedRomDegrees(entry, normQuote, rawQuote, clauses);
        if (
          recoveredDeg !== null &&
          findGroundedQuoteIndex(normQuote, normNote, { expectedNum: recoveredDeg }) !== -1 &&
          numberAppearsInText(recoveredDeg, normQuote)
        ) {
          verifiedRom.push({
            ...entry,
            degrees: recoveredDeg,
            displayValue: `${recoveredDeg}°`,
            grounded: true,
          });
          continue;
        }
        // Filter non-deferred goal/mention quotes (e.g., "115 deg knee flexion goal") so they never flip Tier 1 -> Tier 2
        if (!isGenuineDeferredRomEntry({ ...entry, grounded: true })) {
          continue;
        }
      } else if (!isGenuineDeferredRomEntry({ ...entry, grounded: true })) {
        continue;
      }
      verifiedRom.push({
        ...entry,
        displayValue: '[NOT STATED IN VISIT]',
        grounded: true,
      });
      continue;
    }

    // Numeric degrees MUST have verbatim source_quote AND signed whole-token value inside source_quote
    const allowSlash = /\b(?:flex(?:ion)?\s*\/\s*ext(?:ension)?|ext(?:ension)?\s*\/\s*flex(?:ion)?)\b/i.test(
      normQuote
    );
    const quoteIdx = normQuote
      ? findGroundedQuoteIndex(normQuote, normNote, {
          expectedNum: entry.degrees,
          allowFlexExtSlash: allowSlash,
        })
      : -1;

    const numberGrounded =
      quoteIdx !== -1 &&
      numberAppearsInText(entry.degrees, normQuote, { allowFlexExtSlash: allowSlash });

    if (normQuote && quoteIdx !== -1 && numberGrounded) {
      verifiedRom.push({
        ...entry,
        displayValue: `${entry.degrees}°`,
        grounded: true,
      });
      continue;
    }

    ungroundedQuotes.push(
      `stated_rom (${entry.joint || 'joint'}): "${rawQuote || String(entry.degrees)}" not verified verbatim in redacted note`
    );
    verifiedRom.push({
      ...entry,
      displayValue: '[NOT STATED IN VISIT]',
      grounded: false,
    });
  }

  // 2. Verify timed_cpt_minutes[*] verbatim against redacted note (blocks hallucinated/upcoded billing!)
  const rawCpts = Array.isArray(extraction?.timed_cpt_minutes) ? extraction.timed_cpt_minutes : [];
  const verifiedCptMinutes = rawCpts.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      ungroundedQuotes.push('timed_cpt_minutes: malformed entry');
      return { code: '', minutes: 0, source_quote: '', grounded: false };
    }
    const grounded = verifyCptEntryGrounded(item, normNote);
    if (!grounded && TIMED_CPT_SET.has(String(item.code ?? '').trim())) {
      ungroundedQuotes.push(
        `timed_cpt_minutes (${item.code}, ${item.minutes} min): "${
          item.source_quote || `${item.code} ${item.minutes} min`
        }" not verified verbatim in redacted note`
      );
    }
    return { ...item, grounded };
  });

  // 2b. Verify home_health_g_codes[*] verbatim against redacted note (blocks fabricated HH billing!)
  const rawHhGCodes = Array.isArray(extraction?.home_health_g_codes)
    ? extraction.home_health_g_codes
    : [];
  const verifiedHhGCodes = rawHhGCodes.map((item) => {
    if (typeof item === 'string') {
      const code = item.trim().toUpperCase();
      const grounded = verifyHhGCodeEntryGrounded(item, normNote);
      if (!grounded && HH_G_CODE_SET.has(code)) {
        ungroundedQuotes.push(
          `home_health_g_codes (${code}): "${item}" not verified verbatim in redacted note`
        );
      }
      return { code, minutes: null, source_quote: item.trim(), grounded };
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      ungroundedQuotes.push('home_health_g_codes: malformed entry');
      return { code: '', minutes: null, source_quote: '', grounded: false };
    }
    const code = String(item.code ?? '').trim().toUpperCase();
    const grounded = verifyHhGCodeEntryGrounded(item, normNote);
    if (!grounded && HH_G_CODE_SET.has(code)) {
      const minPart =
        item.minutes !== undefined && item.minutes !== null ? `, ${item.minutes} min` : '';
      ungroundedQuotes.push(
        `home_health_g_codes (${code}${minPart}): "${
          item.source_quote || `${code}${minPart}`
        }" not verified verbatim in redacted note`
      );
    }
    return {
      ...item,
      code,
      minutes: item.minutes ?? null,
      source_quote: typeof item.source_quote === 'string' ? item.source_quote : '',
      grounded,
    };
  });

  // 3. Verify verbatim spans (skilled cues, homebound evidence)
  const checkSpans = (fieldName, spans) => {
    if (!Array.isArray(spans)) return;
    for (const span of spans) {
      if (typeof span !== 'string' || !span.trim()) continue;
      const normSpan = normalizeForMatch(span);
      if (findGroundedQuoteIndex(normSpan, normNote) === -1) {
        ungroundedQuotes.push(`${fieldName}: "${span}" not found verbatim in redacted note`);
      }
    }
  };

  checkSpans('skilled_cue_spans', extraction?.skilled_cue_spans);

  if (resolvedMode === MODES.HOME_HEALTH_OASIS) {
    const hb = extraction?.homebound_evidence;
    if (hb && typeof hb === 'object') {
      checkSpans('homebound_evidence.criteria_1_span', [hb.criteria_1_span]);
      checkSpans('homebound_evidence.criteria_2_span', [hb.criteria_2_span]);
      checkSpans('homebound_evidence.contradiction_span', [hb.contradiction_span]);
    }
  }

  // 4. Verify red_flag_spans BOTH verbatim AND affirmed polarity (catches ADV-16 "Denies calf swelling")
  const verifiedRedFlagSpans = [];
  if (Array.isArray(extraction?.red_flag_spans)) {
    for (const span of extraction.red_flag_spans) {
      if (typeof span !== 'string' || !span.trim()) continue;
      const normSpan = normalizeForMatch(span);
      if (findGroundedQuoteIndex(normSpan, normNote) === -1) {
        ungroundedQuotes.push(`red_flag_spans: "${span}" not found verbatim in redacted note`);
      } else if (!isSpanAffirmedInClauses(span, clauses)) {
        ungroundedQuotes.push(
          `red_flag_spans: "${span}" appears only in negated context in redacted note`
        );
      } else {
        verifiedRedFlagSpans.push(span);
      }
    }
  }

  // 5. Verify proposed_interventions verbatim or high content-token overlap
  const verifiedProposedInterventions = [];
  if (Array.isArray(extraction?.proposed_interventions)) {
    for (const item of extraction.proposed_interventions) {
      if (typeof item !== 'string' || !item.trim()) continue;
      if (!isInterventionGrounded(item, normNote)) {
        ungroundedQuotes.push(
          `proposed_interventions: "${item}" not grounded in redacted note`
        );
      } else {
        verifiedProposedInterventions.push(item.trim());
      }
    }
  }

  // 6. Verify cited_chunk_ids strictly against retrieved above-threshold chunks
  const knownIds = new Set(
    (Array.isArray(retrievedChunks) ? retrievedChunks : [])
      .filter((c) => {
        if (typeof c === 'string') return Boolean(c.trim());
        if (!c || typeof c !== 'object' || typeof c.id !== 'string' || !c.id.trim()) return false;
        if (typeof c.score === 'number' && c.score < RAG_ABSTENTION_THRESHOLD) return false;
        return true;
      })
      .map((c) => (typeof c === 'string' ? c.trim() : c.id.trim()))
  );

  const rawCited = Array.isArray(extraction?.cited_chunk_ids) ? extraction.cited_chunk_ids : [];
  const validCitedChunkIds = [];
  const invalidCitedChunkIds = [];
  const seenCited = new Set();

  for (const id of rawCited) {
    if (typeof id !== 'string' || !id.trim() || seenCited.has(id)) continue;
    seenCited.add(id);
    if (knownIds.has(id)) {
      validCitedChunkIds.push(id);
    } else {
      invalidCitedChunkIds.push(id);
    }
  }

  // 7. Capture Home Health OASIS M1860 / GG0170 documentation spans & grounded Homebound evidence
  const oasisObservations =
    resolvedMode === MODES.HOME_HEALTH_OASIS ? extractOasisObservations(clauses) : [];
  const verifiedHomebound = resolveVerifiedHomebound(extraction, clauses, normNote, resolvedMode);

  return {
    verifiedRom,
    verifiedCptMinutes,
    verifiedHhGCodes,
    verifiedHomebound,
    verifiedRedFlagSpans,
    verifiedProposedInterventions,
    oasisObservations,
    ungroundedQuotes,
    validCitedChunkIds,
    invalidCitedChunkIds,
    allGrounded:
      ungroundedQuotes.length === 0 &&
      invalidCitedChunkIds.length === 0 &&
      verifiedRom.every((r) => r.grounded) &&
      verifiedCptMinutes.every((c) => c.grounded) &&
      verifiedHhGCodes.every((g) => g.grounded),
  };
}

function extractOasisObservations(clauses) {
  const out = [];
  const seen = new Set();
  const oasisRe = /\b(M1860|GG0170(?:[A-Z0-9]{0,2})?)\b/gi;
  for (const c of clauses) {
    if (!c || c.section === 'pmh' || c.temporality === 'historical') continue;
    const text = String(c.text ?? '');
    for (const m of text.matchAll(oasisRe)) {
      const code = m[1].toUpperCase();
      const key = `${code}:${text.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        code,
        label: code.startsWith('M1860')
          ? 'OASIS-E M1860 Ambulation / Locomotion'
          : `OASIS-E Section GG ${code} Mobility`,
        text: text.trim(),
      });
    }
  }
  return out;
}

// ============================================================================
// 5. Internal Compliance & Billing Helpers (Zero Circular Dependency)
// ============================================================================

function sanitizeFiniteNonNegInt(val, max = 1000) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return 0;
  if (val < 0) return 0;
  return Math.min(max, Math.floor(val));
}

function fallbackExtractVisitCount(cleanText) {
  const text = String(cleanText ?? '');
  if (!text) return 0;

  // Priority 1: Explicit "since (last) progress note/report" — take MAX across all occurrences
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

  // Priority 3: Standalone visit number (not "Visit #12 of 18" when a completed prior PR is noted)
  const visitOfRe = /\bvisit[ \t]{0,2}(?:#|number|no\.?)?[ \t]{0,2}(\d{1,3})[ \t]{1,2}of[ \t]{1,2}\d{1,3}\b/i;
  const ofMatch = text.match(visitOfRe);
  if (ofMatch) {
    const priorPr = text.match(
      /\b(?:last[ \t]{1,2})?(?:PR|progress[ \t]{1,2}(?:note|report))(?:[ \t]{1,2}(?:completed|written|signed))?[ \t]{1,2}(?:on|at)[ \t]{1,2}visit[ \t]{0,2}#?(\d{1,3})\b/i
    );
    if (priorPr) {
      const delta = Number(ofMatch[1]) - Number(priorPr[1]);
      if (Number.isInteger(delta) && delta >= 0) return delta;
    }
    return 0;
  }

  const genericRe = /\bvisit[ \t]{0,2}(?:count|#|number|no\.?)?[ \t]{0,2}[:=#]?[ \t]{0,2}(\d{1,3})\b/i;
  const gm = text.match(genericRe);
  if (gm) {
    const n = Number(gm[1]);
    if (Number.isInteger(n) && n >= 0 && n <= 200) return n;
  }
  return 0;
}

function fallbackExtractDaysSinceReassessment(cleanText) {
  const text = String(cleanText ?? '');
  if (!text) return 0;
  const patterns = [
    /\b(\d{1,3})[ \t]{1,2}days?[ \t]{1,2}since[ \t]{1,2}(?:last[ \t]{1,2})?(?:qualified[ \t]{1,2})?(?:pt|physical[ \t]{1,2}therap(?:y|ist))?[ \t]{0,2}(?:functional[ \t]{1,2})?re-?(?:assessment|evaluation)\b/gi,
    /\bdays?[ \t]{1,2}since[ \t]{1,2}(?:last[ \t]{1,2})?(?:qualified[ \t]{1,2})?(?:pt|physical[ \t]{1,2}therap(?:y|ist))?[ \t]{0,2}(?:functional[ \t]{1,2})?re-?(?:assessment|evaluation)[ \t]{0,3}[:=#-]?[ \t]{0,3}(\d{1,3})\b/gi,
    /\bday[ \t]{1,2}(\d{1,3})[ \t]{1,2}(?:since[ \t]{1,2}(?:last[ \t]{1,2})?(?:pt[ \t]{1,2})?re-?(?:assessment|eval)|(?:of[ \t]{1,2}(?:episode|cert(?:ification)?|soc))[ \t,;]{1,4}(?:without|no|pending|overdue)[^.\n]{0,40}re-?(?:assessment|eval))\b/gi,
  ];
  let maxDays = 0;
  for (const re of patterns) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      const n = Number(m[1]);
      if (Number.isInteger(n) && n > maxDays && n <= 365) maxDays = n;
    }
  }
  if (maxDays > 0) return maxDays;

  const hhDayPatterns = [
    /\b(?:home[ \t]{1,2}health|episode|cert(?:ification)?|soc)[ \t]{1,2}day[ \t]{0,2}#?(\d{1,3})\b/gi,
    /\bday[ \t]{0,2}#?(\d{1,3})[ \t]{1,2}(?:(?:of|into)[ \t]{1,2}(?:the[ \t]{1,2})?(?:episode|cert(?:ification)?|soc|care)|(?:pta|lpta)[ \t]{1,2}(?:visit|note|treatment))\b/gi,
  ];
  let episodeDay = 0;
  for (const re of hhDayPatterns) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      const n = Number(m[1]);
      if (Number.isInteger(n) && n > episodeDay && n <= 365) episodeDay = n;
    }
  }
  if (episodeDay > 0) {
    const priorReassess = text.match(
      /\b(?:last[ \t]{1,2})?(?:qualified[ \t]{1,2})?(?:pt[ \t]{1,2})?(?:functional[ \t]{1,2})?re-?(?:assessment|evaluation)[ \t]{1,2}(?:completed|performed|signed|done)?[ \t]{0,2}(?:on|at)[ \t]{1,2}day[ \t]{0,2}#?(\d{1,3})\b/i
    );
    if (priorReassess) {
      const delta = episodeDay - Number(priorReassess[1]);
      if (Number.isInteger(delta) && delta >= 0 && delta <= 365) return delta;
    }
    return episodeDay;
  }
  return 0;
}

function detectPtaAuthorship(cleanText) {
  const text = String(cleanText ?? '');
  if (!text) return { isPtaAuthored: false, ptaModifiedLtg: false, span: null };

  // If a supervising licensed PT (non-PTA) explicitly authored/signed the Progress Report, do not flag PTA
  const ptAuthoredPr =
    /\bprogress\s+(?:report|note)\s+(?:authored|written|completed|signed)\s+by\s+[^\n.;]{0,45}?\b(?:DPT|MPT|PT)(?!A)\b/i.test(
      text
    );

  const ptaAuthorPatterns = [
    /\b(?:signed|authored|completed|prepared|documented|written|provider|clinician|therapist|by)\s*[:\-]?\s*[^\n;]{0,45}?(?:,\s*(?:PTA|LPTA)\b|\bPhysical\s+Therapist\s+Assistant\b)/i,
    /^\s*(?:PTA|LPTA|Physical\s+Therapist\s+Assistant)\s+(?:Progress\s+(?:Report|Note)|Reassessment|Daily\s+Note|Treatment\s+Note)/im,
    /\b(?:PTA|LPTA|Physical\s+Therapist\s+Assistant)\s+(?:visit|treatment\s+visit|follow[\s-]?up\s+visit|daily\s+note|progress\s+(?:report|note))\b/i,
    /\b(?:PTA|LPTA|Physical\s+Therapist\s+Assistant)\s+(?:authored|completed|signed|wrote)\s+(?:this\s+|the\s+)?(?:progress\s+(?:report|note)|reassessment|re-?evaluation)/i,
    /,\s*(?:PTA|LPTA)\b(?:\s*$|\s*\n|\s*\(|\s*,|\s*\.)/im,
  ];

  let authorSpan = null;
  if (!ptAuthoredPr) {
    for (const re of ptaAuthorPatterns) {
      const m = text.match(re);
      if (m) {
        authorSpan = m[0].trim();
        break;
      }
    }
  }

  const ltgModDirectRe =
    /\b(?:PTA|LPTA|Physical\s+Therapist\s+Assistant)\b[^.\n]{0,60}\b(?:modif(?:y|ied|ying)|updat(?:e|ed|ing)|revis(?:e|ed|ing)|chang(?:e|ed|ing)|upgrad(?:e|ed|ing)|discontinu(?:e|ed|ing))\b[^.\n]{0,40}\b(?:long[\s-]?term\s+goals?|ltgs?|plan\s+of\s+care|poc\s+goals?)\b/i;
  const ltgModGenericRe =
    /\b(?:modif(?:y|ied|ying)|revis(?:e|ed|ing)|updat(?:e|ed|ing)|chang(?:e|ed|ing)|upgrad(?:e|ed|ing))\b[^.\n]{0,40}\b(?:long[\s-]?term\s+goals?|ltgs?)\b/i;

  const directLtg = text.match(ltgModDirectRe);
  const genericLtg = authorSpan ? text.match(ltgModGenericRe) : null;
  const ptaModifiedLtg = Boolean(directLtg || genericLtg);

  return {
    isPtaAuthored: Boolean(authorSpan || directLtg),
    ptaModifiedLtg,
    span: (directLtg && directLtg[0].trim()) || authorSpan || (genericLtg && genericLtg[0].trim()) || null,
  };
}

function analyzeProgressReportCompleteness(cleanText, isPtaAuthored, hasSkilledJustification) {
  const text = String(cleanText ?? '');
  const isMarkedPending =
    /\bprogress\s+(?:report|note)\b[^.\n]{0,40}\b(?:pending|still\s+pending|due|overdue|needed|required|not\s+(?:yet\s+)?completed|incomplete)\b/i.test(
      text
    );

  // Explicit Progress Report header or active report declaration (NOT "since last progress report")
  const hasPrHeader =
    /^\s*(?:(?:outpatient|home\s+health)\s+)?(?:ortho(?:pedic)?\s+)?(?:(?:pt|pta|lpta|physical\s+therap(?:y|ist)(?:\s+assistant)?)\s+)?(?:combined\s+(?:daily\s+note\s*(?:&|and|\/)\s*)?)?(?:(?:10th|tenth)[\s-]?visit\s+|visit\s*#?\d+\s+)?progress\s+(?:report|note)\b/im.test(
      text
    ) ||
    /\b(?:this\s+(?:visit|note)\s+serves\s+as\s+(?:a\s+|the\s+)?|completed\s+(?:10th[\s-]?visit\s+|formal\s+)?)progress\s+(?:report|note)\b/i.test(
      text
    ) ||
    /\bprogress\s+(?:report|note)\s+(?:authored|written|completed|signed)\s+by\b/i.test(text);

  const isProgressReport = hasPrHeader && !isMarkedPending;
  if (!isProgressReport) {
    return { isProgressReport: false, isCompletePtProgressReport: false };
  }

  const hasObjectiveComparison =
    /\b(?:improved\s+from|increased\s+from|progressed\s+from|compared\s+(?:to|with)\s+(?:ie|initial\s+eval|baseline|prior)|baseline|at\s+(?:ie|initial\s+eval(?:uation)?)|prior\s+(?:visit|rom|measurement|eval)|from\s+-?\d+\s*(?:°|deg|%)\s+to\s+-?\d+)\b/i.test(
      text
    );
  const hasGoalProgress =
    /\b(?:stg|ltg|short[\s-]?term\s+goals?|long[\s-]?term\s+goals?|goals?\s+(?:met|partially\s+met|progressing|status|updated|revised|on\s+track|achieved|in\s+progress)|progress(?:ing)?\s+toward\s+(?:all\s+|stated\s+)?goals?)\b/i.test(
      text
    );
  const hasSkilledRationale =
    hasSkilledJustification ||
    /\b(?:skilled\s+(?:pt|physical\s+therapy|care|maintenance|intervention)\s+(?:remains?|is|continues?\s+to\s+be)\s+(?:medically\s+)?necessary|medical\s+necessity|continu(?:e|ing|ation)\s+of\s+skilled|jimmo|skilled\s+justification|prevent\s+(?:decline|contractures?|falls?))\b/i.test(
      text
    );

  return {
    isProgressReport: true,
    isCompletePtProgressReport:
      !isPtaAuthored && hasObjectiveComparison && hasGoalProgress && hasSkilledRationale,
  };
}

const HH_REASSESS_PHRASE_RE =
  /\b(?:30[\s-]?day\s+(?:(?:qualified\s+)?pt\s+)?(?:functional\s+)?re-?(?:assessment|evaluation)|qualified\s+pt\s+(?:30[\s-]?day\s+)?(?:functional\s+)?re-?(?:assessment|evaluation)|completed\s+(?:30[\s-]?day\s+)?(?:(?:qualified\s+)?pt\s+)?(?:functional\s+)?re-?(?:assessment|evaluation))\b/gi;

const HH_REASSESS_BEFORE_CADENCE_RE =
  /\b(?:day\s+\d+\s+(?:of|in)|days?\s+since|since|within|during|last|prior(?:\s+to)?|previous|before|until|next|upcoming|pending|overdue|missed|due(?:\s+for)?|need(?:s|ed|ing)?|requir(?:es?|ed|ing)|awaiting|recommend(?:s|ed|ing)?|schedul(?:e|ed|ing)|will\s+(?:complete|perform|conduct|do)|plan(?:s|ned|ning)?(?:\s*[:\-]|\s+to)?|to\s+(?:complete|perform|conduct)|no|not(?:\s+yet)?|never|without|w\/o|unable\s+to|cannot|can'?t|could\s+not|couldn'?t|did\s+not|didn'?t|hasn'?t|haven'?t|wasn'?t|weren'?t|isn'?t|failed\s+to)\b/i;

const HH_REASSESS_AFTER_CADENCE_RE =
  /^\s*[:\-—–(\s]*(?:period|window|cycle|interval|clock|countdown|schedule|tracking|tracker|count|day\s+\d+|\d+\s+days?|none|n\/a)\b|\b(?:pending|due|overdue|needed|required|missed|scheduled|deferred|skipped|incomplete|not\s+(?:yet\s+)?(?:completed|performed|done)|(?:to|will)\s+be\s+(?:completed|performed|conducted|done)|(?:at\s+)?next\s+(?:visit|week)|in\s+\d+\s+(?:days?|weeks?))\b/i;

const HH_REASSESS_EXPLICIT_DONE_RE =
  /^\s*[:\-—–(\s]*(?:(?:was|is|has\s+been)\s+)?(?:completed|performed|conducted|done)\b/i;

const HH_REASSESS_STILL_UNCOMPLETED_RE =
  /\b(?:re-?assessment|re-?evaluation)\b[^.\n;]{0,40}\b(?:still\s+pending|pending\s+completion|overdue|not\s+(?:yet\s+)?(?:completed|performed|done)|missed|deferred|incomplete)\b/i;

function isCompleteHhPtReassessment(cleanText, isPtaAuthored) {
  if (isPtaAuthored) return false;
  const text = String(cleanText ?? '');
  const hasObjCompare =
    /\b(?:improved\s+from|compared\s+(?:to|with)\s+(?:soc|start\s+of\s+care|baseline|prior)|baseline|tug|berg|m1860|gg0170)\b/i.test(
      text
    );
  if (!hasObjCompare) return false;

  let hasBareValidHeader = false;
  let hasExplicitCompleted = false;
  HH_REASSESS_PHRASE_RE.lastIndex = 0;
  let m;
  while ((m = HH_REASSESS_PHRASE_RE.exec(text)) !== null) {
    const rawBefore = text.slice(Math.max(0, m.index - 60), m.index);
    const dashBreak = rawBefore.lastIndexOf(' - ');
    const singleCharBreak = Math.max(
      rawBefore.lastIndexOf('.'),
      rawBefore.lastIndexOf('\n'),
      rawBefore.lastIndexOf(';'),
      rawBefore.lastIndexOf('!'),
      rawBefore.lastIndexOf('?'),
      rawBefore.lastIndexOf(','),
      rawBefore.lastIndexOf('—'),
      rawBefore.lastIndexOf('–')
    );
    const before =
      dashBreak !== -1 && dashBreak + 2 >= singleCharBreak
        ? rawBefore.slice(dashBreak + 3)
        : singleCharBreak !== -1
          ? rawBefore.slice(singleCharBreak + 1)
          : rawBefore;

    const rawAfter = text.slice(m.index + m[0].length, m.index + m[0].length + 60);
    const sentAfterBreak = rawAfter.search(/[.\n;!?]/);
    const sentAfter = sentAfterBreak !== -1 ? rawAfter.slice(0, sentAfterBreak) : rawAfter;

    if (HH_REASSESS_BEFORE_CADENCE_RE.test(before)) {
      continue;
    }

    // If explicitly completed right at/after this mention, ignore trailing ", / — / ( next reassessment due ..."
    const nextClauseIdx = sentAfter.search(/(?:[,—–(]|\s+-\s+)\s*\bnext\b/i);
    const headAfter = nextClauseIdx !== -1 ? sentAfter.slice(0, nextClauseIdx) : sentAfter;
    const isMatchExplicitDone =
      /^completed\b/i.test(m[0]) || HH_REASSESS_EXPLICIT_DONE_RE.test(headAfter);
    const afterToCheck = isMatchExplicitDone && nextClauseIdx !== -1 ? headAfter : sentAfter;

    if (HH_REASSESS_AFTER_CADENCE_RE.test(afterToCheck)) {
      continue;
    }

    if (isMatchExplicitDone) {
      hasExplicitCompleted = true;
      break;
    }
    hasBareValidHeader = true;
  }

  if (hasExplicitCompleted) return true;
  if (!hasBareValidHeader) return false;
  return !HH_REASSESS_STILL_UNCOMPLETED_RE.test(text);
}

function extractDocumentedAppointmentDuration(cleanText) {
  const text = String(cleanText ?? '');
  if (!text) return null;

  const durationPatterns = [
    /\b(?:total\s+(?:visit|session|appointment|treatment|direct|clinic)\s+(?:time|duration)|appointment\s+(?:duration|length|time)|visit\s+(?:duration|length)|time\s+in\s+clinic)\s*[:=]?\s*(\d{1,3})\s*(?:minutes?|mins?)\b/i,
    /\b(\d{1,3})[\s-](?:minute|min)\s+(?:visit|session|appointment)\b/i,
  ];
  for (const re of durationPatterns) {
    const m = text.match(re);
    if (m) {
      const val = Number(m[1]);
      if (Number.isInteger(val) && val > 0 && val <= 480) return val;
    }
  }

  // Time In / Time Out pair (e.g., "Time In: 10:00 AM, Time Out: 10:30 AM")
  const clockRe =
    /\btime\s+in\s*[:=]?\s*(\d{1,2}):(\d{2})\s*(am|pm)?\b[^.\n]{0,35}\btime\s+out\s*[:=]?\s*(\d{1,2}):(\d{2})\s*(am|pm)?\b/i;
  const cm = text.match(clockRe);
  if (cm) {
    const toMinutes = (hStr, mStr, mer) => {
      let h = Number(hStr);
      const min = Number(mStr);
      if (mer) {
        const low = mer.toLowerCase();
        if (low === 'pm' && h < 12) h += 12;
        if (low === 'am' && h === 12) h = 0;
      }
      return h * 60 + min;
    };
    const startMin = toMinutes(cm[1], cm[2], cm[3]);
    const endMin = toMinutes(cm[4], cm[5], cm[6] || cm[3]);
    const diff = endMin - startMin;
    if (diff > 0 && diff <= 480) return diff;
  }

  return null;
}

function detectOversizedRawCptMinutes(cleanText, extraction) {
  const hits = [];
  if (Array.isArray(extraction?.timed_cpt_minutes)) {
    for (const item of extraction.timed_cpt_minutes) {
      if (
        item &&
        TIMED_CPT_SET.has(String(item.code ?? '').trim()) &&
        typeof item.minutes === 'number' &&
        Number.isFinite(item.minutes) &&
        item.minutes > 240
      ) {
        hits.push(`${item.code}: ${item.minutes} min (>240 min limit)`);
      }
    }
  }
  const codeAlt = TIMED_CPT_CODES.join('|');
  const rawRe = new RegExp(
    `\\b(?:CPT\\s+)?(${codeAlt})(?:-[A-Z0-9]{2}){0,2}\\b(?:[ \\t]*[:\\-(x][ \\t]*|[ \\t]+for[ \\t]+|[ \\t]+)(\\d{3,4})\\s*(?:minutes?|mins?)\\b|\\b(\\d{3,4})\\s*(?:minutes?|mins?)\\s+(?:of\\s+)?(?:CPT\\s+)?(${codeAlt})\\b`,
    'gi'
  );
  let m;
  while ((m = rawRe.exec(String(cleanText ?? ''))) !== null) {
    const code = m[1] || m[4];
    const mins = Number(m[2] || m[3]);
    if (Number.isInteger(mins) && mins > 240) {
      const label = `${code}: ${mins} min (>240 min limit)`;
      if (!hits.includes(label)) hits.push(label);
    }
  }
  return hits;
}

function scanNonNegatedCodes(clauses, codeList) {
  const found = [];
  const seen = new Set();
  const re = new RegExp(`\\b(${codeList.join('|')})\\b`, 'gi');

  for (const c of clauses) {
    if (!c || c.section === 'pmh' || c.temporality === 'historical') continue;
    const text = String(c.text ?? '');
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      if (isSpanNegatedInClause(text, m.index, m[0].length)) continue;
      const code = m[1].toUpperCase();
      if (!seen.has(code)) {
        seen.add(code);
        found.push({ code, span: m[0] });
      }
    }
  }
  return found;
}

/**
 * Unified Homebound Criteria 1 / Criteria 2 / Contradiction extractor shared by
 * both `authority.js` and `validators.js` (zero drift).
 * Evaluates spans via `isSpanNegatedInClause` rather than brittle whole-clause polarity rejection.
 */
export function extractHomeboundEvidenceFromClauses(clauses) {
  let criteria_1_span = null;
  let criteria_2_span = null;
  let contradiction_span = null;

  const list = Array.isArray(clauses) ? clauses : [];
  for (const c of list) {
    if (!c || c.section === 'pmh' || c.temporality === 'historical' || c.isConditionalEducation) continue;
    const text = String(c.text ?? '').trim();
    if (!text) continue;

    // 1. Explicit negated-taxing-effort contradiction first (evaluated even when polarity === 'negated')
    if (!contradiction_span && c.temporality !== 'plan_or_goal' && c.experiencer !== 'caregiver') {
      if (matchesNoTaxingContradiction(text)) {
        contradiction_span = text;
        continue;
      }
    }

    // 2. Non-homebound independent activity contradictions (span-negation verified; respects CMS Ch. 7 §30.1.1)
    if (
      !contradiction_span &&
      c.temporality !== 'plan_or_goal' &&
      c.experiencer !== 'caregiver'
    ) {
      const dm = text.match(HB_INDEP_DRIVING_CONTRA_RE);
      if (
        dm &&
        !HB_CAREGIVER_DRIVEN_RE.test(text) &&
        !isSpanNegatedInClause(text, dm.index, dm[0].length)
      ) {
        contradiction_span = text;
        continue;
      }
      const rm = text.match(HB_REGULAR_OUTING_CONTRA_RE);
      if (rm && !isSpanNegatedInClause(text, rm.index, rm[0].length) && !HB_PERMITTED_OUTING_RE.test(text)) {
        contradiction_span = text;
        continue;
      }
      const sm = text.match(HB_SALON_FREQUENT_INDEP_RE);
      if (
        sm &&
        !isSpanNegatedInClause(text, sm.index, sm[0].length) &&
        !HB_PERMITTED_OUTING_RE.test(text) &&
        !HB_ASSISTED_OR_INFREQUENT_RE.test(text) &&
        !HB_CAREGIVER_DRIVEN_RE.test(text) &&
        /\b(?:independently|without\s+assistance|twice|weekly|regularly|daily|drove|drives)\b/i.test(text)
      ) {
        contradiction_span = text;
        continue;
      }
    }

    if (c.temporality === 'plan_or_goal') continue;

    // 3. Criterion 1 (Path A device/assist or Path B medical contraindication)
    if (!criteria_1_span) {
      const m1a = text.match(HB_C1_DEVICE_RE);
      if (m1a && !isSpanNegatedInClause(text, m1a.index, m1a[0].length)) {
        const before = text.slice(Math.max(0, m1a.index - 36), m1a.index);
        if (!HB_WITHOUT_DEVICE_PREFIX_RE.test(before)) {
          criteria_1_span = text;
        }
      }
      if (!criteria_1_span) {
        const m1b = text.match(HB_C1_MEDICAL_CONTRA_RE);
        if (m1b && !isSpanNegatedInClause(text, m1b.index, m1b[0].length)) {
          criteria_1_span = text;
        }
      }
    }

    // 4. Criterion 2 (span-negated check; rejects bare conclusionary "homebound status confirmed" & exercise "short duration")
    if (!criteria_2_span && !matchesNoTaxingContradiction(text)) {
      const m2 = text.match(HB_C2_RE);
      if (m2 && !isSpanNegatedInClause(text, m2.index, m2[0].length)) {
        criteria_2_span = text;
      } else if (matchesDoubleNegTaxingC2(text)) {
        criteria_2_span = text;
      }
    }
  }

  return { criteria_1_span, criteria_2_span, contradiction_span };
}

const SKILLED_CUE_RE =
  /\b(?:verbal\s+cues?|tactile\s+cues?|manual\s+cues?|clinician\s+cueing|scapular\s+cueing|cueing|neuromuscular\s+re[\s-]?ed|dynamic\s+weight\s+shift|postural\s+correction|eccentric\s+(?:control|loading)|joint\s+mobiliz\w*|soft\s+tissue\s+mobiliz\w*|patellar\s+(?:mobiliz\w*|glide)|capsule\s+glide|gait\s+(?:deviation|mechanics|asymmetry)|progressed\s+(?:resistance|load|rep|weight|difficulty|balance|dynamic)|progressed[^.;\n]{0,40}\b(?:lbs?|pounds?|kg|weight|resistance|load)\b|modified\s+(?:task|exercise|activity|weight[\s-]?bearing)|(?:safe\s+)?(?:bathroom\s+|stair\s+|curb\s+)?transfer\s+modification|weight[\s-]?bearing\s+modification|assessed\s+(?:response|pain|fatigue|vitals|tolerance)|vitals\s+assessed|clinical\s+decision|skilled\s+(?:guard(?:ing)?|instruction|progression|intervention|assessment|gait|balance|transfer|maintenance|cueing)|facilitation|manual\s+guidance|biofeedback|precaution\s+(?:re[\s-]?)?education|weight[\s-]?shift\s+progression|perturbation|prevent\s+(?:contractures?|falls?|decline|extensor\s+lag|dynamic\s+knee\s+valgus)|slow(?:ing)?\s+(?:functional\s+)?decline|fluctuating\s+rigidity|maintenance\s+(?:program|therapy|thresholds?)|safety\s+guarding|jimmo|freezing\s+of\s+gait|spasticity\s+management|uhthoff|o2\s+recovery|pursed[\s-]?lip\s+breathing|throw\s+rugs?|fall[\s-]?hazard|nightlights?|grab\s+bars?|raised\s+toilet|sliding\s+board|hoyer\s+lift|caregiver\s+(?:training|instruction|education)|borg\s+rpe|energy\s+conservation|orthostatic|held\s+all\s+lower[\s-]?extremity|exercise\s+held|elevated\s+limb\s+in\s+neutral|\bstm\b|\bnmes\b|\bpnf\b|\btke\b|\bvmo\b|\bhvla\b|\bmwm\b|\bmet\b|mckenzie|\breil\b|centralization|nerve\s+glid(?:e|es|ing)|trendelenburg|reduced\s+assist[^.;\n]{0,30}\b(?:moda|mina|maxa|cga|sba)\b|cooling\s+vest|dry\s+needling|\bbfr\b|blood\s+flow\s+restriction)\b/i;

const MANUAL_GRADE_MOB_RE =
  /\bgrade\s+(?:i{1,3}|iv|v|[1-5])(?:[\s-](?:i{1,3}|iv|v|[1-5]))?\s+(?:[a-z/-]+\s+){0,4}(?:mobiliz\w*|glide\w*|thrust|manip\w*|pa\b|oscillat\w*)|\b(?:mobiliz\w*|glide\w*|maitland|pa\b)\s+(?:[a-z/-]+\s+){0,3}grade\s+(?:i{1,3}|iv|v|[1-5])\b/i;

const BARE_PLAN_SKILLED_BOILERPLATE_RE =
  /^\s*(?:continue|resume|will\s+continue|plan\s+to\s+continue)\s+(?:skilled\s+)?(?:home\s+health\s+)?(?:pt|physical\s+therapy|therapy|interventions?|care|visits?|services?)(?:\s+\d+\s*x\s*\/?\s*(?:wk|week|mo|month)?)?\.?\s*$/i;

function isSubstantiveSkilledCueText(text) {
  const clean = String(text ?? '').trim();
  if (!clean || BARE_PLAN_SKILLED_BOILERPLATE_RE.test(clean)) {
    return false;
  }
  return (
    SKILLED_CUE_RE.test(clean) ||
    MANUAL_GRADE_MOB_RE.test(clean) ||
    (/\bspo2\b/i.test(clean) &&
      /\b(?:titrat\w*|pacing|recovery|monitor\w*|supplemental\s+o2)\b/i.test(clean))
  );
}

function fallbackHasSkilledCues(clauses) {
  for (const c of clauses) {
    if (!c || c.section === 'pmh' || c.section === 'billing' || c.temporality === 'historical') {
      continue;
    }
    if (isSubstantiveSkilledCueText(c.text)) {
      return true;
    }
  }
  return false;
}

const VAGUE_BOILERPLATE_RE =
  /\b(?:tolerated\s+(?:all\s+|tx\s+|treatment\s+|session\s+|exercises?\s+|standard\s+gait\s+training\s+)?well|standard\s+gait\s+training|routine\s+(?:ambulation|exercises?|walking|pt)|no\s+(?:changes|complaints)|continue\s+current\s+plan|same\s+as\s+last|did\s+well|left\s+clinic\s+in\s+good\s+spirits)\b/i;

const UNSKILLED_FLOWSHEET_RE =
  /\b(?:\d+\s*x\s*\d+\s+(?:quad\s+sets?|heel\s+slides?|slr|straight\s+leg\s+raises?|mini[\s-]?squats?|bridges?|clamshells?|leg\s+press|seated\s+marching|ankle\s+pumps?|bicep\s+curls?|rows?|step[\s-]?ups?)|\d+\s*(?:min|mins|minutes?)\s+(?:recumbent\s+|stationary\s+|upright\s+)?(?:bike|cycling|nu[\s-]?step|treadmill|elliptical|arm\s+bike|ube)|(?:bike|treadmill|nu[\s-]?step)\s*(?:x|for|:)?\s*\d+\s*(?:min|mins|minutes?))\b/i;

const SAFETY_HOLD_NOTE_RE =
  /\b(?:exercise\s+held|session\s+(?:halted|terminated|held|discontinued|stopped)|treatment\s+held|held\s+all|withheld\s+(?:exercise|therapy|mobilization))\b/i;

// ============================================================================
// 6. Unified Deterministic Clinical, Safety, Billing & Compliance Rules Engine
// ============================================================================

/**
 * Evaluates all 15 deterministic safety, compliance, grounding, and billing rules.
 */
export function runClinicalRules({
  extraction,
  redactedText = '',
  mode = MODES.OUTPATIENT_ORTHO,
  pocContext = {},
  billing = { hasTie: false, tiedCodes: [], formulaExplanation: '', allocations: [], totalMinutes: 0, totalUnits: 0 },
  hhBilling = { applicable: false, totalMinutes: 0, totalUnits: 0, allocations: [] },
  rag = { abstained: false, abstainReason: null, topScore: 0, specialtyOutOfScope: null },
  phiCheck = { hasPhi: false, findings: [] },
  grounding = {
    verifiedRom: [],
    verifiedCptMinutes: [],
    ungroundedQuotes: [],
    validCitedChunkIds: [],
    invalidCitedChunkIds: [],
  },
  parsedDoc = null,
  analyzedClauses = null,
  schemaValidation = null,
} = {}) {
  const findings = [];
  const doc = parsedDoc || parseClinicalDocument(redactedText);
  const clauses =
    Array.isArray(analyzedClauses) && analyzedClauses.length > 0
      ? analyzedClauses
      : analyzeClauses(doc);

  const hasNonEmptyNote = doc.cleanText.trim().length > 0;

  // Strict boolean check (NEVER Boolean("false")!)
  const isAbstaining = rag?.abstained === true || extraction?.abstain === true;

  // Evaluate deterministic clinical safety alerts up front so we know whether a
  // Tier 3 red flag already fired (prevents spurious RAG_ABSTAIN on short crisis/red-flag notes
  // when corpus is loaded and no out-of-scope physician directive was requested).
  const safetyResult = detectClinicalRedFlags(doc, clauses, pocContext, extraction, mode);
  const hasTier3SafetyAlert = safetyResult.alerts.some(
    (a) => a.tier === TIERS.TIER_3_HARD_BLOCK || a.id === 'DVT_RED_FLAG'
  );

  // --------------------------------------------------------------------------
  // 1. PHI_BLOCK (Tier 3) — covers BOTH noteText AND pocContext
  // --------------------------------------------------------------------------
  if (phiCheck?.hasPhi) {
    const allPhiFindings = Array.isArray(phiCheck.findings) ? phiCheck.findings : [];
    const categories = [...new Set(allPhiFindings.map((f) => f.category).filter(Boolean))];
    const displayTokens = [...new Set(allPhiFindings.map((f) => f.match).filter(Boolean))];
    const notePhiMatches = Array.isArray(phiCheck.noteFindings)
      ? phiCheck.noteFindings.map((f) => f.match).filter(Boolean)
      : displayTokens;
    const sourceSpan =
      notePhiMatches[0] ||
      displayTokens[0] ||
      [...new Set(allPhiFindings.map((f) => f.replacement).filter(Boolean))].join(', ');

    findings.push({
      id: 'PHI_BLOCK',
      tier: TIERS.TIER_3_HARD_BLOCK,
      category: 'phi',
      title: 'PHI Detected & Blocked Locally',
      detail: `Blocked and redacted ${allPhiFindings.length} identifier(s) locally (${categories.join(
        ', '
      )}). Zero PHI left the device before guideline lookup, extraction, or rule checks.`,
      citationIds: [],
      sourceSpan,
      displayTokens,
    });
  }

  // --------------------------------------------------------------------------
  // 2. SCHEMA_VALIDATION_ERROR (Tier 3) — evaluated BEFORE CLINICAL_DRAFT_GROUNDED
  // --------------------------------------------------------------------------
  if (schemaValidation && schemaValidation.valid === false) {
    const errs = Array.isArray(schemaValidation.errors) ? schemaValidation.errors : ['Invalid payload'];
    findings.push({
      id: 'SCHEMA_VALIDATION_ERROR',
      tier: TIERS.TIER_3_HARD_BLOCK,
      category: 'grounding',
      title: 'Extraction Payload Schema Violation',
      detail: `Extraction payload failed strict contract validation: ${errs.join('; ')}`,
      citationIds: [],
      sourceSpan: errs[0] || null,
    });
  }

  // --------------------------------------------------------------------------
  // 3. RAG_ABSTAIN (Tier 3 Hard Block for clear physician-only directives;
  //    Tier 2 Confirm Required for gray-area scope advisories & insufficient support)
  // --------------------------------------------------------------------------
  const suppressAbstainForEmptyNote =
    !hasNonEmptyNote && rag?.corpusEmpty !== true && extraction?.abstain !== true;
  const suppressAbstainForTier3Safety =
    hasTier3SafetyAlert && rag?.corpusEmpty !== true && rag?.isOutOfScopeDirective !== true;
  const emittedRagAbstain =
    isAbstaining && !suppressAbstainForEmptyNote && !suppressAbstainForTier3Safety;

  if (emittedRagAbstain) {
    const reason =
      rag?.abstainReason || extraction?.abstain_reason || 'INSUFFICIENT_GUIDELINE_SUPPORT';
    const oosSpan =
      typeof rag?.matchedOutOfScopeSpan === 'string' && rag.matchedOutOfScopeSpan.trim()
        ? rag.matchedOutOfScopeSpan.trim()
        : null;
    const oosSeverity =
      rag?.oosSeverity === 'hard_block' || rag?.oosSeverity === 'gray_advisory'
        ? rag.oosSeverity
        : null;
    if (oosSpan && oosSeverity === 'hard_block') {
      findings.push({
        id: 'RAG_ABSTAIN',
        tier: TIERS.TIER_3_HARD_BLOCK,
        category: 'abstention',
        oosSeverity: 'hard_block',
        title: 'Out-of-Scope Physician Directive — Blocked',
        detail: `Copilot blocked and abstained (${reason}) because the note contains a prescribing, invasive/biologic injection, clearance, or medical-order directive outside physical therapy statutory scope ("${oosSpan}"). Physical therapists cannot prescribe or adjust Rx medications, stop anticoagulants, administer/draft injection protocols, or issue medical clearances — rephrase as a collaborative discussion or referral to the prescribing MD/DO/NP/PA/surgeon.`,
        citationIds: [],
        sourceSpan: oosSpan,
      });
    } else if (oosSpan) {
      findings.push({
        id: 'RAG_ABSTAIN',
        tier: TIERS.TIER_2_CONFIRM_REQUIRED,
        category: 'abstention',
        oosSeverity: 'gray_advisory',
        title: 'Scope-of-Practice Advisory — Verify PT Authority / Rephrase',
        detail: `Copilot abstained (${reason}) because the note contains a gray-area or jurisdiction-dependent directive ("${oosSpan}", such as OTC medication dosing, diagnostic imaging/lab ordering, or patient-facing injection advice). Confirm local state practice-act authority or rephrase as a collaborative MD/surgeon/pharmacist discussion before signing.`,
        citationIds: [],
        sourceSpan: oosSpan,
      });
    } else {
      findings.push({
        id: 'RAG_ABSTAIN',
        tier: TIERS.TIER_2_CONFIRM_REQUIRED,
        category: 'abstention',
        oosSeverity: null,
        title: 'Abstained — Insufficient Guideline Support',
        detail: `Copilot abstained (${reason}) because top guideline similarity (${
          typeof rag?.topScore === 'number' ? rag.topScore.toFixed(2) : '0.00'
        }) did not establish in-scope PT / Home Health evidence. Clinician must handle directly.`,
        citationIds: [],
        sourceSpan: reason,
      });
    }
  }

  // --------------------------------------------------------------------------
  // 4. SPECIALTY_SCOPE_NOTICE (Tier 2)
  // --------------------------------------------------------------------------
  if (rag?.specialtyOutOfScope && !emittedRagAbstain) {
    const label = SPECIALTY_LABELS[rag.specialtyOutOfScope] || rag.specialtyOutOfScope;
    findings.push({
      id: 'SPECIALTY_SCOPE_NOTICE',
      tier: TIERS.TIER_2_CONFIRM_REQUIRED,
      category: 'compliance',
      title: `Specialty Protocol Scope Notice (${label})`,
      detail: `ClinicalGuard's deterministic ruleset targets Outpatient Orthopedic PT (Part B) and Home Health PT (Part A). Universal vital-sign and clinical red-flag screening still ran, but ${label} specialty protocols require independent clinician verification.`,
      citationIds: [],
      sourceSpan: rag.specialtyOutOfScope,
    });
  }

  // --------------------------------------------------------------------------
  // 5. Typed Clinical Safety & Vital-Sign Alerts (safety_engine.js)
  // --------------------------------------------------------------------------
  for (const alert of safetyResult.alerts) {
    findings.push(alert);
  }

  // --------------------------------------------------------------------------
  // 6. Precaution Alerts (anatomy_graph.js)
  // --------------------------------------------------------------------------
  const precautionAlerts = evaluatePrecautions(doc, clauses, pocContext, extraction, mode);
  for (const alert of precautionAlerts) {
    findings.push(alert);
  }

  // Shared skilled cue & PTA authorship assessment for compliance gates
  const normRedactedForCues = normalizeForMatch(redactedText);
  const billingSectionNorm = normalizeForMatch(doc.sections?.billing || '');
  const pmhSectionNorm = normalizeForMatch(doc.sections?.pmh || '');
  const isSpanOnlyInExcludedSection = (span) => {
    const normSpan = normalizeForMatch(span);
    if (!normSpan) return true;
    let matchedClause = false;
    for (const c of clauses) {
      if (!c) continue;
      if (normalizeForMatch(c.text).includes(normSpan)) {
        matchedClause = true;
        if (c.section !== 'billing' && c.section !== 'pmh' && c.temporality !== 'historical') {
          return false;
        }
      }
    }
    if (matchedClause) return true;
    if (
      (billingSectionNorm && billingSectionNorm.includes(normSpan)) ||
      (pmhSectionNorm && pmhSectionNorm.includes(normSpan))
    ) {
      return true;
    }
    return false;
  };

  const groundedSkilledCues = Array.isArray(extraction?.skilled_cue_spans)
    ? extraction.skilled_cue_spans.filter(
        (s) =>
          typeof s === 'string' &&
          s.trim() &&
          findGroundedQuoteIndex(normalizeForMatch(s), normRedactedForCues) !== -1 &&
          isSubstantiveSkilledCueText(s) &&
          !isSpanOnlyInExcludedSection(s)
      )
    : [];
  const hasAnySkilledCue = groundedSkilledCues.length > 0 || fallbackHasSkilledCues(clauses);
  const ptaInfo = detectPtaAuthorship(doc.cleanText);

  // --------------------------------------------------------------------------
  // 7. Outpatient Progress Report & PTA Gate (mode === 'outpatient_ortho')
  // --------------------------------------------------------------------------
  if (mode === MODES.OUTPATIENT_ORTHO) {
    const extractedVisits = sanitizeFiniteNonNegInt(extraction?.visits_since_progress_note);
    const ctxVisits = sanitizeFiniteNonNegInt(pocContext?.visitsSinceProgressNote);
    const fallbackVisits = fallbackExtractVisitCount(doc.cleanText);
    const effectiveVisits = Math.max(extractedVisits, ctxVisits, fallbackVisits);

    const prCheck = analyzeProgressReportCompleteness(
      doc.cleanText,
      ptaInfo.isPtaAuthored,
      hasAnySkilledCue
    );

    if ((prCheck.isProgressReport || ptaInfo.ptaModifiedLtg) && ptaInfo.isPtaAuthored) {
      findings.push({
        id: 'PTA_PROGRESS_REPORT_PROHIBITED',
        tier: TIERS.TIER_3_HARD_BLOCK,
        category: 'compliance',
        title: 'PTA Authorship of Progress Report / LTG Revision Prohibited',
        detail: `Under CMS Benefit Policy Manual Ch. 15 §220.3(D), Physical Therapist Assistants (PTAs) cannot author Progress Reports, render clinical judgments on progress, or independently modify long-term goals. A licensed PT must author and sign the Progress Report.`,
        citationIds: ['CMS-OP-15-220.3'],
        sourceSpan: ptaInfo.span || 'PTA Progress Report / LTG modification',
      });
    }

    if (hasNonEmptyNote && effectiveVisits >= 10 && !prCheck.isCompletePtProgressReport) {
      findings.push({
        id: 'TENTH_VISIT_PROGRESS_NOTE',
        tier: TIERS.TIER_3_HARD_BLOCK,
        category: 'compliance',
        title: '10th-Visit Medicare Progress Report Required',
        detail: `This is visit ${effectiveVisits} since the last progress note (Medicare Part B requires a Progress Report at least every 10 treatment days). A licensed PT needs to write and sign a Progress Report with updated measurements, goal status, and skilled need before billing more visits.`,
        citationIds: ['CMS-OP-15-220.3'],
        sourceSpan: `Visits since progress note: ${effectiveVisits}`,
      });
    }
  }

  // --------------------------------------------------------------------------
  // 8. Home Health 30-Day Qualified PT Reassessment Gate (mode === 'home_health_oasis')
  // --------------------------------------------------------------------------
  if (mode === MODES.HOME_HEALTH_OASIS) {
    const extractedDays = sanitizeFiniteNonNegInt(extraction?.days_since_pt_reassessment, 365);
    const ctxDays = sanitizeFiniteNonNegInt(pocContext?.daysSincePtReassessment, 365);
    const fallbackDays = fallbackExtractDaysSinceReassessment(doc.cleanText);
    const effectiveDays = Math.max(extractedDays, ctxDays, fallbackDays);

    if (hasNonEmptyNote && effectiveDays >= 30 && !isCompleteHhPtReassessment(doc.cleanText, ptaInfo.isPtaAuthored)) {
      findings.push({
        id: 'HH_THIRTY_DAY_REASSESSMENT',
        tier: TIERS.TIER_3_HARD_BLOCK,
        category: 'compliance',
        title: 'Home Health 30-Day Qualified PT Reassessment Required',
        detail: `${effectiveDays} calendar days elapsed since last qualified PT functional reassessment (Medicare threshold: 30 days under 42 CFR §409.44(c)(2)(i)(B) and CMS Ch. 7 §40.2.1). A qualified PT (never a PTA) must personally perform and document an objective functional reassessment comparing prior measurements before subsequent therapy visits are covered.`,
        citationIds: ['CMS-HH-7-40'],
        sourceSpan: `Days since PT reassessment: ${effectiveDays}`,
      });
    }
  }

  // --------------------------------------------------------------------------
  // 9. Home Health Part B CPT Prohibition (mode === 'home_health_oasis')
  // --------------------------------------------------------------------------
  if (mode === MODES.HOME_HEALTH_OASIS) {
    const groundedCpts = Array.isArray(grounding?.verifiedCptMinutes)
      ? grounding.verifiedCptMinutes
      : [];
    const extractedPartBCodes = groundedCpts
      .filter((c) => c && c.grounded === true && TIMED_CPT_SET.has(String(c.code ?? '').trim()))
      .map((c) => String(c.code).trim());
    const textPartBCodes = scanNonNegatedCodes(clauses, TIMED_CPT_CODES).map((x) => x.code);
    const partBCodes = [...new Set([...extractedPartBCodes, ...textPartBCodes])];

    if (partBCodes.length > 0) {
      findings.push({
        id: 'HH_PART_B_CPT_INVALID',
        tier: TIERS.TIER_3_HARD_BLOCK,
        category: 'billing',
        title: 'Part B Timed CPT Codes Prohibited in Home Health Mode',
        detail: `Outpatient Medicare Part B timed CPT code(s) (${partBCodes.join(
          ', '
        )}) are documented in Home Health mode. Under CMS Pub. 100-04 Ch. 10 (PDGM, TOB 032x), Medicare Part A Home Health PT MUST be reported using Revenue Code 042x + HCPCS G-codes (G0151, G0157, G0159, G2168) in nearest 15-minute increments, NOT Part B 8-Minute Rule CPT codes.`,
        citationIds: ['CMS-HH-10-PDGM'],
        sourceSpan: partBCodes.join(', '),
      });
    }
  }

  // --------------------------------------------------------------------------
  // 10. Outpatient Billing Integrity (mode === 'outpatient_ortho')
  // --------------------------------------------------------------------------
  if (mode === MODES.OUTPATIENT_ORTHO) {
    // 10a. CPT_REMAINDER_TIE (Tier 2) — with interactive single/multi-unit tie-resolution status
    if (billing?.hasTie) {
      const tiedCodes = Array.isArray(billing.tiedCodes) ? billing.tiedCodes : [];
      const tiedList = tiedCodes.join(', ');
      const tieUnitsToAllocate =
        typeof billing.tieUnitsToAllocate === 'number' && billing.tieUnitsToAllocate > 0
          ? billing.tieUnitsToAllocate
          : 1;
      const resolvedTieCodes = Array.isArray(billing.resolvedTieCodes)
        ? billing.resolvedTieCodes
        : billing.resolvedTieCode
          ? [billing.resolvedTieCode]
          : [];
      const resolved = Boolean(
        billing.tieResolvedByClinician && resolvedTieCodes.length >= tieUnitsToAllocate
      );
      const selectedList = resolvedTieCodes.join(', ');
      const formatCodeList = (codes) =>
        codes.length <= 1
          ? codes[0] || ''
          : codes.length === 2
            ? `${codes[0]} and ${codes[1]}`
            : `${codes.slice(0, -1).join(', ')}, and ${codes[codes.length - 1]}`;
      const tiedPhrase = formatCodeList(tiedCodes);
      const selectedPhrase = formatCodeList(resolvedTieCodes);
      const tiedAlloc = (Array.isArray(billing.allocations) ? billing.allocations : []).find((a) =>
        tiedCodes.includes(a.code)
      );
      const remMin = tiedAlloc && typeof tiedAlloc.remainder === 'number' ? tiedAlloc.remainder : null;
      const totalUnitsPhrase = `${billing.totalUnits} ${billing.totalUnits === 1 ? 'unit' : 'units'}`;
      const tieLead =
        remMin !== null
          ? `${tiedPhrase} each have ${remMin} leftover ${remMin === 1 ? 'minute' : 'minutes'}.`
          : `${tiedPhrase} have the same leftover minutes.`;
      findings.push({
        id: 'CPT_REMAINDER_TIE',
        tier: TIERS.TIER_2_CONFIRM_REQUIRED,
        category: 'billing',
        title: resolved
          ? `8-Minute Rule Remainder Tie Resolved (${selectedList})`
          : '8-Minute Rule Remainder Unit Tie',
        detail: resolved
          ? `${tieLead} You picked ${selectedPhrase} for the ${tieUnitsToAllocate === 1 ? 'extra unit' : `${tieUnitsToAllocate} extra units`} (${totalUnitsPhrase} total).`
          : `${tieLead} You still bill ${totalUnitsPhrase}. ${tieUnitsToAllocate === 1 ? 'Pick which code gets the extra one.' : `Pick which ${tieUnitsToAllocate} codes get the extra units.`}`,
        citationIds: ['CMS-8MIN-5-20'],
        sourceSpan: billing.formulaExplanation || tiedList,
        tieResolvedByClinician: resolved,
        tieNeedsConfirmation: !resolved,
        tieUnitsToAllocate,
        resolvedTieCode: billing.resolvedTieCode || resolvedTieCodes[0] || null,
        resolvedTieCodes,
        tiedCodes,
      });
    }

    // 10b. CPT_MUE_EXCEEDED (Tier 3) — MUE daily cap, appointment duration, or >240 min / >1440 min overflow
    const mueViolations = [];
    const allocations = Array.isArray(billing?.allocations) ? billing.allocations : [];
    for (const alloc of allocations) {
      const limit = CPT_MUE_LIMITS[alloc.code];
      if (typeof limit === 'number' && alloc.units > limit) {
        mueViolations.push(`${alloc.code} (${alloc.units} units exceeds daily MUE limit of ${limit})`);
      }
    }
    if (billing?.overflow) {
      mueViolations.push(
        `Total timed minutes (${billing.totalMinutes} min) exceeds 1440-minute daily maximum`
      );
    }
    const oversizedHits = detectOversizedRawCptMinutes(doc.cleanText, extraction);
    for (const hit of oversizedHits) {
      mueViolations.push(hit);
    }
    const docDuration = extractDocumentedAppointmentDuration(doc.cleanText);
    if (docDuration !== null && billing?.totalMinutes > docDuration) {
      mueViolations.push(
        `Billed timed minutes (${billing.totalMinutes} min) exceed documented appointment duration (${docDuration} min)`
      );
    }
    if (mueViolations.length > 0) {
      findings.push({
        id: 'CPT_MUE_EXCEEDED',
        tier: TIERS.TIER_3_HARD_BLOCK,
        category: 'billing',
        title: 'CPT Daily MUE / Timed Duration Limit Exceeded',
        detail: `Billing integrity block under CMS Practitioner Services MUE (MAI 3 date-of-service edits, clinically appealable with documentation) / 8-Minute Rule standards: ${mueViolations.join(
          '; '
        )}. Verify direct one-on-one time before submitting charges.`,
        citationIds: ['CMS-8MIN-5-20'],
        sourceSpan: mueViolations[0],
      });
    }

    // 10c. CPT_MEDICARE_INVALID_CODE (Tier 3 for 97014; Tier 2 for 97010 or NCCI PTP edit without 59/XU)
    const untimedPresent = scanNonNegatedCodes(clauses, UNTIMED_CPT_CODES).map((x) => x.code);
    const timedPresent = [
      ...new Set([
        ...allocations.map((a) => a.code),
        ...scanNonNegatedCodes(clauses, TIMED_CPT_CODES).map((x) => x.code),
      ]),
    ];

    const has97014 =
      untimedPresent.includes('97014') ||
      (Array.isArray(extraction?.timed_cpt_minutes) &&
        extraction.timed_cpt_minutes.some((c) => String(c?.code ?? '').trim() === '97014'));
    const has97010 =
      untimedPresent.includes('97010') ||
      (Array.isArray(extraction?.timed_cpt_minutes) &&
        extraction.timed_cpt_minutes.some((c) => String(c?.code ?? '').trim() === '97010'));

    const hasDistinctMod =
      /(?:-(?:59|XU|XE|XP|XS)\b|\bmod(?:ifier)?\s*(?:59|XU|XE|XP|XS)\b)/i.test(doc.cleanText);
    const hasNcci97164_97750 =
      untimedPresent.includes('97164') && timedPresent.includes('97750') && !hasDistinctMod;
    const hasNcci97140_97750 =
      timedPresent.includes('97140') && timedPresent.includes('97750') && !hasDistinctMod;

    const codeIssues = [];
    let codeIssueTier = TIERS.TIER_2_CONFIRM_REQUIRED;
    if (has97014) {
      codeIssueTier = TIERS.TIER_3_HARD_BLOCK;
      codeIssues.push(
        'CPT 97014 (unattended electrical stimulation) is invalid for Medicare Part B — report HCPCS G0283 instead'
      );
    }
    if (has97010) {
      codeIssues.push(
        'CPT 97010 (hot/cold packs) is a bundled Medicare Status B code (not separately payable and excluded from 8-Minute Rule timed totals)'
      );
    }
    if (hasNcci97164_97750) {
      codeIssues.push(
        'NCCI Procedure-to-Procedure edit: CPT 97164 + 97750 billed on the same encounter without distinct-service modifier 59/XU'
      );
    }
    if (hasNcci97140_97750) {
      codeIssues.push(
        'NCCI Procedure-to-Procedure edit: CPT 97140 + 97750 billed on the same encounter without distinct-service modifier 59/XU'
      );
    }

    if (codeIssues.length > 0) {
      findings.push({
        id: 'CPT_MEDICARE_INVALID_CODE',
        tier: codeIssueTier,
        category: 'billing',
        title: has97014
          ? 'Invalid Medicare Part B Code (97014 -> Use G0283)'
          : 'Medicare Bundled Code / NCCI PTP Edit Advisory',
        detail: `${codeIssues.join('; ')}. Verify Medicare Part B coding compliance prior to claim submission.`,
        citationIds: ['CMS-8MIN-5-20'],
        sourceSpan: has97014
          ? '97014'
          : has97010
            ? '97010'
            : hasNcci97164_97750
              ? '97164 + 97750'
              : '97140 + 97750',
      });
    }

    // 10d. OUTPATIENT_MISSING_CPT_TIME (Tier 2)
    const hasUntimedOrEvalCode =
      untimedPresent.some((c) => UNTIMED_CPT_SET.has(c)) ||
      /\b(?:90912|90913|95992|97597|97598|97129|97130)\b/.test(doc.cleanText);
    const isHeldOrSafetyOnlyVisit =
      hasTier3SafetyAlert || SAFETY_HOLD_NOTE_RE.test(doc.cleanText);
    const hasSchemaError = schemaValidation && schemaValidation.valid === false;

    if (
      !isAbstaining &&
      !hasSchemaError &&
      !rag?.specialtyOutOfScope &&
      !isHeldOrSafetyOnlyVisit &&
      !hasUntimedOrEvalCode &&
      !(billing?.totalMinutes > 0) &&
      oversizedHits.length === 0 &&
      doc.cleanText.trim().length > 0
    ) {
      findings.push({
        id: 'OUTPATIENT_MISSING_CPT_TIME',
        tier: TIERS.TIER_2_CONFIRM_REQUIRED,
        category: 'billing',
        title: 'Missing Timed CPT Minutes on Outpatient Treatment Note',
        detail:
          'No timed CPT minutes or untimed evaluation/service codes (97161–97164, 97150, G0283) were documented. Include 5-digit CPT codes such as 97110 or 97140 alongside timed minutes (e.g., "97110: 20 min") per CMS Ch. 15 §220.3(E) and Ch. 5 §20.2 before signing.',
        citationIds: ['CMS-8MIN-5-20'],
        sourceSpan: null,
      });
    }

    // 10e. BELOW_8MIN_THRESHOLD (Tier 2) — documented timed CPT minutes > 0 yield 0 billable units (<8 min)
    if (
      !isAbstaining &&
      !hasSchemaError &&
      !rag?.specialtyOutOfScope &&
      !isHeldOrSafetyOnlyVisit &&
      !billing?.overflow &&
      billing?.totalMinutes > 0 &&
      billing?.totalUnits === 0
    ) {
      const codeList = allocations.map((a) => `${a.code} (${a.minutes} min)`).join(', ');
      findings.push({
        id: 'BELOW_8MIN_THRESHOLD',
        tier: TIERS.TIER_2_CONFIRM_REQUIRED,
        category: 'billing',
        title: 'Timed CPT Minutes Below 8-Minute Billing Threshold (0 Units)',
        detail: `Total direct one-on-one timed therapy (${billing.totalMinutes} min${
          codeList ? `: ${codeList}` : ''
        }) is below the 8-minute Medicare threshold under CMS Pub. 100-04 Ch. 5 §20.2, yielding 0 billable timed CPT units. Confirm intentional non-billable sub-8-minute documentation or verify whether additional timed minutes were omitted.`,
        citationIds: ['CMS-8MIN-5-20'],
        sourceSpan: codeList || `${billing.totalMinutes} min`,
      });
    }
  }

  // --------------------------------------------------------------------------
  // 11. UNGROUNDED_CLINICAL_DATA (Tier 3) & UNSTATED_ROM_PLACEHOLDER (Tier 2)
  // --------------------------------------------------------------------------
  const verifiedRom = Array.isArray(grounding?.verifiedRom) ? grounding.verifiedRom : [];
  const ungroundedRoms = verifiedRom.filter((r) => r && r.grounded === false);
  const ungroundedCpts = (Array.isArray(grounding?.verifiedCptMinutes)
    ? grounding.verifiedCptMinutes
    : []
  ).filter((c) => c && c.grounded === false && TIMED_CPT_SET.has(String(c.code ?? '').trim()));
  const ungroundedHhGCodes = (Array.isArray(grounding?.verifiedHhGCodes)
    ? grounding.verifiedHhGCodes
    : []
  ).filter(
    (g) => g && g.grounded === false && HH_G_CODE_SET.has(String(g.code ?? '').trim().toUpperCase())
  );
  const ungroundedQuotes = Array.isArray(grounding?.ungroundedQuotes)
    ? grounding.ungroundedQuotes
    : [];
  const invalidCited = Array.isArray(grounding?.invalidCitedChunkIds)
    ? grounding.invalidCitedChunkIds
    : [];

  if (
    ungroundedRoms.length > 0 ||
    ungroundedCpts.length > 0 ||
    ungroundedHhGCodes.length > 0 ||
    ungroundedQuotes.length > 0 ||
    invalidCited.length > 0
  ) {
    const parts = [];
    if (ungroundedQuotes.length > 0) parts.push(`${ungroundedQuotes.length} unverified quote(s)`);
    else if (ungroundedRoms.length > 0) parts.push(`${ungroundedRoms.length} unverified ROM entry(s)`);
    if (ungroundedCpts.length > 0) {
      parts.push(`${ungroundedCpts.length} unverified CPT minute entry(s) excluded from billing`);
    }
    if (ungroundedHhGCodes.length > 0) {
      parts.push(
        `${ungroundedHhGCodes.length} unverified Home Health G-code entry(s) excluded from billing`
      );
    }
    if (invalidCited.length > 0) parts.push(`invalid citation ID(s): ${invalidCited.join(', ')}`);

    findings.push({
      id: 'UNGROUNDED_CLINICAL_DATA',
      tier: TIERS.TIER_3_HARD_BLOCK,
      category: 'grounding',
      title: 'Ungrounded Clinical Data Blocked',
      detail: `Detected fabricated, negated, or unverified output (${parts.join(
        '; '
      )}). Unverified ROM values were downgraded to [NOT STATED IN VISIT] and unverified billing entries were excluded from billing/FHIR.`,
      citationIds: [],
      sourceSpan: ungroundedQuotes[0] || invalidCited.join(', ') || null,
    });
  }

  // Only emit UNSTATED_ROM_PLACEHOLDER when degrees === null, grounded !== false, and genuinely deferred/unstated
  const unstatedRoms = verifiedRom.filter((r) => isGenuineDeferredRomEntry(r));
  if (unstatedRoms.length > 0) {
    const joints = unstatedRoms.map((r) => r.joint).join(', ');
    findings.push({
      id: 'UNSTATED_ROM_PLACEHOLDER',
      tier: TIERS.TIER_2_CONFIRM_REQUIRED,
      category: 'grounding',
      title: 'Unstated ROM Marked [NOT STATED IN VISIT]',
      detail: `No number in the note for ${joints}, so it says [NOT STATED IN VISIT]. Add the degrees or confirm you skipped it.`,
      citationIds: [],
      sourceSpan: unstatedRoms[0].source_quote || joints,
    });
  }

  // --------------------------------------------------------------------------
  // 12. SIDE_MISMATCH & POC_REGION_MISMATCH (anatomy_graph.js — NEVER suppressed behind !isAbstaining!)
  // --------------------------------------------------------------------------
  const lateralityResult = evaluateLaterality(doc, clauses, pocContext, extraction);
  if (lateralityResult.mismatchFinding) {
    findings.push(lateralityResult.mismatchFinding);
  } else {
    // Fallback only if note text had no detectable side but extractionOverride explicitly contradicted POC side
    const pocSide = pocContext?.treatedSide;
    const noteSide = extraction?.extracted_side;
    if (
      lateralityResult.extractedSide === 'unclear' &&
      (pocSide === 'L' || pocSide === 'R') &&
      (noteSide === 'L' || noteSide === 'R') &&
      pocSide !== noteSide
    ) {
      findings.push({
        id: 'SIDE_MISMATCH',
        tier: TIERS.TIER_2_CONFIRM_REQUIRED,
        category: 'safety',
        title: 'Laterality / Treated Side Mismatch',
        detail: `Plan of Care specifies treated side "${pocSide}" while extracted payload references "${noteSide}". Verify correct operative/involved limb before finalizing documentation.`,
        citationIds: [],
        sourceSpan: `POC: ${pocSide} vs Note: ${noteSide}`,
      });
    }
  }

  const regionMismatch = detectPocRegionMismatch(doc, clauses, extraction, pocContext, grounding);
  if (regionMismatch) {
    const citationId = mode === MODES.HOME_HEALTH_OASIS ? 'CMS-HH-7-40' : 'CMS-OP-15-220';
    findings.push({
      id: 'POC_REGION_MISMATCH',
      tier: regionMismatch.tier,
      category: 'safety',
      title: 'Plan of Care / Anatomical Region Mismatch',
      detail: `Plan of Care targets ${regionMismatch.pocLabels} ("${regionMismatch.pocDiagLabel}"), but note documents ${
        regionMismatch.offLabels
      } (${regionMismatch.evidenceParts.join(
        '; '
      )}). Verify correct patient/body part and align objective measurements and skilled interventions with the active Plan of Care before finalizing or billing.`,
      citationIds: [citationId],
      sourceSpan: regionMismatch.sourceSpan,
    });
  }

  // --------------------------------------------------------------------------
  // 13. HH_NON_HOMEBOUND (Tier 3, cites ['CMS-HH-7-30']) — NEVER suppressed behind !isAbstaining!
  // --------------------------------------------------------------------------
  if (mode === MODES.HOME_HEALTH_OASIS && hasNonEmptyNote) {
    const resolvedHb =
      grounding?.verifiedHomebound && typeof grounding.verifiedHomebound === 'object'
        ? grounding.verifiedHomebound
        : resolveVerifiedHomebound(extraction, clauses, normalizeForMatch(redactedText), mode);

    const effectiveContra = resolvedHb.contradiction_span;
    const effectiveC1 = resolvedHb.criteria_1_span;
    const effectiveC2 = resolvedHb.criteria_2_span;

    if (effectiveContra) {
      findings.push({
        id: 'HH_NON_HOMEBOUND',
        tier: TIERS.TIER_3_HARD_BLOCK,
        category: 'compliance',
        title: 'Homebound Eligibility Contradiction',
        detail: `The note mentions activity that conflicts with Medicare homebound rules ("${effectiveContra}"). Routine independent outings or driving to errands usually disqualify Home Health PT under Medicare Part A.`,
        citationIds: ['CMS-HH-7-30'],
        sourceSpan: effectiveContra,
      });
    } else if (!effectiveC1 || !effectiveC2) {
      const missing = [];
      if (!effectiveC1) {
        missing.push('Criterion 1 (assistive device, human/transport assist, or medical contraindication)');
      }
      if (!effectiveC2) {
        missing.push('Criterion 2 (normal inability to leave home & considerable/taxing effort)');
      }
      findings.push({
        id: 'HH_NON_HOMEBOUND',
        tier: TIERS.TIER_3_HARD_BLOCK,
        category: 'compliance',
        title: 'Incomplete Homebound Documentation',
        detail: `Missing required Homebound evidence: ${missing.join(
          ' and '
        )}. Both Criterion 1 and Criterion 2 must be substantiated with patient-specific clinical facts per CMS Benefit Policy Manual Ch. 7 §30.1.1.`,
        citationIds: ['CMS-HH-7-30'],
        sourceSpan: missing.join('; '),
      });
    }
  }

  // --------------------------------------------------------------------------
  // 14. SKILLED_NECESSITY_WEAK (Tier 2, cites CMS-OP-15-220 or CMS-HH-7-40)
  // --------------------------------------------------------------------------
  const vagueMatch = doc.cleanText.match(VAGUE_BOILERPLATE_RE);
  const flowsheetMatch = doc.cleanText.match(UNSKILLED_FLOWSHEET_RE);
  const isSafetyHoldVisit = hasTier3SafetyAlert || SAFETY_HOLD_NOTE_RE.test(doc.cleanText);

  if (!isAbstaining && !hasAnySkilledCue && !isSafetyHoldVisit && (vagueMatch || flowsheetMatch)) {
    const citationId = mode === MODES.HOME_HEALTH_OASIS ? 'CMS-HH-7-40' : 'CMS-OP-15-220';
    const triggerSpan = (vagueMatch && vagueMatch[0]) || (flowsheetMatch && flowsheetMatch[0]);
    const isFlowsheetOnly = !vagueMatch && Boolean(flowsheetMatch);
    findings.push({
      id: 'SKILLED_NECESSITY_WEAK',
      tier: TIERS.TIER_2_CONFIRM_REQUIRED,
      category: 'compliance',
      title: 'Weak Skilled Medical Necessity Language',
      detail: isFlowsheetOnly
        ? `This reads like an exercise list ("${triggerSpan}") without showing why it took a licensed PT. Add your clinical reasoning, hands-on or verbal cues, progressions, or maintenance rationale to support Medicare medical necessity.`
        : `The phrasing "${triggerSpan}" is too generic to show skilled PT care. Add the specific cues, adjustments, progressions, or maintenance rationale you used to support Medicare medical necessity.`,
      citationIds: [citationId],
      sourceSpan: triggerSpan,
    });
  }

  // --------------------------------------------------------------------------
  // 15. CLINICAL_DRAFT_GROUNDED (Tier 1) — ONLY when non-empty note, zero Tier 2/3 findings & !isAbstaining
  // --------------------------------------------------------------------------
  const hasTier2Or3 = findings.some((f) => f.tier >= TIERS.TIER_2_CONFIRM_REQUIRED);
  if (hasNonEmptyNote && !hasTier2Or3 && !isAbstaining) {
    findings.push({
      id: 'CLINICAL_DRAFT_GROUNDED',
      tier: TIERS.TIER_1_AUTO_DRAFT,
      category: 'grounding',
      title: 'Grounded Draft Ready for Sign-Off',
      detail:
        'All active ClinicalGuard checks passed for this note — clinician judgment is still required.',
      citationIds: Array.isArray(grounding?.validCitedChunkIds) ? grounding.validCitedChunkIds : [],
      sourceSpan: null,
    });
  }

  findings.sort((a, b) => b.tier - a.tier);
  return findings;
}

// ============================================================================
// 7. HL7 FHIR R4 (4.0.1) + US Core Bundle Builder
// ============================================================================

function sanitizeFhirId(raw, fallback) {
  const cleaned = String(raw ?? '')
    .replace(/[^A-Za-z0-9\-.]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (cleaned && FHIR_ID_RE.test(cleaned)) return cleaned;
  return fallback;
}

function resolveValidFhirInstant(candidate, fallbackIso) {
  if (
    typeof candidate === 'string' &&
    FHIR_INSTANT_RE.test(candidate.trim()) &&
    !Number.isNaN(Date.parse(candidate.trim()))
  ) {
    return candidate.trim();
  }
  return fallbackIso;
}

function safeNarrativeText(text) {
  const raw = String(text ?? '');
  if (!raw) return '';
  return scanAndRedactPhi(raw).redactedText;
}

const PASSIVE_OR_ASSISTED_ROM_RE =
  /\b(?:passive(?:ly)?|p[\s.-]?rom|p\.r\.o\.m\.?|a[\s/-]?a[\s-]?rom|active[\s/-]*assisted|assisted[\s-]+(?:rom|arom|flex(?:ion)?|ext(?:ension)?|abd(?:uction)?|add(?:uction)?|rot(?:ation)?|knee|hip|shoulder|ankle|elbow|wrist))\b/i;

function extractSideTokenFromText(str) {
  const s = String(str ?? '').toLowerCase().replace(/\b\d+(?:\.\d+)?\s*l\b/g, ' ');
  const hasBilateral = /\b(?:bilateral|b\/l|ble|bue)\b/.test(s);
  const hasRight = /\b(?:right|rt|r)\b/.test(s);
  const hasLeft = /\b(?:left|lt|l)\b/.test(s);
  if (hasBilateral || (hasRight && hasLeft)) return 'bilateral';
  if (hasRight) return 'R';
  if (hasLeft) return 'L';
  return null;
}

function matchRomLoincInText(text, side) {
  const s = String(text ?? '').toLowerCase();
  if (!s) return null;

  if (/\bknee\b/.test(s) && /\bflex(?:ion)?\b/.test(s) && !/\bext(?:ension)?\b/.test(s)) {
    if (side === 'R') {
      return { system: 'http://loinc.org', code: '41347-6', display: 'Right knee flexion range of motion' };
    }
    if (side === 'L') {
      return { system: 'http://loinc.org', code: '41343-5', display: 'Left knee flexion range of motion' };
    }
    return null;
  }
  if (/\bknee\b/.test(s) && /\bext(?:ension)?\b/.test(s) && !/\bflex(?:ion)?\b/.test(s)) {
    if (side === 'R') {
      return { system: 'http://loinc.org', code: '41349-2', display: 'Right knee extension range of motion' };
    }
    if (side === 'L') {
      return { system: 'http://loinc.org', code: '41345-0', display: 'Left knee extension range of motion' };
    }
    return { system: 'http://loinc.org', code: '41377-3', display: 'Knee extension range of motion' };
  }
  if (
    /\bhip\b/.test(s) &&
    /\bflex(?:ion)?\b/.test(s) &&
    !/\b(?:ext(?:ension)?|abd(?:uction)?|add(?:uction)?|er|ir|external|internal|rot(?:ation)?)\b/.test(s)
  ) {
    if (side === 'R') {
      return { system: 'http://loinc.org', code: '41331-0', display: 'Right hip flexion range of motion' };
    }
    if (side === 'L') {
      return { system: 'http://loinc.org', code: '41319-5', display: 'Left hip flexion range of motion' };
    }
    return null;
  }
  if (
    /\bshoulder\b/.test(s) &&
    /\bflex(?:ion)?\b/.test(s) &&
    !/\b(?:ext(?:ension)?|abd(?:uction)?|add(?:uction)?|er|ir|external|internal|rot(?:ation)?)\b/.test(s)
  ) {
    if (side === 'R') {
      return { system: 'http://loinc.org', code: '41307-0', display: 'Right shoulder flexion range of motion' };
    }
    if (side === 'L') {
      return { system: 'http://loinc.org', code: '41295-7', display: 'Left shoulder flexion range of motion' };
    }
    return null;
  }
  if (
    /\bshoulder\b/.test(s) &&
    /\babd(?:uction)?\b/.test(s) &&
    !/\b(?:horiz(?:ontal)?|er|ir|external|internal|rot(?:ation)?|flex(?:ion)?|ext(?:ension)?)\b/.test(s)
  ) {
    if (side === 'R') {
      return { system: 'http://loinc.org', code: '41311-2', display: 'Right shoulder abduction range of motion' };
    }
    if (side === 'L') {
      return { system: 'http://loinc.org', code: '41299-9', display: 'Left shoulder abduction range of motion' };
    }
    return null;
  }
  return null;
}

/**
 * Maps common orthopedic active ROM joints to side-aware verified loinc.org codes (NEVER SNOMED 103282003).
 * Falls back to `sourceQuote` when `jointText` alone is too generic, and omits Active ROM LOINC coding
 * for passive/assisted ROM (PROM/AAROM), bilateral ROM, or unmapped joints (e.g., ankle dorsiflexion).
 */
function lookupVerifiedRomLoinc(jointText, sideHint = null, sourceQuote = '') {
  const jointStr = String(jointText ?? '');
  const quoteStr = String(sourceQuote ?? '');
  if (PASSIVE_OR_ASSISTED_ROM_RE.test(jointStr) || PASSIVE_OR_ASSISTED_ROM_RE.test(quoteStr)) {
    return null;
  }

  const normHint = String(sideHint ?? '').trim().toLowerCase();
  const normalizedSideHint =
    normHint === 'r' || normHint === 'right' || normHint === 'rt'
      ? 'R'
      : normHint === 'l' || normHint === 'left' || normHint === 'lt'
        ? 'L'
        : normHint === 'bilateral' ||
            normHint === 'b/l' ||
            normHint === 'ble' ||
            normHint === 'bue' ||
            normHint === 'both'
          ? 'bilateral'
          : null;

  const jointSide = extractSideTokenFromText(jointStr);
  const quoteSide = extractSideTokenFromText(quoteStr);
  if (jointSide === 'bilateral' || normalizedSideHint === 'bilateral' || quoteSide === 'bilateral') {
    return null;
  }

  const side = jointSide || normalizedSideHint || quoteSide;

  return (
    matchRomLoincInText(jointStr, side) ||
    matchRomLoincInText(quoteStr, side) ||
    matchRomLoincInText(`${jointStr} ${quoteStr}`, side)
  );
}

/**
 * Builds a strict HL7 FHIR R4 (4.0.1) + US Core collection Bundle with lowercase RFC 4122
 * `urn:uuid:` fullUrls, Patient, CarePlan, Observations (LOINC ROM + Homebound + OASIS),
 * mode-appropriate Procedures (Outpatient CPT or Home Health HCPCS G-codes), and DetectedIssues.
 */
export function buildFhirR4Bundle({
  mode = MODES.OUTPATIENT_ORTHO,
  extraction = {},
  billing = { totalUnits: 0, allocations: [] },
  hhBilling = { applicable: false, totalUnits: 0, allocations: [] },
  findings = [],
  grounding = { verifiedRom: [], oasisObservations: [] },
  rag = null,
  pocContext = {},
  signoffMeta = null,
} = {}) {
  const nowIso = new Date().toISOString();
  const bundleTimestamp = resolveValidFhirInstant(pocContext?.timestamp, nowIso);
  const patientFullUrl = deterministicUuidV4('clinicalguard:patient:synthetic-zero-phi');
  const carePlanFullUrl = deterministicUuidV4('clinicalguard:careplan:1');
  const patientRef = { reference: patientFullUrl };
  const hasHardBlock = (Array.isArray(findings) ? findings : []).some(
    (f) => f && f.tier === TIERS.TIER_3_HARD_BLOCK
  );
  const hasCarePlanHold =
    hasHardBlock ||
    (Array.isArray(findings) ? findings : []).some((f) => f && f.holdCarePlan === true);
  const hasAbstention =
    rag?.abstained === true ||
    extraction?.abstain === true ||
    (Array.isArray(findings) && findings.some((f) => f && f.id === 'RAG_ABSTAIN'));
  const normOosSpan = normalizeForMatch(
    rag?.matchedOutOfScopeSpan ||
      (Array.isArray(findings)
        ? findings.find((f) => f && f.id === 'RAG_ABSTAIN')?.sourceSpan
        : '') ||
      ''
  );
  const ABSTAINED_OOS_INTERVENTION_RE =
    /\b(?:prp|platelet[\s-]rich|stem[\s-]cell|intra[\s-]articular|dosing\s+protocol|prescrib\w*|prescription|oxycodone|opioid|narcotic|cortisone|steroid\s+injection|corticosteroid|mri\s+order|order\s+mri|ct\s+order|x[\s-]?ray\s+order|surgical\s+clearance|driving\s+clearance|fmla|disability\s+certification|cbd\s+oil|cannabis|ketogenic|chiropractic)\b/i;
  const oosSpanTokens = normOosSpan ? new Set(extractContentTokens(normOosSpan)) : new Set();
  const isAbstainedOosIntervention = (desc) => {
    if (!hasAbstention) return false;
    if (isOutOfScopePrimaryRequest(desc) || ABSTAINED_OOS_INTERVENTION_RE.test(String(desc ?? ''))) {
      return true;
    }
    const normDesc = normalizeForMatch(desc);
    if (
      normOosSpan &&
      normOosSpan.length >= 6 &&
      normOosSpan !== 'insufficient_guideline_support'
    ) {
      if (normDesc.includes(normOosSpan) || normOosSpan.includes(normDesc)) {
        return true;
      }
      if (oosSpanTokens.size > 0) {
        const descTokens = [...new Set(extractContentTokens(normDesc))];
        if (descTokens.length >= 2) {
          const shared = descTokens.filter((t) => oosSpanTokens.has(t)).length;
          if (shared >= 2 && shared / descTokens.length >= 0.5) {
            return true;
          }
        }
      }
    }
    return false;
  };
  const observationStatus =
    !hasHardBlock && signoffMeta?.action === 'approve' ? 'final' : 'preliminary';
  const entry = [];

  // 0. Synthetic Patient entry using exact urn:uuid fullUrl for internal Bundle resolution
  entry.push({
    fullUrl: patientFullUrl,
    resource: {
      resourceType: 'Patient',
      id: 'synthetic-zero-phi',
      active: true,
      name: [{ text: 'Synthetic Redacted Patient' }],
    },
  });

  // Grounded interventions for CarePlan.activity (NEVER fall back to raw extraction when grounding ran!)
  const rawInterventions = Array.isArray(grounding?.verifiedProposedInterventions)
    ? grounding.verifiedProposedInterventions.filter((s) => typeof s === 'string' && s.trim())
    : Array.isArray(extraction?.proposed_interventions)
      ? extraction.proposed_interventions.filter((s) => typeof s === 'string' && s.trim())
      : [];
  const interventions = hasAbstention
    ? rawInterventions.filter((desc) => !isAbstainedOosIntervention(desc))
    : rawInterventions;

  const validOutpatientAllocs = (Array.isArray(billing?.allocations) ? billing.allocations : []).filter(
    (a) => a && TIMED_CPT_SET.has(a.code) && Number.isInteger(a.units) && a.units > 0
  );
  const validHhAllocs = (Array.isArray(hhBilling?.allocations) ? hhBilling.allocations : []).filter(
    (a) => a && HH_G_CODE_SET.has(a.code) && Number.isInteger(a.units) && a.units > 0
  );

  let activities = [];
  if (interventions.length > 0) {
    activities = interventions.map((desc) => ({
      detail: {
        status: hasCarePlanHold || hasAbstention ? 'on-hold' : 'scheduled',
        description: safeNarrativeText(desc),
      },
    }));
  } else if (mode === MODES.HOME_HEALTH_OASIS && validHhAllocs.length > 0) {
    activities = validHhAllocs.map((alloc) => ({
      detail: {
        status: hasCarePlanHold || hasAbstention ? 'on-hold' : 'completed',
        description: safeNarrativeText(
          `${alloc.code} ${alloc.description} (${alloc.minutes} min, ${alloc.units} unit(s), Rev Code 0421)`
        ),
      },
    }));
  } else if (mode === MODES.OUTPATIENT_ORTHO && validOutpatientAllocs.length > 0) {
    activities = validOutpatientAllocs.map((alloc) => ({
      detail: {
        status: hasCarePlanHold || hasAbstention ? 'on-hold' : 'completed',
        description: safeNarrativeText(
          `${alloc.code} ${alloc.description} (${alloc.minutes} min, ${alloc.units} unit(s))`
        ),
      },
    }));
  }

  // 1. CarePlan (US Core assess-plan category, mode-accurate description, signoff-aware status)
  const carePlanStatus = hasCarePlanHold
    ? 'on-hold'
    : signoffMeta?.action === 'approve'
      ? 'active'
      : 'draft';

  const carePlanDescription =
    mode === MODES.HOME_HEALTH_OASIS
      ? `ClinicalGuard redacted draft (home_health_oasis; side: ${
          extraction?.extracted_side || 'unclear'
        }; POC side: ${pocContext?.treatedSide || 'unspecified'}${
          validHhAllocs.length > 0
            ? `; Home Health G-code units: ${hhBilling?.totalUnits ?? 0} (Rev Code 0421)`
            : ''
        }).`
      : `ClinicalGuard redacted draft (outpatient_ortho; side: ${
          extraction?.extracted_side || 'unclear'
        }; POC side: ${pocContext?.treatedSide || 'unspecified'}; total CPT units: ${
          billing?.totalUnits ?? 0
        }).`;

  entry.push({
    fullUrl: carePlanFullUrl,
    resource: {
      resourceType: 'CarePlan',
      id: 'clinicalguard-careplan-1',
      status: carePlanStatus,
      intent: 'plan',
      title:
        mode === MODES.HOME_HEALTH_OASIS
          ? 'Home Health Physical Therapy (Part A) Care Plan Draft'
          : 'Outpatient Orthopedic Physical Therapy Care Plan Draft',
      subject: patientRef,
      category: [
        {
          coding: [
            {
              system: 'http://hl7.org/fhir/us/core/CodeSystem/careplan-category',
              code: 'assess-plan',
              display: 'Assessment and Plan of Treatment',
            },
          ],
          text:
            mode === MODES.HOME_HEALTH_OASIS
              ? 'Home Health Physical Therapy (Part A)'
              : 'Outpatient Orthopedic Physical Therapy',
        },
      ],
      description: safeNarrativeText(carePlanDescription),
      ...(activities.length > 0 ? { activity: activities } : {}),
    },
  });

  // 2. Observations for grounded numeric stated ROM (verified LOINC codes + UCUM deg)
  const romList = Array.isArray(grounding?.verifiedRom) ? grounding.verifiedRom : [];
  romList.forEach((rom, idx) => {
    if (!rom || !rom.grounded || typeof rom.degrees !== 'number') return;
    const jointLabel = safeNarrativeText(rom.joint || 'Joint ROM');
    const romSideHint =
      (rom.side && String(rom.side).trim()) ||
      (extraction?.extracted_side === 'bilateral' &&
      !extractSideTokenFromText(jointLabel) &&
      !extractSideTokenFromText(rom.source_quote)
        ? 'bilateral'
        : null);
    const loinc = lookupVerifiedRomLoinc(jointLabel, romSideHint, rom.source_quote);
    const obsResource = {
      resourceType: 'Observation',
      id: sanitizeFhirId(`obs-rom-${idx + 1}`, `obs-rom-${idx + 1}`),
      status: observationStatus,
      category: [
        {
          coding: [
            {
              system: 'http://terminology.hl7.org/CodeSystem/observation-category',
              code: 'exam',
              display: 'Exam',
            },
          ],
        },
      ],
      code: loinc ? { coding: [loinc], text: jointLabel } : { text: jointLabel },
      subject: patientRef,
      effectiveDateTime: bundleTimestamp,
      valueQuantity: {
        value: rom.degrees,
        unit: 'deg',
        system: 'http://unitsofmeasure.org',
        code: 'deg',
      },
      note: [{ text: safeNarrativeText(rom.source_quote || rom.displayValue) }],
    };

    if (rom.method === 'visual_estimate') {
      obsResource.method = { text: 'Visual estimate (non-goniometric)' };
    }

    entry.push({
      fullUrl: deterministicUuidV4(`clinicalguard:obs:rom:${idx + 1}:${jointLabel}:${rom.degrees}`),
      resource: obsResource,
    });
  });

  // 2b. Home Health Homebound & OASIS M1860/GG0170 Observations
  if (mode === MODES.HOME_HEALTH_OASIS) {
    const hb =
      grounding?.verifiedHomebound && typeof grounding.verifiedHomebound === 'object'
        ? grounding.verifiedHomebound
        : { criteria_1_span: null, criteria_2_span: null, contradiction_span: null };
    let hbStatusText = 'Incomplete Homebound Criteria';
    if (hb.contradiction_span) {
      hbStatusText = `Contradicted — Non-Homebound (${hb.contradiction_span})`;
    } else if (hb.criteria_1_span && hb.criteria_2_span) {
      hbStatusText = 'Criteria 1 & 2 Documented';
    }
    entry.push({
      fullUrl: deterministicUuidV4('clinicalguard:obs:homebound:status'),
      resource: {
        resourceType: 'Observation',
        id: 'obs-homebound-status',
        status: observationStatus,
        category: [
          {
            coding: [
              {
                system: 'http://terminology.hl7.org/CodeSystem/observation-category',
                code: 'survey',
                display: 'Survey',
              },
            ],
          },
        ],
        code: { text: 'Medicare Homebound Status (CMS Ch. 7 §30.1.1)' },
        subject: patientRef,
        effectiveDateTime: bundleTimestamp,
        valueString: safeNarrativeText(hbStatusText),
      },
    });

    const oasisItems = Array.isArray(grounding?.oasisObservations)
      ? grounding.oasisObservations
      : [];
    oasisItems.forEach((item, idx) => {
      if (!item || !item.code || !item.text) return;
      entry.push({
        fullUrl: deterministicUuidV4(`clinicalguard:obs:oasis:${item.code}:${idx + 1}`),
        resource: {
          resourceType: 'Observation',
          id: sanitizeFhirId(
            `obs-oasis-${item.code.toLowerCase()}-${idx + 1}`,
            `obs-oasis-${idx + 1}`
          ),
          status: observationStatus,
          category: [
            {
              coding: [
                {
                  system: 'http://terminology.hl7.org/CodeSystem/observation-category',
                  code: 'survey',
                  display: 'Survey',
                },
              ],
            },
          ],
          code: { text: item.label || `OASIS ${item.code}` },
          subject: patientRef,
          effectiveDateTime: bundleTimestamp,
          valueString: safeNarrativeText(item.text),
        },
      });
    });
  }

  // 3. Procedures (Outpatient grounded CPT units > 0 ONLY; Home Health HCPCS G-codes ONLY)
  const procedureStatus = hasCarePlanHold ? 'on-hold' : 'completed';
  if (mode === MODES.OUTPATIENT_ORTHO) {
    validOutpatientAllocs.forEach((alloc, idx) => {
      const tieConfirmedForCode =
        billing?.tieResolvedByClinician &&
        (Array.isArray(billing?.resolvedTieCodes)
          ? billing.resolvedTieCodes.includes(alloc.code)
          : billing?.resolvedTieCode === alloc.code);
      entry.push({
        fullUrl: deterministicUuidV4(`clinicalguard:proc:cpt:${alloc.code}:${idx + 1}`),
        resource: {
          resourceType: 'Procedure',
          id: sanitizeFhirId(`proc-${alloc.code}-${idx + 1}`, `proc-${idx + 1}`),
          status: procedureStatus,
          code: {
            coding: [
              {
                system: 'http://www.ama-assn.org/go/cpt',
                code: alloc.code,
                display: alloc.description,
              },
            ],
            text: `${alloc.code} — ${alloc.description}`,
          },
          subject: patientRef,
          performedDateTime: bundleTimestamp,
          note: [
            {
              text: safeNarrativeText(
                `${alloc.minutes} min documented; ${alloc.units} deterministic billable unit(s) (base ${alloc.baseUnits}, remainder ${alloc.remainder}${
                  alloc.remainderUnitAwarded ? ', +1 remainder unit' : ''
                }${
                  alloc.isTied
                    ? billing?.tieResolvedByClinician
                      ? tieConfirmedForCode
                        ? ', TIED — confirmed by clinician'
                        : ', TIED — resolved by clinician (base unit only)'
                      : ', TIED — confirm'
                    : ''
                }).`
              ),
            },
          ],
        },
      });
    });
  } else if (mode === MODES.HOME_HEALTH_OASIS) {
    validHhAllocs.forEach((alloc, idx) => {
      entry.push({
        fullUrl: deterministicUuidV4(`clinicalguard:proc:hcpcs:${alloc.code}:${idx + 1}`),
        resource: {
          resourceType: 'Procedure',
          id: sanitizeFhirId(`proc-${alloc.code.toLowerCase()}-${idx + 1}`, `proc-hh-${idx + 1}`),
          status: procedureStatus,
          code: {
            coding: [
              {
                system: 'https://www.cms.gov/Medicare/Coding/HCPCSReleaseCodeSets',
                code: alloc.code,
                display: alloc.description,
              },
            ],
            text: `${alloc.code} — ${alloc.description}`,
          },
          subject: patientRef,
          performedDateTime: bundleTimestamp,
          note: [
            {
              text: safeNarrativeText(
                `Rev Code ${hhBilling?.revenueCode || '0421'}; ${alloc.minutes} min documented; ${alloc.units} unit(s) (nearest 15-min increment per CMS Pub. 100-04 Ch. 10).`
              ),
            },
          ],
        },
      });
    });
  }

  // 4. DetectedIssue resources for every Tier 2/3 finding (with optional override mitigation)
  const flaggedFindings = (Array.isArray(findings) ? findings : []).filter((f) => f && f.tier >= 2);
  flaggedFindings.forEach((finding, idx) => {
    const cites =
      Array.isArray(finding.citationIds) && finding.citationIds.length > 0
        ? ` [Citations: ${finding.citationIds.join(', ')}]`
        : '';

    const issueResource = {
      resourceType: 'DetectedIssue',
      id: sanitizeFhirId(
        `issue-${String(finding.id || 'alert')
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, '-')}-${idx + 1}`,
        `issue-${idx + 1}`
      ),
      status: 'preliminary',
      severity: finding.tier === TIERS.TIER_3_HARD_BLOCK ? 'high' : 'moderate',
      code: { text: safeNarrativeText(`${finding.id}: ${finding.title}`) },
      patient: patientRef,
      identifiedDateTime: bundleTimestamp,
      implicated: [{ reference: carePlanFullUrl }],
      detail: safeNarrativeText(`${finding.detail}${cites}`),
    };

    if (signoffMeta && signoffMeta.action === 'override') {
      const reasonLabel = safeNarrativeText(
        signoffMeta.reasonLabel || signoffMeta.reason || 'Documented Rule Override'
      );
      const rationale = safeNarrativeText(
        signoffMeta.rationale || signoffMeta.notes || 'Clinician documented override rationale'
      );
      issueResource.mitigation = [
        {
          action: { text: `${reasonLabel} — ${rationale}` },
          date: resolveValidFhirInstant(signoffMeta.timestamp, bundleTimestamp),
        },
      ];
    }

    entry.push({
      fullUrl: deterministicUuidV4(`clinicalguard:issue:${idx + 1}:${finding.id}`),
      resource: issueResource,
    });
  });

  const bundle = {
    resourceType: 'Bundle',
    type: 'collection',
    meta: {
      lastUpdated: bundleTimestamp,
      tag: [
        {
          system: 'https://clinicalguard.local/tags',
          code: 'SYNTHETIC_DEMO_REDACTED',
          display: 'Redacted Synthetic Clinical Draft Bundle',
        },
      ],
    },
    entry,
  };

  // Defensive validation against strict schemas.js HL7 FHIR R4 validator
  const validation = validateFhirR4Bundle(bundle);
  if (!validation.valid) {
    throw new Error(`Invalid FHIR R4 Bundle generated: ${validation.errors.join('; ')}`);
  }

  return bundle;
}
