// Sourdough calculator API.
// The page itself is served from ./public by Cloudflare's static assets.
// This Worker only handles /api/bakes, which reads and writes bakes in KV.
//
// Each bake is one KV entry:
//   key      bake:<id>           id = <timestamp>-<random>, so keys sort oldest to newest
//   value    the full bake as JSON
//   metadata a short summary, so the list of bakes needs no extra reads

const PREFIX = "bake:";
const MAX_BODY_CHARS = 16 * 1024;
const MAX_METADATA_BYTES = 1000; // KV allows 1024

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const fail = (status, error) => json({ error }, status);

async function isAuthorized(request, env) {
  const given = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!given) return false;
  // Compare hashes so the check takes the same time whether or not the token matches.
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(given)),
    crypto.subtle.digest("SHA-256", enc.encode(env.API_TOKEN)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

// Keep only the fields we expect, with sane limits.
function cleanBake(input) {
  const b = input && typeof input === "object" ? input : {};
  const r = b.recipe && typeof b.recipe === "object" ? b.recipe : {};
  const num = (v, max = 100000) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 && n <= max ? n : 0;
  };
  const optional = (v, max) => (v === "" || v === null || v === undefined ? null : num(v, max));
  const text = (v, max) => String(v ?? "").trim().slice(0, max);
  const items = (list) =>
    (Array.isArray(list) ? list : []).slice(0, 20).map((i) => ({ name: text(i?.name, 60), g: num(i?.g) }));

  return {
    name: text(b.name, 80) || "Untitled bake",
    date: /^\d{4}-\d{2}-\d{2}$/.test(b.date) ? b.date : new Date().toISOString().slice(0, 10),
    notes: text(b.notes, 2000),
    firstRiseHours: optional(b.firstRiseHours, 100),
    roomTempF: optional(b.roomTempF, 150),
    fridgeHours: optional(b.fridgeHours, 200),
    recipe: {
      flours: items(r.flours),
      water: num(r.water),
      starter: num(r.starter),
      starterHyd: num(r.starterHyd, 1000) || 100,
      salt: num(r.salt),
      extras: items(r.extras),
    },
  };
}

// The short version of a bake that the list shows.
function summarize(bake) {
  const r = bake.recipe;
  const sum = (list) => list.reduce((a, i) => a + i.g, 0);
  const flour = sum(r.flours);
  const starterFlour = r.starter / (1 + r.starterHyd / 100);
  const allFlour = flour + starterFlour;
  const allWater = r.water + (r.starter - starterFlour);
  const round = (n) => Math.round(n * 10) / 10;

  const summary = {
    name: bake.name,
    date: bake.date,
    hydration: allFlour ? round((allWater / allFlour) * 100) : null,
    total: round(flour + r.water + r.starter + r.salt + sum(r.extras)),
    firstRiseHours: bake.firstRiseHours,
    roomTempF: bake.roomTempF,
    fridgeHours: bake.fridgeHours,
    notes: bake.notes.slice(0, 100),
  };
  // Stay under KV's metadata size limit. Drop the notes preview if it doesn't fit.
  if (new TextEncoder().encode(JSON.stringify(summary)).length > MAX_METADATA_BYTES) summary.notes = "";
  return summary;
}

async function listBakes(env) {
  const bakes = [];
  let cursor;
  do {
    const page = await env.BAKES.list({ prefix: PREFIX, cursor });
    for (const key of page.keys) bakes.push({ id: key.name.slice(PREFIX.length), ...key.metadata });
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return bakes;
}

async function readBody(request) {
  const raw = await request.text();
  if (raw.length > MAX_BODY_CHARS) return { error: fail(413, "That bake is too large to save.") };
  try {
    return { bake: cleanBake(JSON.parse(raw)) };
  } catch {
    return { error: fail(400, "The request body is not valid JSON.") };
  }
}

async function saveBake(env, id, bake) {
  const summary = summarize(bake);
  await env.BAKES.put(PREFIX + id, JSON.stringify(bake), { metadata: summary });
  return json({ bake: { id, ...summary } }, 200);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const match = url.pathname.match(/^\/api\/bakes(?:\/([0-9]{13}-[a-z0-9]{8}))?$/);
    if (!match) return fail(404, "Not found.");

    // Two locks: Cloudflare Access sits in front of this Worker, and each request needs the token.
    // Access uses a cookie, so refuse requests that another website sends from the browser.
    const origin = request.headers.get("origin");
    if (origin && origin !== url.origin) return fail(403, "Requests from other sites are not allowed.");

    if (!env.API_TOKEN) return fail(503, "The API_TOKEN secret is not set on this Worker.");
    if (!(await isAuthorized(request, env))) return fail(401, "Wrong or missing access token.");

    const id = match[1];
    const method = request.method;

    if (!id && method === "GET") return json({ bakes: await listBakes(env) });

    if (!id && method === "POST") {
      const { bake, error } = await readBody(request);
      if (error) return error;
      const newId = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
      return saveBake(env, newId, bake);
    }

    if (id && method === "GET") {
      const bake = await env.BAKES.get(PREFIX + id, "json");
      return bake ? json({ bake: { id, ...bake } }) : fail(404, "That bake no longer exists.");
    }

    if (id && method === "PUT") {
      if ((await env.BAKES.get(PREFIX + id)) === null) return fail(404, "That bake no longer exists.");
      const { bake, error } = await readBody(request);
      if (error) return error;
      return saveBake(env, id, bake);
    }

    if (id && method === "DELETE") {
      await env.BAKES.delete(PREFIX + id);
      return json({ deleted: id });
    }

    return fail(405, "Method not allowed.");
  },
};
