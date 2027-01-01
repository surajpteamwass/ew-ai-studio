import {
  SYSTEM, buildPrompt, cleanPath, parseAnswer, readAnswer, daClient,
} from './lib.js';

// Blocks scripts and form posts in the previews, whatever the page contains.
const CSP = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src https: data:; style-src \'unsafe-inline\'">';
const STYLE = '<style>body{font:14px sans-serif;margin:12px}img{max-width:100%}main>div{border-bottom:1px dashed #bbb}main div[class]{border:1px solid #ccc;margin:8px 0;padding:8px}main div[class]::before{content:attr(class);display:block;color:#777;font-size:11px}</style>';

export function start(root, {
  context, token, api, fetcher = (...args) => fetch(...args),
}) {
  const $ = (name) => root.querySelector(`[data-${name}]`);
  const da = daClient({ org: context.org, repo: context.repo, token }, fetcher);
  const server = (path, options = {}) => fetcher(`${api}${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, ...options.headers },
  });
  let page = null; // { path, loaded, draft }
  let busy = false;

  const status = (text, isError = false) => {
    $('status').textContent = text;
    $('status').classList.toggle('error', isError);
  };
  const show = (name, html) => { $(name).srcdoc = `${CSP}${STYLE}${html}`; };
  const refresh = () => {
    $('load').disabled = busy;
    $('generate').disabled = busy || !page || !$('model').value;
    $('save').disabled = busy || !page || page.draft === page.loaded;
    $('discard').disabled = $('save').disabled;
  };
  const run = async (task) => {
    busy = true;
    refresh();
    try { await task(); } catch (error) { status(error.message, true); }
    busy = false;
    refresh();
  };

  $('load-form').addEventListener('submit', (event) => {
    event.preventDefault();
    run(async () => {
      const path = cleanPath($('path').value);
      status('Loading…');
      page = null;
      show('before', '');
      show('after', '');
      const html = await da.load(path);
      page = { path, loaded: html, draft: html };
      show('before', html);
      show('after', html);
      status(`Loaded ${path}`);
    });
  });

  $('ask-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const instruction = $('instruction').value.trim();
    if (!instruction || !page || busy) return;
    run(async () => {
      status('Waiting for the model…');
      const response = await server('/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: $('model').value, system: SYSTEM, prompt: buildPrompt(page.draft, instruction) }),
      });
      const answer = await readAnswer(response, (text) => status(`Writing… ${text.length} characters`));
      const { html, note } = parseAnswer(answer);
      page.draft = html;
      show('after', html);
      status(note || 'Done. Check the change, then save.');
    });
  });

  $('discard').addEventListener('click', () => {
    page.draft = page.loaded;
    show('after', page.loaded);
    status('Change discarded');
    refresh();
  });

  $('save').addEventListener('click', () => run(async () => {
    status('Saving…');
    const { previewed, url } = await da.save(page.path, page.draft, page.loaded);
    page.loaded = page.draft;
    show('before', page.loaded);
    status(previewed ? `Saved. Preview: ${url}` : 'Saved, but the preview did not update. Use Preview in the editor.', !previewed);
  }));

  refresh();
  run(async () => {
    const response = await server('/models');
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    $('model').replaceChildren(...data.map(({ id, label }) => new Option(label, id)));
    status(data.length ? 'Enter a page path and load it.' : 'No model has an API key on the server.', !data.length);
  });
}
