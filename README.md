# Sourdough calculator

A Cloudflare Worker that serves a sourdough calculator and saves each bake as a JSON entry in Workers KV.

<img width="637" height="547" alt="Sourdough Bakes dashboard header, showing calculations and their relative dough feel." src="https://github.com/user-attachments/assets/9235a125-ddd4-4b73-8809-b7e6b7e9cc7b" />

## What's here

| File | What it does |
| --- | --- |
| `public/index.html` | The calculator page, plus the "Save this bake" and "Saved bakes" sections |
| `src/index.js` | The API at `/api/bakes` that reads and writes KV |
| `wrangler.jsonc` | Worker settings and the KV binding |
| `.dev.vars.example` | Template for the local access token |

## Run it locally

```sh
npm install
cp .dev.vars.example .dev.vars
npm run dev
```

Open http://localhost:8787. Under "Access token" at the bottom of the page, enter `local-dev-token` and select "Save token". Local bakes are stored on your machine in `.wrangler/`, not in Cloudflare.

## Deploy

1. Log in: `npx wrangler login`
2. Create the storage: `npx wrangler kv namespace create BAKES`
3. Copy the `id` it prints into `wrangler.jsonc`, replacing `REPLACE_WITH_YOUR_KV_NAMESPACE_ID`.
4. Deploy: `npm run deploy`
5. Set your access token: `npx wrangler secret put API_TOKEN`. Use a long random value, for example the output of `openssl rand -hex 32`.
6. Turn on Cloudflare Access for the Worker. See the next section.
7. Open the Worker's URL and sign in. Enter the same token under "Access token", and select "Save token".

## Sign-in

There are two locks.

- **Cloudflare Access** sits in front of every URL that reaches the Worker, so you sign in before the page loads.
- **The access token** is checked by the Worker on every `/api/bakes` request. It keeps your bakes private if Access is ever switched off or a URL is left unprotected. The token is stored in your browser's local storage, so you enter it once per browser.

To set up Access:

- **On a `workers.dev` URL:** in the Cloudflare dashboard, open the Worker, go to Settings, then Domains & Routes, and enable Cloudflare Access for `workers.dev`. Do the same for Preview URLs, or disable them.
- **On your own domain:** add an Access application for the hostname, with a policy that allows only your email address. Then add `"workers_dev": false` and `"preview_urls": false` to `wrangler.jsonc`, so the Worker has no URL that skips Access.

The Access application must cover the whole hostname, not only `/api`.

## How bakes are stored

Each bake is one KV entry.

- **Key:** `bake:<timestamp>-<random>`
- **Value:** the full bake as JSON (name, date, notes, rise times, and the recipe in grams)
- **Metadata:** a short summary (name, date, hydration, dough weight, rise times, first 100 characters of notes), so the list of bakes loads with one KV call

Example value:

```json
{
  "name": "Saturday loaf",
  "date": "2026-12-18",
  "notes": "Flat again",
  "firstRiseHours": 6,
  "roomTempF": 68,
  "fridgeHours": 14,
  "recipe": {
    "flours": [{ "name": "Bread flour", "g": 450 }, { "name": "Whole wheat", "g": 50 }],
    "water": 375,
    "starter": 100,
    "starterHyd": 100,
    "salt": 10,
    "extras": []
  }
}
```

## API

All routes need the header `Authorization: Bearer <token>`. A request must also pass Cloudflare Access. In the browser, the Access cookie does this. For a script, create an Access service token and send the `CF-Access-Client-Id` and `CF-Access-Client-Secret` headers as well.

| Method | Path | Result |
| --- | --- | --- |
| `GET` | `/api/bakes` | Summaries of every bake |
| `POST` | `/api/bakes` | Saves a new bake |
| `GET` | `/api/bakes/<id>` | One full bake |
| `PUT` | `/api/bakes/<id>` | Replaces a bake |
| `DELETE` | `/api/bakes/<id>` | Deletes a bake |

## Good to know

- KV can take up to a minute to show a change everywhere. The page updates its own list right away, but a second device may lag briefly.
- To back up everything: `npx wrangler kv key list --binding BAKES --remote`, then `npx wrangler kv key get <key> --binding BAKES --remote` for each key.
