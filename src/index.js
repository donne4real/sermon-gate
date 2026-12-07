/**
 * sermons — access control for the Winners Richmond sermon feed.
 *
 * Model
 * -----
 * A member proves who they are by entering an email address that is on the
 * allowlist. If their email is allowed, the Worker mints a *personal* feed
 * URL for them. That feed is the real RSS document, with a per-member token
 * baked into every <enclosure> URL. Pocket Casts (or any app) replays those
 * enclosure URLs verbatim, so downloads just work without any app-side login.
 *
 * Endpoints
 * ---------
 *   GET  /                     Landing page: enter your email.
 *   POST /login                Check an email against the allowlist.
 *   GET  /feed.xml?e=<email>&t=<token>   The member's personal feed.
 *   GET  /audio/<key>?t=<token>          Stream one audio file.
 *   GET  /cover.jpg           Cover art (public - it is in every app's cache).
 *   GET  /api/health          Liveness + config check.
 *
 * Secrets
 * -------
 *   FEED_SECRET   signs member tokens (HMAC).
 *   ADMIN_SECRET  optional; unlocks /api/members for listing/updating members.
 */

const MEMBER_COOKIE = "sg_member";
const TOKEN_TTL_SECONDS = 60 * 60 * 24 * 365; // 1 year
const ADMIN_COOKIE = "sg_admin";
const ADMIN_SESSION_TTL_SECONDS = 60 * 60 * 12; // 12 hours

/* ------------------------------------------------------------------ utils */

const b64 = {
  enc(bytes) {
    let s = "";
    const arr = new Uint8Array(bytes);
    for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i]);
    return btoa(s);
  },
  dec(str) {
    const s = atob(str);
    const arr = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) arr[i] = s.charCodeAt(i);
    return arr;
  },
};

function b64urlEncode(bytes) {
  return b64
    .enc(bytes)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function b64urlDecode(str) {
  let s = str.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  return b64.dec(s);
}

async function hmacKey(secret) {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

async function sign(secret, message) {
  const key = await hmacKey(secret);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return b64urlEncode(new Uint8Array(sig));
}

/** Constant-time string comparison to avoid leaking secrets by timing. */
function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Normalise an email for lookups: trimmed, lowercased. */
function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    },
  });
}

function html(body, status = 200, headers = {}) {
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...headers,
    },
  });
}

function redirect(location, headers = {}) {
  return new Response(null, { status: 302, headers: { location, ...headers } });
}

/* --------------------------------------------------------------- members */

/**
 * R2 returns an R2ObjectBody (a stream), not a string. Read it fully into
 * text. The feed is ~80 KB, so buffering is fine.
 */
async function readText(bucket, key) {
  const object = await bucket.get(key);
  if (object === null) return null;
  if (typeof object === "string") return object;
  if (typeof object.text === "function") return await object.text();
  return null;
}

/**
 * The member list lives in KV under one key as a JSON object:
 *   { "alice@example.com": { "name": "Alice", "added": "2026-11-23" } }
 * KV is eventually consistent, which is fine here: the list changes rarely
 * and a one-minute lag on a new member is harmless.
 */
async function loadMembers(env) {
  const raw = await env.MEMBERS.get("members");
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

async function isMember(env, email) {
  const members = await loadMembers(env);
  return Object.prototype.hasOwnProperty.call(members, normalizeEmail(email));
}

async function memberList(env) {
  const members = await loadMembers(env);
  return Object.entries(members).map(([email, meta]) => ({
    email,
    name: (meta && meta.name) || "",
    added: (meta && meta.added) || "",
  }));
}

/* ---------------------------------------------------------------- tokens */

/**
 * Mode A - SHARED KEY (the simple setup).
 *
 * One secret URL is handed out to everyone. The feed and every enclosure
 * carry that same key. The email list is only used at the portal, to decide
 * who may be *shown* the link.
 *
 * Mode B - PER-MEMBER TOKENS (the granular setup).
 *
 * Each member gets a unique URL signed to their email, so one person's
 * access can be revoked without touching anyone else's.
 *
 * SHARED_KEY wins if it is set. The mode is chosen at runtime.
 */
function isSharedMode(env) {
  return Boolean(env.SHARED_KEY && env.SHARED_KEY.trim());
}

/**
 * A member token proves both *who* and *for how long*, and is signed with
 * FEED_SECRET so the Worker can verify it without any server-side session.
 */
async function makeMemberToken(env, email) {
  const exp = Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS;
  const payload = `${normalizeEmail(email)}.${exp}`;
  const sig = await sign(env.FEED_SECRET, payload);
  return `${b64urlEncode(new TextEncoder().encode(normalizeEmail(email)))}.${exp}.${sig}`;
}

async function verifyMemberToken(env, email, token) {
  if (!token) return false;

  // Shared-key mode: the key alone is the credential.
  if (isSharedMode(env)) {
    return timingSafeEqual(token, env.SHARED_KEY.trim());
  }

  if (!email) return false;
  const normalized = normalizeEmail(email);
  const parts = String(token).split(".");
  if (parts.length !== 3) return false;
  const [emailPart, expPart, sig] = parts;
  let decodedEmail;
  try {
    decodedEmail = new TextDecoder().decode(b64urlDecode(emailPart));
  } catch {
    return false;
  }
  if (decodedEmail !== normalized) return false;
  const exp = Number(expPart);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  const expected = await sign(env.FEED_SECRET, `${normalized}.${exp}`);
  if (!timingSafeEqual(sig, expected)) return false;
  return isMember(env, normalized);
}

/**
 * The audio token is derived from the member token and the object key, so an
 * enclosure URL cannot be edited to point at a different file without
 * invalidating it.
 */
async function makeAudioToken(env, email, key) {
  // In shared mode the audio link carries the shared key itself.
  if (isSharedMode(env)) return env.SHARED_KEY.trim();
  const payload = `${normalizeEmail(email)}|${key}`;
  return sign(env.FEED_SECRET, payload);
}

async function verifyAudioToken(env, email, key, token) {
  if (!token) return false;

  if (isSharedMode(env)) {
    return timingSafeEqual(token, env.SHARED_KEY.trim());
  }

  if (!email) return false;
  const expected = await makeAudioToken(env, email, key);
  if (!timingSafeEqual(token, expected)) return false;
  return isMember(env, email);
}

/* ------------------------------------------------------------------ feed */

async function prepareFeed(env, email, memberToken) {
  const template = await readText(env.SERMONS, "feed.xml");
  if (template === null) return null;
  const base = env.PUBLIC_BASE.replace(/\/+$/, "");
  const normalized = normalizeEmail(email);

  // Collect the audio keys first so tokens can be minted in one pass.
  const keys = [];
  const keyRe = /<enclosure\b[^>]*url="([^"]*)"/g;
  let m;
  while ((m = keyRe.exec(template)) !== null) {
    const raw = m[1].replace(/[?#].*$/, "");
    keys.push(decodeURIComponent(raw.replace(/^https?:\/\/[^/]+/, "")));
  }
  const tokens = await Promise.all(
    keys.map((k) => makeAudioToken(env, normalized, k))
  );

  let xml = template;
  let i = 0;
  const shared = isSharedMode(env);
  xml = xml.replace(/<enclosure\b([^>]*)>/g, (full, attrs) => {
    const urlMatch = attrs.match(/url="([^"]*)"/);
    if (!urlMatch) return full;
    const raw = urlMatch[1].replace(/[?#].*$/, "");
    const key = decodeURIComponent(raw.replace(/^https?:\/\/[^/]+/, ""));
    // `key` is the DECODED object key, so a filename with spaces in it
    // still has spaces. A space is not valid in a URL: curl rejects the
    // whole URL and a podcast app cannot fetch the episode. The signature
    // is computed over the decoded key, but the URL the app downloads has
    // to carry the encoded form - so encode each segment and keep the
    // "/" separators. Same thing the archive page does for its players.
    const encodedKey = key
      .split("/")
      .map((seg) => encodeURIComponent(seg))
      .join("/");
    const token = tokens[i++] ?? "";
    // `key` is the full R2 object key and already starts with "/audio/".
    // In shared mode the URL carries only the shared key - no email, so
    // nothing in the feed identifies who is listening.
    const newUrl = shared
      ? `${base}${encodedKey}?k=${encodeURIComponent(token)}`
      : `${base}${encodedKey}?e=${encodeURIComponent(normalized)}` +
        `&t=${encodeURIComponent(token)}`;
    // The "&" between the two query parameters has to be "&amp;" in XML. A
    // raw one makes the whole document invalid, so a strict parser throws
    // out the entire feed rather than one episode.
    const newAttrs = attrs.replace(/url="[^"]*"/, `url="${escapeHtml(newUrl)}"`);
    return `<enclosure${newAttrs}>`;
  });

  xml = xml.replace(/https?:\/\/pub-[a-z0-9]+\.r2\.dev/g, base);

  // Pocket Casts' duplicate-listing check compares Title, Author, Website
  // URL and Thumbnail URL against other listings. If this feed keeps the
  // same identity as the old public one, Pocket Casts may match it to the
  // public show and open THAT instead - leaving members with the public
  // feed and no key. Give the gated feed its own identity so it can only
  // ever match itself.
  xml = xml.replace(
    /<title>([^<]*)<\/title>/,
    "<title>$1 (Members)</title>"
  );
  xml = xml.replace(
    /(<itunes:author>)([^<]*)(<\/itunes:author>)/,
    "$1$2 - Members$3"
  );

  if (!/<itunes:block>/i.test(xml)) {
    xml = xml.replace(
      /(<itunes:explicit>[^<]*<\/itunes:explicit>)/i,
      "$1\n    <itunes:block>Yes</itunes:block>"
    );
  }
  return xml;
}

/* ------------------------------------------------------------------ pages */

function landingPage(env, message, feedUrl, archiveUrl) {
  const note = message
    ? `<p class="msg ${feedUrl ? "ok" : "bad"}">${escapeHtml(message)}</p>`
    : "";
  const feedBox = feedUrl
    ? `<div class="feed">
         <h2>Your link to the sermons</h2>
         <p>Open this in a browser to listen on the website. Every sermon is
         listed with a play button - no app needed.</p>
         <input id="browseurl" readonly value="${escapeHtml(archiveUrl)}" />
         <button id="copybrowse">Copy this link</button>
         <p><a id="browse" class="biglink" href="${escapeHtml(archiveUrl)}">Open the sermons now</a></p>

         <h2>Or subscribe in Pocket Casts</h2>
         <ol>
           <li>Open Pocket Casts → <strong>Podcasts</strong> / <strong>Discover</strong>.</li>
           <li>Tap the search bar and paste the link below.</li>
           <li>Open the podcast that appears and tap <strong>Follow</strong>.</li>
         </ol>
         <input id="feedurl" readonly value="${escapeHtml(feedUrl)}" />
         <button id="copy">Copy link</button>
         <p class="warn">Treat these links like a password. Anyone with them can
         listen. Do not post them publicly.</p>
       </div>`
    : "";
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Winners Richmond Sermons — Members</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; display:grid; place-items:center;
         background:#0b0d12; color:#e8eaf0;
         font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;
         padding:24px; }
  .wrap { width:100%; max-width:560px; }
  .card { background:#12151d; border:1px solid #232733; border-radius:16px; padding:32px; }
  h1 { margin:0 0 6px; font-size:22px; letter-spacing:-.02em; }
  .sub { margin:0 0 24px; color:#9aa3b5; font-size:14.5px; }
  label { display:block; font-size:13px; color:#9aa3b5; margin:0 0 6px; }
  input[type=email] { width:100%; padding:12px 14px; border-radius:10px;
         border:1px solid #2c313d; background:#0e1117; color:#e8eaf0; font-size:15px; }
  input[type=email]:focus { outline:2px solid #5b8cff; outline-offset:1px; border-color:#5b8cff; }
  button { margin-top:14px; width:100%; padding:12px 14px; border:0; border-radius:10px;
         background:#5b8cff; color:#fff; font-size:15px; font-weight:600; cursor:pointer; }
  button:hover { background:#4a7cf0; }
  .msg { margin:16px 0 0; padding:11px 13px; border-radius:9px; font-size:14.5px; }
  .msg.ok { background:#12321f; color:#7ee2a8; border:1px solid #1d5c39; }
  .msg.bad { background:#331414; color:#ff9b9b; border:1px solid #6b2626; }
  .feed { margin-top:24px; padding-top:22px; border-top:1px solid #232733; }
  .feed ol { padding-left:20px; color:#c3c9d6; font-size:14.5px; }
  #feedurl { width:100%; margin-top:6px; padding:11px 12px; border-radius:9px;
         border:1px solid #2c313d; background:#0e1117; color:#9fd0ff;
         font-family:ui-monospace,Menlo,Consolas,monospace; font-size:12.5px; }
  button#copy, button#copybrowse { width:auto; padding:9px 16px; background:#232733; margin-top:10px; }
  .feed h2 { font-size:16px; margin:20px 0 8px; color:#9fd0ff; }
  .feed h2:first-child { margin-top:0; }
  .biglink { display:inline-block; margin-top:12px; padding:12px 22px; background:#2f6fd0;
             color:#fff; text-decoration:none; border-radius:8px; font-weight:600; }
  .biglink:hover { background:#3a7ce0; }
  .warn { margin-top:16px; font-size:13px; color:#e2b06a; }
  .alt { margin-top:18px; padding-top:18px; border-top:1px solid #232733; }
  .alt a { color:#9fd0ff; font-size:14.5px; }
  .foot { margin-top:22px; font-size:13px; color:#6b7385; text-align:center; }
</style></head>
<body><div class="wrap"><div class="card">
  <h1>Winners Richmond Sermons</h1>
  <p class="sub">Members-only archive. Enter the email address the church has on file.</p>
  <form method="post" action="/login">
    <label for="email">Email address</label>
    <input id="email" name="email" type="email" required autocomplete="email"
           placeholder="you@example.com" />
    <button type="submit">Get my feed link</button>
  </form>
  ${note}
  ${feedBox}
  <p class="foot">Winners Chapel International — Richmond, Virginia</p>
</div></div>
<script>
  const b = document.getElementById('copy');
  if (b) b.onclick = () => {
    const f = document.getElementById('feedurl');
    f.select(); navigator.clipboard.writeText(f.value); b.textContent = 'Copied';
  };
  const bb = document.getElementById('copybrowse');
  if (bb) bb.onclick = () => {
    const f = document.getElementById('browseurl');
    f.select(); navigator.clipboard.writeText(f.value); bb.textContent = 'Copied';
  };
</script>
</body></html>`;
}

function escapeHtml(s) {
  return String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]
  );
}

/**
 * Decode the XML entities inside a feed's text nodes.
 *
 * The feed template is XML, so a title with an ampersand is stored as
 * "Praise &amp; Worship". Reading that raw text and then escaping it for
 * HTML double-encodes it, and the reader sees "Praise &amp; Worship" on the
 * page. Decode the XML first, escape for HTML after.
 */
function decodeXmlEntities(s) {
  return String(s).replace(
    /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g,
    (m, ent) => {
      switch (ent) {
        case "amp":
          return "&";
        case "lt":
          return "<";
        case "gt":
          return ">";
        case "quot":
          return '"';
        case "apos":
          return "'";
        default: {
          const code =
            ent[1] === "x" ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
          // Ignore anything that is not a valid code point.
          if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return m;
          if (code >= 0xd800 && code <= 0xdfff) return m;
          return String.fromCodePoint(code);
        }
      }
    }
  );
}

/* ------------------------------------------------------ browsable archive */

/**
 * Parse the feed template into a list of episodes we can show on a page.
 * The feed template is the same one the podcast apps read, so this list
 * always matches what is in the feed.
 */
function parseEpisodes(template) {
  const out = [];
  const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = itemRe.exec(template)) !== null) {
    const body = m[1];
    const pick = (tag) => {
      const t = body.match(new RegExp("<" + tag + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + tag + ">"));
      return t ? t[1].trim() : "";
    };
    const title = decodeXmlEntities(pick("title"));
    const pubDate = decodeXmlEntities(pick("pubDate"));
    const desc = decodeXmlEntities(pick("description"));
    const dur = (body.match(/<itunes:duration>([^<]*)<\/itunes:duration>/) || [])[1] || "";
    const enc = body.match(/<enclosure\b[^>]*url="([^"]*)"/);
    if (!enc) continue;
    const raw = enc[1].replace(/[?#].*$/, "");
    const key = decodeURIComponent(raw.replace(/^https?:\/\/[^/]+/, ""));
    out.push({ title, pubDate, desc, dur, key });
  }
  return out;
}

/** Turn an RSS pubDate into "Sunday 15 November 2026". */
function formatDate(pubDate) {
  const d = pubDate ? new Date(pubDate) : null;
  if (!d || Number.isNaN(d.getTime())) return "";
  // Pin the timezone to UTC. The feed dates are 00:00:00 +0000, so
  // rendering them in the runtime's local timezone would show the
  // PREVIOUS day anywhere west of Greenwich (Cloudflare runs in UTC,
  // but this code is also run locally by the test suites).
  return d.toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

/**
 * The browsable page. Only reachable with the key.
 *
 * There is deliberately NO download link on this page, and every player
 * carries controlslist="nodownload" so the browser's own download button is
 * hidden too. The sermons are for listening in place.
 *
 * That only removes the one-click route. Anyone holding the member key can
 * still save the bytes with any HTTP client, and a podcast app has to
 * download the file to play it - that is what a podcast IS. The protection
 * here is the key, not the download button.
 */
async function archivePage(env, template, email, memberToken) {
  const base = env.PUBLIC_BASE.replace(/\/+$/, "");
  const episodes = parseEpisodes(template);
  const shared = isSharedMode(env);

  // Each audio file needs its OWN signed token, the same way the feed's
  // enclosures do. Reusing the member token would not verify, because the
  // signature covers the object key as well as the email.
  const tokens = await Promise.all(
    episodes.map((e) => makeAudioToken(env, email, e.key))
  );

  // The "Subscribe in your podcast app" button.
  const feedQuery = shared
    ? "k=" + encodeURIComponent(env.SHARED_KEY.trim())
    : "e=" + encodeURIComponent(email) + "&t=" + encodeURIComponent(memberToken);

  const cards = episodes
    .map((e, i) => {
      const when = formatDate(e.pubDate);
      const length = e.dur ? e.dur.trim() : "";
      // e.key is a decoded object key and may contain spaces. Percent-encode
      // each segment but keep the "/" separators intact.
      const encodedKey = e.key
        .split("/")
        .map((seg) => encodeURIComponent(seg))
        .join("/");
      const token = tokens[i] ?? "";
      const src =
        base + encodedKey +
        (shared
          ? "?k=" + encodeURIComponent(token)
          : "?e=" + encodeURIComponent(email) + "&t=" + encodeURIComponent(token));
      return `<article class="episode">
        <div class="meta">
          <time>${when}</time>
          <span class="dur">${escapeHtml(length)}</span>
        </div>
        <h2>${escapeHtml(e.title)}</h2>
        <audio controls controlslist="nodownload" preload="none" src="${escapeHtml(src)}"></audio>
        <p class="links">
          <a href="${escapeHtml(base + "/feed.xml?" + feedQuery)}">Feed link</a>
        </p>
      </article>`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Winners Richmond Sermons — Archive</title>
<link rel="alternate" type="application/rss+xml" title="Winners Richmond Sermons (Members)" href="${escapeHtml(base + "/feed.xml?" + feedQuery)}">
<style>
  :root { color-scheme: light dark; }
  * { box-sizing:border-box; }
  body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;
         background:#faf8f4; color:#2a2622; line-height:1.6; }
  .container { max-width:780px; margin:0 auto; padding:2rem 1.25rem 3rem; }
  header { text-align:center; padding:1rem 0 1.5rem; border-bottom:1px solid #e8e1d6; }
  h1 { font-size:1.9rem; margin:0 0 .4rem; color:#8b5e34; }
  .subtitle { color:#7a7066; margin:0 0 1.2rem; }
  .actions { display:flex; gap:.6rem; justify-content:center; flex-wrap:wrap; }
  .btn { display:inline-block; background:#8b5e34; color:#fff; padding:.6rem 1.1rem;
         border-radius:6px; text-decoration:none; font-weight:600; font-size:.95rem; }
  .btn.ghost { background:none; color:#8b5e34; border:1px solid #d9cdb8; }
  .count { text-align:center; color:#7a7066; font-size:.9rem; margin:1rem 0 1.5rem; }
  .episode { background:#fff; border-radius:8px; padding:1.1rem 1.25rem; margin-bottom:1rem;
             box-shadow:0 1px 3px rgba(0,0,0,.05); }
  .episode h2 { margin:.2rem 0 .6rem; font-size:1.12rem; }
  .meta { display:flex; justify-content:space-between; font-size:.85rem; color:#7a7066; }
  .links { margin:.6rem 0 0; font-size:.85rem; display:flex; gap:1rem; }
  .links a { color:#8b5e34; }
  audio { width:100%; margin-top:.4rem; }
  footer { text-align:center; padding:1.5rem 0 0; color:#7a7066; font-size:.85rem; }
  @media (prefers-color-scheme: dark) {
    body { background:#0b0d12; color:#e8eaf0; }
    header { border-color:#232733; }
    .episode { background:#12151d; box-shadow:none; }
    .subtitle, .count, .meta, footer { color:#9aa3b5; }
    .links a { color:#d9a066; }
    .btn.ghost { color:#d9a066; border-color:#2c313d; }
  }
</style></head>
<body><div class="container">
  <header>
    <h1>Winners Richmond Sermons</h1>
    <p class="subtitle">Winners Chapel International — Richmond, Virginia</p>
    <div class="actions">
      <a class="btn" href="${escapeHtml(base + "/feed.xml?" + feedQuery)}">Subscribe in your podcast app</a>
      <a class="btn ghost" href="${escapeHtml(base + "/")}">Back</a>
    </div>
  </header>
  <p class="count">${episodes.length} sermon${episodes.length === 1 ? "" : "s"}</p>
  ${cards}
  <footer>Members-only archive. Please do not share these links publicly.</footer>
</div></body></html>`;
}

/* ------------------------------------------------------------------ admin */

/** Read one cookie out of a request's Cookie header. */
function readCookie(request, name) {
  const header = request.headers.get("cookie") || "";
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) {
      return decodeURIComponent(part.slice(eq + 1).trim());
    }
  }
  return "";
}

/**
 * An admin session cookie.
 *
 * It is signed with FEED_SECRET and ADMIN_SECRET is part of the signed
 * message, so changing the admin password also ends every open session.
 */
async function makeAdminSession(env) {
  const exp = Math.floor(Date.now() / 1000) + ADMIN_SESSION_TTL_SECONDS;
  const sig = await sign(env.FEED_SECRET, `admin.${exp}.${env.ADMIN_SECRET}`);
  return `${exp}.${sig}`;
}

async function verifyAdminSession(env, request) {
  if (!env.ADMIN_SECRET) return false;
  const value = readCookie(request, ADMIN_COOKIE);
  if (!value) return false;
  const dot = value.indexOf(".");
  if (dot < 0) return false;
  const exp = value.slice(0, dot);
  const sig = value.slice(dot + 1);
  const expected = await sign(env.FEED_SECRET, `admin.${exp}.${env.ADMIN_SECRET}`);
  if (!timingSafeEqual(sig, expected)) return false;
  return Number(exp) * 1000 > Date.now();
}

function adminCookieHeader(value, { clear = false } = {}) {
  return [
    `${ADMIN_COOKIE}=${clear ? "" : encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "Secure",
    "SameSite=Strict",
    `Max-Age=${clear ? 0 : ADMIN_SESSION_TTL_SECONDS}`,
  ].join("; ");
}

/** Extra headers for the admin page: nothing may frame or referrer it. */
function adminPageHeaders() {
  return {
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "content-security-policy":
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; " +
      "form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  };
}

function adminLoginPage(message, bad) {
  const note = message
    ? `<p class="msg ${bad ? "bad" : "ok"}">${escapeHtml(message)}</p>`
    : "";
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Members admin — Winners Richmond Sermons</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; display:grid; place-items:center;
         background:#0b0d12; color:#e8eaf0;
         font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;
         padding:24px; }
  .wrap { width:100%; max-width:420px; }
  .card { background:#12151d; border:1px solid #232733; border-radius:16px; padding:32px; }
  h1 { margin:0 0 6px; font-size:22px; letter-spacing:-.02em; }
  .sub { margin:0 0 24px; color:#9aa3b5; font-size:14.5px; }
  label { display:block; font-size:13px; color:#9aa3b5; margin:0 0 6px; }
  input { width:100%; padding:12px 14px; border-radius:10px;
         border:1px solid #2c313d; background:#0e1117; color:#e8eaf0; font-size:15px; }
  input:focus { outline:2px solid #5b8cff; outline-offset:1px; border-color:#5b8cff; }
  button { margin-top:14px; width:100%; padding:12px 14px; border:0; border-radius:10px;
         background:#5b8cff; color:#fff; font-size:15px; font-weight:600; cursor:pointer; }
  button:hover { background:#4a7cf0; }
  .msg { margin:16px 0 0; padding:11px 13px; border-radius:9px; font-size:14.5px; }
  .msg.ok { background:#12321f; color:#7ee2a8; border:1px solid #1d5c39; }
  .msg.bad { background:#331414; color:#ff9b9b; border:1px solid #6b2626; }
  .foot { margin-top:22px; font-size:13px; color:#6b7385; text-align:center; }
</style></head>
<body><div class="wrap"><div class="card">
  <h1>Members admin</h1>
  <p class="sub">Enter the admin password to see the member list and everyone's private links.</p>
  <form method="post" action="/admin">
    <input type="hidden" name="action" value="signin" />
    <label for="secret">Admin password</label>
    <input id="secret" name="secret" type="password" required autocomplete="current-password" />
    <button type="submit">Sign in</button>
  </form>
  ${note}
  <p class="foot">Winners Chapel International — Richmond, Virginia</p>
</div></div>
</body></html>`;
}

/** The admin dashboard: every member, with their own links. */
function adminDashboardPage(rows, shared, banner) {
  const note = banner
    ? `<p class="msg ok">${escapeHtml(banner)}</p>`
    : "";

  let body;
  if (shared) {
    body = `<p class="shared">This gate is in <strong>shared mode</strong>: every member uses the
      same link, and anyone holding it can listen.</p>
      <div class="linkrow">
        <label for="shared">The one shared link</label>
        <input id="shared" readonly value="${escapeHtml(shared)}" />
        <button class="copy" data-target="shared">Copy</button>
      </div>`;
  } else {
    const cards = rows
      .map(
        (r) => `<div class="member">
  <div class="who">
    <strong>${escapeHtml(r.name || "(no name)")}</strong>
    <span class="email">${escapeHtml(r.email)}</span>
    ${r.added ? `<span class="added">added ${escapeHtml(r.added)}</span>` : ""}
  </div>
  <div class="linkrow">
    <label>Browser link</label>
    <input id="b-${escapeHtml(r.email)}" readonly value="${escapeHtml(r.browser)}" />
    <button class="copy" data-target="b-${escapeHtml(r.email)}">Copy</button>
  </div>
  <div class="linkrow">
    <label>Pocket Casts / feed link</label>
    <input id="f-${escapeHtml(r.email)}" readonly value="${escapeHtml(r.feed)}" />
    <button class="copy" data-target="f-${escapeHtml(r.email)}">Copy</button>
  </div>
  <form method="post" action="/admin" class="remove">
    <input type="hidden" name="action" value="remove" />
    <input type="hidden" name="email" value="${escapeHtml(r.email)}" />
    <button type="submit" class="danger">Remove member</button>
  </form>
</div>`
      )
      .join("\n");
    body = rows.length
      ? `<h2>${rows.length} member${rows.length === 1 ? "" : "s"}</h2>\n${cards}`
      : `<p class="shared">No members yet. Add the first one below.</p>`;
  }

  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Members admin — Winners Richmond Sermons</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin:0; background:#0b0d12; color:#e8eaf0;
         font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;
         padding:24px; }
  .wrap { max-width:960px; margin:0 auto; }
  h1 { margin:0 0 6px; font-size:24px; letter-spacing:-.02em; }
  h2 { font-size:16px; color:#9fd0ff; margin:28px 0 10px; }
  .sub { margin:0 0 22px; color:#9aa3b5; font-size:14.5px; }
  .msg { margin:0 0 18px; padding:11px 13px; border-radius:9px; font-size:14.5px;
         background:#12321f; color:#7ee2a8; border:1px solid #1d5c39; }
  .msg.bad { background:#331414; color:#ff9b9b; border:1px solid #6b2626; }
  .member { background:#12151d; border:1px solid #232733; border-radius:14px;
            padding:20px 22px; margin-bottom:14px; }
  .who { display:flex; flex-wrap:wrap; gap:10px; align-items:baseline; margin-bottom:12px; }
  .who strong { font-size:17px; }
  .email { color:#9fd0ff; font-size:14px; font-family:ui-monospace,Menlo,Consolas,monospace; }
  .added { color:#6b7385; font-size:13px; }
  .linkrow { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-top:8px; }
  .linkrow label { width:170px; flex:none; font-size:12.5px; color:#9aa3b5; }
  .linkrow input { flex:1 1 320px; min-width:0; padding:9px 12px; border-radius:9px;
         border:1px solid #2c313d; background:#0e1117; color:#9fd0ff;
         font-family:ui-monospace,Menlo,Consolas,monospace; font-size:12px; }
  .linkrow input:focus { outline:2px solid #5b8cff; outline-offset:1px; }
  button { border:0; border-radius:9px; background:#232733; color:#e8eaf0;
           font-size:13.5px; font-weight:600; padding:9px 15px; cursor:pointer; }
  button:hover { background:#2e3442; }
  button.danger { background:#3a1c1c; color:#ff9b9b; }
  button.danger:hover { background:#4d2424; }
  .remove { margin-top:14px; }
  .remove button { padding:7px 13px; font-size:12.5px; }
  .add { background:#12151d; border:1px solid #232733; border-radius:14px;
         padding:20px 22px; margin-top:8px; }
  .add .linkrow input { flex:0 1 260px; }
  .add button { margin-top:0; }
  .shared { color:#c3c9d6; font-size:14.5px; }
  .top { display:flex; justify-content:space-between; align-items:center; gap:12px; }
  .top form { margin:0; }
  .top button { padding:7px 13px; font-size:12.5px; }
  .foot { margin-top:26px; font-size:13px; color:#6b7385; text-align:center; }
</style></head>
<body><div class="wrap">
  <div class="top">
    <div>
      <h1>Members admin</h1>
      <p class="sub">Everyone's private link, in one place.</p>
    </div>
    <form method="post" action="/admin">
      <input type="hidden" name="action" value="signout" />
      <button type="submit">Sign out</button>
    </form>
  </div>
  ${note}
  ${body}
  <div class="add">
    <h2 style="margin-top:0">Add a member</h2>
    <form method="post" action="/admin">
      <input type="hidden" name="action" value="add" />
      <div class="linkrow">
        <label for="new-email">Email address</label>
        <input id="new-email" name="email" type="email" required placeholder="you@example.com" />
        <label for="new-name" style="width:auto">Name</label>
        <input id="new-name" name="name" type="text" placeholder="Full name" />
        <button type="submit">Add member</button>
      </div>
    </form>
  </div>
  <p class="foot">Winners Chapel International — Richmond, Virginia</p>
</div>
<script>
  document.querySelectorAll('button.copy').forEach(function (b) {
    b.onclick = function () {
      const f = document.getElementById(b.dataset.target);
      if (!f) return;
      f.select();
      navigator.clipboard.writeText(f.value);
      const was = b.textContent;
      b.textContent = 'Copied';
      setTimeout(function () { b.textContent = was; }, 1200);
    };
  });
</script>
</body></html>`;
}

/* ------------------------------------------------------------------ route */

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      /* --- health ---------------------------------------------------- */
      if (path === "/api/health") {
        const hasTemplate = (await env.SERMONS.head("feed.xml")) !== null;
        const members = await memberList(env);
        return json({
          ok: true,
          feedTemplate: hasTemplate,
          memberCount: members.length,
          feedSecretSet: Boolean(env.FEED_SECRET),
          sharedKeySet: isSharedMode(env),
          mode: isSharedMode(env) ? "shared" : "per-member",
          publicBase: env.PUBLIC_BASE,
        });
      }

      /* --- admin: list members -------------------------------------- */
      if (path === "/api/members") {
        const auth = request.headers.get("authorization") || "";
        const supplied = auth.replace(/^Bearer\s+/i, "");
        if (!env.ADMIN_SECRET || !timingSafeEqual(supplied, env.ADMIN_SECRET)) {
          return json({ error: "unauthorized" }, 401);
        }
        const members = await memberList(env);
        return json({ count: members.length, members });
      }

      /* --- admin: add / remove a member ------------------------------ */
      if (path === "/api/members" && request.method === "POST") {
        const auth = request.headers.get("authorization") || "";
        const supplied = auth.replace(/^Bearer\s+/i, "");
        if (!env.ADMIN_SECRET || !timingSafeEqual(supplied, env.ADMIN_SECRET)) {
          return json({ error: "unauthorized" }, 401);
        }
        const body = await request.json().catch(() => ({}));
        const email = normalizeEmail(body.email);
        if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
          return json({ error: "valid email required" }, 400);
        }
        const members = await loadMembers(env);
        if (body.remove) {
          delete members[email];
        } else {
          members[email] = {
            name: body.name || "",
            added: new Date().toISOString().slice(0, 10),
          };
        }
        await env.MEMBERS.put("members", JSON.stringify(members, null, 2));
        return json({ ok: true, email, removed: Boolean(body.remove), count: Object.keys(members).length });
      }

      /* --- admin page ------------------------------------------------- */
      if (path === "/admin" || path === "/admin/") {
        // Without an admin password the page simply does not exist.
        if (!env.ADMIN_SECRET) {
          return html("<h1>Not found</h1>", 404, adminPageHeaders());
        }

        if (request.method === "POST") {
          const form = await request.formData().catch(() => null);
          const action = String((form && form.get("action")) || "");

          // --- sign in ---
          if (action === "signin" || action === "") {
            const supplied = String((form && form.get("secret")) || "");
            if (!timingSafeEqual(supplied, env.ADMIN_SECRET)) {
              return html(
                adminLoginPage("That admin password is not correct.", true),
                401,
                adminPageHeaders()
              );
            }
            const session = await makeAdminSession(env);
            return redirect("/admin", { "set-cookie": adminCookieHeader(session) });
          }

          // --- sign out ---
          if (action === "signout") {
            return redirect("/admin", {
              "set-cookie": adminCookieHeader("", { clear: true }),
            });
          }

          // --- everything else needs a live session ---
          if (!(await verifyAdminSession(env, request))) {
            return html(
              adminLoginPage("Your session has ended. Please sign in again.", true),
              401,
              adminPageHeaders()
            );
          }

          const email = normalizeEmail(form.get("email"));

          if (action === "add") {
            if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
              return redirect("/admin?bad=email");
            }
            const members = await loadMembers(env);
            const name = String(form.get("name") || "").trim();
            const existing = members[email];
            members[email] = {
              name: name || (existing && existing.name) || "",
              added: (existing && existing.added) || new Date().toISOString().slice(0, 10),
            };
            await env.MEMBERS.put("members", JSON.stringify(members, null, 2));
            return redirect("/admin?ok=added");
          }

          if (action === "remove") {
            const members = await loadMembers(env);
            if (Object.prototype.hasOwnProperty.call(members, email)) {
              delete members[email];
              await env.MEMBERS.put("members", JSON.stringify(members, null, 2));
            }
            return redirect("/admin?ok=removed");
          }

          return redirect("/admin");
        }

        // --- GET ---
        if (!(await verifyAdminSession(env, request))) {
          return html(adminLoginPage("", false), 200, adminPageHeaders());
        }

        const banner = url.searchParams.get("ok")
          ? url.searchParams.get("ok") === "added"
            ? "Member added."
            : "Member removed. Their link no longer works."
          : url.searchParams.get("bad") === "email"
          ? "That does not look like an email address."
          : "";

        const base = env.PUBLIC_BASE.replace(/\/+$/, "");
        const sharedMode = isSharedMode(env);
        const rows = [];
        if (!sharedMode) {
          const members = await memberList(env);
          members.sort((a, b) => a.email.localeCompare(b.email));
          for (const m of members) {
            const token = await makeMemberToken(env, m.email);
            rows.push({
              email: m.email,
              name: m.name,
              added: m.added,
              browser:
                `${base}/?e=${encodeURIComponent(m.email)}&t=${encodeURIComponent(token)}`,
              feed:
                `${base}/feed.xml?e=${encodeURIComponent(m.email)}` +
                `&t=${encodeURIComponent(token)}`,
            });
          }
        }
        const shared = sharedMode
          ? `${base}/?k=${encodeURIComponent(String(env.SHARED_KEY).trim())}`
          : "";

        return html(adminDashboardPage(rows, shared, banner), 200, adminPageHeaders());
      }

      /* --- login ------------------------------------------------------ */
      if (path === "/login" && request.method === "POST") {
        const form = await request.formData().catch(() => null);
        const email = normalizeEmail(form ? form.get("email") : "");
        if (!email) return html(landingPage(env, "Please enter your email address."), 400);

        if (!(await isMember(env, email))) {
          // Do not confirm whether an address exists beyond a plain message.
          return html(
            landingPage(
              env,
              "That email is not on the members list. Please contact the church office to be added."
            ),
            403
          );
        }
        const baseUrl = env.PUBLIC_BASE.replace(/\/+$/, "");
        let feedUrl;
        let archiveUrl;
        if (isSharedMode(env)) {
          // One link for everyone: the shared key IS the credential.
          feedUrl = `${baseUrl}/feed.xml?k=${encodeURIComponent(env.SHARED_KEY.trim())}`;
          // ONE link for members: the root with the key shows the
          // recordings. /archive stays as an alias so older links keep
          // working.
          archiveUrl = `${baseUrl}/?k=${encodeURIComponent(env.SHARED_KEY.trim())}`;
        } else {
          // Per-member: the link is signed to this person's email.
          const token = await makeMemberToken(env, email);
          feedUrl =
            `${baseUrl}/feed.xml?e=${encodeURIComponent(email)}` +
            `&t=${encodeURIComponent(token)}`;
          archiveUrl =
            `${baseUrl}/?e=${encodeURIComponent(email)}` +
            `&t=${encodeURIComponent(token)}`;
        }
        return html(
          landingPage(env, "Welcome — your private feed link is below.", feedUrl, archiveUrl)
        );
      }

      /* --- the member's personal feed -------------------------------- */
      if (path === "/feed.xml" || path === "/feed") {
        const email = normalizeEmail(url.searchParams.get("e"));
        // Shared mode uses ?k=, per-member mode uses ?e= and ?t=.
        const token = isSharedMode(env)
          ? url.searchParams.get("k") || ""
          : url.searchParams.get("t") || "";
        if (!(await verifyMemberToken(env, email, token))) {
          return new Response("Feed link is invalid or has expired.", {
            status: 403,
            headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
          });
        }
        const xml = await prepareFeed(env, email, token);
        if (!xml) {
          return new Response("Feed unavailable.", { status: 503 });
        }
        return new Response(xml, {
          status: 200,
          headers: {
            "content-type": "application/rss+xml; charset=utf-8",
            "cache-control": "private, max-age=300",
            "x-content-type-options": "nosniff",
          },
        });
      }

      /* --- audio ------------------------------------------------------ */
      if (path.startsWith("/audio/")) {
        // The feed signed the DECODED object key. URL.pathname arrives
        // percent-encoded, so decode it back before verifying - otherwise
        // "%20" and " " produce different signatures.
        let key;
        try {
          key = decodeURIComponent(path);
        } catch {
          key = path;
        }

        // The URL path starts with "/audio/", but the objects in R2 were
        // uploaded by rclone as "audio/<file>" - WITHOUT the leading
        // slash. Asking R2 for "/audio/<file>" returns 404 for every
        // episode, so the lookup key drops the leading slash.
        //
        // The SIGNATURE is still computed over the key WITH the slash,
        // because that is what the feed signed. So: signKey for
        // verifying, objectKey for fetching.
        const signKey = key;
        const objectKey = key.replace(/^\//, "");
        const email = normalizeEmail(url.searchParams.get("e"));
        const token = isSharedMode(env)
          ? url.searchParams.get("k") || ""
          : url.searchParams.get("t") || "";
        if (!(await verifyAudioToken(env, email, signKey, token))) {
          return new Response("Not authorised.", {
            status: 403,
            headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
          });
        }
        // The R2 API wants a Range object, not a raw string. Passing the
        // header straight through throws "Incorrect type for the 'range'
        // field", which surfaced as a 500 on every seek.
        //
        // If-Range means "only send the range if the file has not changed",
        // so R2 has to return the whole object rather than a slice.
        const rangeHeader = request.headers.has("if-range")
          ? null
          : request.headers.get("range");
        const rangeOptions = rangeHeader
          ? { range: new Headers({ Range: rangeHeader }) }
          : undefined;

        let object;
        try {
          object = await env.SERMONS.get(objectKey, {
            ...(rangeOptions || {}),
            onlyIf: request.headers.get("if-none-match")
              ? { etag: request.headers.get("if-none-match") }
              : undefined,
          });
        } catch (err) {
          // R2 cannot satisfy a well-formed range - a seek past the end of
          // the file, for example - and throws error 10039. Answer with the
          // correct status instead of letting it surface as a 500.
          const detail = (err && err.message) || String(err);
          if (detail.endsWith("(10039)")) {
            const head = await env.SERMONS.head(objectKey);
            if (head === null) return new Response("Not found.", { status: 404 });
            return new Response("Range Not Satisfiable", {
              status: 416,
              headers: {
                "content-range": `bytes */${head.size}`,
                "accept-ranges": "bytes",
                "cache-control": "private, max-age=3600",
              },
            });
          }
          throw err;
        }
        if (object === null) return new Response("Not found.", { status: 404 });
        if (object.body === undefined) {
          return new Response(null, { status: 304, headers: { etag: object.httpEtag } });
        }
        const headers = new Headers();
        object.writeHttpMetadata(headers);
        headers.set("etag", object.httpEtag);
        headers.set("accept-ranges", "bytes");
        headers.set("cache-control", "private, max-age=3600");
        headers.set("x-content-type-options", "nosniff");
        // Always "inline", never "attachment": the sermon is meant to be
        // played, not saved. This also overrides any content-disposition
        // that came with the object itself.
        headers.set("content-disposition", "inline");

        // A partial response must SAY that it is partial. Returning the
        // short body with a plain "200 OK" tells the browser that the short
        // body IS the whole file, so the seek bar cannot move past it.
        const range = object.range;
        if (
          range &&
          typeof range.offset === "number" &&
          typeof range.length === "number" &&
          range.length > 0 &&
          range.length < object.size
        ) {
          const end = range.offset + range.length - 1;
          headers.set("content-range", `bytes ${range.offset}-${end}/${object.size}`);
          return new Response(object.body, { status: 206, headers });
        }
        return new Response(object.body, { status: 200, headers });
      }

      /* --- cover art (public) ---------------------------------------- */
      if (path === "/cover.jpg" || path === "/cover.png") {
        const object = await env.SERMONS.get(path.slice(1));
        if (object === null || object.body === undefined)
          return new Response("Not found.", { status: 404 });
        const headers = new Headers();
        object.writeHttpMetadata(headers);
        headers.set("etag", object.httpEtag);
        headers.set("cache-control", "public, max-age=86400");
        return new Response(object.body, { status: 200, headers });
      }

      /* --- the landing page / the recordings -------------------------- */
      // "/" and "/archive" are the SAME page. Both show the recordings when
      // the visitor arrives with the credential, and the sign-in form when
      // they do not. One handler means the two links can never drift.
      if (path === "/" || path === "/archive") {
        // If the visitor arrives WITH the key, show them the recordings
        // straight away. That is the whole point of the link we hand out:
        // one link, and the recordings are right there.
        const key = url.searchParams.get("k") || "";
        const email = normalizeEmail(url.searchParams.get("e"));
        const token = url.searchParams.get("t") || "";

        let ok = false;
        if (isSharedMode(env)) {
          ok = Boolean(env.SHARED_KEY) && key === env.SHARED_KEY.trim();
        } else if (email && token) {
          ok = Boolean(await verifyMemberToken(env, email, token)) &&
               (await isMember(env, email));
        }

        if (ok) {
          const template = await readText(env.SERMONS, "feed.xml");
          if (template !== null) {
            const memberToken = isSharedMode(env)
              ? env.SHARED_KEY.trim()
              : token;
            return html(await archivePage(env, template, email, memberToken));
          }
        }

        // No key, or a bad one: show the portal so the member can sign in.
        // "/archive" with no credential at all is a 404 - it is not a page
        // anyone should be linking to.
        if (path === "/archive" && !key && !token) {
          return new Response("Not found.", { status: 404 });
        }
        return html(landingPage(env, "", ""));
      }

      return new Response("Not found.", { status: 404 });
    } catch (err) {
      return json({ error: "internal error", detail: String(err && err.message) }, 500);
    }
  },
};
