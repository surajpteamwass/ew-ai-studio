import test from 'node:test';
import assert from 'node:assert/strict';
import { handle, relay, VENDORS } from '../worker/src/index.js';
import {
  cleanPath, parseAnswer, readAnswer, daClient,
} from '../tools/ai-studio/lib.js';

const ORIGIN = 'https://main--site--org.aem.live';
const env = { ALLOWED_ORIGINS: ORIGIN, ALLOWED_EMAIL_DOMAINS: 'team.test', OPENAI_API_KEY: 'test-key' };
const sse = (events) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')).body;
const profile = (email) => async () => Response.json({ email });
const request = (path, { origin = ORIGIN, auth = 'Bearer t', ...options } = {}) => new Request(`https://w.test${path}`, {
  ...options, headers: { Origin: origin, ...(auth && { Authorization: auth }) },
});
const collect = async (events, vendor) => (await new Response(relay(sse(events), VENDORS[vendor].read)).text())
  .trim().split('\n').map(JSON.parse);

test('server refuses other origins, missing sign-in and outsiders', async () => {
  assert.equal((await handle(request('/models', { origin: 'https://evil.test' }), env, profile('a@team.test'))).status, 403);
  assert.equal((await handle(request('/models', { auth: null }), env, profile('a@team.test'))).status, 401);
  assert.equal((await handle(request('/models'), env, profile('a@other.test'))).status, 403);
  assert.equal((await handle(request('/models'), env, profile('a@notteam.test'))).status, 403);
});

test('only models with a key are listed', async () => {
  const response = await handle(request('/models'), env, profile('a@team.test'));
  assert.deepEqual((await response.json()).map((m) => m.id), ['gpt-6.2-sol']);
});

test('generate streams text and then done', async () => {
  const fetcher = async (url) => (url.includes('adobelogin')
    ? Response.json({ email: 'a@team.test' })
    : new Response(sse([{ type: 'response.output_text.delta', delta: 'Hi' }, { type: 'response.completed' }])));
  const response = await handle(request('/generate', {
    method: 'POST', body: JSON.stringify({ model: 'gpt-6.2-sol', system: 's', prompt: 'p' }),
  }), env, fetcher);
  assert.equal(await readAnswer(response), 'Hi');
});

test('each vendor reports success, truncation and cut-off streams', async () => {
  const claude = { type: 'content_block_delta', delta: { type: 'text_delta', text: 'a' } };
  assert.deepEqual(await collect([claude, { type: 'message_stop' }], 'anthropic'), [{ text: 'a' }, { done: true }]);
  assert.match((await collect([claude, { type: 'message_delta', delta: { stop_reason: 'max_tokens' } }], 'anthropic'))[1].error, /max_tokens/);
  assert.match((await collect([claude], 'anthropic'))[1].error, /cut off/);
  assert.deepEqual(await collect([{ candidates: [{ content: { parts: [{ text: 'g' }] }, finishReason: 'STOP' }] }], 'gemini'), [{ text: 'g' }, { done: true }]);
  assert.match((await collect([{ candidates: [{ finishReason: 'MAX_TOKENS' }] }], 'gemini'))[0].error, /MAX_TOKENS/);
});

test('answers without a full safe page are refused', () => {
  const page = '<body><main><div><p>turn on = yes</p></div></main></body>';
  assert.deepEqual(parseAnswer(`Changed it. <page>${page}</page>`), { html: page, note: 'Changed it.' });
  assert.throws(() => parseAnswer('<page><body><main>'), /complete page/);
  assert.throws(() => parseAnswer('<page><main><script>x</script></main></page>'), /active code/);
  assert.throws(() => parseAnswer('<page><main><img src=x onerror=y></main></page>'), /active code/);
  assert.throws(() => parseAnswer('<page><main><a href="javascript:x">a</a></main></page>'), /active code/);
});

test('page paths are cleaned and traversal is refused', () => {
  assert.equal(cleanPath('/Drafts/My-Page.html'), 'drafts/my-page');
  assert.throws(() => cleanPath('../secrets'));
  assert.throws(() => cleanPath('a?b=1'));
});

test('save refuses to overwrite someone else’s change', async () => {
  const calls = [];
  const da = daClient({ org: 'o', repo: 'r', token: 't' }, async (url, options = {}) => {
    calls.push(options.method || 'GET');
    return new Response('newer');
  });
  await assert.rejects(da.save('p', 'mine', 'old'), /Someone changed/);
  assert.deepEqual(calls, ['GET']);
});
