// LLM proxy for the team. Holds the vendor keys and only serves signed-in team members.

const IMS_PROFILE = 'https://ims-na1.adobelogin.com/ims/profile/v1';
const MAX_BODY = 1_000_000;

export const MODELS = {
  'claude-sonnet-5-6': { vendor: 'anthropic', label: 'Claude Sonnet 5.6' },
  'claude-opus-5-6': { vendor: 'anthropic', label: 'Claude Opus 5.6' },
  'gpt-6.2-sol': { vendor: 'openai', label: 'ChatGPT (GPT-6.2 Sol)' },
  'gemini-3.8-flash': { vendor: 'gemini', label: 'Gemini 3.8 Flash' },
};

const KEY_NAMES = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY' };

// Each vendor: how to build the request, and how to read one streamed event.
// read() returns { text }, { done: true }, { error } or null.
export const VENDORS = {
  anthropic: {
    request: (key, model, system, prompt) => ['https://api.anthropic.com/v1/messages', {
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: {
        model, system, max_tokens: 32000, stream: true, messages: [{ role: 'user', content: prompt }],
      },
    }],
    read: (event) => {
      if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') return { text: event.delta.text };
      if (event.type === 'message_delta') {
        const reason = event.delta?.stop_reason;
        if (reason && reason !== 'end_turn') return { error: `Claude stopped early: ${reason}` };
      }
      if (event.type === 'message_stop') return { done: true };
      if (event.type === 'error') return { error: event.error?.message || 'Claude error' };
      return null;
    },
  },
  openai: {
    request: (key, model, system, prompt) => ['https://api.openai.com/v1/responses', {
      headers: { Authorization: `Bearer ${key}` },
      body: {
        model, instructions: system, input: prompt, stream: true,
      },
    }],
    read: (event) => {
      if (event.type === 'response.output_text.delta') return { text: event.delta };
      if (event.type === 'response.completed') return { done: true };
      if (event.type === 'response.incomplete') return { error: `ChatGPT stopped early: ${event.response?.incomplete_details?.reason || 'incomplete'}` };
      if (event.type === 'response.failed') return { error: event.response?.error?.message || 'ChatGPT failed' };
      if (event.type === 'error') return { error: event.message || 'ChatGPT error' };
      return null;
    },
  },
  gemini: {
    request: (key, model, system, prompt) => [`https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`, {
      headers: { 'x-goog-api-key': key },
      body: {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
      },
    }],
    read: (event) => {
      if (event.error) return { error: event.error.message || 'Gemini error' };
      const candidate = event.candidates?.[0];
      const text = (candidate?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
      const reason = candidate?.finishReason;
      if (reason && reason !== 'STOP') return { error: `Gemini stopped early: ${reason}` };
      if (reason) return { text, done: true };
      return text ? { text } : null;
    },
  },
};

const list = (value) => (value || '').split(',').map((v) => v.trim().toLowerCase()).filter(Boolean);

/** Turns a vendor's event stream into lines of JSON: {text}, then {done} or {error}. */
export function relay(body, read) {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = '';
  let finished = false;
  const emit = (controller, out) => controller.enqueue(encoder.encode(`${JSON.stringify(out)}\n`));
  const handle = (line, controller) => {
    if (finished || !line.startsWith('data:')) return;
    let out;
    try { out = read(JSON.parse(line.slice(5))); } catch { return; }
    if (!out) return;
    if (out.text) emit(controller, { text: out.text });
    if (out.error) emit(controller, { error: out.error });
    if (out.done) emit(controller, { done: true });
    finished = Boolean(out.done || out.error);
  };
  return body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      lines.forEach((line) => handle(line, controller));
    },
    flush(controller) {
      handle(buffer, controller);
      if (!finished) emit(controller, { error: 'The answer was cut off' });
    },
  }));
}

async function signedInEmail(request, fetcher) {
  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return null;
  const response = await fetcher(IMS_PROFILE, { headers: { Authorization: auth } });
  if (!response.ok) return null;
  const { email } = await response.json();
  return email ? email.toLowerCase() : null;
}

export async function handle(request, env, fetcher = fetch) {
  const origin = request.headers.get('Origin') || '';
  if (!list(env.ALLOWED_ORIGINS).includes(origin.toLowerCase())) return new Response('Origin not allowed', { status: 403 });
  const cors = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST',
    Vary: 'Origin',
  };
  const reply = (data, status = 200) => Response.json(data, { status, headers: cors });
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

  const email = await signedInEmail(request, fetcher);
  if (!email) return reply({ error: 'Sign in to Adobe again' }, 401);
  if (!list(env.ALLOWED_EMAIL_DOMAINS).includes(email.split('@').pop())) return reply({ error: 'Your account is not on the team list' }, 403);

  const { pathname } = new URL(request.url);
  if (request.method === 'GET' && pathname === '/models') {
    return reply(Object.entries(MODELS)
      .filter(([, m]) => env[KEY_NAMES[m.vendor]])
      .map(([id, m]) => ({ id, label: m.label })));
  }
  if (request.method !== 'POST' || pathname !== '/generate') return reply({ error: 'Not found' }, 404);

  const raw = await request.text();
  if (raw.length > MAX_BODY) return reply({ error: 'Page is too large' }, 413);
  let input;
  try { input = JSON.parse(raw); } catch { return reply({ error: 'Bad request' }, 400); }
  const { model, system, prompt } = input || {};
  if (!Object.hasOwn(MODELS, model) || typeof system !== 'string' || typeof prompt !== 'string') return reply({ error: 'Bad request' }, 400);

  const vendor = VENDORS[MODELS[model].vendor];
  const key = env[KEY_NAMES[MODELS[model].vendor]];
  if (!key) return reply({ error: 'No API key is set for this model' }, 503);
  const [url, options] = vendor.request(key, model, system, prompt);
  const upstream = await fetcher(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...options.headers },
    body: JSON.stringify(options.body),
  });
  if (!upstream.ok) {
    console.error(model, upstream.status, await upstream.text());
    return reply({ error: `The model service answered ${upstream.status}` }, 502);
  }
  console.log(JSON.stringify({ email, model, chars: raw.length }));
  return new Response(relay(upstream.body, vendor.read), {
    headers: { ...cors, 'Content-Type': 'application/x-ndjson' },
  });
}

export default { fetch: (request, env) => handle(request, env) };
