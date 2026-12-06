/*
 * ---------------------------------------------------------------------------
 * setup-domain.mjs
 *
 * One-shot setup for winnersrva.org. Run this AFTER you have:
 *   1. Bought winnersrva.org at Cloudflare Registrar
 *   2. Added the zone (Cloudflare dashboard > Onboard a domain > Free plan)
 *
 * What it does:
 *   1. Confirms you are logged in to Cloudflare
 *   2. Finds (or creates) the KV namespace for the member list
 *   3. Sets the FEED_SECRET / ADMIN_SECRET / SHARED_KEY secrets
 *   4. Attaches sermons.winnersrva.org as a CUSTOM DOMAIN on the "sermons" Worker
 *   5. Writes PUBLIC_BASE = https://sermons.winnersrva.org into wrangler.toml
 *   6. Sets workers_dev = false (so the raw workers.dev hostname is not a
 *      second door into the feed)
 *   7. Deploys the Worker
 *   8. Prints the one member link
 *
 * Usage:
 *   node setup-domain.mjs
 *   node setup-domain.mjs --domain winnersrva.org
 *
 * NOTE: step 4 (custom domain) requires the zone to be ACTIVE in Cloudflare.
 *       If it fails, wait a few minutes for the zone to finish activating and
 *       run it again - it is safe to re-run.
 * ---------------------------------------------------------------------------
*/

import { execFileSync } from "node:child_process";
import {
  readFileSync,
  writeFileSync,
  existsSync,
  chmodSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { findProject } from "./find-project.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const NPX = process.platform === "win32" ? "npx.cmd" : "npx";

/* ------------------------------------------------------------------ args */

const args = process.argv.slice(2);
function argValue(flag, fallback) {
  const i = args.indexOf(flag);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
}
const DOMAIN = argValue("--domain", "winnersrva.org").trim().toLowerCase();
const BASE = `https://sermons.${DOMAIN}`;
// Escape hatch: if you already know the KV namespace id, pass it and the
// script skips the lookup entirely:
//     node setup-domain.mjs --kv-id 8d1a2b3c4d5e6f7089abcdef12345678
const KV_ID_ARG = argValue("--kv-id", "").trim();

/* -------------------------------------------------------------- wrangler */

function wrangler(args, opts = {}) {
  const { allowFail = false, input = null, includeErr = false } = opts;
  try {
    const res = execFileSync(NPX, ["wrangler", ...args], {
      encoding: "utf8",
      input: input ?? undefined,
      stdio: input != null ? ["pipe", "pipe", "pipe"] : ["ignore", "pipe", "pipe"],
      shell: process.platform === "win32",
      maxBuffer: 10 * 1024 * 1024,
    });
    return res || "";
  } catch (err) {
    const out = (err.stdout || "").toString();
    const errOut = (err.stderr || "").toString();
    const msg = (out + errOut).trim() || String(err.message || err);
    if (allowFail) {
      // Still return whatever was printed - some wrangler commands print
      // useful output and then exit non-zero. includeErr merges stderr in
      // too, for commands that write their table there.
      return includeErr ? out + "\n" + errOut : out;
    }
    throw new Error(msg);
  }
}

/* ------------------------------------------------------------------ ui */

const line = "─".repeat(64);
console.log(`\n${line}`);
console.log(`  Winners Richmond sermons — domain setup`);
console.log(`  ${BASE}`);
console.log(`${line}\n`);

/* ------------------------------------------------- 1. authentication check */

console.log("1. Checking your Cloudflare login...");
let whoami = "";
try {
  whoami = wrangler(["whoami"], { allowFail: true });
} catch {
  whoami = "";
}
if (!/logged in|oauth|token|email|account/i.test(whoami)) {
  console.log("   logging in (a browser tab will open)...");
  wrangler(["login"], { allowFail: true });
  whoami = wrangler(["whoami"], { allowFail: true });
}
if (!/logged in|oauth|token|email|account/i.test(whoami)) {
  console.error("\n  Could not confirm a Cloudflare login.");
  console.error("  Run this manually first, then try again:");
  console.error("      npx wrangler login\n");
  process.exitCode = 1;
} else {
  console.log("   ✓ logged in to Cloudflare");
}

/* ------------------------------------------- 2. KV namespace for the members */

console.log("\n2. Finding the members list store (KV)...");

/** True if this looks like a real KV namespace id (32 hex characters). */
function isRealKvId(v) {
  return typeof v === "string" && /^[0-9a-f]{32}$/i.test(v.trim());
}

/**
 * Some wrangler versions print the namespace list as JSON rather than a
 * table:
 *   [{ "id": "574cb22b...", "title": "sermon-gate-members", ... }]
 * Parse that shape first - it is unambiguous.
 */
function idFromJson(text, title) {
  // Find the JSON array inside whatever else got printed.
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start === -1 || end === -1 || end < start) return null;
  let parsed;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    if (item.title !== title) continue;
    if (isRealKvId(item.id)) return item.id;
  }
  // Fall back: exactly one namespace in the account.
  if (parsed.length === 1 && isRealKvId(parsed[0]?.id)) return parsed[0].id;
  return null;
}

/**
 * Read the id wrangler already recorded for our KV binding.
 * The placeholder in the shipped wrangler.toml is NOT a real id, so it must
 * be rejected - otherwise the script would treat the config as already
 * configured and skip finding the namespace.
 */
function readKvIdFromConfig() {
  const block = toml.match(
    /\[\[kv_namespaces\]\][\s\S]*?binding\s*=\s*"MEMBERS"[\s\S]*?id\s*=\s*"([^"]+)"/
  );
  const id = block ? block[1] : null;
  return isRealKvId(id) ? id : null;
}

/**
 * Find a namespace id by its title, using "wrangler kv namespace list".
 * That command prints a table:
 *   | Title       | ID                   | Created                    |
 *   | my-namespace| e29b263ab50e42ce9b6 | 2024-01-01T00:00:00.000000 |
 *
 * The row STARTS with the vertical bar, so a naive split puts an empty
 * string in cell 0 and the title in cell 1. filter(Boolean) drops the empty
 * cells. The title must match EXACTLY, so "sermon-gate-members-old" can
 * never beat "sermon-gate-members".
 */
function findKvIdByTitle(title) {
  // Wrangler prints the table on stdout, but on some systems a warning line
  // goes to stderr - so try both, and check EACH result on its own.
  //
  // Each attempt is parsed separately: two JSON arrays concatenated into one
  // string is not valid JSON, so merging first then parsing silently fails.
  const outputs = [];
  for (const opts of [{ allowFail: true }, { allowFail: true, includeErr: true }]) {
    try {
      const out = wrangler(["kv", "namespace", "list"], opts);
      if (out && out.trim()) outputs.push(String(out));
    } catch {
      /* keep trying */
    }
  }
  if (outputs.length === 0) return null;

  // Some wrangler versions print JSON instead of a table:
  //   [{ "id": "574cb22b...", "title": "sermon-gate-members", ... }]
  for (const out of outputs) {
    const fromJson = idFromJson(out, title);
    if (fromJson) return fromJson;
  }

  const out = outputs[0];
  for (const line of out.split(/\r?\n/)) {
    const cells = line
      .split(/[\u2502|]/)
      .map((c) => c.trim())
      .filter(Boolean);
    if (cells.length < 2) continue;
    if (cells[0] !== title) continue;
    if (isRealKvId(cells[1])) return cells[1];
    const id = line.match(/\b[0-9a-f]{32}\b/i);
    if (id) return id[0];
  }
  // Fall back: if the account has exactly one namespace, take its id.
  const ids = out.match(/\b[0-9a-f]{32}\b/gi) || [];
  if (ids.length === 1) return ids[0];
  return null;
}

// The scripts may be run from the project folder OR from an update
// folder. Always work on the folder that actually holds wrangler.toml.
const PROJECT = findProject(HERE) || HERE;
const tomlPath = join(PROJECT, "wrangler.toml");
let toml = readFileSync(tomlPath, "utf8");

// Already in the config? Use it.
let kvId = readKvIdFromConfig();
if (KV_ID_ARG) {
  kvId = KV_ID_ARG;
  console.log(`   ✓ using the id you passed on the command line (${kvId})`);
} else if (kvId) {
  console.log(`   ✓ using the namespace already in wrangler.toml (${kvId})`);
} else {
  // Look for it first. A previous run may have created it but failed before
  // writing the id into wrangler.toml, and re-creating it fails with
  // "a KV namespace with the title ... already exists".
  kvId = findKvIdByTitle("sermon-gate-members");
  if (kvId) {
    console.log(`   ✓ found the existing namespace sermon-gate-members (${kvId})`);
  } else {
    console.log("   creating a new namespace...");
    try {
      wrangler([
        "kv",
        "namespace",
        "create",
        "sermon-gate-members",
        "--binding",
        "MEMBERS",
      ]);
    } catch (err) {
      // "already exists" is not a fatal problem - read it back instead.
      if (!/already exists/i.test(err.message)) throw err;
      console.log("   (it already exists - reading it back)");
    }
    kvId = findKvIdByTitle("sermon-gate-members");
    if (!kvId) {
      // Show what wrangler actually printed, so the problem is visible
      // instead of mysterious.
      const raw = wrangler(["kv", "namespace", "list"], { allowFail: true });
      console.error("\n   Could not read the namespace id.");
      if (raw && raw.trim()) {
        console.error("   Here is what wrangler printed:");
        console.error(
          String(raw)
            .split(/\r?\n/)
            .slice(0, 12)
            .map((l) => "       " + l)
            .join("\n")
        );
      } else {
        console.error("   (wrangler printed nothing at all)");
      }
      console.error("\n   Run this by hand and copy the id next to sermon-gate-members:");
      console.error("       npx wrangler kv namespace list");
      console.error("\n   Then paste it into wrangler.toml as:");
      console.error('       id = "<the id>"');
      console.error("   and run this script again.\n");
      process.exitCode = 1;
      // Stop here - deploying without a namespace id would break the Worker.
      process.exit(1);
    } else {
      console.log(`   ✓ created (${kvId})`);
    }
  }
}

/* --------------------------------------------- 3. write PUBLIC_BASE etc. */

if (kvId) {
  console.log("\n3. Writing the settings into wrangler.toml...");
  // The KV id lives inside the [[kv_namespaces]] block, so anchor on that
  // rather than matching the first `id =` in the file.
  toml = toml.replace(
    /(\[\[kv_namespaces\]\][\s\S]*?\bid\s*=\s*)"[^"]*"/,
    `$1"${kvId}"`
  );
  toml = toml.replace(/PUBLIC_BASE\s*=\s*"[^"]*"/, `PUBLIC_BASE = "${BASE}"`);

  // workers_dev = false closes the raw workers.dev route.
  // Match a REAL setting line (not a comment), so a commented-out mention
  // in the guidance block above cannot be edited by mistake.
  const wdPattern = /^([ \t]*workers_dev[ \t]*=[ \t]*)(\w+)[ \t]*$/m;
  if (wdPattern.test(toml)) {
    toml = toml.replace(wdPattern, "$1false");
  } else {
    toml += `\n# Close the raw workers.dev hostname - the custom domain is the only door.\nworkers_dev = false\n`;
  }
  writeFileSync(tomlPath, toml, "utf8");
  console.log(`   ✓ PUBLIC_BASE = "${BASE}"`);
  console.log("   ✓ workers_dev = false");
}

/* ------------------------------------------------------- 4. the secrets */

console.log("\n4. Setting the secrets...");

// Cloudflare NEVER shows a secret's value again after it is set - not via
// wrangler, not via the dashboard. So we keep our own copy on disk, in a
// gitignored file, purely so "node members.mjs link" can print the member
// URL later. Without it you would have to rotate the key by hand.
const SECRETS_FILE = join(PROJECT, ".secrets.local.json");
let saved = {};
if (existsSync(SECRETS_FILE)) {
  try {
    saved = JSON.parse(readFileSync(SECRETS_FILE, "utf8"));
  } catch {
    saved = {};
  }
}

const generated = {};
// In per-member mode there is NO shared key: each member gets a link signed
// to their own email, and removing them kills their access at once. That is
// the mode saved.mode = "per-member" selects. Re-running this script must
// not quietly put the shared key back and undo it.
const perMember = String(saved.mode || "").toLowerCase() === "per-member";
const secretsToSet = perMember
  ? ["FEED_SECRET", "ADMIN_SECRET"]
  : ["FEED_SECRET", "ADMIN_SECRET", "SHARED_KEY"];

// --- refuse to silently rotate a secret that is already live ---------------
// FEED_SECRET signs every member's token. If the Worker already has one but
// the local copy does not, setting a fresh one would lock every member out
// with no way back. Stop and say so, rather than doing it quietly.
//
// Pass --rotate-secrets to do it anyway. That is a deliberate choice, and
// it invalidates every link a member has already saved.
const rotateSecrets = args.includes("--rotate-secrets");
{
  const live = wrangler(["secret", "list"], { allowFail: true });
  for (const name of secretsToSet) {
    const liveHasIt = new RegExp(`"name"\\s*:\\s*"${name}"`).test(live || "");
    if (liveHasIt && !saved[name] && !rotateSecrets) {
      console.error(
        `\nSTOP: the Worker already has ${name}, but .secrets.local.json does not.\n` +
          `  Setting a new one would ${name === "FEED_SECRET" ? "lock every member out" : "change the admin password"}.\n` +
          `  Restore the old value into .secrets.local.json, or rotate it deliberately:\n` +
          `      node setup-domain.mjs --rotate-secrets\n`
      );
      process.exit(1);
    }
  }
}

for (const name of secretsToSet) {
  // Reuse the value we already generated, so re-running the script does not
  // silently break every link members already have.
  const value = saved[name] || randomBytes(32).toString("base64url");
  generated[name] = value;
  wrangler(["secret", "put", name], { input: value });
  console.log(`   ✓ ${name} set${saved[name] ? " (reused)" : ""}`);
}
if (perMember) {
  console.log("   ✓ SHARED_KEY left unset (per-member mode)");
}

// Write our local copy (gitignored - check .gitignore).
writeFileSync(
  SECRETS_FILE,
  JSON.stringify(
    {
      ...saved,
      ...generated,
      ...(perMember ? { mode: "per-member" } : {}),
      PUBLIC_BASE: BASE,
    },
    null,
    2
  ),
  "utf8"
);
try {
  chmodSync(SECRETS_FILE, 0o600);
} catch {
  /* Windows ignores POSIX modes */
}
console.log("   ✓ saved a local copy to .secrets.local.json (gitignored)");

/* --------------------------------------------- 5. attach the custom domain */

console.log("\n5. Attaching the custom domain to the Worker...");
console.log(`   adding ${BASE} ...`);
// "--domain" is the custom-domain flag (verified against `wrangler deploy
// --help`). The zone must be ACTIVE in Cloudflare for this to succeed.
const domainOut = wrangler(["deploy", "--domain", BASE], { allowFail: true });
const domainErr = wrangler(["deploy", "--domain", BASE], {
  allowFail: true,
  includeErr: true,
});
if (/Uploaded|Deployed|Total Upload/i.test(domainOut)) {
  console.log("   ✓ custom domain attached and deployed");
} else {
  console.log("   (could not attach automatically - use the dashboard, see below)");
  const interesting = String(domainErr || domainOut)
    .split("\n")
    .filter((l) => /error|fail|zone|domain|custom|not found|invalid/i.test(l))
    .slice(0, 8);
  if (interesting.length) {
    console.log(interesting.map((l) => "     " + l.trim()).join("\n"));
  }
}

/* ------------------------------------------------------------ 6. deploy */

console.log("\n6. Deploying...");
const deployOut = wrangler(["deploy"], { allowFail: true });
if (/Total Upload|Uploaded|Deployed/i.test(deployOut)) {
  console.log("   ✓ deployed");
} else {
  console.log("   (deploy output below)");
  console.log(deployOut.split("\n").slice(0, 12).map((l) => "     " + l).join("\n"));
}

/* ------------------------------------------------------------- summary */

console.log(`\n${line}`);
console.log("  DONE");
console.log(`${line}\n`);
console.log(`  Feed URL : ${BASE}/feed.xml`);
console.log(`  Health   : ${BASE}/api/health`);
console.log(`  Portal   : ${BASE}/`);
console.log(`\n  To get the member link:`);
console.log(`      node members.mjs add you@example.com "Your Name"`);
console.log(`      node members.mjs link`);
console.log(`\n  ⚠️  STILL TO DO - the R2 public door:`);
console.log(`      R2 -> my-church-sermons -> Settings -> Public Development URL -> Disable`);
console.log(`      Then confirm:`);
console.log(`      curl -o NUL -w "%{http_code}" https://pub-e0671bc100674681b486cc94de5cf8bf.r2.dev/feed.xml`);
console.log(`      (must be 403 or 404, NOT 200)`);
console.log(`\n  ⚠️  If the custom domain did not attach automatically, do it by hand:`);
console.log(`      Workers & Pages -> sermons -> Settings -> Domains & Routes`);
console.log(`        -> Add -> Custom domain -> ${BASE}`);
console.log(`      Then run: npx wrangler deploy`);
console.log(`\n`);
