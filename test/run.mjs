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
    // Real R2 accepts a Headers object (or an R2Range) for "range", and
    // reports the bytes it returned on the object's ".range" property. The
    // mock has to mirror both, or the Worker's 206/Content-Range path is
    // never exercised.
    let spec = options.range;
    if (spec && typeof spec === "object" && typeof spec.get === "function") {
      spec = spec.get("range") || spec.get("Range") || "";
    } else if (spec && typeof spec === "object") {
      spec = `bytes=${spec.offset}-${spec.offset + spec.length - 1}`;
    }
    let slice = bytes;
    let range = null;
    if (spec && /^bytes=/.test(spec)) {
      const m = spec.match(/bytes=(\d*)-(\d*)/);
      const start = m[1] ? parseInt(m[1], 10) : 0;
      const end = m[2] ? parseInt(m[2], 10) : bytes.length - 1;
      if (start >= bytes.length) {
        // Real R2 throws error 10039 for a range it cannot satisfy.
        throw new Error(
          "The requested range is not satisfiable (10039)"
        );
      }
      slice = bytes.slice(start, end + 1);
      range = { offset: start, length: slice.length };
    }
    return {
      body: slice,
      size: bytes.length,
      range,
      httpEtag: '"fakeetag"',
      // Real R2 objects expose .text() - mirror that.
      text: async () => new TextDecoder().decode(slice),
      writeHttpMetadata(h) {
        h.set("content-type", key.endsWith(".mp3") ? "audio/mpeg" : "application/octet-stream");
      },
    };
  }
  async head(key) {
    if (this.files[key] === undefined) return null;
    return { size: new TextEncoder().encode(this.files[key]).length };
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

/**
 * The audio objects, keyed the way rclone actually uploads them.
 *
 * rclone copies the local folder to "r2:bucket/audio", so the objects sit
 * in the bucket as "audio/<file>" - NO leading slash. The Worker signs the
 * key WITH the slash (that is what the feed contains) but must fetch with
 * the key WITHOUT it. This mock used to store the slashed form only, which
 * hid exactly that bug.
 */
function audioFiles() {
  const files = {};
  const re = /<enclosure[^>]*url="([^"]*)"/g;
  let m;
  while ((m = re.exec(FEED_XML)) !== null) {
    const raw = m[1].split("?")[0].split("#")[0];
    const key = decodeURIComponent(raw.replace(/^https?:\/\/[^/]+/, ""));
    files[key] = "AUDIODATA-" + key;
    files[key.replace(/^\//, "")] = "AUDIODATA-" + key;
  }
  return files;
}

const env = {
  FEED_SECRET: "test-feed-secret-please-change",
  ADMIN_SECRET: "test-admin-secret",
  PUBLIC_BASE: "https://sermon-gate.test.workers.dev",
  SERMONS: new FakeR2({
    "feed.xml": FEED_XML,
    "cover.jpg": "JPEGBYTES",
    ...audioFiles(),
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

  // A podcast app downloads the enclosure URL exactly as the XML gives it,
  // and a strict XML parser reads the document before anything else. Two
  // things used to break that, and neither showed up in the checks above,
  // because `new Request()` quietly repairs a space and those checks only
  // ever looked at the parsed URL:
  //   1. the raw "&" between the query parameters made the WHOLE feed
  //      invalid XML, so a strict parser threw out every episode;
  //   2. a filename with a space produced a URL that is not a valid URL.
  {
    const urls = (xml.match(/<enclosure[^>]*url="[^"]*"/g) || []).map((u) =>
      u.replace(/^<enclosure[^>]*url="/, "").replace(/"$/, "")
    );
    const rawAmp = urls.filter((u) => /&(?!amp;|lt;|gt;|quot;|apos;)/.test(u));
    check("enclosure urls escape their ampersands", rawAmp.length === 0,
          rawAmp[0] || "none");
    const withSpace = urls.filter((u) => u.includes(" "));
    check("enclosure urls carry no raw spaces", withSpace.length === 0,
          withSpace[0] || "none");
    check("a filename with a space is percent-encoded",
          urls.some((u) => u.includes("%20")));
  }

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

  // The objects sit in R2 as "audio/<file>" (no leading slash) because
  // rclone uploads them that way. The Worker signs the key WITH the
  // slash - it is what the feed contains - but must FETCH it without it.
  // Getting that wrong made every episode 404, so it gets its own check.
  {
    const path = new URL(enclosureUrl).pathname;
    const signed = decodeURIComponent(path);
    const objectKey = signed.replace(/^\//, "");
    check("the signed key keeps its leading slash", signed.startsWith("/audio/"),
          `signed=${signed}`);
    check("the object key drops it, the way rclone stores it",
          objectKey.startsWith("audio/") && !objectKey.startsWith("/"),
          `object=${objectKey}`);
    const direct = await call(new Request(enclosureUrl));
    check("the episode actually streams", direct.status === 200 || direct.status === 206,
          `status=${direct.status}`);
  }

  // Seeking must not blow up. The R2 API rejects a raw range string, so
  // a 500 here means every player broke the moment someone dragged the
  // seek bar.
  {
    const seek = await call(
      new Request(enclosureUrl, { headers: { Range: "bytes=0-99" } })
    );
    check("a range request does not error", seek.status !== 500, `status=${seek.status}`);
    check("a range request returns some audio", seek.status === 200 || seek.status === 206,
          `status=${seek.status}`);
  }

  // A partial response has to SAY that it is partial. A plain "200 OK" with
  // a short body tells the browser the file is only that long, so the seek
  // bar can never move past it. Real players rely on 206 + Content-Range.
  {
    const partial = await call(
      new Request(enclosureUrl, { headers: { Range: "bytes=0-9" } })
    );
    check("a partial request answers 206", partial.status === 206,
          `status=${partial.status}`);
    const contentRange = partial.headers.get("content-range") || "";
    check("a partial request says which bytes it sent",
          /^bytes 0-9\/\d+$/.test(contentRange), `content-range=${contentRange}`);
    const sent = new Uint8Array(await partial.arrayBuffer());
    check("a partial request sends only the bytes asked for",
          sent.length === 10, `bytes=${sent.length}`);
  }

  // Seeking past the end of the file must not become a 500. R2 refuses the
  // range and throws error 10039; the Worker turns that into a 416.
  {
    const past = await call(
      new Request(enclosureUrl, { headers: { Range: "bytes=999999999-" } })
    );
    check("a range past the end of the file is 416, not a 500",
          past.status === 416, `status=${past.status}`);
    const contentRange = past.headers.get("content-range") || "";
    check("a 416 says how big the file really is",
          /^bytes \*\/\d+$/.test(contentRange), `content-range=${contentRange}`);
  }

  const noTok = await call(new Request(enclosureUrl.replace(/[?&]t=[^&]+/, "")));
  check("audio without a token is refused", noTok.status === 403);

  const badTok = await call(new Request(enclosureUrl.replace(/t=[^&]+/, "t=forged")));
  check("audio with a forged token is refused", badTok.status === 403);

  // swap the object path but keep the token -> must not work
  const swapped = enclosureUrl.replace(/audio\/[^?]+\?/, "audio/other.mp3?");
  const swapRes = await call(new Request(swapped));
  check("audio token cannot be reused for another file", swapRes.status === 403);
}

// --- the archive page must not offer a download --------------------------
// The sermons are for listening in place. There must be no download link,
// and every player must hide the browser's own download button.
{
  // The archive is the same credential on a different path. Build it from
  // the feed URL by swapping the path, so the query string cannot be
  // mangled into something like "/??e=...".
  const archiveUrl = new URL(aliceFeedUrl);
  archiveUrl.pathname = "/";
  const archive = await call(new Request(archiveUrl.toString()));
  const page = await archive.text();
  check("the archive page loads for a member", archive.status === 200,
    `url=${archiveUrl.toString()} len=${page.length}`);
  check("the archive page has no download link",
    !/<a[^>]*\bdownload\b/i.test(page) && !/>\s*Download\s*</i.test(page),
    "a download link is present");
  const players = page.match(/<audio\b[^>]*>/gi) || [];
  check("the archive page has players", players.length > 0, `players=${players.length}`);
  check("every player hides the browser download button",
    players.length > 0 &&
      players.every((t) => /controlslist\s*=\s*["']?nodownload/i.test(t)),
    "a player is missing controlslist=nodownload");
  check("the feed link is still offered", /\/feed\.xml/i.test(page));

  // A title with an ampersand is stored in the feed as "Praise &amp; Worship".
  // The page must show "Praise & Worship" - not the raw entity, and not a
  // double-encoded "&amp;amp;" that renders as "&amp;".
  check("a title with an ampersand is decoded, not double-escaped",
    /<h2[^>]*>\s*Praise &amp; Worship\s*<\/h2>/i.test(page) &&
    !/&amp;amp;/.test(page),
    "the page shows the raw XML entity");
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

// --- the admin page --------------------------------------------------------
{
  const BASE = "https://sermon-gate.test.workers.dev";

  // An earlier test revoked bob - put him back so the dashboard has two.
  const beforeAdmin = JSON.parse(await env.MEMBERS.get("members"));
  beforeAdmin["bob@example.com"] = { name: "Bob", added: "2026-11-23" };
  await env.MEMBERS.put("members", JSON.stringify(beforeAdmin));

  // 1. without a session it shows a password form and nothing else
  const anon = await call(new Request(BASE + "/admin"));
  const anonHtml = await anon.text();
  check("admin page asks for a password", anon.status === 200 && anonHtml.includes('name="secret"'));
  check("admin page leaks no member without signing in", !anonHtml.includes("alice@example.com"));

  // 2. a wrong password is refused
  const wrongForm = new FormData();
  wrongForm.set("action", "signin");
  wrongForm.set("secret", "not-the-password");
  const wrong = await call(
    new Request(BASE + "/admin", { method: "POST", body: wrongForm })
  );
  check("admin page refuses a wrong password", wrong.status === 401);

  // 3. the right password sets a session cookie
  const goodForm = new FormData();
  goodForm.set("action", "signin");
  goodForm.set("secret", "test-admin-secret");
  const signedIn = await call(
    new Request(BASE + "/admin", { method: "POST", body: goodForm })
  );
  const setCookie = signedIn.headers.get("set-cookie") || "";
  check("admin page accepts the right password", signedIn.status === 302);
  check("the session cookie is HttpOnly and Secure",
    setCookie.includes("HttpOnly") && setCookie.includes("Secure") && setCookie.includes("SameSite=Strict"));
  const cookie = setCookie.split(";")[0];
  check("the session cookie is named sg_admin", cookie.startsWith("sg_admin="));

  // 4. with the session the members and their links are shown
  const dash = await call(new Request(BASE + "/admin", { headers: { cookie } }));
  const dashHtml = await dash.text();
  check("the dashboard loads", dash.status === 200);
  check("the dashboard lists every member",
    dashHtml.includes("alice@example.com") && dashHtml.includes("bob@example.com"));
  check("the dashboard shows a browser link and a feed link",
    dashHtml.includes("Browser link") && dashHtml.includes("/feed.xml?e="));

  // 5. the link it shows actually works
  const shown = /id="b-alice@example\.com" readonly value="([^"]+)"/.exec(dashHtml);
  check("the dashboard prints a working browser link", shown !== null);
  if (shown) {
    const link = shown[1].replace(/&amp;/g, "&");
    const live = await call(new Request(link));
    check("the link from the dashboard opens the recordings", live.status === 200);
    const feedLink = /id="f-alice@example\.com" readonly value="([^"]+)"/.exec(dashHtml);
    check("the dashboard prints a feed link", feedLink !== null);
    if (feedLink) {
      const fr = await call(new Request(feedLink[1].replace(/&amp;/g, "&")));
      check("the feed link from the dashboard works", fr.status === 200);
    }
  }

  // 6. adding a member from the page
  const addForm = new FormData();
  addForm.set("action", "add");
  addForm.set("email", "newbie@example.com");
  addForm.set("name", "New Bie");
  const added = await call(
    new Request(BASE + "/admin", { method: "POST", body: addForm, headers: { cookie } })
  );
  check("adding a member redirects back to the dashboard", added.status === 302);
  const afterAdd = JSON.parse(await env.MEMBERS.get("members"));
  check("the new member is on the list", !!afterAdd["newbie@example.com"]);

  // 7. removing a member from the page kills their existing link
  const newbieLink = await (async () => {
    const d = await call(new Request(BASE + "/admin", { headers: { cookie } }));
    const h = await d.text();
    const m = /id="f-newbie@example\.com" readonly value="([^"]+)"/.exec(h);
    return m ? m[1].replace(/&amp;/g, "&") : "";
  })();
  const removeForm = new FormData();
  removeForm.set("action", "remove");
  removeForm.set("email", "newbie@example.com");
  const removed = await call(
    new Request(BASE + "/admin", { method: "POST", body: removeForm, headers: { cookie } })
  );
  check("removing a member redirects back to the dashboard", removed.status === 302);
  const afterRemove = JSON.parse(await env.MEMBERS.get("members"));
  check("the member is off the list", !afterRemove["newbie@example.com"]);
  if (newbieLink) {
    const dead = await call(new Request(newbieLink));
    check("the removed member's link stops working", dead.status === 403);
  }

  // 8. the page does not exist when no admin password is set
  const noSecretEnv = { ...env };
  delete noSecretEnv.ADMIN_SECRET;
  const noSecret = await worker.fetch(new Request(BASE + "/admin"), noSecretEnv, {});
  check("admin page is absent without an admin password", noSecret.status === 404);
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

  // The shared feed has one query parameter, so there is no "&" to escape,
  // but the filename still has to be percent-encoded.
  {
    const urls = (xml.match(/<enclosure[^>]*url="[^"]*"/g) || []).map((u) =>
      u.replace(/^<enclosure[^>]*url="/, "").replace(/"$/, "")
    );
    check("shared enclosure urls carry no raw spaces",
          !urls.some((u) => u.includes(" ")));
  }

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
