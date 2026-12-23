/**
 * ClinicalGuard Copilot — Live Cloudflare Worker Integration & Client-Server PHI Parity Test Suite
 *
 * Imports `eval/worker/index.js` directly and exercises `worker.fetch(request, env)` across
 * 25 live contract, CORS, PHI-blocking, prompt-building, CPT/ROM/numeric-normalization,
 * model-fallback, security, payload-cap, rate-limiting, mode-isolation, 9-domain URL allowlist,
 * recursive nested pocContext, and Client<->Worker PHI parity scenarios.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import worker from './worker/index.js';
import { scanAndRedactPhi, scanPocContext } from '../core/phi_guard.js';
import { validateExtractionPayload } from '../core/schemas.js';

const evalDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(evalDir, '..');
const [ragCorpusRaw, clientPhiSrc, workerSrc] = await Promise.all([
  readFile(path.join(rootDir, 'data', 'rag_corpus.json'), 'utf8'),
  readFile(path.join(rootDir, 'core', 'phi_guard.js'), 'utf8'),
  readFile(path.join(evalDir, 'worker', 'index.js'), 'utf8'),
]);
const ragCorpus = JSON.parse(ragCorpusRaw);

const ALLOWED_ORIGIN = 'https://davidbeltramo.github.io';
const ENDPOINT_URL = 'https://clinicalguard-copilot-api.example.workers.dev/api/extract-clinical';

function makeValidExtraction(overrides = {}) {
  return {
    tool: 'extract_clinical_bundle',
    mode: 'outpatient_ortho',
    extracted_side: 'R',
    stated_rom: [
      { joint: 'Right knee flexion', degrees: 105, source_quote: 'R knee flexion 105 deg' },
    ],
    timed_cpt_minutes: [
      { code: '97110', minutes: 23, source_quote: '23 min 97110' },
    ],
    visits_since_progress_note: 4,
    homebound_evidence: {
      criteria_1_span: null,
      criteria_2_span: null,
      contradiction_span: null,
    },
    skilled_cue_spans: ['tactile cueing for quad activation'],
    proposed_interventions: ['therapeutic exercise'],
    red_flag_spans: [],
    cited_chunk_ids: ['CMS-8MIN-5-20'],
    abstain: false,
    abstain_reason: null,
    ...overrides,
  };
}

function createMockEnv({ aiHandler = null, rateLimitSuccess = true } = {}) {
  const aiCalls = [];
  const rlCalls = [];
  return {
    aiCalls,
    rlCalls,
    env: {
      DEMO_RATE_LIMITER: {
        async limit(arg) {
          rlCalls.push(arg);
          return { success: rateLimitSuccess };
        },
      },
      AI: {
        async run(modelId, input) {
          aiCalls.push({ modelId, input });
          if (typeof aiHandler === 'function') {
            return aiHandler(modelId, input, aiCalls.length);
          }
          return { response: makeValidExtraction() };
        },
      },
    },
  };
}

function makePostRequest(body, { origin = ALLOWED_ORIGIN, headers = {}, url = ENDPOINT_URL } = {}) {
  const hdrs = {
    'Content-Type': 'application/json',
    'CF-Connecting-IP': '203.0.113.42',
    ...headers,
  };
  if (origin !== null) hdrs.Origin = origin;
  return new Request(url, {
    method: 'POST',
    headers: hdrs,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

let passed = 0;
let failed = 0;

async function runTest(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  [FAIL] ${name}\n         ${err?.message || String(err)}`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

console.log('\nCLINICALGUARD COPILOT — WORKER INTEGRATION & PHI PARITY SUITE');

// 1. Exact UI payload contract -> HTTP 200
await runTest('01. Exact UI payload contract (POST /api/extract-clinical) returns HTTP 200 & extraction', async () => {
  const { env, aiCalls } = createMockEnv();
  const req = makePostRequest({
    redactedNote: '68yo post-R TKA male. R knee flexion 105 deg. Completed 23 min 97110 therapeutic exercise with tactile cueing for quad activation.',
    mode: 'outpatient_ortho',
    retrievedChunks: ragCorpus.slice(0, 3),
    pocContext: { treatedSide: 'R', activePrecautions: [], visitsSinceProgressNote: 4, diagnosis: 'Right TKA POD 14' },
    provider: 'cloudflare',
  });
  const resp = await worker.fetch(req, env);
  const data = await resp.json();
  assert(resp.status === 200, `Expected 200, got ${resp.status}: ${JSON.stringify(data)}`);
  assert(data.ok === true, 'Expected data.ok === true');
  assert(data.provider === 'cloudflare-workers-ai', `Unexpected provider: ${data.provider}`);
  assert(data.model === '@cf/meta/llama-3.1-8b-instruct-fp8-fast', `Unexpected model: ${data.model}`);
  assert(data.extraction?.tool === 'extract_clinical_bundle', 'Missing extract_clinical_bundle tool');
  assert(aiCalls.length === 1, `Expected 1 AI call, got ${aiCalls.length}`);
});

// 2. CORS OPTIONS preflight allows X-Gemini-Api-Key across GitHub Pages & Cloudflare Pages origins
await runTest('02. CORS OPTIONS preflight returns 204 and allows X-Gemini-Api-Key header', async () => {
  const { env } = createMockEnv();
  const allowedOrigins = [
    ALLOWED_ORIGIN,
    'https://clinicalguard.pages.dev',
    'https://clinicalguard-copilot.pages.dev',
  ];
  for (const origin of allowedOrigins) {
    const req = new Request(ENDPOINT_URL, {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Content-Type, X-Gemini-Api-Key',
      },
    });
    const resp = await worker.fetch(req, env);
    assert(resp.status === 204, `Expected 204 for ${origin}, got ${resp.status}`);
    assert(
      resp.headers.get('Access-Control-Allow-Origin') === origin,
      `Missing/mismatched Allow-Origin for ${origin}`
    );
    const allowHdrs = resp.headers.get('Access-Control-Allow-Headers') || '';
    assert(allowHdrs.includes('X-Gemini-Api-Key'), `Allow-Headers missing X-Gemini-Api-Key: ${allowHdrs}`);
    assert(allowHdrs.includes('Content-Type'), `Allow-Headers missing Content-Type: ${allowHdrs}`);
  }
});

// 3. GET /api/health returns service metadata
await runTest('03. GET /api/health returns 200 with Llama + Gemma models & PHI guard metadata', async () => {
  const { env } = createMockEnv();
  const req = new Request('https://clinicalguard-copilot-api.example.workers.dev/api/health', {
    method: 'GET',
    headers: { Origin: ALLOWED_ORIGIN },
  });
  const resp = await worker.fetch(req, env);
  const data = await resp.json();
  assert(resp.status === 200, `Expected 200, got ${resp.status}`);
  assert(data.ok === true && data.syntheticPhiGuardEnforced === true, 'Health flags missing');
  assert(
    Array.isArray(data.models) &&
      data.models.includes('@cf/meta/llama-3.1-8b-instruct-fp8-fast') &&
      data.models.includes('@cf/google/gemma-4-26b-a4b-it'),
    `Unexpected models list: ${JSON.stringify(data.models)}`
  );
});

// 4. "Patient: Marcus Vance" -> HTTP 422 PHI_BLOCKED (0 AI calls)
await runTest('04. "Patient: Marcus Vance" returns HTTP 422 PHI_BLOCKED before AI call', async () => {
  const { env, aiCalls } = createMockEnv();
  const req = makePostRequest({
    redactedNote: 'Patient: Marcus Vance, 68yo post-R TKA male. R knee flexion 105 deg. 20 min 97110.',
    mode: 'outpatient_ortho',
    retrievedChunks: [],
  });
  const resp = await worker.fetch(req, env);
  const data = await resp.json();
  assert(resp.status === 422, `Expected 422, got ${resp.status}`);
  assert(data.error === 'PHI_BLOCKED', `Expected PHI_BLOCKED, got ${data.error}`);
  assert(Array.isArray(data.categories) && data.categories.includes('PATIENT_NAME'), `Missing PATIENT_NAME in ${JSON.stringify(data.categories)}`);
  assert(aiCalls.length === 0, `AI must NOT be invoked on PHI block (calls=${aiCalls.length})`);
});

// 5. "patient: Synthetic Case" -> HTTP 200
await runTest('05. "patient: Synthetic Case" passes PHI guard (HTTP 200)', async () => {
  const { env, aiCalls } = createMockEnv();
  const req = makePostRequest({
    redactedNote: 'patient: Synthetic Case. R knee flexion 105 deg. 20 min 97110 with tactile cueing.',
    mode: 'outpatient_ortho',
    retrievedChunks: [],
  });
  const resp = await worker.fetch(req, env);
  assert(resp.status === 200, `Expected 200, got ${resp.status}`);
  assert(aiCalls.length === 1, 'Expected AI call to proceed');
});

// 6. 10-digit public provider NPI -> HTTP 200
await runTest('06. 10-digit public provider NPI ("NPI: 1234567890") passes PHI guard (HTTP 200)', async () => {
  const { env } = createMockEnv();
  const req = makePostRequest({
    redactedNote: 'Referring physician: Dr. James Holloway, NPI: 1234567890. R knee flexion 112 deg. 20 min 97110.',
    mode: 'outpatient_ortho',
    retrievedChunks: [],
  });
  const resp = await worker.fetch(req, env);
  assert(resp.status === 200, `Expected 200, got ${resp.status}`);
});

// 7. "MRN: pending" -> HTTP 200
await runTest('07. "MRN: pending" passes PHI guard (HTTP 200)', async () => {
  const { env } = createMockEnv();
  const req = makePostRequest({
    redactedNote: 'MRN: pending. R knee flexion 112 deg. 20 min 97110 therapeutic exercise with tactile cueing.',
    mode: 'outpatient_ortho',
    retrievedChunks: [],
  });
  const resp = await worker.fetch(req, env);
  assert(resp.status === 200, `Expected 200, got ${resp.status}`);
});

// 8. PHI smuggled inside retrievedChunks -> HTTP 422
await runTest('08. PHI smuggled inside retrievedChunks is blocked (HTTP 422, 0 AI calls)', async () => {
  const { env, aiCalls } = createMockEnv();
  const req = makePostRequest({
    redactedNote: 'R knee flexion 110 deg. 20 min 97110 with tactile cueing.',
    mode: 'outpatient_ortho',
    retrievedChunks: [
      { id: 'CMS-8MIN-5-20', title: '8-Min Rule', ruleText: 'Smuggled SSN 123-45-6789 inside retrieved chunk.' },
    ],
  });
  const resp = await worker.fetch(req, env);
  const data = await resp.json();
  assert(resp.status === 422, `Expected 422, got ${resp.status}`);
  assert(data.error === 'PHI_BLOCKED' && data.categories.includes('SSN'), `Unexpected payload: ${JSON.stringify(data)}`);
  assert(aiCalls.length === 0, 'AI must NOT be called when retrievedChunks contains PHI');
});

// 9. PHI smuggled inside pocContext -> HTTP 422
await runTest('09. PHI smuggled inside pocContext.diagnosis is blocked (HTTP 422, 0 AI calls)', async () => {
  const { env, aiCalls } = createMockEnv();
  const req = makePostRequest({
    redactedNote: 'R knee flexion 110 deg. 20 min 97110 with tactile cueing.',
    mode: 'outpatient_ortho',
    retrievedChunks: [],
    pocContext: {
      treatedSide: 'R',
      diagnosis: 'Patient: Marcus Vance SSN 123-45-6789 Right knee osteoarthritis',
    },
  });
  const resp = await worker.fetch(req, env);
  const data = await resp.json();
  assert(resp.status === 422, `Expected 422, got ${resp.status}`);
  assert(
    data.error === 'PHI_BLOCKED' &&
      data.categories.includes('SSN') &&
      data.categories.includes('PATIENT_NAME'),
    `Expected SSN & PATIENT_NAME, got ${JSON.stringify(data)}`
  );
  assert(aiCalls.length === 0, 'AI must NOT be called when pocContext contains PHI');
});

// 10. JSON null body (and array []) -> HTTP 400
await runTest('10. JSON null and array bodies rejected cleanly with HTTP 400', async () => {
  const { env } = createMockEnv();
  const respNull = await worker.fetch(makePostRequest('null'), env);
  assert(respNull.status === 400, `Expected 400 for null, got ${respNull.status}`);
  const respArr = await worker.fetch(makePostRequest('[]'), env);
  assert(respArr.status === 400, `Expected 400 for [], got ${respArr.status}`);
});

// 11. Real rag_corpus.json chunk ruleText excerpt is NON-EMPTY in AI prompt
await runTest('11. Worker buildUserPrompt reads chunk.ruleText into non-empty excerpt in AI prompt', async () => {
  const { env, aiCalls } = createMockEnv();
  const sampleChunk = ragCorpus.find((c) => c.id === 'CMS-8MIN-5-20');
  assert(Boolean(sampleChunk && sampleChunk.ruleText), 'CMS-8MIN-5-20 ruleText missing in rag_corpus.json');
  const req = makePostRequest({
    redactedNote: 'R knee flexion 105 deg. 23 min 97110 with tactile cueing.',
    mode: 'outpatient_ortho',
    retrievedChunks: [sampleChunk],
  });
  const resp = await worker.fetch(req, env);
  assert(resp.status === 200, `Expected 200, got ${resp.status}`);
  assert(aiCalls.length === 1, 'Expected 1 AI call');
  const userContent = aiCalls[0].input?.messages?.[1]?.content || '';
  assert(userContent.includes('"id": "CMS-8MIN-5-20"'), 'Chunk ID missing in user prompt');
  assert(userContent.includes('CMS Pub. 100-04'), 'ruleText excerpt was empty or omitted from AI prompt');
  assert(!userContent.includes('"excerpt": ""'), 'Prompt still contains empty excerpt ""');
});

// 12. CPT 97112 (and 97035) accepted by Worker normalizeExtraction
await runTest('12. CPT 97112 & 97035 are accepted and preserved in normalized Worker extraction', async () => {
  const { env } = createMockEnv({
    aiHandler: () => ({
      response: makeValidExtraction({
        timed_cpt_minutes: [
          { code: '97112', minutes: 24, source_quote: '24 min 97112' },
          { code: '97035', minutes: 7, source_quote: '7 min 97035' },
        ],
      }),
    }),
  });
  const req = makePostRequest({
    redactedNote: '24 min 97112 neuromuscular re-education and 7 min 97035 ultrasound.',
    mode: 'outpatient_ortho',
    retrievedChunks: [],
  });
  const resp = await worker.fetch(req, env);
  const data = await resp.json();
  assert(resp.status === 200, `Expected 200, got ${resp.status}`);
  const codes = (data.extraction?.timed_cpt_minutes || []).map((c) => c.code);
  assert(codes.includes('97112') && codes.includes('97035'), `Expected 97112 & 97035, got [${codes.join(', ')}]`);
});

// 13. Primary Llama returning empty {} triggers fallback to Gemma 4
await runTest('13. Empty {} response from primary Llama 3.1 triggers fallback to Gemma 4', async () => {
  const { env, aiCalls } = createMockEnv({
    aiHandler: (modelId) => {
      if (modelId === '@cf/meta/llama-3.1-8b-instruct-fp8-fast') {
        return { response: {} };
      }
      return { response: makeValidExtraction() };
    },
  });
  const req = makePostRequest({
    redactedNote: 'R knee flexion 105 deg. 23 min 97110 with tactile cueing.',
    mode: 'outpatient_ortho',
    retrievedChunks: [],
  });
  const resp = await worker.fetch(req, env);
  const data = await resp.json();
  assert(resp.status === 200, `Expected 200 after fallback, got ${resp.status}: ${JSON.stringify(data)}`);
  assert(aiCalls.length === 2, `Expected 2 AI calls (primary + fallback), got ${aiCalls.length}`);
  assert(data.model === '@cf/google/gemma-4-26b-a4b-it', `Expected Gemma 4 fallback, got ${data.model}`);
});

// 14. Disallowed Origin -> HTTP 403
await runTest('14. Disallowed Origin returns HTTP 403', async () => {
  const { env, aiCalls } = createMockEnv();
  const req = makePostRequest(
    { redactedNote: 'R knee flexion 105 deg.', mode: 'outpatient_ortho' },
    { origin: 'https://evil.example.com' }
  );
  const resp = await worker.fetch(req, env);
  assert(resp.status === 403, `Expected 403, got ${resp.status}`);
  assert(aiCalls.length === 0, 'AI must not be called for disallowed origin');
});

// 15. Payload > 64 KB -> HTTP 413
await runTest('15. Payload exceeding 64 KB cap returns HTTP 413', async () => {
  const { env, aiCalls } = createMockEnv();
  const oversized = JSON.stringify({
    redactedNote: 'A'.repeat(70 * 1024),
    mode: 'outpatient_ortho',
  });
  const req = makePostRequest(oversized);
  const resp = await worker.fetch(req, env);
  assert(resp.status === 413, `Expected 413, got ${resp.status}`);
  assert(aiCalls.length === 0, 'AI must not be called for oversized payload');
});

// 16. Rate limiter rejection -> HTTP 429 BEFORE body/PHI/AI
await runTest('16. Rate limiter (DEMO_RATE_LIMITER) rejection returns HTTP 429 before AI compute', async () => {
  const { env, aiCalls, rlCalls } = createMockEnv({ rateLimitSuccess: false });
  const req = makePostRequest({
    redactedNote: 'Patient: Marcus Vance SSN 123-45-6789',
    mode: 'outpatient_ortho',
  });
  const resp = await worker.fetch(req, env);
  const data = await resp.json();
  assert(resp.status === 429, `Expected 429, got ${resp.status}`);
  assert(data.error === 'RATE_LIMITED', `Expected RATE_LIMITED, got ${data.error}`);
  assert(rlCalls.length === 1, 'Rate limiter should have been consulted once');
  assert(aiCalls.length === 0, 'AI must not be called when rate limited');
});

// 17. Gemini model path-injection guard -> HTTP 400
await runTest('17. Gemini BYOK rejects invalid/path-injected model identifier with HTTP 400', async () => {
  const { env } = createMockEnv();
  const req = makePostRequest(
    {
      redactedNote: 'R knee flexion 105 deg. 20 min 97110.',
      mode: 'outpatient_ortho',
      provider: 'gemini',
      model: '../evil/model',
    },
    { headers: { 'X-Gemini-Api-Key': 'synthetic-test-key' } }
  );
  const resp = await worker.fetch(req, env);
  assert(resp.status === 400, `Expected 400 for invalid Gemini model ID, got ${resp.status}`);
});

// 18. 100% Client (core/phi_guard.js) <-> Worker (eval/worker/index.js) PHI Parity across 20 probes
await runTest('18. 100% Client <-> Worker PHI parity across 20 PHI & clinical negative-control probes', async () => {
  const parityProbes = [
    // True PHI (must block BOTH client & worker -> true / 422)
    { text: 'Patient: Marcus Vance, 68yo post-TKA.', expectPhi: true },
    { text: 'Patient: Vance, Marcus | R knee flexion 105 deg.', expectPhi: true },
    { text: 'Patient: Justin Case | R ankle sprain.', expectPhi: true },
    { text: "Patient: Mary-Jane O'Connor | L shoulder.", expectPhi: true },
    { text: 'SSN 123-45-6789 noted on intake.', expectPhi: true },
    { text: 'Medical Record Number: 998812.', expectPhi: true },
    { text: 'DOB: April 12, 1968.', expectPhi: true },
    { text: '93yo female at 742 Evergreen Terrace, Portland, OR 97205.', expectPhi: true },
    { text: 'MBI: 1EG4-TE5-MK72 | DOS: 08/15/2026.', expectPhi: true },
    { text: 'Spouse Linda Miller assists with rolling walker.', expectPhi: true },
    { text: 'Surgery 03/15/2026 right total hip arthroplasty.', expectPhi: true },
    { text: 'Seen 03/15/2026 for follow-up evaluation.', expectPhi: true },
    { text: 'Patient fell on 03/15/26 in driveway.', expectPhi: true },
    { text: 'Callback 503/555-0199 with gait update.', expectPhi: true },
    // Clean Clinical Non-PHI (must pass BOTH client & worker -> false / 200)
    { text: 'patient: Synthetic Case. R knee flexion 105 deg.', expectPhi: false },
    { text: 'Patient: Alert Oriented. Patient: Independent Ambulation.', expectPhi: false },
    { text: 'Name: Therapeutic Exercise. MRN: pending.', expectPhi: false },
    { text: 'Dr. James Holloway, NPI: 1234567890. BP 128/78. 10-12-15 reps.', expectPhi: false },
    { text: 'Negative Homans sign, negative Trendelenburg gait, Lachman test negative, Wells 0, Ottawa negative, Borg RPE 12.', expectPhi: false },
    { text: 'Guideline URL https://www.cms.gov/regulations-and-guidance/guidance/manuals/downloads/bp102c15.pdf referenced.', expectPhi: false },
  ];

  const mismatches = [];
  for (const probe of parityProbes) {
    const clientRes = scanAndRedactPhi(probe.text);
    const { env } = createMockEnv();
    const resp = await worker.fetch(
      makePostRequest({ redactedNote: probe.text, mode: 'outpatient_ortho', retrievedChunks: [] }),
      env
    );
    const workerBlocked = resp.status === 422;
    if (clientRes.hasPhi !== probe.expectPhi || workerBlocked !== probe.expectPhi || clientRes.hasPhi !== workerBlocked) {
      mismatches.push(
        `"${probe.text}" -> expect=${probe.expectPhi}, client=${clientRes.hasPhi}, worker=${workerBlocked} (HTTP ${resp.status})`
      );
    }
  }
  assert(mismatches.length === 0, `Client<->Worker PHI parity mismatches:\n  ${mismatches.join('\n  ')}`);
});

// 19. outpatient_ortho request zeroes LLM-supplied homebound_evidence & rejects homebound-only primary payloads
await runTest('19. outpatient_ortho request zeroes LLM-supplied homebound_evidence & rejects homebound-only primary payloads', async () => {
  const { env } = createMockEnv({
    aiHandler: () => ({
      response: makeValidExtraction({
        mode: 'outpatient_ortho',
        homebound_evidence: {
          criteria_1_span: 'Gait with single-point cane',
          criteria_2_span: 'Taxing effort leaving home',
          contradiction_span: 'Drove independently to grocery store',
        },
      }),
    }),
  });
  const req = makePostRequest({
    redactedNote: 'R knee flexion 105 deg. Gait with single-point cane. 23 min 97110 with tactile cueing.',
    mode: 'outpatient_ortho',
    retrievedChunks: [],
  });
  const resp = await worker.fetch(req, env);
  const data = await resp.json();
  assert(resp.status === 200, `Expected 200, got ${resp.status}: ${JSON.stringify(data)}`);
  const hb = data.extraction?.homebound_evidence;
  assert(
    hb && hb.criteria_1_span === null && hb.criteria_2_span === null && hb.contradiction_span === null,
    `Expected all-null homebound_evidence in outpatient_ortho, got ${JSON.stringify(hb)}`
  );

  // Also ensure a primary payload containing ONLY homebound_evidence (no tool/OP data) triggers Gemma 4 fallback
  const fallbackModels = [];
  const { env: envFallback } = createMockEnv({
    aiHandler: (modelId) => {
      fallbackModels.push(modelId);
      if (modelId.includes('llama')) {
        return {
          response: {
            mode: 'home_health_oasis',
            homebound_evidence: { criteria_1_span: 'Gait with single-point cane', criteria_2_span: null, contradiction_span: null },
          },
        };
      }
      return { response: makeValidExtraction({ mode: 'outpatient_ortho' }) };
    },
  });
  const fbResp = await worker.fetch(
    makePostRequest({
      redactedNote: 'R knee flexion 105 deg. Gait with single-point cane. 23 min 97110 with tactile cueing.',
      mode: 'outpatient_ortho',
      retrievedChunks: [],
    }),
    envFallback
  );
  const fbData = await fbResp.json();
  assert(
    fbResp.status === 200 && fallbackModels.length === 2 && String(fbData.model || '').includes('gemma'),
    `Expected Gemma 4 fallback on homebound-only outpatient payload, got models=${JSON.stringify(fallbackModels)}, model=${fbData.model}`
  );
});

// 20. LLM mode flip attempt (outpatient_ortho -> home_health_oasis) is pinned to caller mode with homebound_evidence zeroed
await runTest('20. LLM attempting mode flip (outpatient_ortho -> home_health_oasis) is pinned back with homebound_evidence zeroed', async () => {
  const { env } = createMockEnv({
    aiHandler: () => ({
      response: makeValidExtraction({
        mode: 'home_health_oasis',
        homebound_evidence: {
          criteria_1_span: 'Uses rolling walker',
          criteria_2_span: 'Taxing effort leaving home',
          contradiction_span: null,
        },
      }),
    }),
  });
  const req = makePostRequest({
    redactedNote: 'R knee flexion 105 deg. Uses rolling walker. 23 min 97110 with tactile cueing.',
    mode: 'outpatient_ortho',
    retrievedChunks: [],
  });
  const resp = await worker.fetch(req, env);
  const data = await resp.json();
  assert(resp.status === 200, `Expected 200, got ${resp.status}: ${JSON.stringify(data)}`);
  assert(
    data.extraction?.mode === 'outpatient_ortho',
    `Expected pinned mode outpatient_ortho, got ${data.extraction?.mode}`
  );
  const hb = data.extraction?.homebound_evidence;
  assert(
    hb && hb.criteria_1_span === null && hb.criteria_2_span === null && hb.contradiction_span === null,
    `Expected all-null homebound_evidence after mode pin, got ${JSON.stringify(hb)}`
  );
});

// 21. Home Health mode preserves days_since_pt_reassessment & home_health_g_codes (omitted in outpatient_ortho)
await runTest('21. Home Health mode preserves days_since_pt_reassessment & home_health_g_codes (omitted in OP mode)', async () => {
  const hhPayload = makeValidExtraction({
    mode: 'home_health_oasis',
    days_since_pt_reassessment: 32,
    home_health_g_codes: [{ code: 'G0151', minutes: 45, source_quote: 'G0151 for 45 min' }],
    homebound_evidence: {
      criteria_1_span: 'Uses rolling walker',
      criteria_2_span: 'Taxing effort leaving home',
      contradiction_span: null,
    },
  });
  const { env: hhEnv } = createMockEnv({ aiHandler: () => ({ response: hhPayload }) });
  const hhResp = await worker.fetch(
    makePostRequest({
      redactedNote: 'Home health PT visit, 32 days since PT reassessment. G0151 for 45 min. Uses rolling walker; taxing effort leaving home.',
      mode: 'home_health_oasis',
      retrievedChunks: [],
    }),
    hhEnv
  );
  const hhData = await hhResp.json();
  assert(hhResp.status === 200, `Expected 200 for HH, got ${hhResp.status}`);
  assert(
    hhData.extraction?.days_since_pt_reassessment === 32,
    `Expected days_since_pt_reassessment=32, got ${hhData.extraction?.days_since_pt_reassessment}`
  );
  assert(
    Array.isArray(hhData.extraction?.home_health_g_codes) &&
      hhData.extraction.home_health_g_codes.length === 1 &&
      hhData.extraction.home_health_g_codes[0].code === 'G0151' &&
      hhData.extraction.home_health_g_codes[0].minutes === 45,
    `Unexpected HH G-codes: ${JSON.stringify(hhData.extraction?.home_health_g_codes)}`
  );

  // Outpatient mode must strip HH-only fields
  const { env: opEnv } = createMockEnv({ aiHandler: () => ({ response: hhPayload }) });
  const opResp = await worker.fetch(
    makePostRequest({
      redactedNote: 'R knee flexion 105 deg. 20 min 97110 with tactile cueing.',
      mode: 'outpatient_ortho',
      retrievedChunks: [],
    }),
    opEnv
  );
  const opData = await opResp.json();
  assert(opResp.status === 200, `Expected 200 for OP, got ${opResp.status}`);
  assert(
    opData.extraction?.days_since_pt_reassessment === undefined &&
      opData.extraction?.home_health_g_codes === undefined,
    `Expected HH fields omitted in outpatient_ortho, got ${JSON.stringify({
      days: opData.extraction?.days_since_pt_reassessment,
      gcodes: opData.extraction?.home_health_g_codes,
    })}`
  );
});

// 22. 9-domain ALLOWED_PUBLIC_GUIDELINE_DOMAINS Client <-> Worker parity (including aaos.org & spoofed domains)
await runTest('22. 9-domain ALLOWED_PUBLIC_GUIDELINE_DOMAINS Client <-> Worker parity (allows aaos.org, blocks evil.example & evil-aaos.org)', async () => {
  // Verify exact 9-domain constant parity between core/phi_guard.js and eval/worker/index.js
  const extractDomainList = (src) => {
    const m = src.match(/ALLOWED_PUBLIC_GUIDELINE_DOMAINS\s*=\s*Object\.freeze\(\[([\s\S]*?)\]\)/);
    assert(Boolean(m), 'Could not locate ALLOWED_PUBLIC_GUIDELINE_DOMAINS definition');
    return [...m[1].matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1]);
  };
  const clientDomains = extractDomainList(clientPhiSrc);
  const workerDomains = extractDomainList(workerSrc);
  assert(
    clientDomains.length === 9 &&
      workerDomains.length === 9 &&
      JSON.stringify(clientDomains) === JSON.stringify(workerDomains),
    `ALLOWED_PUBLIC_GUIDELINE_DOMAINS drift: client=${JSON.stringify(clientDomains)} vs worker=${JSON.stringify(workerDomains)}`
  );

  const urlProbes = [
    // All 9 allowlisted public clinical guideline / terminology domains (must pass BOTH Client & Worker)
    { url: 'https://www.cms.gov/regulations-and-guidance/test', expectPhi: false },
    { url: 'https://www.apta.org/patient-care/test', expectPhi: false },
    { url: 'https://hl7.org/fhir/R4/careplan.html', expectPhi: false },
    { url: 'https://orthoinfo.aaos.org/en/recovery/', expectPhi: false },
    { url: 'https://www.aaos.org/test', expectPhi: false },
    { url: 'https://aaos.org/test', expectPhi: false },
    { url: 'http://unitsofmeasure.org/ucum', expectPhi: false },
    { url: 'http://www.ama-assn.org/go/cpt', expectPhi: false },
    { url: 'http://loinc.org/41347-6', expectPhi: false },
    { url: 'http://snomed.info/sct', expectPhi: false },
    // Disallowed & spoofed domains (must block BOTH Client & Worker as URL_OR_IP)
    { url: 'https://evil.example/patient', expectPhi: true },
    { url: 'https://evil-aaos.org/test', expectPhi: true },
    { url: 'https://aaos.org.evil.example/test', expectPhi: true },
    { url: 'https://aaos.org@evil.example/patient', expectPhi: true },
  ];

  const mismatches = [];
  for (const probe of urlProbes) {
    const text = `Guideline reference: ${probe.url} reviewed during R knee flexion 105 deg session.`;
    const clientRes = scanAndRedactPhi(text);
    const { env, aiCalls } = createMockEnv();
    const resp = await worker.fetch(
      makePostRequest({ redactedNote: text, mode: 'outpatient_ortho', retrievedChunks: [] }),
      env
    );
    const data = await resp.json();
    const workerBlocked = resp.status === 422;

    if (
      clientRes.hasPhi !== probe.expectPhi ||
      workerBlocked !== probe.expectPhi ||
      clientRes.hasPhi !== workerBlocked
    ) {
      mismatches.push(
        `${probe.url} -> expect=${probe.expectPhi}, client=${clientRes.hasPhi}, worker=${workerBlocked} (HTTP ${resp.status})`
      );
      continue;
    }

    if (probe.expectPhi) {
      const clientHasUrlCat = clientRes.findings.some((f) => f.category === 'URL_OR_IP');
      const workerHasUrlCat = Array.isArray(data.categories) && data.categories.includes('URL_OR_IP');
      if (!clientHasUrlCat || !workerHasUrlCat || aiCalls.length !== 0 || clientRes.redactedText.includes(probe.url)) {
        mismatches.push(
          `${probe.url} -> blocked check failed (clientCat=${clientHasUrlCat}, workerCat=${workerHasUrlCat}, aiCalls=${aiCalls.length})`
        );
      }
    } else if (!clientRes.redactedText.includes(probe.url) || aiCalls.length !== 1) {
      mismatches.push(
        `${probe.url} -> allowed URL check failed (preserved=${clientRes.redactedText.includes(probe.url)}, aiCalls=${aiCalls.length})`
      );
    }
  }
  assert(mismatches.length === 0, `URL allowlist Client<->Worker parity mismatches:\n  ${mismatches.join('\n  ')}`);
});

// 23. Recursive nested pocContext PHI parity (meta.notes & smuggled non-string diagnosis/activePrecautions/treatedSide)
await runTest('23. Recursive nested pocContext PHI parity (meta.notes & smuggled non-string diagnosis/activePrecautions/treatedSide)', async () => {
  const cleanNote = 'R knee flexion 110 deg. 20 min 97110 therapeutic exercise with tactile cueing.';
  const pocProbes = [
    {
      label: 'nested meta.notes SSN',
      pocContext: { treatedSide: 'R', meta: { notes: ['SSN 123-45-6789'] } },
      expectPhi: true,
      expectCategory: 'SSN',
      rawSecret: '123-45-6789',
    },
    {
      label: 'smuggled non-string diagnosis object',
      pocContext: { treatedSide: 'R', diagnosis: { primary: 'Patient: Marcus Vance R TKA' } },
      expectPhi: true,
      expectCategory: 'PATIENT_NAME',
      rawSecret: 'Marcus Vance',
    },
    {
      label: 'smuggled non-string activePrecautions array-of-object',
      pocContext: { treatedSide: 'R', activePrecautions: [{ note: 'Callback 503-555-0199' }] },
      expectPhi: true,
      expectCategory: 'PHONE',
      rawSecret: '503-555-0199',
    },
    {
      label: 'smuggled non-array plain-object activePrecautions',
      pocContext: { treatedSide: 'R', activePrecautions: { custom: 'Callback 503-555-0199' } },
      expectPhi: true,
      expectCategory: 'PHONE',
      rawSecret: '503-555-0199',
    },
    {
      label: 'smuggled non-string treatedSide object',
      pocContext: { treatedSide: { side: 'R', raw: 'DOB: 04/12/1968' } },
      expectPhi: true,
      expectCategory: 'DOB',
      rawSecret: '04/12/1968',
    },
    {
      label: 'depth-3 recursive nested pocContext email',
      pocContext: { treatedSide: 'R', meta: { audit: { contact: ['patient.test@example.com'] } } },
      expectPhi: true,
      expectCategory: 'EMAIL',
      rawSecret: 'patient.test@example.com',
    },
    {
      label: 'clean nested pocContext',
      pocContext: {
        treatedSide: 'R',
        diagnosis: 'Right TKA POD 14',
        activePrecautions: ['tka_post_op_protocol'],
        meta: { notes: ['R knee flexion 110 deg'] },
      },
      expectPhi: false,
      expectCategory: null,
      rawSecret: null,
    },
  ];

  for (const probe of pocProbes) {
    const clientRes = scanPocContext(probe.pocContext);
    const { env, aiCalls } = createMockEnv();
    const resp = await worker.fetch(
      makePostRequest({
        redactedNote: cleanNote,
        mode: 'outpatient_ortho',
        retrievedChunks: [],
        pocContext: probe.pocContext,
      }),
      env
    );
    const data = await resp.json();
    const workerBlocked = resp.status === 422;

    assert(
      clientRes.hasPhi === probe.expectPhi && workerBlocked === probe.expectPhi,
      `${probe.label}: expect=${probe.expectPhi}, client=${clientRes.hasPhi}, worker=${workerBlocked} (HTTP ${resp.status})`
    );
    if (probe.expectPhi) {
      assert(
        clientRes.findings.some((f) => f.category === probe.expectCategory),
        `${probe.label}: Client missing category ${probe.expectCategory}`
      );
      assert(
        Array.isArray(data.categories) && data.categories.includes(probe.expectCategory),
        `${probe.label}: Worker missing category ${probe.expectCategory} in ${JSON.stringify(data.categories)}`
      );
      assert(
        !JSON.stringify(clientRes.redactedPocContext).includes(probe.rawSecret),
        `${probe.label}: Client failed to scrub raw "${probe.rawSecret}" from redactedPocContext`
      );
      assert(aiCalls.length === 0, `${probe.label}: AI must NOT be invoked on nested pocContext PHI block`);
    } else {
      assert(resp.status === 200 && aiCalls.length === 1, `${probe.label}: Clean nested pocContext should pass (HTTP 200)`);
    }
  }
});

// 24. Free-text PHI edge-case parity (dates, PT signature vs Pt: patient names, HEP reps)
await runTest('24. Free-text PHI edge-case parity (bare Date, Date of Visit full scrub, PT signature vs Pt: patient names, HEP reps)', async () => {
  const probes = [
    {
      text: 'Date: 03/15/2026',
      expectPhi: true,
      expectCategory: 'SERVICE_DATE',
      exactRedacted: '[REDACTED_DATE]',
    },
    {
      text: 'Date of Visit: 03/15/2026',
      expectPhi: true,
      expectCategory: 'SERVICE_DATE',
      exactRedacted: '[REDACTED_DATE]',
    },
    {
      text: 'Date of Visit: 03/15/2026. R knee flexion 105 deg.',
      expectPhi: true,
      expectCategory: 'SERVICE_DATE',
      exactRedacted: '[REDACTED_DATE]. R knee flexion 105 deg.',
    },
    {
      text: 'PT: David Beltramo, DPT',
      expectPhi: false,
      expectCategory: null,
      exactRedacted: 'PT: David Beltramo, DPT',
    },
    {
      text: 'PT: Jane Doe, DPT, OCS',
      expectPhi: false,
      expectCategory: null,
      exactRedacted: 'PT: Jane Doe, DPT, OCS',
    },
    {
      text: 'Pt: John Smith, PT eval today.',
      expectPhi: true,
      expectCategory: 'PATIENT_NAME',
      exactRedacted: 'Pt: [REDACTED_NAME], PT eval today.',
      forbiddenRaw: 'John Smith',
    },
    {
      text: 'Pt: John Smith, DO NOT WEIGHT BEAR.',
      expectPhi: true,
      expectCategory: 'PATIENT_NAME',
      exactRedacted: 'Pt: [REDACTED_NAME], DO NOT WEIGHT BEAR.',
      forbiddenRaw: 'John Smith',
    },
    {
      text: 'HEP up to date 10-12-15 reps completed.',
      expectPhi: false,
      expectCategory: null,
      exactRedacted: 'HEP up to date 10-12-15 reps completed.',
    },
    {
      text: "Patient's name: justin timberlake",
      expectPhi: true,
      expectCategory: 'PATIENT_NAME',
      exactRedacted: "Patient's name: [REDACTED_NAME]",
      forbiddenRaw: 'justin timberlake',
    },
    {
      text: "Pt's name: justin timberlake",
      expectPhi: true,
      expectCategory: 'PATIENT_NAME',
      exactRedacted: "Pt's name: [REDACTED_NAME]",
      forbiddenRaw: 'justin timberlake',
    },
    {
      text: "Patient's name is justin timberlake",
      expectPhi: true,
      expectCategory: 'PATIENT_NAME',
      exactRedacted: "Patient's name is [REDACTED_NAME]",
      forbiddenRaw: 'justin timberlake',
    },
    {
      text: "Patient's name: Justin timberlake",
      expectPhi: true,
      expectCategory: 'PATIENT_NAME',
      exactRedacted: "Patient's name: [REDACTED_NAME]",
      forbiddenRaw: 'timberlake',
    },
    {
      text: 'Patient: justin timberlake reports mild knee pain.',
      expectPhi: true,
      expectCategory: 'PATIENT_NAME',
      exactRedacted: 'Patient: [REDACTED_NAME] reports mild knee pain.',
      forbiddenRaw: 'justin timberlake',
    },
    {
      text: 'Patient: reports mild anterior right knee stiffness.',
      expectPhi: false,
      expectCategory: null,
      exactRedacted: 'Patient: reports mild anterior right knee stiffness.',
    },
    {
      text: 'Pt: denies calf pain, chest pain, or shortness of breath.',
      expectPhi: false,
      expectCategory: null,
      exactRedacted: 'Pt: denies calf pain, chest pain, or shortness of breath.',
    },
    {
      text: "Provider's name: Dr. James Holloway.",
      expectPhi: false,
      expectCategory: null,
      exactRedacted: "Provider's name: Dr. James Holloway.",
    },
    {
      text: "Verified patient's name and DOB on wristband.",
      expectPhi: false,
      expectCategory: null,
      exactRedacted: "Verified patient's name and DOB on wristband.",
    },
  ];

  for (const probe of probes) {
    const clientRes = scanAndRedactPhi(probe.text);
    const { env, aiCalls } = createMockEnv();
    const resp = await worker.fetch(
      makePostRequest({ redactedNote: probe.text, mode: 'outpatient_ortho', retrievedChunks: [] }),
      env
    );
    const data = await resp.json();
    const workerBlocked = resp.status === 422;

    assert(
      clientRes.hasPhi === probe.expectPhi && workerBlocked === probe.expectPhi,
      `"${probe.text}" -> expect=${probe.expectPhi}, client=${clientRes.hasPhi}, worker=${workerBlocked} (HTTP ${resp.status})`
    );
    if (probe.expectCategory) {
      assert(
        clientRes.findings.some((f) => f.category === probe.expectCategory),
        `"${probe.text}" -> Client missing category ${probe.expectCategory}: ${JSON.stringify(clientRes.findings)}`
      );
      assert(
        Array.isArray(data.categories) && data.categories.includes(probe.expectCategory),
        `"${probe.text}" -> Worker missing category ${probe.expectCategory}: ${JSON.stringify(data.categories)}`
      );
      assert(aiCalls.length === 0, `"${probe.text}" -> AI must NOT be called when blocked`);
    } else {
      assert(resp.status === 200 && aiCalls.length === 1, `"${probe.text}" -> Clean text should pass (HTTP 200)`);
    }
    if (probe.exactRedacted !== undefined) {
      assert(
        clientRes.redactedText === probe.exactRedacted,
        `"${probe.text}" -> Expected exact redactedText "${probe.exactRedacted}", got "${clientRes.redactedText}"`
      );
    }
    if (probe.forbiddenRaw) {
      assert(
        !clientRes.redactedText.includes(probe.forbiddenRaw),
        `"${probe.text}" -> Raw PHI "${probe.forbiddenRaw}" leaked in "${clientRes.redactedText}"`
      );
    }
  }
});

// 25. Worker numeric normalization for unit-suffixed & Unicode-minus LLM outputs (parseRomDegrees & parseMinutesInt)
await runTest('25. Worker numeric normalization parses unit-suffixed & Unicode-minus ROM/minutes while rejecting ambiguous ranges', async () => {
  // Outpatient ROM + timed CPT normalization
  const { env: opEnv } = createMockEnv({
    aiHandler: () => ({
      response: makeValidExtraction({
        stated_rom: [
          { joint: 'Right knee extension', degrees: '-5 deg', source_quote: 'R knee ext -5 deg' },
          { joint: 'Left knee extension', degrees: '\u22125\u00b0', source_quote: 'L knee ext -5 deg' },
          { joint: 'Right knee flexion', degrees: '105\u00b0', source_quote: 'R knee flexion 105 deg' },
          { joint: 'Right knee neutral', degrees: '-0 deg', source_quote: 'R knee ext 0 deg' },
          { joint: 'Right knee arc', degrees: '5-110 deg', source_quote: 'R knee AROM 5-110 deg' },
          { joint: 'Out of range ROM', degrees: '250 deg', source_quote: '250 deg' },
        ],
        timed_cpt_minutes: [
          { code: '97110', minutes: '15 min', source_quote: '15 min 97110' },
          { code: '97140', minutes: '45 mins', source_quote: '45 mins 97140' },
          { code: '97112', minutes: '15.0 min', source_quote: '15 min 97112' },
          { code: '97530', minutes: '15-20 min', source_quote: '15-20 min 97530' },
          { code: '97116', minutes: '15.5 min', source_quote: '15.5 min 97116' },
          { code: '97035', minutes: '250 min', source_quote: '250 min 97035' },
        ],
      }),
    }),
  });

  const opResp = await worker.fetch(
    makePostRequest({
      redactedNote: 'R knee flexion 105 deg, ext -5 deg. 15 min 97110 and 45 mins 97140 with tactile cueing.',
      mode: 'outpatient_ortho',
      retrievedChunks: [],
    }),
    opEnv
  );
  const opData = await opResp.json();
  assert(opResp.status === 200, `Expected 200 for OP numeric normalization, got ${opResp.status}`);
  const opSchema = validateExtractionPayload(opData.extraction);
  assert(opSchema.valid, `Normalized OP extraction failed core/schemas.js validation: ${opSchema.errors.join('; ')}`);

  const roms = opData.extraction?.stated_rom || [];
  assert(roms.length === 6, `Expected 6 ROM entries, got ${roms.length}`);
  assert(roms[0].degrees === -5, `Expected "-5 deg" -> -5, got ${JSON.stringify(roms[0].degrees)}`);
  assert(roms[1].degrees === -5, `Expected "−5°" (Unicode minus) -> -5, got ${JSON.stringify(roms[1].degrees)}`);
  assert(roms[2].degrees === 105, `Expected "105°" -> 105, got ${JSON.stringify(roms[2].degrees)}`);
  assert(Object.is(roms[3].degrees, 0), `Expected "-0 deg" -> +0 (not -0), got ${JSON.stringify(roms[3].degrees)}`);
  assert(roms[4].degrees === null, `Expected ambiguous range "5-110 deg" -> null, got ${JSON.stringify(roms[4].degrees)}`);
  assert(roms[5].degrees === null, `Expected out-of-range "250 deg" -> null, got ${JSON.stringify(roms[5].degrees)}`);

  const cpts = opData.extraction?.timed_cpt_minutes || [];
  assert(cpts.length === 3, `Expected 3 valid CPT entries (range/fractional/out-of-bounds dropped), got ${JSON.stringify(cpts)}`);
  assert(
    cpts[0].code === '97110' && cpts[0].minutes === 15,
    `Expected "15 min" -> 15, got ${JSON.stringify(cpts[0])}`
  );
  assert(
    cpts[1].code === '97140' && cpts[1].minutes === 45,
    `Expected "45 mins" -> 45, got ${JSON.stringify(cpts[1])}`
  );
  assert(
    cpts[2].code === '97112' && cpts[2].minutes === 15,
    `Expected "15.0 min" -> 15, got ${JSON.stringify(cpts[2])}`
  );
  assert(
    !cpts.some((c) => ['97530', '97116', '97035'].includes(c.code)),
    `Expected range/fractional/out-of-range CPT minutes rejected, got ${JSON.stringify(cpts)}`
  );

  // Home Health G-code minutes normalization (unit-suffixed accepted, range -> null)
  const { env: hhEnv } = createMockEnv({
    aiHandler: () => ({
      response: makeValidExtraction({
        mode: 'home_health_oasis',
        home_health_g_codes: [
          { code: 'G0151', minutes: '45 mins', source_quote: 'G0151 45 mins' },
          { code: 'G0159', minutes: '15-20 min', source_quote: 'G0159 15-20 min' },
        ],
      }),
    }),
  });
  const hhResp = await worker.fetch(
    makePostRequest({
      redactedNote: 'Home health PT G0151 45 mins with rolling walker and taxing effort leaving home.',
      mode: 'home_health_oasis',
      retrievedChunks: [],
    }),
    hhEnv
  );
  const hhData = await hhResp.json();
  assert(hhResp.status === 200, `Expected 200 for HH numeric normalization, got ${hhResp.status}`);
  const hhSchema = validateExtractionPayload(hhData.extraction);
  assert(hhSchema.valid, `Normalized HH extraction failed core/schemas.js validation: ${hhSchema.errors.join('; ')}`);
  const gcodes = hhData.extraction?.home_health_g_codes || [];
  assert(gcodes.length === 2, `Expected 2 G-code entries, got ${JSON.stringify(gcodes)}`);
  assert(gcodes[0].code === 'G0151' && gcodes[0].minutes === 45, `Expected G0151 "45 mins" -> 45, got ${JSON.stringify(gcodes[0])}`);
  assert(gcodes[1].code === 'G0159' && gcodes[1].minutes === null, `Expected G0159 "15-20 min" -> null, got ${JSON.stringify(gcodes[1])}`);
});

console.log(`\nWORKER TEST SUMMARY: ${passed}/${passed + failed} passed.`);
process.exit(failed === 0 ? 0 : 1);
