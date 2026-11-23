/**
 * Local test harness for sermon-gate.
 *
 * Runs the real Worker source against the real feed XML, with a fake R2 and
 * a fake KV, so we can prove the auth logic works before it ever touches
 * Cloudflare.
 *
 *   node test/run.mjs
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "..", "src", "index.js"), "utf8");

/* --------------------------------------------------- fake env (R2 + KV) */

const FEED_XML = readFileSync(join(here, "feed.xml"), "utf8");

class FakeR2 {
  constructor(files) {
    this.files = files;
  }
  async get(key, options = {}) {
    const body = this.files[key];
    if (body === undefined) return null;
    const bytes = new TextEncoder().encode(body);
    const range = options.range;
    let slice = bytes;
    let status = 200;
    if (range && /^bytes=/.test(range)) {
      const m = range.match(/bytes=(\d*)-(\d*)/);
      const start = m[1] ? parseInt(m[1], 10) : 0;
      const end = m[2] ? parseInt(m[2], 10) : bytes.length - 1;
      slice = bytes.slice(start, end + 1);
      status = 206;
    }
    return {
      body: slice,
      size: bytes.length,
      httpEtag: '"fakeetag"',
      // Real R2 objects expose .text() - mirror that.
      text: async () => new TextDecoder().decode(slice),
      writeHttpMetadata(h) {
        h.set("content-type", key.endsWith(".mp3") ? "audio/mpeg" : "application/octet-stream");
      },
    };
  }
  async head(key) {
    return this.files[key] === undefined ? null : { size: this.files[key].length };
  }
}

class FakeKV {
  constructor(map) {
    this.map = map;
  }
  async get(key) {
    return this.map[key] ?? null;
  }
  async put(key, value) {
    this.map[key] = value;
  }
}

const MEMBERS = {
  "alice@example.com": { name: "Alice", added: "2026-11-23" },
  "bob@example.com": { name: "Bob", added: "2026-11-23" },
};

const env = {
  FEED_SECRET: "test-feed-secret-please-change",
  ADMIN_SECRET: "test-admin-secret",
  PUBLIC_BASE: "https://sermon-gate.test.workers.dev",
  SERMONS: new FakeR2({
    "feed.xml": FEED_XML,
    "cover.jpg": "JPEGBYTES",
    // Keyed exactly as the feed's enclosure URL resolves it: leading
    // slash, percent-decoded.
    "/audio/Pastor Taiwo Okegbenro. November 15, 2026.m4a": "AUDIODATA",
  }),
  MEMBERS: new FakeKV({ members: JSON.stringify(MEMBERS) }),
};

/* ------------------------------------------------------------- load Worker */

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
// "export default" is not valid in a classic vm script - strip it.
const workerSrc = src.replace(/export\s+default\s*{/, "globalThis.__worker = {");
vm.runInContext(workerSrc, context);
const worker = context.__worker;

const call = (req) => worker.fetch(req, env, {});

/* ----------------------------------------------------------------- tests */

let pass = 0,
  fail = 0;
function check(name, cond, extra = "") {
  if (cond) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name} ${extra}`);
  }
}

console.log("\nsermon-gate local tests\n");

// --- landing page -------------------------------------------------------
{
  const res = await call(new Request("https://sermon-gate.test.workers.dev/"));
  const html = await res.text();
  check("landing page renders", res.status === 200 && html.includes("Members-only archive"));
  check("landing page has email field", html.includes('name="email"'));
}

// --- login: unknown email ----------------------------------------------
{
  const form = new FormData();
  form.set("email", "stranger@example.com");
  const res = await call(
    new Request("https://sermon-gate.test.workers.dev/login", {
      method: "POST",
      body: form,
    })
  );
  const html = await res.text();
  check("unknown email is refused", res.status === 403);
  check("refusal does not leak the feed url", !html.includes("/feed.xml?e="));
}

// --- login: known email --------------------------------------------------
let aliceFeedUrl = "";
{
  const form = new FormData();
  form.set("email", "  ALICE@Example.com  ");
  const res = await call(
    new Request("https://sermon-gate.test.workers.dev/login", {
      method: "POST",
      body: form,
    })
  );
  const html = await res.text();
  const m = html.match(/value="(https:\/\/[^"]*\/feed\.xml[^"]*)"/);
  check("known email is accepted", res.status === 200, `status=${res.status}`);
  check("feed url is issued", Boolean(m));
  if (m) {
    aliceFeedUrl = m[1].replace(/&amp;/g, "&");
    check("feed url is normalised to the allowlist address", aliceFeedUrl.includes("alice%40example.com"));
  }
}

// --- feed access ---------------------------------------------------------
{
  const res = await call(new Request(aliceFeedUrl));
  const xml = await res.text();
  if (res.status !== 200) console.log("  DEBUG feed response:", xml.slice(0, 400));
  check("feed is served with a valid member token", res.status === 200, `status=${res.status}`);
  check("feed keeps all items", (xml.match(/<item>/g) || []).length === (FEED_XML.match(/<item>/g) || []).length);
  check("feed no longer points at r2.dev", !xml.includes("r2.dev"));
  const tokenised = (xml.match(/<enclosure[^>]*\?e=[^&]*&(?:amp;)?t=/g) || []).length;
  check("every enclosure is rewritten with a token", tokenised === (FEED_XML.match(/<enclosure/g) || []).length, `got ${tokenised}`);
  check("feed is marked private for directories", xml.includes("<itunes:block>Yes</itunes:block>"));
  check("channel link points at the gate", xml.includes("https://sermon-gate.test.workers.dev"));
}

// --- feed access without a token ----------------------------------------
{
  const res = await call(new Request("https://sermon-gate.test.workers.dev/feed.xml?e=alice@example.com"));
  check("feed without a token is refused", res.status === 403);
}

// --- feed access with a tampered token -----------------------------------
{
  const bad = aliceFeedUrl.replace(/t=[^&]+/, "t=forged");
  const res = await call(new Request(bad));
  check("feed with a forged token is refused", res.status === 403);
}

// --- feed access for a removed member ------------------------------------
{
  const form = new FormData();
  form.set("email", "bob@example.com");
  const res = await call(
    new Request("https://sermon-gate.test.workers.dev/login", { method: "POST", body: form })
  );
  const html = await res.text();
  const m = html.match(/value="(https:\/\/[^"]*\/feed\.xml[^"]*)"/);
  const bobUrl = m ? m[1].replace(/&amp;/g, "&") : "";
  check("second member gets their own feed url", Boolean(bobUrl) && bobUrl !== aliceFeedUrl);

  const okRes = await call(new Request(bobUrl));
  check("second member can fetch the feed", okRes.status === 200);

  // remove bob, then his previously-issued url must stop working
  const members = JSON.parse(await env.MEMBERS.get("members"));
  delete members["bob@example.com"];
  await env.MEMBERS.put("members", JSON.stringify(members));

  const after = await call(new Request(bobUrl));
  check("removed member loses access immediately", after.status === 403);
}

// --- audio access --------------------------------------------------------
let enclosureUrl = "";
{
  const xml = await (await call(new Request(aliceFeedUrl))).text();
  const m = xml.match(/<enclosure[^>]*url="([^"]+)"/);
  enclosureUrl = m ? m[1].replace(/&amp;/g, "&") : "";
  check("enclosure url found in the feed", Boolean(enclosureUrl));

  const res = await call(new Request(enclosureUrl));
  check("audio is served with a valid token", res.status === 200 || res.status === 206, `status=${res.status}`);

  const noTok = await call(new Request(enclosureUrl.replace(/[?&]t=[^&]+/, "")));
  check("audio without a token is refused", noTok.status === 403);

  const badTok = await call(new Request(enclosureUrl.replace(/t=[^&]+/, "t=forged")));
  check("audio with a forged token is refused", badTok.status === 403);

  // swap the object path but keep the token -> must not work
  const swapped = enclosureUrl.replace(/audio\/[^?]+\?/, "audio/other.mp3?");
  const swapRes = await call(new Request(swapped));
  check("audio token cannot be reused for another file", swapRes.status === 403);
}

// --- cover art -----------------------------------------------------------
{
  const res = await call(new Request("https://sermon-gate.test.workers.dev/cover.jpg"));
  check("cover art is public", res.status === 200);
}

// --- health --------------------------------------------------------------
{
  const res = await call(new Request("https://sermon-gate.test.workers.dev/api/health"));
  const data = await res.json();
  check("health reports ok", res.status === 200 && data.ok === true);
  check("health finds the feed template", data.feedTemplate === true);
  check("health counts members", data.memberCount === 1, `count=${data.memberCount}`);
}

// --- admin ---------------------------------------------------------------
{
  const noAuth = await call(new Request("https://sermon-gate.test.workers.dev/api/members"));
  check("admin list refuses a missing token", noAuth.status === 401);

  const okAuth = await call(
    new Request("https://sermon-gate.test.workers.dev/api/members", {
      headers: { authorization: "Bearer test-admin-secret" },
    })
  );
  const data = await okAuth.json();
  check("admin list works with the token", okAuth.status === 200 && Array.isArray(data.members));
}

/* ================================================================
 * SHARED-KEY MODE - the simple setup: one URL for everyone.
 * ================================================================ */

console.log("\nshared-key mode");
{
  // The per-member test above revoked bob - put him back.
  const restored = JSON.parse(await env.MEMBERS.get("members"));
  restored["bob@example.com"] = { name: "Bob", added: "2026-11-23" };
  await env.MEMBERS.put("members", JSON.stringify(restored));

  // Same Worker, different env: SHARED_KEY is set.
  const sharedEnv = {
    ...env,
    SHARED_KEY: "the-one-secret-key-everyone-shares",
  };
  const sharedCall = (req) => worker.fetch(req, sharedEnv, {});

  // --- login issues the SAME url for two different members ---
  let aliceUrl = "";
  let bobUrl = "";
  for (const [email, setter] of [
    ["alice@example.com", (u) => (aliceUrl = u)],
    ["bob@example.com", (u) => (bobUrl = u)],
  ]) {
    const form = new FormData();
    form.set("email", email);
    const res = await sharedCall(
      new Request("https://sermon-gate.test.workers.dev/login", {
        method: "POST",
        body: form,
      })
    );
    const html = await res.text();
    const m = html.match(/value="(https:\/\/[^"]*\/feed\.xml[^"]*)"/);
    if (m) setter(m[1].replace(/&amp;/g, "&"));
  }
  check("both members get a feed url", Boolean(aliceUrl) && Boolean(bobUrl));
  check("everyone gets the SAME url", aliceUrl === bobUrl, `${aliceUrl} vs ${bobUrl}`);
  check("the url carries the shared key", aliceUrl.includes("k=the-one-secret-key-everyone-shares"));
  check("the url carries no email", !aliceUrl.includes("alice%40example.com"));

  // --- that url works ---
  const res = await sharedCall(new Request(aliceUrl));
  const xml = await res.text();
  check("shared feed is served", res.status === 200, `status=${res.status}`);
  check("shared feed keeps all items", (xml.match(/<item>/g) || []).length === (FEED_XML.match(/<item>/g) || []).length);
  check("shared feed hides every member email", !xml.includes("example.com"));
  check("shared enclosures carry the key", (xml.match(/<enclosure[^>]*\?k=/g) || []).length === (FEED_XML.match(/<enclosure/g) || []).length);

  // --- audio works with the key ---
  const enc = xml.match(/<enclosure[^>]*url="([^"]+)"/)[1].replace(/&amp;/g, "&");
  const ar = await sharedCall(new Request(enc));
  check("shared audio is served", ar.status === 200, `status=${ar.status}`);

  const noKey = await sharedCall(new Request(enc.replace(/[?&]k=[^&]+/, "")));
  check("shared audio without the key is refused", noKey.status === 403);

  const badKey = await sharedCall(new Request(enc.replace(/k=[^&]+/, "k=guess")));
  check("shared audio with a wrong key is refused", badKey.status === 403);

  // --- a non-member cannot get the url from the portal ---
  const form = new FormData();
  form.set("email", "stranger@example.com");
  const res2 = await sharedCall(
    new Request("https://sermon-gate.test.workers.dev/login", {
      method: "POST",
      body: form,
    })
  );
  const html2 = await res2.text();
  check("stranger is refused at the portal", res2.status === 403);
  check("stranger never sees the key", !html2.includes("the-one-secret-key-everyone-shares"));

  // --- the feed without any key is refused ---
  const noKeyFeed = await sharedCall(
    new Request("https://sermon-gate.test.workers.dev/feed.xml")
  );
  check("shared feed without a key is refused", noKeyFeed.status === 403);

  // --- the gated feed must NOT look like the old public one ---
  // Pocket Casts matches listings on Title / Author / Website / Thumbnail.
  // If these are identical to the public feed, it may open the public show
  // instead of the gated one, and the member gets nothing useful.
  const chTitle = (xml.match(/<channel>[\s\S]*?<title>([^<]*)<\/title>/) || [])[1];
  const chAuthor = (xml.match(/<channel>[\s\S]*?<itunes:author>([^<]*)<\/itunes:author>/) || [])[1];
  check("gated feed has a distinct channel title", chTitle === "Winners Richmond Sermons (Members)", chTitle);
  check("gated feed has a distinct channel author", chAuthor === "Winners Church Richmond - Members", chAuthor);
  check("episode titles are untouched", (xml.match(/<title>Sunday Service<\/title>/g) || []).length > 0);
  check("the public feed title is not reused", !chTitle.includes("Sermons</title>"));

  // --- health reports the mode ---
  const h = await sharedCall(new Request("https://sermon-gate.test.workers.dev/api/health"));
  const hd = await h.json();
  check("health reports shared mode", hd.mode === "shared" && hd.sharedKeySet === true);
}

console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
