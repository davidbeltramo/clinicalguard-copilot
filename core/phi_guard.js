/**
 * ClinicalGuard Copilot — Local Zero-PHI Guardrail Scanner & Redactor
 * Pure zero-dependency ES module (Node.js, Cloudflare Workers, and modern browsers).
 *
 * Design principles:
 * - Strict O(n) linear-time regexes only (bounded quantifiers, zero nested-quantifier ReDoS).
 * - Covers PT / Home Health HIPAA Safe Harbor identifiers (45 CFR §164.514(b)(2)):
 *   SSN, MRN/Chart/Account/FIN/Member/Serial/Claim/VIN, CMS MBI, DOB, labeled & narrative
 *   service/event dates, ages > 89, email, phone/fax (+E.164 & extensions without bare-NPI FPs),
 *   street addresses + ZIP/ZIP+4/restricted 3-digit ZIPs/counties, URLs/IPv4, labeled patient
 *   names, honorifics (excluding Dr.), and caregiver/family relation names.
 * - Zero false positives on clinical PT terminology, vitals, ROM, CPT/ICD-10 codes,
 *   public 10-digit NPIs, referring physicians (Dr.), and orthopedic eponyms.
 */

export const NON_PHI_NAME_WORDS = new Set([
  // Synthetic / placeholder labels
  'synthetic',
  'case',
  'demo',
  'sample',
  'anonymous',
  'anon',
  'test',
  'redacted',
  'unknown',
  'none',
  'pending',
  'deferred',
  'tbd',
  'na',
  'unidentified',
  'placeholder',
  'example',
  'patient',
  'pt',

  // Demographic descriptors
  'adult',
  'older',
  'elderly',
  'geriatric',
  'pediatric',
  'male',
  'female',
  'man',
  'woman',
  'gentleman',
  'lady',

  // Clinical status, mental status & PT documentation verbs
  'alert',
  'oriented',
  'awake',
  'cooperative',
  'pleasant',
  'calm',
  'stable',
  'afebrile',
  'independent',
  'dependent',
  'modified',
  'supervised',
  'supervision',
  'stand',
  'by',
  'standby',
  'assist',
  'assistance',
  'guard',
  'guarding',
  'contact',
  'minimal',
  'moderate',
  'mod',
  'maximal',
  'total',
  'ambulates',
  'ambulating',
  'ambulation',
  'ambulatory',
  'walks',
  'walking',
  'transfers',
  'transfer',
  'reports',
  'denies',
  'states',
  'presents',
  'presented',
  'demonstrates',
  'tolerated',
  'tolerates',
  'requires',
  'needs',
  'completed',
  'performed',
  'initiated',
  'progressed',
  'continues',
  'continuing',
  'improved',
  'improving',
  'active',
  'passive',
  'assisted',
  'homebound',
  'cleared',
  'held',
  'educated',
  'instructed',
  'trained',
  'present',
  'absent',
  'available',
  'unable',
  'normal',
  'limited',
  'restricted',
  'guarded',
  'painful',
  'weak',
  'strong',
  'intact',
  'dry',
  'healed',
  'clean',
  'negative',
  'positive',

  // Anatomical & orthopedic terms
  'right',
  'left',
  'bilateral',
  'unilateral',
  'anterior',
  'posterior',
  'medial',
  'lateral',
  'proximal',
  'distal',
  'superior',
  'inferior',
  'upper',
  'lower',
  'extremity',
  'knee',
  'hip',
  'shoulder',
  'ankle',
  'foot',
  'elbow',
  'wrist',
  'hand',
  'forearm',
  'lumbar',
  'cervical',
  'thoracic',
  'spine',
  'pelvis',
  'pelvic',
  'calf',
  'leg',
  'thigh',
  'arm',
  'back',
  'neck',
  'joint',
  'muscle',
  'quad',
  'quadriceps',
  'hamstring',
  'glute',
  'gluteus',
  'rotator',
  'cuff',
  'patellar',
  'capsule',
  'incision',
  'wound',

  // Therapy / modality / template words
  'therapeutic',
  'exercise',
  'exercises',
  'activity',
  'activities',
  'manual',
  'therapy',
  'gait',
  'balance',
  'training',
  'neuromuscular',
  'reeducation',
  'rehab',
  'rehabilitation',
  'mobility',
  'mobilization',
  'strengthening',
  'stretching',
  'range',
  'motion',
  'flexion',
  'extension',
  'abduction',
  'adduction',
  'rotation',
  'dorsiflexion',
  'plantarflexion',
  'weight',
  'bearing',
  'post',
  'op',
  'post-op',
  'postop',
  'pre-op',
  'preop',
  'status',
  'protocol',
  'program',
  'home',
  'health',
  'outpatient',
  'inpatient',
  'ortho',
  'orthopedic',
  'skilled',
  'physical',
  'occupational',
  'nursing',
  'care',
  'plan',
  'precaution',
  'precautions',
  'evaluation',
  'reevaluation',
  'progress',
  'daily',
  'visit',
  'note',
  'report',
  'discharge',
  'admission',
  'follow',
  'up',
  'follow-up',
  'followup',
  'walker',
  'cane',
  'crutches',
  'wheelchair',
  'rolling',
  'wheeled',
  'front',
  'single',
  'point',
  'stair',
  'stairs',
  'step',
  'steps',
  'squat',
  'squats',
  'slide',
  'slides',

  // Section headings & common clinical acronyms
  'subjective',
  'objective',
  'assessment',
  'diagnosis',
  'interventions',
  'intervention',
  'history',
  'vitals',
  'medications',
  'goals',
  'billing',
  'summary',
  'tka',
  'tha',
  'tsa',
  'acl',
  'orif',
  'copd',
  'chf',
  'cva',
  'dvt',
  'pe',
  'pji',
  'rom',
  'arom',
  'prom',
  'aarom',
  'mmt',
  'vas',
  'fww',
  'spc',
  'pod',
  'oasis',
  'cms',
  'cpt',
  'icd',
  'hep',
  'poc',
  'sba',
  'cga',
  'wnl',
  'wfl',
  'nwb',
  'ttwb',
  'pwb',
  'wbat',
  'fwb',
  'x-ray',
  'xray',
  'mri',
  'ct',
]);

export const CLINICAL_NAME_PHRASE_EXCLUSIONS = new Set([
  'synthetic case',
  'demo case',
  'sample case',
  'test case',
  'adult male',
  'adult female',
  'older male',
  'older female',
  'alert oriented',
  'alert and oriented',
  'independent ambulation',
  'therapeutic exercise',
  'therapeutic activity',
  'therapeutic activities',
  'manual therapy',
  'gait training',
  'balance training',
  'neuromuscular reeducation',
  'right knee',
  'left knee',
  'right hip',
  'left hip',
  'right shoulder',
  'left shoulder',
  'right ankle',
  'left ankle',
  'bilateral knees',
  'bilateral hips',
  'status post',
  'post op',
  'post-op',
  'stand by',
  'stand-by assist',
  'stand by assist',
  'contact guard',
  'contact guard assist',
  'min assist',
  'mod assist',
  'max assist',
  'min a',
  'mod a',
  'max a',
  'home health',
  'physical therapy',
  'range of motion',
  'weight bearing',
  'straight leg',
  'heel slides',
  'quad sets',
  'mini squats',
  'step ups',
  'rolling walker',
  'front wheeled',
  'single point',
  'normal limits',
  'homans sign',
  'trendelenburg sign',
  'trendelenburg gait',
  'lachman test',
  'wells criteria',
  'wells score',
  'ottawa ankle',
  'ottawa knee',
  'borg scale',
  'borg rpe',
  'mcmurray test',
  'berg balance',
  'tinetti balance',
]);

// Allowlisted public clinical guideline & standard terminology domains (including UCUM/CPT URIs in FHIR-R4-MIN)
const ALLOWED_PUBLIC_GUIDELINE_DOMAINS = Object.freeze([
  'cms.gov',
  'apta.org',
  'hl7.org',
  'orthoinfo.aaos.org',
  'aaos.org',
  'unitsofmeasure.org',
  'ama-assn.org',
  'loinc.org',
  'snomed.info',
]);

// Non-patient label words immediately preceding "Name:" that refer to templates/providers
const NON_PATIENT_NAME_PREFIX_RE =
  /\b(?:provider|physician|doctor|clinician|therapist|referring|attending|surgeon|facility|clinic|hospital|agency|exercise|test|protocol|guideline|medication|drug|device|implant|payer|plan|insurance|program)(?:'s|’s)?[ \t]{1,2}$/i;

// Unambiguous lowercase prose/clinical stopwords (never real names) used to trim trailing prose
// off patient-name matches and avoid false positives on narrative "Patient: reports ..." clauses.
const LOWERCASE_PROSE_STOPWORDS = new Set([
  'is', 'was', 'were', 'are', 'be', 'been', 'being',
  'has', 'had', 'have', 'having', 'did', 'does',
  'would', 'can', 'could', 'might', 'must', 'should',
  'not', 'no', 'non', 'never', 'none', 'nothing',
  'the', 'this', 'that', 'these', 'those',
  'she', 'they', 'we', 'it', 'his', 'her', 'their', 'our', 'who', 'whom', 'whose',
  'and', 'or', 'but', 'nor', 'yet', 'if', 'when', 'while', 'because', 'although',
  'with', 'without', 'for', 'from', 'into', 'onto', 'on', 'at', 'to', 'of', 'by', 'via', 'per',
  'after', 'before', 'during', 'since', 'until', 'under', 'over', 'about', 'through', 'between',
  'here', 'today', 'yesterday', 'currently', 'recently', 'now', 'still', 'also', 'only',
  'very', 'mild', 'mildly', 'moderate', 'moderately', 'severe', 'severely', 'minimal', 'minimally',
  'slightly', 'mostly', 'fully', 'partially', 'unable', 'able', 'ready',
  'acute', 'subacute', 'chronic', 'primary', 'secondary',
  'feels', 'feeling', 'complains', 'complaining', 'experiencing', 'experienced',
  'noted', 'notes', 'shows', 'showing', 'showed', 'arrived', 'returned', 'came',
  'seen', 'evaluated', 'treated', 'referred', 'scheduled', 'admitted', 'discharged',
  'diagnosed', 'undergoing', 'recovering', 'refused', 'declined', 'missed', 'cancelled', 'canceled',
  'reports', 'denies', 'states', 'presents', 'presented', 'demonstrates', 'tolerated', 'tolerates',
  'requires', 'needs', 'completed', 'performed', 'initiated', 'progressed', 'progressing',
  'continues', 'continuing', 'improved', 'improving', 'ambulates', 'ambulating', 'walks', 'walking',
  'transfers', 'transfer', 'educated', 'instructed', 'trained', 'cleared',
  'alert', 'oriented', 'awake', 'cooperative', 'afebrile', 'febrile',
  'independent', 'dependent', 'modified', 'supervised', 'homebound', 'ambulatory',
  'limited', 'restricted', 'guarded', 'painful', 'weak', 'intact', 'healed',
  'negative', 'positive', 'unsteady', 'fatigued', 'dizzy', 'confused',
  'status', 'post', 'post-op', 'postop', 'pre-op', 'preop', 'postoperative', 'preoperative',
  'right', 'left', 'bilateral', 'unilateral', 'anterior', 'posterior', 'medial', 'lateral',
  'pain', 'knee', 'hip', 'shoulder', 'ankle', 'lumbar', 'cervical', 'thoracic', 'spine', 'calf',
  'flexion', 'extension', 'gait', 'eval', 'evaluation', 'visit',
  'subjective', 'objective', 'assessment', 'diagnosis', 'interventions', 'vitals',
  'medications', 'goals', 'billing', 'history', 'summary',
]);

// Clinical units/prepositions that must not be mistaken for a street name after a number
const CLINICAL_ADDRESS_LEAD_WORDS = new Set([
  'min',
  'mins',
  'minute',
  'minutes',
  'sec',
  'secs',
  'hr',
  'hrs',
  'hour',
  'hours',
  'deg',
  'degs',
  'degree',
  'degrees',
  'ft',
  'feet',
  'in',
  'inch',
  'inches',
  'cm',
  'mm',
  'lb',
  'lbs',
  'kg',
  'mg',
  'ml',
  'rep',
  'reps',
  'set',
  'sets',
  'visit',
  'visits',
  'wk',
  'wks',
  'week',
  'weeks',
  'day',
  'days',
  'mo',
  'mos',
  'month',
  'months',
  'yr',
  'yrs',
  'year',
  'years',
  'yo',
  'pod',
  'cpt',
  'icd',
  'rom',
  'mmt',
  'vas',
  'spo2',
  'bp',
  'x',
  'to',
  'of',
  'with',
  'for',
  'and',
  'or',
  'by',
  'at',
  'on',
  'the',
  'per',
  'from',
  'after',
  'before',
  'during',
]);

const AMBIGUOUS_STREET_SUFFIXES = new Set(['dr', 'st', 'ct', 'way', 'pl']);

// --- Shared bounded O(n) pattern fragments ---

const MONTH_NAME_SRC =
  '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?';

const DATE_VALUE_SRC =
  '(?:' +
  '(?:19|20)\\d{2}[/-](?:0?[1-9]|1[0-2])[/-](?:0?[1-9]|[12]\\d|3[01])' +
  '|' +
  '(?:0?[1-9]|1[0-2])[/-](?:0?[1-9]|[12]\\d|3[01])[/-](?:(?:19|20)\\d{2}|\\d{2})' +
  '|' +
  `${MONTH_NAME_SRC}[ \\t]{1,2}(?:0?[1-9]|[12]\\d|3[01])(?:st|nd|rd|th)?,?[ \\t]{1,2}(?:(?:19|20)\\d{2}|\\d{2})` +
  '|' +
  `(?:0?[1-9]|[12]\\d|3[01])(?:st|nd|rd|th)?[ \\t]{1,2}${MONTH_NAME_SRC},?[ \\t]{1,2}(?:(?:19|20)\\d{2}|\\d{2})` +
  ')';

const US_STATE_ABBR_SRC =
  '(?:AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)';

const CITY_STATE_ZIP_OPT_SRC =
  `(?:,[ \\t]{1,2}[A-Z][a-zA-Z.'-]{1,20}(?:[ \\t]{1,2}[A-Z][a-zA-Z.'-]{1,20}){0,2},?[ \\t]{1,2}${US_STATE_ABBR_SRC}(?:[ \\t]{1,2}\\d{5}(?:-\\d{4})?)?)?`;

const UNIT_OPT_SRC =
  '(?:,?[ \\t]{1,2}(?:Apt\\.?|APT\\.?|apt\\.?|Apartment|Suite|SUITE|Ste\\.?|STE\\.?|ste\\.?|Unit|UNIT|unit|Bldg\\.?|Floor|Fl\\.?|Room|Rm\\.?|#)[ \\t]{0,2}[A-Za-z0-9-]{1,10})?';

// --- Compiled linear-time O(n) RegExps ---

// 1. URLs & IPv4
const URL_RE = /https?:\/\/[^\s<>"']{3,2048}/gi;
const IPV4_RE =
  /\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b/g;

// 2. Email (lookbehind prevents O(n^2) restarts on repeated 'a.' sequences; bounded segments)
const EMAIL_RE =
  /(?<![A-Za-z0-9._%+-])[A-Za-z0-9_%+-]{1,64}(?:\.[A-Za-z0-9_%+-]{1,64}){0,8}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,6}\.[A-Za-z]{2,24}\b/g;

// 3. SSN (dashed, spaced labeled, compact 9-digit labeled, labeled Last 4)
const SSN_DASHED_RE = /\b\d{3}-\d{2}-\d{4}\b/g;
const SSN_SPACED_RE =
  /\b(?:SSN|Social[ \t]{1,2}Security(?:[ \t]{1,2}(?:Number|No\.?|#))?)[ \t:#-]{0,4}\d{3}[ \t]\d{2}[ \t]\d{4}\b/gi;
const SSN_COMPACT_RE =
  /\b(?:SSN|Social[ \t]{1,2}Security(?:[ \t]{1,2}(?:Number|No\.?|#))?)[ \t:#-]{0,4}\d{9}\b/gi;
const SSN_LAST4_RE =
  /\b(?:Last[ \t]{1,2}4[ \t]{1,2}(?:of[ \t]{1,2})?(?:SSN|Social[ \t]{1,2}Security)|(?:SSN|Social[ \t]{1,2}Security)[ \t]{1,2}(?:last[ \t]{1,2}4|ending[ \t]{1,2}in))[ \t:#-]{0,4}\d{4}\b/gi;

// 4. CMS MBI (official 11-char excluding S,L,O,I,B,Z; uppercase standalone or case-insensitive labeled)
const MBI_CORE_SRC =
  '[1-9][AC-HJKMNP-RT-Y][0-9AC-HJKMNP-RT-Y]\\d-?[AC-HJKMNP-RT-Y][0-9AC-HJKMNP-RT-Y]\\d-?[AC-HJKMNP-RT-Y]{2}\\d{2}';
const MBI_UPPER_RE = new RegExp(
  `\\b(?:(?:MBI|Medicare[ \\t]{0,3}(?:ID|#|No\\.?|Number)?)[ \\t:#-]{1,4})?${MBI_CORE_SRC}\\b`,
  'g'
);
const MBI_LABELED_CI_RE = new RegExp(
  `\\b(?:MBI|Medicare[ \\t]{0,3}(?:ID|#|No\\.?|Number))[ \\t:#-]{1,4}${MBI_CORE_SRC}\\b`,
  'gi'
);

// 5. MRN / Medical Record / Chart # / Account # / FIN / Member ID / PT ID / Serial # / Claim # / DL / VIN
const MRN_LABELED_RE =
  /\b(?:MRN|Medical[ \t]{1,2}Record(?:[ \t]{1,2}(?:Number|No\.?|#))?|Chart[ \t]{0,2}(?:#|Number|No\.?|ID)|Account[ \t]{0,2}(?:#|Number|No\.?|ID)|FIN|Member[ \t]{1,2}ID|PT[ \t]{1,2}ID|Patient[ \t]{1,2}ID|Serial[ \t]{0,2}(?:#|Number|No\.?)|Claim[ \t]{0,2}(?:#|Number|No\.?)|Driver'?s?[ \t]{1,2}License(?:[ \t]{0,2}(?:#|Number|No\.?))?|VIN)[ \t]{0,3}[:#-]?[ \t]{0,3}(?=[A-Z0-9-]{0,19}\d)[A-Z0-9-]{4,20}\b/gi;
const STATE_DL_RE = /\bDL[ \t]{1,2}[A-Z]{2}-\d{5,10}\b/g;

// 6. DOB
const DOB_RE = new RegExp(
  `\\b(?:DOB|Date[ \\t]{1,2}of[ \\t]{1,2}Birth|Birth[ \\t]{0,2}Date|Born(?:[ \\t]{1,2}on)?)[ \\t]{0,3}[:#-]?[ \\t]{0,3}${DATE_VALUE_SRC}\\b`,
  'gi'
);

// 7. Service / clinical event dates (labeled + narrative "on MM/DD/YYYY" / "on MM/DD/YY" / "on Month DD, YYYY")
const SERVICE_DATE_LABELED_RE = new RegExp(
  `\\b(?:(?:DOS|DOI|Date[ \\t]{1,2}of[ \\t]{1,2}(?:Service|Visit|Surgery|Injury|Admission|Discharge|Eval(?:uation)?|Onset)|(?:Surgery|Op(?:erative)?|Procedure|Admission|Discharge|D\\/C|SOC|Eval(?:uation)?|Re-?eval(?:uation)?|Visit|Injury|Onset)(?:[ \\t]{1,2}Date)?|(?:Admitted|Discharged|Seen|Evaluated|Operated|Injured)(?:[ \\t]{1,2}on)?)[ \\t]{0,3}[:#-]?[ \\t]{0,3}|Date[ \\t]{0,3}[:#-][ \\t]{0,3}|(?<!\\b(?:to|out[ \\t]{1,2}of)[ \\t]{1,2})Date[ \\t]{1,2}|Date[ \\t]{1,2}(?!\\d{1,2}-\\d{1,2}-\\d{2}\\b))${DATE_VALUE_SRC}\\b`,
  'gi'
);
const SERVICE_DATE_NARRATIVE_RE = new RegExp(
  `\\b(on[ \\t]{1,2})((?:0?[1-9]|1[0-2])\\/(?:0?[1-9]|[12]\\d|3[01])\\/(?:(?:19|20)\\d{2}|\\d{2})|${MONTH_NAME_SRC}[ \\t]{1,2}(?:0?[1-9]|[12]\\d|3[01])(?:st|nd|rd|th)?,?[ \\t]{1,2}(?:(?:19|20)\\d{2}|\\d{2})|(?:0?[1-9]|[12]\\d|3[01])(?:st|nd|rd|th)?[ \\t]{1,2}${MONTH_NAME_SRC},?[ \\t]{1,2}(?:(?:19|20)\\d{2}|\\d{2}))\\b`,
  'gi'
);

// 8. Ages > 89 (HIPAA Safe Harbor requires ages >= 90 aggregated to 90+)
const AGE_OVER_89_RE =
  /\b(?:(?:9\d|1[0-2]\d)[ \t-]{0,3}(?:yo|y\/o|y\.o\.?|years?[ \t-]{1,2}old)|Age(?:[ \t]{0,2}[:=-][ \t]{0,2}|[ \t]{1,2})(?:9\d|1[0-2]\d))(?![A-Za-z0-9])/gi;

// 9. Phone & Fax (separated US + slash area-code + E.164 +1 + labeled compact 10-digit/7-digit; absorbs extensions; zero bare-NPI FPs)
const PHONE_EXT_SRC = '(?:[ \\t]{0,2}(?:x|ext\\.?)[ \\t]{0,2}\\d{1,6})?';
const PHONE_US_RE = new RegExp(
  `(^|[^\\w+])((?:\\+1\\d{10}|(?:\\+?1[ \\t.-]{0,2})?(?:\\(\\d{3}\\)[ \\t.-]{0,2}\\d{3}[ \\t.-]\\d{4}|\\d{3}[-./]\\d{3}[-.]\\d{4}|\\d{3}[ \\t]\\d{3}[ \\t-]\\d{4}))${PHONE_EXT_SRC})(?!\\w)`,
  'gi'
);
const PHONE_LABELED_RE = new RegExp(
  `\\b((?:Phone|Tel(?:ephone)?|Cell|Mobile|Fax|Call(?:back)?|Contact)(?:[ \\t]{1,2}(?:number|no\\.?|#))?(?:[ \\t]{0,2}[:#-][ \\t]{0,2}|[ \\t]{1,2}))((?:\\+?1[ \\t.-]?)?(?:\\d{10}|\\d{3}[-.]\\d{4})${PHONE_EXT_SRC})(?!\\w)`,
  'gi'
);

// 10. Geographic addresses (case-strict state codes so prose ", Patient in" never matches ", City IN")
const STREET_DIRECTIONAL_OPT_SRC =
  '(?:(?:N|S|E|W|NE|NW|SE|SW|North|South|East|West|ne|nw|se|sw)\\.?[ \\t]{1,2})?';
const STREET_SUFFIX_SRC =
  '(Street|STREET|street|St\\.?|ST\\.?|Avenue|AVENUE|Ave\\.?|AVE\\.?|avenue|ave\\.?|Boulevard|BOULEVARD|Blvd\\.?|BLVD\\.?|boulevard|blvd\\.?|Road|ROAD|Rd\\.?|RD\\.?|road|rd\\.?|Drive|DRIVE|Dr\\.?|DR\\.?|drive|Lane|LANE|Ln\\.?|LN\\.?|lane|ln\\.?|Way|WAY|Court|COURT|Ct\\.?|CT\\.?|court|Place|PLACE|Pl\\.?|PL\\.?|place|Terrace|TERRACE|Ter\\.?|TER\\.?|terrace|Parkway|PARKWAY|Pkwy\\.?|PKWY\\.?|parkway|Circle|CIRCLE|Cir\\.?|CIR\\.?|circle|Trail|TRAIL|Trl\\.?|TRL\\.?|Highway|HIGHWAY|Hwy\\.?|HWY\\.?)';
const STREET_ADDRESS_RE = new RegExp(
  '\\b\\d{1,6}[ \\t]{1,2}' +
    STREET_DIRECTIONAL_OPT_SRC +
    "((?:[A-Za-z][A-Za-z0-9'.-]{0,20}|\\d{1,3}(?:st|nd|rd|th|ST|ND|RD|TH))(?:[ \\t]{1,2}(?:[A-Za-z][A-Za-z0-9'.-]{0,20}|\\d{1,3}(?:st|nd|rd|th|ST|ND|RD|TH))){0,3})[ \\t]{1,2}" +
    `${STREET_SUFFIX_SRC}(?![A-Za-z])` +
    `${UNIT_OPT_SRC}${CITY_STATE_ZIP_OPT_SRC}`,
  'g'
);
const PO_BOX_RE = new RegExp(
  `\\b(?:P\\.?O\\.?|p\\.?o\\.?)[ \\t]{1,2}(?:Box|BOX|box)[ \\t]{1,2}\\d{1,6}${CITY_STATE_ZIP_OPT_SRC}\\b`,
  'g'
);
// Labeled ZIP (5-digit, ZIP+4, or any of the 17 HIPAA restricted 3-digit prefixes <=20k pop)
const LABELED_ZIP_RE =
  /\bZIP(?:[ \t]{1,2}Code)?[ \t:#-]{0,3}(?:\d{5}(?:-\d{4})?|(?:036|059|063|102|203|556|692|790|821|823|830|831|878|879|884|890|893))\b/gi;
const ZIP_PLUS4_RE = /\b\d{5}-\d{4}\b/g;
const COUNTY_RE = /\b([A-Z][a-zA-Z'-]{1,24})[ \t]{1,2}County\b/g;

// 11. Labeled Patient Name (case-insensitive label & name; caregiver/honorific patterns below stay Title Case)
const PATIENT_NAME_LABEL_DELIM_SRC =
  '(?:[ \\t]{0,3}[:=][ \\t]{0,3}(?:\\r?\\n[ \\t]{0,3})?|[ \\t]{1,2}(?:[-–—]|[Ii][Ss])[ \\t]{1,2})';

const PATIENT_LABEL_SRC =
  '(?:' +
  "(?:[Pp][Aa][Tt][Ii][Ee][Nn][Tt]|[Pp][Tt]\\.?|[Cc][Ll][Ii][Ee][Nn][Tt])(?:['’][Ss])?[ \\t]{1,2}(?:[Ff][Uu][Ll][Ll][ \\t]{1,2})?[Nn][Aa][Mm][Ee]" +
  PATIENT_NAME_LABEL_DELIM_SRC +
  '|' +
  '(?:[Ff][Uu][Ll][Ll][ \\t]{1,2})?[Nn][Aa][Mm][Ee][ \\t]{0,3}:[ \\t]{0,3}(?:\\r?\\n[ \\t]{0,3})?' +
  '|' +
  '(?:[Pp][Aa][Tt][Ii][Ee][Nn][Tt]|[Pp][Tt]\\.?|[Cc][Ll][Ii][Ee][Nn][Tt])[ \\t]{0,3}:[ \\t]{0,3}(?:\\r?\\n[ \\t]{0,3})?' +
  ')';

const NAME_WORD_SRC = "(?:\\p{Lu}['’-]\\p{L}{1,18}|\\p{Lu}\\p{L}{1,18})(?:['’-]\\p{L}{1,18}){0,2}";
const NAME_INITIAL_SRC = '\\p{Lu}\\.';
const NAME_MIDDLE_SRC = `(?:${NAME_INITIAL_SRC}|${NAME_WORD_SRC})`;
const NAME_SUFFIX_SRC = '(?:[ \\t]{1,2}(?:Jr\\.?|Sr\\.?|II|III|IV))?';

const PATIENT_NAME_WORD_SRC =
  "(?:\\p{L}['’-]\\p{L}{1,18}|\\p{L}{2,19})(?:['’-]\\p{L}{1,18}){0,2}";
const PATIENT_NAME_INITIAL_SRC = '\\p{L}\\.';
const PATIENT_NAME_MIDDLE_SRC = `(?:${PATIENT_NAME_INITIAL_SRC}|${PATIENT_NAME_WORD_SRC})`;
const PATIENT_NAME_SUFFIX_SRC = '(?:[ \\t]{1,2}(?:[Jj][Rr]\\.?|[Ss][Rr]\\.?|II|III|IV))?';
const PATIENT_HONORIFIC_OPT_SRC =
  '(?:(?:(?:Mr|mr|Mrs|mrs|MRS|Ms|ms|Miss|miss|MISS)\\.?|(?:MR|MS)\\.)[ \\t]{1,2})?';
const PATIENT_SURNAME_PARTICLE_OPT_SRC =
  '(?:(?:[Dd][Ee]|[Dd][Ee][Ll]|[Dd][Ee][Rr]|[Ll][Aa]|[Ll][Aa][Ss]|[Ll][Oo][Ss]|[Vv][Aa][Nn]|[Vv][Oo][Nn]|[Dd][Ii]|[Dd][Aa]|[Ss][Tt]\\.?)[ \\t]{1,2}){0,2}';

const PATIENT_NAME_CANDIDATE_SRC =
  '(?:' +
  `${PATIENT_SURNAME_PARTICLE_OPT_SRC}${PATIENT_NAME_WORD_SRC},[ \\t]{1,2}${PATIENT_NAME_MIDDLE_SRC}(?:[ \\t]{1,2}${PATIENT_NAME_MIDDLE_SRC})?${PATIENT_NAME_SUFFIX_SRC}` +
  '|' +
  `${PATIENT_HONORIFIC_OPT_SRC}(?:${PATIENT_NAME_INITIAL_SRC}[ \\t]{1,2}${PATIENT_NAME_WORD_SRC}|${PATIENT_NAME_WORD_SRC}(?:[ \\t]{1,2}${PATIENT_NAME_MIDDLE_SRC}){0,2})${PATIENT_NAME_SUFFIX_SRC}` +
  ')';

const PATIENT_NAME_RE = new RegExp(
  `\\b(${PATIENT_LABEL_SRC})(${PATIENT_NAME_CANDIDATE_SRC})(?![\\p{L}\\p{N}:])`,
  'gu'
);

const CLINICIAN_CREDENTIAL_SRC =
  '(?:' +
  'DPT|D\\.P\\.T\\.|' +
  'PTA|P\\.T\\.A\\.|' +
  'PT|P\\.T\\.|' +
  'OTR(?:\\/L)?|O\\.T\\.R\\.(?:\\/L)?|' +
  'COTA|C\\.O\\.T\\.A\\.|' +
  'OT|O\\.T\\.|' +
  'CCC-SLP|SLP|S\\.L\\.P\\.|' +
  'MD|M\\.D\\.|' +
  'DO|D\\.O\\.|' +
  'NP|N\\.P\\.|' +
  'PA-C|P\\.A\\.-C|' +
  'RN|R\\.N\\.|' +
  'OCS|O\\.C\\.S\\.|' +
  'SCS|S\\.C\\.S\\.|' +
  'NCS|N\\.C\\.S\\.|' +
  'GCS|G\\.C\\.S\\.|' +
  'PCS|P\\.C\\.S\\.|' +
  'ATC|A\\.T\\.C\\.|' +
  'CSCS|C\\.S\\.C\\.S\\.' +
  ')';
const CLINICIAN_EXTRA_CRED_SRC =
  '(?:FAAOMPT|COMT|CHT|CLT|MTC|FAPTA|MSPT|MPT|BSPT|DSc|PhD|Ph\\.D\\.|EdD|BSN|MSN|APRN|FNP|LMT|MHA|MBA)';
const CLINICIAN_CRED_CHAIN_OPT_SRC = `(?:(?:,[ \\t]{0,2}|[ \\t]?\\/[ \\t]?)(?:${CLINICIAN_CREDENTIAL_SRC}|${CLINICIAN_EXTRA_CRED_SRC})){0,5}`;
const CLINICIAN_CRED_END_SRC =
  '(?:' +
  '[ \\t]*(?:$|[\\r\\n|;)\\]}])' +
  '|' +
  '(?<=\\.)[ \\t]+' +
  '|' +
  '\\.(?=[ \\t]*(?:$|[\\r\\n|;)\\]},]|[ \\t]+))' +
  '|' +
  '[ \\t]{1,2}(?:[-–—(#]|NPI\\b|Lic(?:ense)?\\b|Signed\\b|signed\\b)' +
  '|' +
  ',[ \\t]{0,2}(?:$|[\\r\\n|;)\\]}]|NPI\\b|Lic(?:ense)?\\b|#|Signed\\b|signed\\b)' +
  ')';
const CLINICIAN_CREDENTIAL_AFTER_RE = new RegExp(
  `^(?:,[ \\t]{0,2}(?:Jr\\.?|Sr\\.?|II|III|IV))?(?:,[ \\t]{0,2}|[ \\t]{1,2})${CLINICIAN_CREDENTIAL_SRC}${CLINICIAN_CRED_CHAIN_OPT_SRC}(?![A-Za-z0-9-:])${CLINICIAN_CRED_END_SRC}`
);
const CLINICIAN_CREDENTIAL_TAIL_AFTER_RE = new RegExp(
  `^${CLINICIAN_CRED_CHAIN_OPT_SRC}(?![A-Za-z0-9-:])${CLINICIAN_CRED_END_SRC}`
);
const CLINICIAN_CREDENTIAL_TAIL_COMMA_RE = new RegExp(
  `,[ \\t]{1,2}${CLINICIAN_CREDENTIAL_SRC}$`
);
const CLINICIAN_CREDENTIAL_TAIL_SPACE_RE = new RegExp(
  `[ \\t]{1,2}[^ \\t,]{1,64}[ \\t]{1,2}${CLINICIAN_CREDENTIAL_SRC}$`
);
const CLINICIAN_UNAMBIGUOUS_TAIL_RE =
  /[ \t]{1,2}(?:DPT|PTA|OTR|COTA|SLP|CCC-SLP|PA-C|OCS|SCS|NCS|GCS|PCS|ATC|CSCS)$/;

// 12. Caregiver / Family / Honorific Names (excludes Dr., MS, MR, and clinical assist phrases)
const HONORIFIC_NAME_RE = new RegExp(
  `\\b((?:Mr|Mrs|Ms|Miss)\\.?[ \\t]{1,2})(${NAME_WORD_SRC}(?:[ \\t]{1,2}${NAME_MIDDLE_SRC}){0,2}${NAME_SUFFIX_SRC})(?![\\p{L}\\p{N}])`,
  'gu'
);

const CAREGIVER_LABEL_SRC =
  '(?:' +
  '[Ss][Pp][Oo][Uu][Ss][Ee]|' +
  '[Ww][Ii][Ff][Ee]|' +
  '[Hh][Uu][Ss][Bb][Aa][Nn][Dd]|' +
  '[Dd][Aa][Uu][Gg][Hh][Tt][Ee][Rr]|' +
  '[Ss][Oo][Nn]|' +
  '[Mm][Oo][Tt][Hh][Ee][Rr]|' +
  '[Ff][Aa][Tt][Hh][Ee][Rr]|' +
  '[Cc][Aa][Rr][Ee][Gg][Ii][Vv][Ee][Rr]|' +
  '[Ee][Mm][Ee][Rr][Gg][Ee][Nn][Cc][Yy][ \\t]{1,2}[Cc][Oo][Nn][Tt][Aa][Cc][Tt]|' +
  '[Ss][Uu][Pp][Ee][Rr][Vv][Ii][Ss][Oo][Rr]' +
  ')(?:[ \\t]{0,2}:[ \\t]{0,2}|[ \\t]{1,2})';

const CAREGIVER_RELATION_RE = new RegExp(
  `\\b(${CAREGIVER_LABEL_SRC})(${NAME_WORD_SRC}[ \\t]{1,2}${NAME_MIDDLE_SRC}(?:[ \\t]{1,2}${NAME_MIDDLE_SRC})?${NAME_SUFFIX_SRC})(?![\\p{L}\\p{N}:])`,
  'gu'
);

/**
 * Checks whether a candidate name string is exclusively non-PHI clinical/placeholder phrasing.
 * Uses .every() (never .some()) so real names colliding with a single word (e.g. "Justin Case")
 * are NEVER skipped.
 * @param {string} name
 * @returns {boolean}
 */
function isNonPhiLabel(name) {
  const cleaned = String(name ?? '')
    .toLowerCase()
    .replace(/[.,]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return true;
  if (CLINICAL_NAME_PHRASE_EXCLUSIONS.has(cleaned)) return true;

  const tokens = cleaned.split(' ').filter(Boolean);
  if (tokens.length === 0) return true;

  return tokens.every((token) => {
    if (NON_PHI_NAME_WORDS.has(token)) return true;
    if (token.includes('-')) {
      const parts = token.split('-').filter(Boolean);
      return parts.length > 0 && parts.every((part) => NON_PHI_NAME_WORDS.has(part));
    }
    return false;
  });
}

/**
 * Checks whether a URL belongs to an allowlisted public clinical guideline domain.
 * @param {string} urlStr
 * @returns {boolean}
 */
function isAllowedPublicGuidelineUrl(urlStr) {
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    return ALLOWED_PUBLIC_GUIDELINE_DOMAINS.some(
      (domain) => host === domain || host.endsWith(`.${domain}`)
    );
  } catch {
    return false;
  }
}

/**
 * Splits sentence-ending punctuation off the tail of a matched URL without losing balance.
 * @param {string} rawUrl
 * @returns {{ url: string, trailing: string }}
 */
function splitUrlTrailingPunctuation(rawUrl) {
  let url = rawUrl;
  let trailing = '';
  while (url.length > 0) {
    const last = url[url.length - 1];
    if (/[.,;:!?]/.test(last)) {
      trailing = last + trailing;
      url = url.slice(0, -1);
    } else if (last === ')' && (url.match(/\(/g)?.length ?? 0) < (url.match(/\)/g)?.length ?? 0)) {
      trailing = last + trailing;
      url = url.slice(0, -1);
    } else {
      break;
    }
  }
  return { url, trailing };
}

/**
 * Validates that a candidate street-address match is not a clinical measurement or "Dr. Name".
 * @param {string} streetNamePart
 * @param {string} suffixPart
 * @param {string} fullMatch
 * @param {number} offset
 * @param {string} fullText
 * @returns {boolean}
 */
function isLikelyStreetAddress(streetNamePart, suffixPart, fullMatch, offset, fullText) {
  const words = streetNamePart.trim().split(/[ \t]+/).filter(Boolean);
  if (words.length === 0) return false;

  const firstLower = words[0].toLowerCase().replace(/\.$/, '');
  if (CLINICAL_ADDRESS_LEAD_WORDS.has(firstLower)) {
    return false;
  }

  const normSuffix = suffixPart.toLowerCase().replace(/\.$/, '');
  if (AMBIGUOUS_STREET_SUFFIXES.has(normSuffix)) {
    const hasCapitalizedOrOrdinal = words.some((w) => /^[A-Z]/.test(w) || /^\d+(?:st|nd|rd|th)$/i.test(w));
    if (!hasCapitalizedOrOrdinal) {
      return false;
    }

    // Reject "<num> <word> Dr. <Name>" when "Dr." is acting as a physician title without comma/city
    if (normSuffix === 'dr' && !fullMatch.includes(',')) {
      const after = fullText.slice(offset + fullMatch.length, offset + fullMatch.length + 24);
      if (/^[ \t]+[A-Z][a-z]+/.test(after)) {
        return false;
      }
    }
  }

  return true;
}

/**
 * Scans text for PHI identifiers matching PHI_CATEGORIES and redacts them locally in O(n) time.
 * @param {string} text
 * @returns {{
 *   hasPhi: boolean,
 *   blocked: boolean,
 *   findings: Array<{ category: string, match: string, replacement: string }>,
 *   redactedText: string
 * }}
 */
export function scanAndRedactPhi(text) {
  const input = typeof text === 'string' ? text : String(text ?? '');
  if (!input) {
    return { hasPhi: false, blocked: false, findings: [], redactedText: '' };
  }

  let redactedText = input;
  const findings = [];

  const applyPattern = (category, regex, replacement) => {
    redactedText = redactedText.replace(regex, (match) => {
      findings.push({ category, match, replacement });
      return replacement;
    });
  };

  // 1. URL_OR_IP (URLs first so portal URLs stay intact; allowlist official public guideline domains)
  if (redactedText.includes('://')) {
    redactedText = redactedText.replace(URL_RE, (rawMatch) => {
      const { url, trailing } = splitUrlTrailingPunctuation(rawMatch);
      if (!url || isAllowedPublicGuidelineUrl(url)) {
        return rawMatch;
      }
      findings.push({ category: 'URL_OR_IP', match: url, replacement: '[REDACTED_URL]' });
      return `[REDACTED_URL]${trailing}`;
    });
  }

  // IPv4 addresses (skip 5+-segment dotted OIDs while preserving sentence-ending periods)
  redactedText = redactedText.replace(IPV4_RE, (match, offset, str) => {
    const prevIsDigitDot = offset >= 2 && str[offset - 1] === '.' && /\d/.test(str[offset - 2]);
    const end = offset + match.length;
    const nextIsDotDigit = str[end] === '.' && /\d/.test(str[end + 1] || '');
    if (prevIsDigitDot || nextIsDotDigit) {
      return match;
    }
    findings.push({ category: 'URL_OR_IP', match, replacement: '[REDACTED_IP]' });
    return '[REDACTED_IP]';
  });

  // 2. EMAIL (guarded on '@' and strictly O(n); run before PHONE)
  if (redactedText.includes('@')) {
    applyPattern('EMAIL', EMAIL_RE, '[REDACTED_EMAIL]');
  }

  // 3. SSN (dashed, spaced labeled, compact 9-digit labeled, labeled Last 4)
  applyPattern('SSN', SSN_DASHED_RE, '[REDACTED_SSN]');
  applyPattern('SSN', SSN_SPACED_RE, '[REDACTED_SSN]');
  applyPattern('SSN', SSN_COMPACT_RE, '[REDACTED_SSN]');
  applyPattern('SSN', SSN_LAST4_RE, '[REDACTED_SSN]');

  // 4. CMS MBI (run before MRN so Medicare Beneficiary Identifiers classify as MBI)
  applyPattern('MBI', MBI_UPPER_RE, '[REDACTED_MBI]');
  applyPattern('MBI', MBI_LABELED_CI_RE, '[REDACTED_MBI]');

  // 5. MRN / Account / Chart / FIN / Member ID / PT ID / Serial # / Claim # / DL / VIN
  applyPattern('MRN', MRN_LABELED_RE, '[REDACTED_MRN]');
  applyPattern('MRN', STATE_DL_RE, '[REDACTED_MRN]');

  // 6. DOB (numeric, ISO, written-month, natural-language "Born [on]")
  applyPattern('DOB', DOB_RE, '[REDACTED_DOB]');

  // 7. SERVICE_DATE (labeled DOS/Surgery/Admission/D/C/SOC/Eval dates + narrative "on MM/DD/YYYY")
  applyPattern('SERVICE_DATE', SERVICE_DATE_LABELED_RE, '[REDACTED_DATE]');
  redactedText = redactedText.replace(
    SERVICE_DATE_NARRATIVE_RE,
    (_fullMatch, prefix, dateToken) => {
      findings.push({
        category: 'SERVICE_DATE',
        match: dateToken,
        replacement: '[REDACTED_DATE]',
      });
      return `${prefix}[REDACTED_DATE]`;
    }
  );

  // 8. AGE_OVER_89 (ages >= 90 must be aggregated/redacted per HIPAA Safe Harbor)
  applyPattern('AGE_OVER_89', AGE_OVER_89_RE, '[REDACTED_AGE]');

  // 9. PHONE (US separated + E.164 +1 + labeled compact 10-digit/7-digit + extensions; never bare NPIs)
  redactedText = redactedText.replace(PHONE_US_RE, (_fullMatch, prefix, phone) => {
    findings.push({ category: 'PHONE', match: phone, replacement: '[REDACTED_PHONE]' });
    return `${prefix}[REDACTED_PHONE]`;
  });
  redactedText = redactedText.replace(PHONE_LABELED_RE, (_fullMatch, label, phone) => {
    findings.push({ category: 'PHONE', match: phone, replacement: '[REDACTED_PHONE]' });
    return `${label}[REDACTED_PHONE]`;
  });

  // 10. ADDRESS (street address + optional unit/city/state/ZIP, PO Box, labeled/restricted ZIP, ZIP+4, County)
  redactedText = redactedText.replace(
    STREET_ADDRESS_RE,
    (fullMatch, streetNamePart, suffixPart, offset, str) => {
      if (!isLikelyStreetAddress(streetNamePart, suffixPart, fullMatch, offset, str)) {
        return fullMatch;
      }
      findings.push({
        category: 'ADDRESS',
        match: fullMatch,
        replacement: '[REDACTED_ADDRESS]',
      });
      return '[REDACTED_ADDRESS]';
    }
  );
  applyPattern('ADDRESS', PO_BOX_RE, '[REDACTED_ADDRESS]');
  applyPattern('ADDRESS', LABELED_ZIP_RE, '[REDACTED_ADDRESS]');
  applyPattern('ADDRESS', ZIP_PLUS4_RE, '[REDACTED_ADDRESS]');
  redactedText = redactedText.replace(COUNTY_RE, (fullMatch, countyName) => {
    if (isNonPhiLabel(countyName)) {
      return fullMatch;
    }
    findings.push({
      category: 'ADDRESS',
      match: fullMatch,
      replacement: '[REDACTED_ADDRESS]',
    });
    return '[REDACTED_ADDRESS]';
  });

  // 11. PATIENT_NAME (preserve label prefix, redact only the person name portion)
  redactedText = redactedText.replace(
    PATIENT_NAME_RE,
    (fullMatch, label, candidateName, offset, str) => {
      // Skip non-patient "Provider Name:" / "Exercise Name:" labels
      if (/^(?:full[ \t]{1,2})?name\b/i.test(label.trim())) {
        const before = str.slice(Math.max(0, offset - 25), offset);
        if (NON_PATIENT_NAME_PREFIX_RE.test(before)) {
          return fullMatch;
        }
      }
      let candidate = candidateName;
      let trailingPreserved = '';
      for (let i = 0; i < 2; i += 1) {
        const tailMatch = candidate.match(/([ \t]+)([\p{Ll}][\p{L}'’-]*)$/u);
        if (!tailMatch || !LOWERCASE_PROSE_STOPWORDS.has(tailMatch[2])) {
          break;
        }
        const trimmed = candidate.slice(0, candidate.length - tailMatch[0].length);
        if (!trimmed) break;
        trailingPreserved = `${tailMatch[0]}${trailingPreserved}`;
        candidate = trimmed;
        if (candidate.endsWith(',')) {
          trailingPreserved = `,${trailingPreserved}`;
          candidate = candidate.slice(0, -1);
        }
      }
      const isExplicitNameLabel = /\bname\b/i.test(label);
      if (!isExplicitNameLabel && /^\p{Ll}/u.test(candidate) && !candidate.includes(',')) {
        const firstWord = candidate.split(/[ \t]+/, 1)[0];
        if (LOWERCASE_PROSE_STOPWORDS.has(firstWord)) {
          return fullMatch;
        }
      }
      // Skip clinician signature lines like "PT: David Beltramo, DPT" (short PT: label + clinical credentials)
      if (/^pt\.?[ \t]{0,3}:$/i.test(label.trim())) {
        const afterStart = offset + fullMatch.length - trailingPreserved.length;
        const after = str.slice(afterStart, afterStart + 80);
        if (CLINICIAN_CREDENTIAL_AFTER_RE.test(after)) {
          return fullMatch;
        }
        const hasTailCred =
          CLINICIAN_CREDENTIAL_TAIL_COMMA_RE.test(candidate) ||
          (CLINICIAN_CREDENTIAL_TAIL_SPACE_RE.test(candidate) &&
            (/\p{Ll}/u.test(candidate) || CLINICIAN_UNAMBIGUOUS_TAIL_RE.test(candidate)));
        if (hasTailCred) {
          const tailAfter =
            candidate.endsWith('OTR') && after.startsWith('/L') ? after.slice(2) : after;
          if (CLINICIAN_CREDENTIAL_TAIL_AFTER_RE.test(tailAfter)) {
            return fullMatch;
          }
        }
      }
      const nameWithoutHonorific = candidate.replace(/^(?:mr|mrs|ms|miss)\.?(?:[ \t]+|$)/i, '');
      if (isNonPhiLabel(nameWithoutHonorific)) {
        return fullMatch;
      }
      findings.push({
        category: 'PATIENT_NAME',
        match: candidate,
        replacement: '[REDACTED_NAME]',
      });
      return `${label}[REDACTED_NAME]${trailingPreserved}`;
    }
  );

  // 12. CAREGIVER_NAME (honorifics Mr./Mrs./Ms./Miss excluding Dr. + family/caregiver relation prefixes)
  redactedText = redactedText.replace(
    HONORIFIC_NAME_RE,
    (fullMatch, _honorific, candidateName) => {
      if (isNonPhiLabel(candidateName)) {
        return fullMatch;
      }
      findings.push({
        category: 'CAREGIVER_NAME',
        match: fullMatch,
        replacement: '[REDACTED_NAME]',
      });
      return '[REDACTED_NAME]';
    }
  );
  redactedText = redactedText.replace(
    CAREGIVER_RELATION_RE,
    (fullMatch, relationLabel, candidateName) => {
      if (isNonPhiLabel(candidateName)) {
        return fullMatch;
      }
      findings.push({
        category: 'CAREGIVER_NAME',
        match: candidateName,
        replacement: '[REDACTED_NAME]',
      });
      return `${relationLabel}[REDACTED_NAME]`;
    }
  );

  const hasPhi = findings.length > 0;
  return {
    hasPhi,
    blocked: hasPhi,
    findings,
    redactedText,
  };
}

/**
 * Scans editable Plan of Care context fields (diagnosis, activePrecautions, and any string fields)
 * so PHI entered outside the main clinical note textarea cannot leak into FHIR Bundles or BYOK calls.
 * Does not mutate the input object.
 * @param {Record<string, unknown> | null | undefined} pocContext
 * @returns {{
 *   hasPhi: boolean,
 *   blocked: boolean,
 *   findings: Array<{ category: string, match: string, replacement: string }>,
 *   redactedPocContext: Record<string, unknown>
 * }}
 */
export function scanPocContext(pocContext) {
  if (!pocContext || typeof pocContext !== 'object' || Array.isArray(pocContext)) {
    return {
      hasPhi: false,
      blocked: false,
      findings: [],
      redactedPocContext: {},
    };
  }

  const findings = [];

  const scanNested = (val, depth = 0) => {
    if (depth > 4 || val == null) return val;
    if (typeof val === 'string') {
      const res = scanAndRedactPhi(val);
      if (res.hasPhi) findings.push(...res.findings);
      return res.redactedText;
    }
    if (Array.isArray(val)) {
      return val.map((item) => scanNested(item, depth + 1));
    }
    if (typeof val === 'object') {
      const copy = {};
      for (const [k, v] of Object.entries(val)) {
        copy[k] = scanNested(v, depth + 1);
      }
      return copy;
    }
    return val;
  };

  const redactedPocContext = {};
  for (const [key, value] of Object.entries(pocContext)) {
    if (typeof value === 'string' || (value && typeof value === 'object')) {
      redactedPocContext[key] = scanNested(value, 0);
    } else {
      redactedPocContext[key] = value;
    }
  }

  const hasPhi = findings.length > 0;
  return {
    hasPhi,
    blocked: hasPhi,
    findings,
    redactedPocContext,
  };
}
