/**
 * Local server that runs the REAL Worker source against a fake R2 + KV.
 * Started by test/browser.py; it prints the port and stays alive.
 */
import { readFileSync } from "node:fs";
import { createServer } from "node:http";

import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
const HERE = dirname(dirname(fileURLToPath(import.meta.url)));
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
    // rclone uploads the files as "audio/<file>" - NO leading slash.
    // That is how the objects really sit in the bucket, so the mock must
    // match or it hides the exact bug this test exists to catch.
    FILES[key] = "AUDIODATA-" + key;
    FILES[key.replace(/^\//, "")] = "AUDIODATA-" + key;
  }
}

/* ---- optionally serve a REAL mp3 so a browser can actually play it ---- */
const REAL_AUDIO = process.env.REAL_AUDIO;
let realBytes = null;
if (REAL_AUDIO) {
  try {
    realBytes = readFileSync(REAL_AUDIO);
  } catch {
    realBytes = null;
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
      // rclone stores the objects as "audio/<file>" - no leading slash.
      // Accept either form so the mock cannot hide a key mismatch.
      const body = FILES[key] ?? FILES["/" + key.replace(/^\//, "")];
      if (body === undefined) return null;
      // Real audio replaces the placeholder ONLY for the audio objects.
      // feed.xml and cover.jpg must keep their real content.
      const isAudio = key.replace(/^\//, "").startsWith("audio/");
      let bytes = realBytes && isAudio
        ? Buffer.from(realBytes)
        : new TextEncoder().encode(body);
      const totalSize = bytes.length;
      // The Worker now passes a Headers object for the range, because the
      // R2 API rejects a raw string.
      let range = options.range;
      if (range && typeof range !== "string" && typeof range.get === "function") {
        range = range.get("range") || range.get("Range") || "";
      } else if (range && typeof range === "object") {
        range = `bytes=${range.offset}-${range.offset + range.length - 1}`;
      }
      // Real R2 reports the bytes it returned on ".range", and throws error
      // 10039 when it cannot satisfy the range at all. Mirror both, so the
      // Worker's 206/Content-Range and 416 paths are actually exercised.
      let rangeInfo = null;
      if (range && /^bytes=/.test(range)) {
        const mm = range.match(/bytes=(\d*)-(\d*)/);
        const start = mm[1] ? parseInt(mm[1], 10) : 0;
        const end = mm[2] ? parseInt(mm[2], 10) : totalSize - 1;
        if (start >= totalSize) {
          throw new Error("The requested range is not satisfiable (10039)");
        }
        bytes = bytes.slice(start, end + 1);
        rangeInfo = { offset: start, length: bytes.length };
      }
      return {
        body: bytes,
        size: totalSize,
        range: rangeInfo,
        httpEtag: '"etag-' + key + '"',
        text: async () => new TextDecoder().decode(bytes),
        writeHttpMetadata(h) {
          if (realBytes && key.startsWith("/audio/")) {
            // The real file is an MP3, so say audio/mpeg for every object.
            h.set("content-type", "audio/mpeg");
            return;
          }
          if (key.endsWith(".m4a")) h.set("content-type", "audio/mp4");
          else if (key.endsWith(".mp3")) h.set("content-type", "audio/mpeg");
          else if (key.endsWith(".jpg")) h.set("content-type", "image/jpeg");
          else h.set("content-type", "application/octet-stream");
        },
      };
    },
    async head(key) {
      const body = FILES[key];
      if (body === undefined) return null;
      const isAudio = key.replace(/^\//, "").startsWith("audio/");
      const bytes = realBytes && isAudio
        ? Buffer.from(realBytes)
        : new TextEncoder().encode(body);
      return { size: bytes.length };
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
