/**
 * Local server that runs the REAL Worker source against a fake R2 + KV.
 * Started by test/browser.py; it prints the port and stays alive.
 */
import { readFileSync } from "node:fs";
import { createServer } from "node:http";

const HERE = "/workspace/sermon-gate";
const src = readFileSync(HERE + "/src/index.js", "utf8");
const FEED = readFileSync(HERE + "/test/feed.xml", "utf8");

import vm from "node:vm";
import { Buffer } from "node:buffer";

const context = vm.createContext({
  crypto: globalThis.crypto,
  btoa: globalThis.btoa,
  atob: globalThis.atob,
  TextEncoder,
  TextDecoder,
  URL,
  Request,
  Response,
  Headers,
  FormData,
  console,
});
vm.runInContext(src.replace(/export\s+default\s+{/, "globalThis.__worker = {"), context);
const worker = context.__worker;

/* ---- fake R2, keyed exactly as the feed's enclosure URLs resolve ---- */
const FILES = { "feed.xml": FEED, "cover.jpg": "JPEGBYTES" };
{
  const re = /<enclosure[^>]*url="([^"]*)"/g;
  let m;
  while ((m = re.exec(FEED)) !== null) {
    const raw = m[1].split("?")[0].split("#")[0];
    const key = decodeURIComponent(raw.replace(/^https?:\/\/[^/]+/, ""));
    FILES[key] = "AUDIODATA-" + key;
  }
}

const kv = {
  members: JSON.stringify({
    "alice@example.com": { name: "Alice", added: "2026-11-23" },
    "bob@example.com": { name: "Bob", added: "2026-11-23" },
  }),
};

const PORT = Number(process.env.PORT || 8799);
const PUBLIC_BASE = `http://127.0.0.1:${PORT}`;

const env = {
  FEED_SECRET: "test-feed-secret-please-change",
  ADMIN_SECRET: "test-admin-secret",
  // Set SHARED_KEY to run the simple single-URL mode.
  ...(process.env.SHARED_KEY ? { SHARED_KEY: process.env.SHARED_KEY } : {}),
  PUBLIC_BASE,
  SERMONS: {
    async get(key, options = {}) {
      const body = FILES[key];
      if (body === undefined) return null;
      let bytes = new TextEncoder().encode(body);
      const range = options.range;
      if (range && /^bytes=/.test(range)) {
        const mm = range.match(/bytes=(\d*)-(\d*)/);
        const start = mm[1] ? parseInt(mm[1], 10) : 0;
        const end = mm[2] ? parseInt(mm[2], 10) : bytes.length - 1;
        bytes = bytes.slice(start, end + 1);
      }
      return {
        body: bytes,
        size: bytes.length,
        httpEtag: '"etag-' + key + '"',
        text: async () => new TextDecoder().decode(bytes),
        writeHttpMetadata(h) {
          if (key.endsWith(".m4a")) h.set("content-type", "audio/mp4");
          else if (key.endsWith(".mp3")) h.set("content-type", "audio/mpeg");
          else h.set("content-type", "application/octet-stream");
        },
      };
    },
    async head(key) {
      return FILES[key] === undefined ? null : { size: FILES[key].length };
    },
  },
  MEMBERS: {
    async get(k) {
      return kv[k] ?? null;
    },
    async put(k, v) {
      kv[k] = v;
    },
  },
};

/** Test hook: let the driver remove a member at runtime. */
globalThis.__dropMember = (email) => {
  const members = JSON.parse(kv.members);
  delete members[email];
  kv.members = JSON.stringify(members);
};

const server = createServer(async (req, res) => {
  // Test-only hook so the browser driver can revoke a member mid-test.
  if (req.url.startsWith("/__drop/")) {
    globalThis.__dropMember(decodeURIComponent(req.url.slice("/__drop/".length)));
    res.statusCode = 200;
    res.end("dropped");
    return;
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks);

  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (typeof v === "string") headers[k] = v;
  }
  // Keep only the headers the Worker reads.
  const keep = ["content-type", "range", "if-none-match"];
  const clean = {};
  for (const k of keep) if (headers[k]) clean[k] = headers[k];

  const request = new Request(`http://127.0.0.1:${PORT}${req.url}`, {
    method: req.method,
    headers: clean,
    body: body.length ? body : undefined,
  });

  try {
    const out = await worker.fetch(request, env, {});
    res.statusCode = out.status;
    out.headers.forEach((v, k) => res.setHeader(k, v));
    const buf = Buffer.from(await out.arrayBuffer());
    res.end(buf);
  } catch (err) {
    res.statusCode = 500;
    res.end(String(err && err.stack));
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log("ready on " + PORT);
});
