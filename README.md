# AI Studio for Adobe Experience Workspace

Edit a page with Claude, ChatGPT or Gemini, check the change, then save and preview it.

- `tools/ai-studio/`: the app. It runs inside Experience Workspace (da.live).
- `worker/`: a Cloudflare Worker that holds the API keys. Only signed-in team members can use it.

## Setup

1. In `worker/wrangler.toml`, set `ALLOWED_ORIGINS` (`https://main--{site}--{org}.aem.live`) and `ALLOWED_EMAIL_DOMAINS`.
2. Deploy the worker and add the keys you have. A model without a key is hidden.

   ```bash
   cd worker
   npx wrangler deploy
   npx wrangler secret put ANTHROPIC_API_KEY
   npx wrangler secret put OPENAI_API_KEY
   npx wrangler secret put GEMINI_API_KEY
   ```

3. Put the worker address in `tools/ai-studio/config.js`.
4. Copy `tools/ai-studio/` into your site repository under `tools/` and push it to `main`.
5. Open `https://da.live/app/{org}/{site}/tools/ai-studio/ai-studio`.
6. Optional: add it to the `apps` sheet in the site config so the team finds it.

Model names are listed in `worker/src/index.js` (`MODELS`).

## Test

```bash
npm test
```

## Not verified yet

- A real sign-in: the worker checks the da.live token against Adobe's profile service and needs an email in the answer.
- Real calls to the three model services.
- Saving and preview on a real site. Try a page under `drafts/` first.

## Limits

- Anyone with an Adobe account on an allowed email domain can use the keys. There is no usage limit, so set a spending limit with each vendor.
- Each instruction is one request. The model does not remember earlier instructions, only the current page.
- The previews show structure, not the site's styling.
- Publishing stays in the editor.
