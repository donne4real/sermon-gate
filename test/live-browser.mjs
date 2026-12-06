/**
 * live-browser.mjs - a real-browser smoke test against the DEPLOYED site.
 *
 *   node test/live-browser.mjs
 *
 * Why this exists
 * ---------------
 * test/browser_playback.py proves the Worker code is correct by running it
 * against a local mock of R2. A mock can only ever be as good as the mock.
 * This script opens the real https://sermons.winnersrva.org in a real
 * Chromium and checks the things a member actually does:
 *
 *   1. the archive page loads and lists the sermons
 *   2. an episode really plays (the clock moves, the audio decodes)
 *   3. the seek bar really works (currentTime jumps to where it was asked)
 *   4. the server answers a Range request with 206 + Content-Range
 *
 * It needs Google Chrome, which is already installed on most Windows
 * machines. It does NOT need Playwright - it drives Chrome over the
 * DevTools protocol with Node's built-in WebSocket.
 *
 * The gate runs in per-member mode: there is no shared key any more, so the
 * test signs in through the portal exactly as a member does and uses the
 * personal link it gets back.
 */

import { spawn, execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT = join(HERE, "..");
const BASE = "https://sermons.winnersrva.org";
const IS_WINDOWS = process.platform === "win32";

/* ------------------------------------------------------------------ setup */

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].filter(Boolean);
  for (const c of candidates) if (existsSync(c)) return c;
  return null;
}

/**
 * A member to sign in as.
 *
 * MEMBER_EMAIL picks who; otherwise the first name on the allowlist is used
 * (the project can list them with "node members.mjs list").
 */
function firstMemberEmail() {
  if (process.env.MEMBER_EMAIL) return process.env.MEMBER_EMAIL.trim();
  try {
    // No shell here: the project path contains spaces, and a shell would
    // split it. node is an executable, so it can be spawned directly.
    const out = execFileSync("node", [join(PROJECT, "members.mjs"), "list"], {
      encoding: "utf8",
      cwd: PROJECT,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const m = out.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    if (m) return m[0];
  } catch {
    /* fall through */
  }
  return "";
}

/** Sign in through the portal and take the personal link it hands back. */
async function signIn(email) {
  const res = await fetch(`${BASE}/login`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: `email=${encodeURIComponent(email)}`,
  });
  if (res.status !== 200) return null;
  const html = await res.text();
  const browse = (html.match(/id="browseurl"[^>]*value="([^"]+)"/) || [])[1];
  const feed = (html.match(/id="feedurl"[^>]*value="([^"]+)"/) || [])[1];
  if (!browse) return null;
  return {
    browse: browse.replace(/&amp;/g, "&"),
    feed: feed ? feed.replace(/&amp;/g, "&") : "",
  };
}

/** The old shared key, kept only to prove it no longer works. */
function oldSharedKey() {
  const file = join(PROJECT, ".secrets.local.json");
  if (existsSync(file)) {
    try {
      const saved = JSON.parse(readFileSync(file, "utf8"));
      if (saved && saved.SHARED_KEY) return saved.SHARED_KEY.trim();
    } catch {
      /* ignore */
    }
  }
  return "";
}

/** The admin password, so the test can open the admin page. */
function adminSecret() {
  const file = join(PROJECT, ".secrets.local.json");
  if (existsSync(file)) {
    try {
      const saved = JSON.parse(readFileSync(file, "utf8"));
      if (saved && saved.ADMIN_SECRET) return saved.ADMIN_SECRET.trim();
    } catch {
      /* ignore */
    }
  }
  return "";
}

const chromePath = findChrome();
if (!chromePath) {
  console.error("\n  No Chrome or Edge found. Set CHROME_PATH to a browser binary.\n");
  process.exitCode = 1;
}

const memberEmail = firstMemberEmail();
if (!memberEmail) {
  console.error("\n  No member to sign in as. Set MEMBER_EMAIL, or run:\n");
  console.error("     node members.mjs list\n");
  process.exitCode = 1;
}

const PORT = 9333;

/* ---------------------------------------------------------------- results */

let passed = 0;
let failed = 0;
function check(label, ok, detail = "") {
  if (ok) {
    passed++;
    console.log(`  ok   ${label}`);
  } else {
    failed++;
    console.log(`  FAIL ${label}${detail ? `  ${detail}` : ""}`);
  }
}

/* -------------------------------------------------------------- CDP client */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForJson(url, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch {
      /* not up yet */
    }
    await sleep(250);
  }
  throw new Error(`Chrome never answered ${url}`);
}

/** A very small CDP client over the built-in WebSocket. */
class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.listeners = [];
    ws.addEventListener("message", (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const fn of this.listeners) fn(msg.method, msg.params);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`${method} timed out`));
        }
      }, 30000);
    });
  }
  on(fn) {
    this.listeners.push(fn);
  }
}

async function main() {
  // --- the gate must be in per-member mode, and sign in like a member ---
  const health = await (await fetch(`${BASE}/api/health`)).json();
  check("the gate is in per-member mode", health.mode === "per-member",
    `mode=${health.mode}`);

  const old = oldSharedKey();
  if (old) {
    const res = await fetch(`${BASE}/feed.xml?k=${encodeURIComponent(old)}`);
    check("the old shared key no longer opens the feed", res.status === 403,
      `status=${res.status}`);
  }

  const links = await signIn(memberEmail);
  if (!links) {
    console.log(`  FAIL could not sign in as ${memberEmail}`);
    failed++;
    return;
  }
  const url = links.browse;
  check("signing in returns a personal link",
    url.includes("e=") && url.includes("t="), `url=${url}`);

  const feedRes = await fetch(links.feed);
  check("the personal feed link works", feedRes.status === 200,
    `status=${feedRes.status}`);

  const profile = mkdtempSync(join(tmpdir(), "sermon-live-"));
  const chrome = spawn(chromePath, [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-gpu",
    "--mute-audio",
    "--autoplay-policy=no-user-gesture-required",
    "--disable-dev-shm-usage",
    url,
  ]);
  chrome.on("error", () => {});

  let cdp;
  try {
    const targets = await waitForJson(`http://127.0.0.1:${PORT}/json/list`);
    const page = targets.find((t) => t.type === "page");
    if (!page) throw new Error("no page target");

    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });
    cdp = new CDP(ws);

    // Record every audio request the page makes, with its status.
    const audioResponses = [];
    const audioRequests = [];
    cdp.on((method, params) => {
      if (method === "Network.responseReceived" && params.response.url.includes("/audio/")) {
        audioResponses.push({
          status: params.response.status,
          range: params.response.headers["content-range"] ||
            params.response.headers["Content-Range"] || "",
        });
      }
      if (method === "Network.requestWillBeSent" && params.request.url.includes("/audio/")) {
        audioRequests.push(params.request.headers["Range"] ||
          params.request.headers["range"] || "(no range)");
      }
    });

    await cdp.send("Network.enable");
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");

    // Let the page settle.
    await sleep(3000);

    const evalJs = async (expression) => {
      const res = await cdp.send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (res.exceptionDetails) {
        throw new Error(res.exceptionDetails.text || "evaluate failed");
      }
      return res.result.value;
    };

    // --- 1. the archive page ---
    const pageInfo = await evalJs(`(() => {
      const audios = document.querySelectorAll('audio');
      const anchors = Array.from(document.querySelectorAll('a'));
      return {
        title: document.title,
        audios: audios.length,
        signInForm: Boolean(document.querySelector('input[name="email"]')),
        src: audios[0] ? audios[0].getAttribute('src') : null,
        downloadLinks: document.querySelectorAll('a[download]').length,
        downloadText: anchors.filter(a => /^\\s*download\\s*$/i.test(a.textContent || '')).length,
        playersWithDownloadButton: Array.from(audios).filter(
          a => !/nodownload/i.test(a.getAttribute('controlslist') || '')
        ).length,
      };
    })()`);
    check("the member link opens the archive, not a sign-in form",
      pageInfo.audios > 0 && pageInfo.signInForm === false,
      `audios=${pageInfo.audios} signInForm=${pageInfo.signInForm}`);
    check("there is no download link on the page",
      pageInfo.downloadLinks === 0 && pageInfo.downloadText === 0,
      `downloadAttrs=${pageInfo.downloadLinks} downloadText=${pageInfo.downloadText}`);
    check("no player shows the browser's own download button",
      pageInfo.playersWithDownloadButton === 0,
      `playersWithDownload=${pageInfo.playersWithDownloadButton}`);
    check("the archive lists the sermons with play buttons",
      pageInfo.audios > 0, `audios=${pageInfo.audios}`);
    check("every player points at the gated Worker",
      Boolean(pageInfo.src && pageInfo.src.startsWith(BASE + "/audio/")),
      `src=${pageInfo.src}`);

    // --- 2. it really plays ---
    await evalJs(`(() => {
      const a = document.querySelectorAll('audio')[0];
      a.muted = false;
      a.play();
      return true;
    })()`);
    await sleep(5000);
    const playing = await evalJs(`(() => {
      const a = document.querySelectorAll('audio')[0];
      return {
        time: a.currentTime,
        paused: a.paused,
        readyState: a.readyState,
        duration: a.duration,
        error: a.error ? a.error.code : null,
      };
    })()`);
    check("the audio decodes and plays", playing.time > 0 && playing.paused === false,
      `currentTime=${playing.time} paused=${playing.paused} error=${playing.error}`);
    check("the browser knows how long the sermon is",
      Number.isFinite(playing.duration) && playing.duration > 0,
      `duration=${playing.duration}`);

    // --- 3. seeking ---
    // Pause first, so the clock does not run on while the check is made.
    const seekTarget = Math.min(60, Math.max(5, Math.floor((playing.duration || 120) / 2)));
    await evalJs(`(() => {
      const a = document.querySelectorAll('audio')[0];
      a.pause();
      a.currentTime = ${seekTarget};
      return true;
    })()`);
    await sleep(4000);
    const seeked = await evalJs(`(() => {
      const a = document.querySelectorAll('audio')[0];
      return {
        time: a.currentTime,
        seekable: a.seekable.length ? a.seekable.end(0) : 0,
        paused: a.paused,
      };
    })()`);
    check("the seek bar moves to where it was dragged",
      Math.abs(seeked.time - seekTarget) < 3,
      `asked for ${seekTarget}s, got ${seeked.time}s`);

    // --- 4. the Range requests, asked for directly ---
    // The browser above proves seeking works. These two calls check the
    // server's answers precisely, from a real browser, against the live
    // Worker: a partial request must be 206 with a Content-Range, and a
    // range past the end of the file must be 416 - never a 500.
    const playbackResponses = audioResponses.length;
    const rangeChecks = await evalJs(`(async () => {
      const src = document.querySelectorAll('audio')[0].currentSrc;
      const partial = await fetch(src, { headers: { Range: 'bytes=0-1023' } });
      const partialBody = await partial.arrayBuffer();
      const past = await fetch(src, { headers: { Range: 'bytes=999999999-' } });
      return {
        partialStatus: partial.status,
        contentRange: partial.headers.get('content-range') || '',
        partialBytes: partialBody.byteLength,
        disposition: partial.headers.get('content-disposition') || '',
        pastStatus: past.status,
        pastRange: past.headers.get('content-range') || '',
      };
    })()`);
    check("a partial request answers 206",
      rangeChecks.partialStatus === 206, `status=${rangeChecks.partialStatus}`);
    check("the 206 says which bytes it sent",
      /^bytes 0-1023\/\d+$/.test(rangeChecks.contentRange),
      `content-range=${rangeChecks.contentRange}`);
    check("the 206 sent only the bytes asked for",
      rangeChecks.partialBytes === 1024, `bytes=${rangeChecks.partialBytes}`);
    check("a range past the end of the file is 416, not a 500",
      rangeChecks.pastStatus === 416, `status=${rangeChecks.pastStatus}`);
    check("the 416 says how big the file really is",
      /^bytes \*\/\d+$/.test(rangeChecks.pastRange),
      `content-range=${rangeChecks.pastRange}`);
    check("the audio is served inline, never as an attachment",
      /^inline/i.test(rangeChecks.disposition),
      `content-disposition=${rangeChecks.disposition}`);

    // Only the requests the player itself made - the deliberate 416 probe
    // above is expected and is not a failure.
    const playback = audioResponses.slice(0, playbackResponses);
    const errors = playback.filter((r) => r.status >= 400);
    check("no audio request failed while playing", errors.length === 0,
      `failures=${errors.map((e) => e.status).join(",")}`);
    console.log(`\n  (browser made ${playback.length} audio request(s) while playing; ` +
      `ranges asked for: ${audioRequests.join(", ") || "none"})`);
  } finally {
    try { if (cdp) cdp.ws.close(); } catch { /* ignore */ }
    chrome.kill();
    await sleep(500);
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  // --- 5. the admin page, on the live site ---------------------------------
  // The admin page shows every member and their own links. It is the one
  // place the church can see the whole list at once.
  const secret = adminSecret();
  if (secret) {
    const anon = await fetch(`${BASE}/admin`);
    const anonHtml = await anon.text();
    check("the admin page asks for a password",
      anon.status === 200 && anonHtml.includes('name="secret"'),
      `status=${anon.status}`);
    check("the admin page shows no member before signing in",
      !anonHtml.includes("@gmail.com"), "a member email leaked");

    const wrong = await fetch(`${BASE}/admin`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "action=signin&secret=wrong-password",
      redirect: "manual",
    });
    check("the admin page refuses a wrong password", wrong.status === 401,
      `status=${wrong.status}`);

    const signedIn = await fetch(`${BASE}/admin`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: `action=signin&secret=${encodeURIComponent(secret)}`,
      redirect: "manual",
    });
    const setCookie = signedIn.headers.get("set-cookie") || "";
    check("the admin page accepts the right password", signedIn.status === 302,
      `status=${signedIn.status}`);
    check("the admin session cookie is HttpOnly and Secure",
      setCookie.includes("HttpOnly") && setCookie.includes("Secure"),
      `set-cookie=${setCookie.slice(0, 60)}`);

    const cookie = setCookie.split(";")[0];
    const dash = await fetch(`${BASE}/admin`, { headers: { cookie } });
    const dashHtml = await dash.text();
    check("the admin dashboard loads", dash.status === 200, `status=${dash.status}`);
    check("the dashboard lists every member",
      memberEmail && dashHtml.includes(memberEmail),
      `missing ${memberEmail}`);
    check("the dashboard shows each member's own link",
      dashHtml.includes("/feed.xml?e="), "no per-member feed link on the page");

    // The link it prints must actually work.
    const shown = /id="f-[^"]*" readonly value="([^"]+)"/.exec(dashHtml);
    check("the dashboard prints a feed link", shown !== null);
    if (shown) {
      const link = shown[1].replace(/&amp;/g, "&");
      const feed = await fetch(link);
      check("the link from the dashboard opens the feed", feed.status === 200,
        `status=${feed.status}`);
    }
  } else {
    console.log("  (no ADMIN_SECRET in .secrets.local.json - skipping the admin page checks)");
  }

  console.log(`\n  ${passed} passed, ${failed} failed\n`);
  process.exitCode = failed ? 1 : 0;
}

main().catch((err) => {
  console.error("\n  The browser test could not run:", err.message, "\n");
  process.exitCode = 1;
});
