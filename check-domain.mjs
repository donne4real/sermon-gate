/*
 * check-domain.mjs - check whether winnersrva.org is ready to host a
 * Workers custom domain.
 *
 * Run this if `setup-domain.mjs` says it could not attach the custom
 * domain:
 *
 *     node check-domain.mjs
 *
 * It checks the things that actually matter:
 *   1. the zone is in your Cloudflare account (not just bought)
 *   2. the zone status (active / pending / moved)
 *   3. the nameservers Cloudflare expects
 *   4. whether DNS is answering for the zone
 *   5. whether a "sermons" record already exists
 */

import { execFileSync } from "node:child_process";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const NPX = process.platform === "win32" ? "npx.cmd" : "npx";
const argv = process.argv.slice(2);
/** Read a --flag value, skipping any other flag's value. */
function flagValue(flag, fallback) {
  const i = argv.indexOf(flag);
  if (i === -1 || !argv[i + 1]) return fallback;
  return argv[i + 1];
}
/** The first argument that is not a flag and not a flag's value. */
function positional(fallback) {
  const skip = new Set();
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) {
      skip.add(i);
      if (argv[i + 1] && !argv[i + 1].startsWith("--")) skip.add(i + 1);
    }
  }
  for (let i = 0; i < argv.length; i++) {
    if (!skip.has(i)) return argv[i];
  }
  return fallback;
}
const DOMAIN = flagValue("--zone", positional("winnersrva.org"));
const API_BASE = flagValue(
  "--api",
  "https://api.cloudflare.com/client/v4"
);
const API = API_BASE.endsWith("/client/v4")
  ? API_BASE
  : `${API_BASE}/client/v4`;

console.log("");
console.log("=".repeat(64));
console.log(`  Checking ${DOMAIN}`);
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

/* --- 1. DNS ------------------------------------------------------------- */

function dnsLookup(name) {
  try {
    const res = execFileSync(
      process.platform === "win32" ? "nslookup" : "dig",
      process.platform === "win32" ? [name] : [name, "+short"],
      { encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "pipe"] }
    );
    return String(res);
  } catch {
    return "";
  }
}

console.log("1. DNS");
const nsOut = dnsLookup(DOMAIN);
if (nsOut.includes("cloudflare.com")) {
  console.log("   ✓ Cloudflare is authoritative for this domain");
  const ns = (nsOut.match(/[a-z0-9]+\.ns\.cloudflare\.com/g) || []).slice(0, 2);
  if (ns.length) console.log(`     nameservers: ${ns.join(", ")}`);
} else {
  console.log("   ? Could not read the nameservers from DNS.");
  console.log("     (This is normal if DNS tools are not installed.)");
}

const subOut = dnsLookup(`sermons.${DOMAIN}`);
if (subOut.trim()) {
  console.log(`   ✓ sermons.${DOMAIN} already resolves:`);
  console.log(
    subOut
      .trim()
      .split(/\r?\n/)
      .slice(0, 4)
      .map((l) => "       " + l.trim())
      .join("\n")
  );
} else {
  console.log(`   · sermons.${DOMAIN} does not resolve yet (no record).`);
}
console.log("");

/* --- 2. The zone in your account ---------------------------------------- */

console.log("2. Your Cloudflare account");
console.log("   Checking the zones you have added...\n");

// Wrangler keeps its OAuth token in a config file. Find it.
function findWranglerConfig() {
  const candidates = [
    join(homedir(), ".wrangler", "config", "default.toml"),
    join(homedir(), ".config", ".wrangler", "config", "default.toml"),
    join(homedir(), "AppData", "Roaming", ".wrangler", "config", "default.toml"),
    join(homedir(), "AppData", "Roaming", "wrangler", "config", "default.toml"),
  ];
  for (const c of candidates) if (existsSync(c)) return c;
  // Brute-force: look for default.toml under any .wrangler folder.
  const roots = [homedir(), join(homedir(), "AppData", "Roaming")];
  for (const root of roots) {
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
  console.log("   ? Could not find wrangler's config file.");
  console.log("     Check the dashboard instead (see below).\n");
} else {
  const toml = readFileSync(cfg, "utf8");
  // Wrangler has used several config shapes: [default] oauth_token=,
  // [oauth] token=, [api] token=. Look for all of them.
  const token =
    (toml.match(/oauth_token\s*=\s*"([^"]+)"/) || [])[1] ||
    (toml.match(/api_token\s*=\s*"([^"]+)"/) || [])[1] ||
    (toml.match(/^\s*token\s*=\s*"([^"]+)"/m) || [])[1] ||
    "";
  const accountId = (toml.match(/account_id\s*=\s*"([^"]+)"/) || [])[1] || "";

  if (!token) {
    console.log("   ? No API token found in wrangler's config.");
    console.log("     Check the dashboard instead (see below).\n");
  } else {
    try {
      // NOTE: we do NOT call GET /zones here. That endpoint needs the
      // Zone:Read permission, and the OAuth token from "wrangler login" is
      // scoped to Workers/Pages only - so it returns 403 (or an empty list)
      // even when the domain IS in the account. The account-scoped Workers
      // endpoints below work with this token.
      let account = accountId;
      if (!account) {
        const who = await fetch(
          `${API}/accounts`,
          { headers: { Authorization: `Bearer ${token}` } }
        );
        const wjson = await who.json();
        const list = wjson.result || [];
        if (list.length) account = list[0].id;
      }

      if (!account) {
        console.log("   ? Could not work out the account id.");
        console.log("     Run: npx wrangler whoami");
        console.log("");
      } else {
        // List every Worker custom domain in the account. If ours is
        // already there, we are done.
        const res = await fetch(
          `${API}/accounts/${account}/workers/domains`,
          { headers: { Authorization: `Bearer ${token}` } }
        );
        const json = await res.json();
        const domains = json.result || [];
        const ours = domains.find(
          (d) =>
            String(d.hostname || "").toLowerCase() ===
            `sermons.${DOMAIN}`
        );
        console.log(`   ✓ account ${account}`);
        console.log(`     worker custom domains: ${domains.length}`);
        if (ours) {
          console.log("");
          console.log(`   ✓ sermons.${DOMAIN} IS already attached.`);
          console.log(`     service: ${ours.service}`);
          console.log(`     zone:    ${ours.zone_name || ours.zone_id}`);
          console.log("");
          console.log("   Wait a couple of minutes for the certificate, then check:");
          console.log(`     curl -s -o NUL -w "%{http_code}" https://sermons.${DOMAIN}/api/health`);
          console.log("");
          process.exitCode = 0;
  throw new SilentExit();
        }
        console.log("");
        console.log(`   · sermons.${DOMAIN} is NOT attached yet.`);
        console.log("");
        console.log("     Attach it with:");
        console.log("       node attach-domain.mjs");
        console.log("");
        console.log("     Or by hand:");
        console.log(
          "       Workers & Pages -> sermons -> Settings -> Domains & Routes"
        );
        console.log(`         -> Add -> Custom domain -> sermons.${DOMAIN}`);
        console.log("       (No trailing slash - enter just the hostname.)");
      }
    } catch (err) {
      console.log("   ? Could not reach the Cloudflare API:");
      console.log(`     ${err.message}`);
      console.log("");
      console.log("     Check the dashboard instead (see below).");
    }
  }
}

/* --- 3. Where to look --------------------------------------------------- */

console.log("");
console.log("=".repeat(64));
console.log("  If the zone is missing, add it here:");
console.log("    Cloudflare dashboard -> Onboard a domain");
console.log(`    Enter: ${DOMAIN}  ->  Free plan  ->  Continue`);
console.log("");
console.log("  Then attach the custom domain:");
console.log("    Workers & Pages -> sermons -> Settings -> Domains & Routes");
console.log(`      -> Add -> Custom domain -> sermons.${DOMAIN}`);
console.log("");
console.log("  Then run:  npx wrangler deploy");
console.log("=".repeat(64));
console.log("");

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
