import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtemp, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHelper, imageType, panelOrigins } from '../helper/codex-helper.js';
import vm from 'node:vm';
import { createStudioModel, bridgeFetch, HELPER_URL } from '../tools/studio/models.js';

const ORIGIN = 'https://main--site--org.aem.page';
const PNG = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');

// Stands in for the Codex CLI: records its arguments and writes what a real run would.
async function fakeCodex(login = 'Logged in using ChatGPT') {
  const dir = await mkdtemp(join(tmpdir(), 'fake-codex-'));
  const bin = join(dir, 'codex');
  await writeFile(bin, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === 'login') { console.log(${JSON.stringify(login)}); process.exit(0); }
fs.writeFileSync(${JSON.stringify(join(dir, 'seen.json'))}, JSON.stringify({ args, key: process.env.OPENAI_API_KEY || null }));
if (args.includes('read-only')) fs.writeFileSync(args[args.indexOf('--output-last-message') + 1], 'A red cup\\n');
else fs.writeFileSync('output.png', Buffer.from('${PNG}', 'base64'));
`);
  await chmod(bin, 0o755);
  return { bin, seen: join(dir, 'seen.json') };
}

async function start(t, login) {
  const fake = await fakeCodex(login);
  const server = createHelper({ origins: [ORIGIN], code: 'secret', bin: fake.bin });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  const viaHelper = (target, init = {}) => fetch(target.replace('http://127.0.0.1:41417', url), {
    ...init, headers: { ...init.headers, Origin: ORIGIN },
  });
  return { url, fake, viaHelper };
}

test('helper refuses other websites, wrong codes and other host names', async (t) => {
  const { url } = await start(t);
  const status = (headers) => new Promise((resolve) => {
    request(`${url}/status`, { headers }, (res) => { res.resume(); resolve(res.statusCode); }).end();
  });
  assert.equal(await status({ origin: 'https://evil.test', authorization: 'Bearer secret' }), 403);
  assert.equal(await status({ origin: ORIGIN, authorization: 'Bearer wrong' }), 401);
  assert.equal(await status({ origin: ORIGIN, authorization: 'Bearer secret', host: 'evil.test' }), 403);
  assert.equal(await status({ origin: ORIGIN, authorization: 'Bearer secret' }), 200);
});

test('panel and helper make an image and alt text without an API key', async (t) => {
  process.env.OPENAI_API_KEY = 'must-not-reach-codex';
  t.after(() => delete process.env.OPENAI_API_KEY);
  const { fake, viaHelper } = await start(t);
  const model = createStudioModel({ code: 'secret', fetch: viaHelper });
  assert.deepEqual((await model.models()).map((m) => m.id), ['codex', 'web']);
  const out = await model.generate({ prompt: 'a cup', aspect: '16:9', images: [{ mime: 'image/png', data: PNG }] });
  assert.deepEqual(out, { mime: 'image/png', data: PNG });
  const { readFile } = await import('node:fs/promises');
  const seen = JSON.parse(await readFile(fake.seen, 'utf8'));
  assert.equal(seen.key, null);
  assert.ok(seen.args.includes('--ignore-user-config') && seen.args.some((a) => a.startsWith('--image=')));
  assert.equal(await model.describe({ mime: 'image/png', data: PNG }), 'A red cup');
});

test('an API key sign-in is refused, and the website route remains', async (t) => {
  const { viaHelper } = await start(t, 'Logged in using an API key');
  const model = createStudioModel({ code: 'secret', fetch: viaHelper });
  assert.deepEqual((await model.models()).map((m) => m.id), ['web']);
  assert.match(model.helperError, /codex login/);
  assert.equal(await model.describe({}), '');
});

test('only real images are passed back', () => {
  assert.equal(imageType(Buffer.from('secret file contents')), '');
  assert.equal(imageType(Buffer.from(PNG, 'base64')), 'image/png');
});

test('the Workspace preview address of the site is allowed too', () => {
  assert.deepEqual(panelOrigins(['https://main--site--org.aem.page/tools/x']), ['https://main--site--org.aem.page', 'https://main--site--org.preview.da.live']);
});

test('the bridge window is served locally and may call the helper with the code', async (t) => {
  const { url } = await start(t);
  const page = await (await fetch(`${url}/bridge`)).text();
  assert.match(page, /window\.opener/);
  assert.ok(page.includes(ORIGIN));
  const status = (headers) => fetch(`${url}/status`, { headers }).then((r) => r.status);
  assert.equal(await status({ 'sec-fetch-site': 'same-origin', authorization: 'Bearer secret' }), 200);
  assert.equal(await status({ authorization: 'Bearer secret' }), 403);
  assert.equal(await status({ 'sec-fetch-site': 'same-origin', authorization: 'Bearer wrong' }), 401);
});

// Runs the panel's sender and the served bridge script against each other, with stand-in windows.
test('panel and bridge window pass a request to the helper and back', async (t) => {
  const { url } = await start(t);
  const html = await (await fetch(`${url}/bridge`)).text();
  const script = html.slice(html.indexOf('<script>') + 8, html.indexOf('</script>'));
  const panelListeners = [];
  let toBridge;
  const panel = { addEventListener: (_, fn) => panelListeners.push(fn) };
  const opener = {
    postMessage: (data) => setImmediate(() => panelListeners.forEach((fn) => fn({ data, origin: HELPER_URL, source: popup }))),
  };
  const popup = { closed: false, postMessage: (data) => toBridge({ data, origin: ORIGIN, source: opener }) };
  panel.open = () => {
    vm.runInNewContext(script, {
      window: { opener },
      addEventListener: (_, fn) => { toBridge = fn; },
      fetch: (path, init) => fetch(url + path, { ...init, headers: { ...init.headers, 'sec-fetch-site': 'same-origin', ...(init.body && { origin: url }) } }),
    });
    return popup;
  };
  const resp = await bridgeFetch(`${HELPER_URL}/status`, { headers: { Authorization: 'Bearer secret' } }, panel);
  assert.deepEqual([resp.status, await resp.json()], [200, { ready: true }]);
  const made = await bridgeFetch(`${HELPER_URL}/generate`, {
    headers: { Authorization: 'Bearer secret' }, body: JSON.stringify({ prompt: 'a cup' }),
  }, panel);
  assert.deepEqual(await made.json(), { mime: 'image/png', data: PNG });
});
