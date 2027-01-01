# Image Studio for Experience Workspace (no API key)

A side panel for Adobe Experience Workspace that makes and edits images for the page you are working on,
saves the ones you accept with alt text, and puts them on the page. It uses your own ChatGPT or Gemini plan,
so there is no API key from Google AI Studio or OpenAI.

Based on [AEMXSC/ew-image-studio](https://github.com/AEMXSC/ew-image-studio) (Apache 2.0, see `NOTICE`).

## Two routes

| | ChatGPT or Gemini website | ChatGPT helper |
|---|---|---|
| Install | Nothing | Codex CLI on each author's computer |
| How | Copy the prompt, make the image there, paste or drop it back | Click Generate in the panel |
| Alt text | You write it | ChatGPT writes it, you check it |
| Plan | Any plan that can make images | A paid ChatGPT plan |

Claude cannot make images, so it is not offered.

## Add it to a site

1. Copy this repository's files into a repository that Experience Workspace serves, or install AEM Code Sync on it.
2. Open `https://da.live/config#/{org}/{site}/` and add a row to the `library` sheet:

   | title | path | icon |
   |---|---|---|
   | Image Studio | `https://main--{repo}--{owner}.aem.page/tools/studio/studio.html` | `https://main--{repo}--{owner}.aem.page/tools/studio/icon.svg` |

3. Open a page and choose **Image Studio** in the **Panels** menu.

Try the screens without any account: add `?demo=1` to the panel address.

Optional, as in the original: a `style` row in an `image-studio` config sheet adds a brand style to every prompt,
and `skills/image-studio.md` teaches Workspace chat to place an image.

## Set up the ChatGPT helper

Each author who wants one-click images does this on their own computer. It needs Node 20 or later.

1. Install Codex and sign in with ChatGPT (not with an API key):

   ```bash
   npm install -g @openai/codex
   ```

   ```bash
   codex login
   ```

2. Start the helper with the address the panel is served from:

   ```bash
   node helper/codex-helper.js https://main--{repo}--{owner}.aem.page
   ```

3. In the panel, open the **⋯** menu, choose **Connect the ChatGPT helper**, and paste the pairing code.

A small window opens at `127.0.0.1`. Keep it open while you make images. Experience Workspace does not let a
panel call your computer directly, so the panel talks to the helper through that window.

## Security of the helper

- It listens only on your computer, takes requests only from the panel address you started it with (and the same site on `preview.da.live`, where Workspace loads it), and only with the pairing code.
- Page text goes into the prompt, and Codex is an agent that can run commands. The helper runs it in Codex's sandbox,
  without your Codex settings, and passes back only real image files or 150 characters of alt text.
  The sandbox can still read files on your computer, so read the prompt before you generate from a page you do not trust.

## Not verified yet

- The helper with the real Codex CLI. It is tested against a stand-in. Making images from `codex exec` is not documented by OpenAI.
- The helper window inside Experience Workspace.
- Whether OpenAI's terms allow an app to drive Codex with your ChatGPT sign-in. Check them before you roll this out.
- Saving and placing images on a real site.

## Develop

```bash
npm test
```
