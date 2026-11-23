/**
 * sermon-gate — access control for the Winners Richmond sermon feed.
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
    const token = tokens[i++] ?? "";
    // `key` is the full R2 object key and already starts with "/audio/".
    // In shared mode the URL carries only the shared key - no email, so
    // nothing in the feed identifies who is listening.
    const newUrl = shared
      ? `${base}${key}?k=${encodeURIComponent(token)}`
      : `${base}${key}?e=${encodeURIComponent(normalized)}` +
        `&t=${encodeURIComponent(token)}`;
    const newAttrs = attrs.replace(/url="[^"]*"/, `url="${newUrl}"`);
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

function landingPage(env, message, feedUrl) {
  const note = message
    ? `<p class="msg ${feedUrl ? "ok" : "bad"}">${escapeHtml(message)}</p>`
    : "";
  const feedBox = feedUrl
    ? `<div class="feed">
         <p>Your private feed link is ready. Add it to Pocket Casts:</p>
         <ol>
           <li>Open Pocket Casts → <strong>Podcasts</strong> / <strong>Discover</strong>.</li>
           <li>Tap the search bar and paste the link below.</li>
           <li>Open the podcast that appears and tap <strong>Follow</strong>.</li>
         </ol>
         <input id="feedurl" readonly value="${escapeHtml(feedUrl)}" />
         <button id="copy">Copy link</button>
         <p class="warn">Treat this link like a password. Anyone with it can
         listen. Do not post it publicly.</p>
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
  button#copy { width:auto; padding:9px 16px; background:#232733; margin-top:10px; }
  .warn { margin-top:16px; font-size:13px; color:#e2b06a; }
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
        if (isSharedMode(env)) {
          // One link for everyone: the shared key IS the credential.
          feedUrl = `${baseUrl}/feed.xml?k=${encodeURIComponent(env.SHARED_KEY.trim())}`;
        } else {
          // Per-member: the link is signed to this person's email.
          const token = await makeMemberToken(env, email);
          feedUrl =
            `${baseUrl}/feed.xml?e=${encodeURIComponent(email)}` +
            `&t=${encodeURIComponent(token)}`;
        }
        return html(landingPage(env, "Welcome — your private feed link is below.", feedUrl));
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
        const email = normalizeEmail(url.searchParams.get("e"));
        const token = isSharedMode(env)
          ? url.searchParams.get("k") || ""
          : url.searchParams.get("t") || "";
        if (!(await verifyAudioToken(env, email, key, token))) {
          return new Response("Not authorised.", {
            status: 403,
            headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
          });
        }
        const object = await env.SERMONS.get(key, {
          range: request.headers.get("range"),
          onlyIf: request.headers.get("if-none-match")
            ? { etag: request.headers.get("if-none-match") }
            : undefined,
        });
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

      /* --- landing page ---------------------------------------------- */
      if (path === "/") {
        return html(landingPage(env, "", ""));
      }

      return new Response("Not found.", { status: 404 });
    } catch (err) {
      return json({ error: "internal error", detail: String(err && err.message) }, 500);
    }
  },
};
