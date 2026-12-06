/*
 * attach-domain.mjs - attach sermons.winnersrva.org to the "sermons" Worker
 * as a Cloudflare Custom Domain, using the Cloudflare API directly.
 *
 * Use this when `wrangler deploy --domain` does not work, or when you want
 * to see exactly what the API says.
 *
 *     node attach-domain.mjs
 *     node attach-domain.mjs --zone winnersrva.org --host sermons.winnersrva.org
 *
 * What it does:
 *   1. finds your wrangler OAuth token
 *   2. finds the zone id for the domain
 *   3. checks whether the custom domain is already attached
 *   4. creates it (and creates the DNS record + certificate for you)
 *   5. verifies it
 *
 * A Custom Domain on a Worker is per-Worker: it does not touch any other
 * worker or site in the account.
 */

import { execFileSync } from "node:child_process";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));

const args = process.argv.slice(2);
function argValue(flag, fallback) {
  const i = args.indexOf(flag);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
}

const ZONE = argValue("--zone", "winnersrva.org").trim().toLowerCase();
const HOST = argValue("--host", `sermons.${ZONE}`).trim().toLowerCase();
const WORKER = argValue("--worker", "sermons").trim();

console.log("");
console.log("=".repeat(64));
console.log(`  Attaching ${HOST} to the "${WORKER}" Worker`);
console.log("=".repeat(64));
console.log("");

/**
 * Thrown to stop the script at a known point.
 *
 * We never call process.exit() directly: on Windows that can crash Node with
 * "Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)" when a pending
 * network handle (the fetch) is still closing. Setting process.exitCode and
 * letting Node exit on its own avoids it.
 */
class SilentExit extends Error {}

async function main() {

/* --- 1. Find the wrangler token ----------------------------------------- */

function findWranglerConfig() {
  const candidates = [
    join(homedir(), ".wrangler", "config", "default.toml"),
    join(homedir(), ".config", ".wrangler", "config", "default.toml"),
    join(homedir(), "AppData", "Roaming", ".wrangler", "config", "default.toml"),
    join(homedir(), "AppData", "Roaming", "wrangler", "config", "default.toml"),
  ];
  for (const c of candidates) if (existsSync(c)) return c;
  for (const root of [homedir(), join(homedir(), "AppData", "Roaming")]) {
    if (!existsSync(root)) continue;
    try {
      for (const dir of readdirSync(root)) {
        if (!dir.includes("wrangler")) continue;
        const p = join(root, dir, "config", "default.toml");
        if (existsSync(p)) return p;
      }
    } catch {
      /* ignore */
    }
  }
  return null;
}

const cfg = findWranglerConfig();
if (!cfg) {
  console.error("Could not find wrangler's config file.");
  console.error("Run `npx wrangler login` first, then try again.\n");
  process.exitCode = 1;
  throw new SilentExit();
}
const cfgToml = readFileSync(cfg, "utf8");
/**
 * Wrangler has used several config shapes over the years:
 *   [default]  oauth_token = "..."      (older wrangler)
 *   [oauth]    token = "..."            (wrangler 3.x+)
 *   [api]      token = "..."
 * Look for all of them.
 */
const TOKEN =
  (cfgToml.match(/oauth_token\s*=\s*"([^"]+)"/) || [])[1] ||
  (cfgToml.match(/api_token\s*=\s*"([^"]+)"/) || [])[1] ||
  (cfgToml.match(/^\s*token\s*=\s*"([^"]+)"/m) || [])[1] ||
  "";
if (!TOKEN) {
  console.error("No API token found in wrangler's config.");
  console.error("Run `npx wrangler login` first, then try again.\n");
  process.exitCode = 1;
  throw new SilentExit();
}
console.log(`✓ Found your Cloudflare credentials`);
console.log("");

// The base URL can be overridden for testing.
const API_BASE = argValue("--api", "https://api.cloudflare.com/client/v4");
const API = API_BASE.endsWith("/client/v4")
  ? API_BASE
  : `${API_BASE}/client/v4`;
const headers = {
  Authorization: `Bearer ${TOKEN}`,
  "Content-Type": "application/json",
};

async function api(path, options = {}) {
  const res = await fetch(`${API}${path}`, { headers, ...options });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* not json */
  }
  return { status: res.status, json };
}

function errorsOf(json) {
  if (!json || !json.errors) return [];
  return json.errors.map((e) => `${e.code}: ${e.message}`);
}

/* --- 2. Find the account id ---------------------------------------------- */

console.log("2. Finding your account...");

// The account id is in wrangler's config. We do NOT ask the API to list
// zones: GET /zones needs the Zone:Read permission, and the OAuth token
// that "wrangler login" creates is scoped to Workers/Pages only - so that
// call returns 403 (or an empty list) even when the domain IS in the
// account. Everything below uses account-scoped endpoints, which the token
// CAN call.
let ACCOUNT_ID =
  argValue("--account", "").trim() ||
  (cfgToml.match(/account_id\s*=\s*"([^"]+)"/) || [])[1] ||
  "";

// The config may nest it under a [default] section.
if (!ACCOUNT_ID) {
  const NPX = process.platform === "win32" ? "npx.cmd" : "npx";
  try {
    const out = execFileSync(NPX, ["wrangler", "whoami"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      shell: process.platform === "win32",
    });
    const m = String(out).match(/([0-9a-f]{32})/i);
    if (m) ACCOUNT_ID = m[1];
  } catch {
    /* fall through to the error below */
  }
}

if (!ACCOUNT_ID) {
  console.error("   ✗ Could not work out your Cloudflare account id.");
  console.error("");
  console.error("   Run `npx wrangler whoami` and copy the account id, then:");
  console.error("     node attach-domain.mjs --account <the id>");
  console.error("");
  process.exitCode = 1;
  throw new SilentExit();
}
console.log(`   ✓ account ${ACCOUNT_ID}`);
console.log("");

/* --- 3. Check whether it is already attached ----------------------------- */

console.log("3. Checking the Worker's custom domains...");
const dres = await api(
  `/accounts/${ACCOUNT_ID}/workers/domains?hostname=${encodeURIComponent(HOST)}`
);
const existing = (dres.json?.result || []).find(
  (d) => String(d.hostname || "").toLowerCase() === HOST
);
if (existing) {
  console.log(`   ✓ ${HOST} is ALREADY attached.`);
  console.log(`     service:  ${existing.service}`);
  console.log(`     zone:     ${existing.zone_name || existing.zone_id}`);
  console.log("");
  console.log("   Nothing to do. Wait a couple of minutes for the certificate,");
  console.log("   then check:");
  console.log(`     curl -s -o NUL -w "%{http_code}" https://${HOST}/api/health`);
  console.log("");
  process.exitCode = 0;
  throw new SilentExit();
}
console.log("   · not attached yet");
console.log("");

/* --- 4. Attach it -------------------------------------------------------- */

console.log(`4. Attaching ${HOST} ...`);
const cres = await api(`/accounts/${ACCOUNT_ID}/workers/domains`, {
  method: "PUT",
  body: JSON.stringify({
    hostname: HOST,
    service: WORKER,
    zone_name: ZONE,
    environment: "production",
    enabled: true,
  }),
});

if (cres.status >= 200 && cres.status < 300 && cres.json?.success !== false) {
  console.log("   ✓ attached");
  console.log("");
  console.log("   Cloudflare is creating the DNS record and the certificate.");
  console.log("   It can take a couple of minutes to go live.");
  console.log("");
  console.log("   Check it with:");
  console.log(`     curl -s -o NUL -w "%{http_code}" https://${HOST}/api/health`);
  console.log("");
} else {
  console.error("   ✗ The API refused it.");
  const errs = errorsOf(cres.json);
  if (errs.length) {
    errs.forEach((e) => console.error(`     ${e}`));
  } else {
    console.error(`     HTTP ${cres.status}`);
    console.error(`     ${JSON.stringify(cres.json).slice(0, 300)}`);
  }
  console.error("");
  console.error("   If this says the zone is not found or not active, wait for");
  console.error("   the zone to finish activating and run this again.");
  console.error("");
  console.error("   You can also attach it by hand:");
  console.error("     Workers & Pages -> sermons -> Settings -> Domains & Routes");
  console.error(`       -> Add -> Custom domain -> ${HOST}`);
  console.error("");
  process.exitCode = 1;
  throw new SilentExit();
}

} // end main

try {
  await main();
} catch (err) {
  if (!(err instanceof SilentExit)) {
    console.error("\nUnexpected error:");
    console.error(err && err.message ? err.message : err);
    process.exitCode = 1;
  }
}
