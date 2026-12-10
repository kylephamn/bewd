import { getStore } from "@netlify/blobs";

const MAX_BYTES = 5 * 1024 * 1024;
const INDEX_KEY = "index";
const SETTINGS_KEY = "settings";
const THEMES = ["waves", "museum"];
const DEFAULT_THEME = "waves";
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const store = () => getStore({ name: "cat-photos", consistency: "strong" });

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });

const text = (msg, status) =>
  new Response(msg, { status, headers: { "content-type": "text/plain", "cache-control": "no-store" } });

function passwordOk(req) {
  const expected = process.env.UPLOAD_PASSWORD;
  if (!expected) return false;
  const given = req.headers.get("x-password") || "";
  // Constant-ish time compare
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

async function readIndex(s) {
  const idx = await s.get(INDEX_KEY, { type: "json" });
  return Array.isArray(idx) ? idx : [];
}

function parseCaption(raw) {
  if (!raw) return "";
  let c;
  try {
    c = decodeURIComponent(raw);
  } catch {
    c = raw;
  }
  return c.trim().slice(0, 120);
}

export default async (req, context) => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "");
  const method = req.method;
  const m = path.match(/^\/api\/photos\/([^/]+)$/);
  const id = context.params?.id || (m ? decodeURIComponent(m[1]) : undefined);

  // POST /api/check
  if (path === "/api/check") {
    if (method !== "POST") return text("Method not allowed", 405);
    return passwordOk(req) ? json({ ok: true }) : json({ ok: false }, 401);
  }

  // /api/settings: site-wide theme. Public read, password to change.
  if (path === "/api/settings") {
    const s = store();
    if (method === "GET") {
      const saved = await s.get(SETTINGS_KEY, { type: "json" });
      const theme = THEMES.includes(saved?.theme) ? saved.theme : DEFAULT_THEME;
      return json({ theme });
    }
    if (method === "PUT") {
      if (!passwordOk(req)) return json({ error: "Unauthorized" }, 401);
      let body;
      try {
        body = await req.json();
      } catch {
        return json({ error: "Invalid JSON" }, 400);
      }
      if (!THEMES.includes(body?.theme)) return json({ error: "Unknown theme" }, 400);
      await s.setJSON(SETTINGS_KEY, { theme: body.theme });
      return json({ theme: body.theme });
    }
    return text("Method not allowed", 405);
  }

  // /api/photos/:id
  if (id) {
    if (!ID_RE.test(id)) return text("Not found", 404);
    const s = store();

    if (method === "GET") {
      const data = await s.get(`img/${id}`, { type: "arrayBuffer" });
      if (!data) return text("Not found", 404);
      return new Response(data, {
        status: 200,
        headers: {
          "content-type": "image/jpeg",
          "cache-control": "public, max-age=31536000, immutable",
        },
      });
    }

    if (method === "DELETE") {
      if (!passwordOk(req)) return json({ error: "Unauthorized" }, 401);
      const idx = await readIndex(s);
      const next = idx.filter((p) => p.id !== id);
      if (next.length !== idx.length) await s.setJSON(INDEX_KEY, next);
      await s.delete(`img/${id}`);
      return json({ ok: true });
    }

    return text("Method not allowed", 405);
  }

  // /api/photos
  if (path === "/api/photos") {
    const s = store();

    if (method === "GET") {
      return json(await readIndex(s));
    }

    if (method === "POST") {
      if (!passwordOk(req)) return json({ error: "Unauthorized" }, 401);
      const len = Number(req.headers.get("content-length") || 0);
      if (len > MAX_BYTES) return json({ error: "Image is larger than 5 MB" }, 413);
      const buf = await req.arrayBuffer();
      if (!buf.byteLength) return json({ error: "Empty upload" }, 400);
      if (buf.byteLength > MAX_BYTES) return json({ error: "Image is larger than 5 MB" }, 413);

      const entry = {
        id: crypto.randomUUID(),
        caption: parseCaption(req.headers.get("x-caption")),
        date: new Date().toISOString(),
      };
      await s.set(`img/${entry.id}`, buf);
      const idx = await readIndex(s);
      idx.unshift(entry);
      await s.setJSON(INDEX_KEY, idx);
      return json(entry, 201);
    }

    return text("Method not allowed", 405);
  }

  // Unknown sub-paths (e.g. static-file fallback probes like /api/photos/x/index.html)
  if (path.startsWith("/api/photos/") && method === "GET") return text("Not found", 404);

  return text("Method not allowed", 405);
};

export const config = {
  path: ["/api/photos", "/api/photos/:id", "/api/check", "/api/settings"],
};
