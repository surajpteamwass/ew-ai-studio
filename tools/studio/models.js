/**
 * The two ways to make an image without an API key.
 *
 * - "codex": the ChatGPT helper on the author's computer (helper/codex-helper.js)
 *   makes the image on the author's ChatGPT plan.
 * - "web": the author copies the prompt into ChatGPT or Gemini and brings the
 *   picture back. Nothing is called from here.
 */
export const HELPER_URL = 'http://127.0.0.1:41417';
export const WEB_MODEL = { id: 'web', label: 'ChatGPT or Gemini website (copy and paste)', manual: true };
export const CODEX_MODEL = { id: 'codex', label: 'ChatGPT, right here (helper)', variants: 1 };
const TIMEOUT_MS = 16 * 60 * 1000; // the helper makes one image at a time

export class ModelError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

let bridge = null; // the helper's window, shared by every call
let ready = null;
let sent = 0;
const waiting = new Map();

/** Opens the helper's window. Must start from a click, or the browser blocks it. */
function openBridge(win) {
  if (bridge && !bridge.closed) return ready;
  bridge = win.open(`${HELPER_URL}/bridge`, 'image-studio-helper', 'popup,width=420,height=180');
  if (!bridge) return Promise.reject(new ModelError('network', 'The browser blocked the helper window. Open the ⋯ menu and connect the helper again.'));
  ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      bridge?.close();
      bridge = null;
      reject(new ModelError('network', 'Can\'t reach the ChatGPT helper. Start it on this computer with this panel\'s address, then connect again.'));
    }, 8000);
    win.addEventListener('message', (e) => {
      if (e.origin !== HELPER_URL || e.source !== bridge) return;
      if (e.data?.ready) {
        clearTimeout(timer);
        resolve();
        return;
      }
      waiting.get(e.data?.id)?.(e.data);
    });
  });
  return ready;
}

/** Looks like fetch to the rest of this file, but goes through the helper's window. */
export async function bridgeFetch(url, { headers = {}, body, signal } = {}, win = window) {
  await openBridge(win);
  sent += 1;
  const id = sent;
  const reply = await new Promise((resolve, reject) => {
    waiting.set(id, resolve);
    signal?.addEventListener('abort', () => reject(signal.reason));
    bridge.postMessage({
      id, path: url.slice(HELPER_URL.length), code: headers.Authorization?.replace('Bearer ', ''), body,
    }, HELPER_URL);
  }).finally(() => waiting.delete(id));
  return { ok: reply.status < 400, status: reply.status, json: async () => reply.data };
}

/** `code` is the pairing code the helper printed; without it only the website route is offered. */
export function createStudioModel({ code = '', fetch = bridgeFetch } = {}) {
  let connected = false;

  async function call(path, body) {
    let resp;
    try {
      resp = await fetch(`${HELPER_URL}${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { Authorization: `Bearer ${code}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(body ? TIMEOUT_MS : 30000),
      });
    } catch (e) {
      if (e instanceof ModelError) throw e;
      throw new ModelError('network', e.name === 'TimeoutError'
        ? 'The ChatGPT helper took too long.'
        : 'Can\'t reach the ChatGPT helper. Start it on this computer, then connect again.');
    }
    const data = await resp.json().catch(() => null);
    if (!resp.ok) throw new ModelError('failed', data?.error || `The helper answered ${resp.status}.`);
    return data;
  }

  return {
    helperError: '',
    async models() {
      connected = false;
      this.helperError = '';
      if (code) {
        try {
          await call('/status');
          connected = true;
        } catch (e) {
          this.helperError = e.message;
        }
      }
      return connected ? [CODEX_MODEL, WEB_MODEL] : [WEB_MODEL];
    },
    async generate({ prompt, images = [], aspect }) {
      return call('/generate', { prompt, images, aspect });
    },
    /** Alt text, or '' when there is no helper to write it. */
    async describe(image) {
      if (!connected) return '';
      try {
        return (await call('/describe', { image })).alt || '';
      } catch {
        return '';
      }
    },
  };
}
