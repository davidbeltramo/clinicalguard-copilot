/**
 * ClinicalGuard Copilot — Live Cloudflare Worker Integration & Client-Server PHI Parity Test Suite
 *
 * Imports `eval/worker/index.js` directly and exercises `worker.fetch(request, env)` across
 * 20 live contract, CORS, PHI-blocking, prompt-building, CPT-normalization, model-fallback,
 * security, payload-cap, rate-limiting, mode-isolation, and Client<->Worker PHI parity scenarios.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import worker from './worker/index.js';
import { scanAndRedactPhi } from '../core/phi_guard.js';

const evalDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(evalDir, '..');
const ragCorpus = JSON.parse(
  await readFile(path.join(rootDir, 'data', 'rag_corpus.json'), 'utf8')
);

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

console.log(`\nWORKER TEST SUMMARY: ${passed}/${passed + failed} passed.`);
process.exit(failed === 0 ? 0 : 1);
