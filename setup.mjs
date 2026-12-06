#!/usr/bin/env node
/**
 * setup.mjs — one-time setup for the sermons feed Worker.
 *
 * Walks through:
 *   1. wrangler login (if needed)
 *   2. create the KV namespace, write its id back into wrangler.toml
 *   3. create the FEED_SECRET and ADMIN_SECRET
 *   4. deploy the Worker
 *   5. print the PUBLIC_BASE to paste back into wrangler.toml
 *
 * Run:  node setup.mjs
 */

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { randomBytes } from "node:crypto";

const WRANGLER = "wrangler.toml";
const KV_BINDING = "MEMBERS";

/**
 * On Windows, "npx" is really "npx.cmd". execFileSync cannot spawn a .cmd
 * file without a shell, so it fails with "spawnSync npx ENOENT". Use a shell
 * on Windows; keep the direct spawn everywhere else.
 */
const IS_WINDOWS = process.platform === "win32";
const NPX = IS_WINDOWS ? "npx.cmd" : "npx";

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    encoding: "utf8",
    stdio: opts.quiet ? ["ignore", "pipe", "pipe"] : "inherit",
    shell: IS_WINDOWS && cmd === NPX,
  });
}

/**
 * Run a wrangler command.
 *
 * opts.quiet     - capture output instead of showing it
 * opts.allowFail - return "" instead of exiting when the command fails
 */
function wrangler(args, opts = {}) {
  try {
    return run(NPX, ["wrangler", ...args], opts);
  } catch (err) {
    if (opts.allowFail) return "";
    console.error("\nCommand failed:", err.stderr || err.message);
    // Throw rather than exit, so the caller can handle it.
    const failure = new Error("wrangler failed");
    failure.silent = true;
    throw failure;
  }
}

function randomSecret(bytes = 32) {
  return randomBytes(bytes).toString("base64url");
}

console.log(`
sermons setup
=================
`);

// --- 0a. refuse to run over a project that is already set up ---------------
// This script generates BRAND NEW secrets. Running it on a project that is
// already live would replace the signing keys and lock every member out -
// and put a shared key back on a Worker that is in per-member mode.
{
  const doneMarker = ".secrets.local.json";
  if (existsSync(doneMarker)) {
    console.log("\n  This project is already set up.");
    console.log("");
    console.log("  setup.mjs generates brand new secrets, which would lock every");
    console.log("  member out and undo anything you have done since. It is only");
    console.log("  for a brand new project.");
    console.log("");
    console.log("  For an existing project use:");
    console.log("     node setup-domain.mjs   (safe to re-run)");
    console.log("     node finish.mjs         (deploy)");
    console.log("");
    process.exit(1);
  }
}

// --- 0. sanity check -----------------------------------------------------
const nodeMajor = Number(process.versions.node.split(".")[0]);
if (nodeMajor < 18) {
  console.error(
    `Node.js ${process.versions.node} is too old. This needs Node 18 or newer.\n` +
      "Download the current LTS from https://nodejs.org and run this again."
  );
  process.exit(1);
}

// --- 1. login ------------------------------------------------------------
// "wrangler whoami" succeeds when the machine is already authenticated, so
// there is no need to make the user log in again on every run.
console.log("1. Checking your Cloudflare login...");
const whoami = wrangler(["whoami"], { quiet: true, allowFail: true });
if (whoami && whoami.trim()) {
  console.log("   ✓ already logged in to Cloudflare\n");
} else {
  console.log("   logging in (a browser tab will open)...");
  console.log("   (if nothing opens, run: npx wrangler login)\n");
  try {
    wrangler(["login"], { quiet: true });
  } catch {
    // wrangler printed the reason already.
    process.exit(1);
  }
  console.log("   ✓ logged in\n");
}

// --- 2. KV namespace -----------------------------------------------------
// Wrangler 4 has no --json on the kv namespace commands, and
// "--update-config" does not reliably write back into a wrangler.toml that
// already contains the binding. So we do it explicitly:
//   1. if wrangler.toml already has a real id, reuse it
//   2. otherwise create a namespace with a title we can find again
//   3. read its id back out of "wrangler kv namespace list"
//   4. write the id into wrangler.toml ourselves
console.log("2. Creating the members list store (KV)...");
const kvName = "sermon-gate-members";

/** True if this looks like a real KV namespace id (32 hex characters). */
function isRealKvId(id) {
  return typeof id === "string" && /^[0-9a-f]{32}$/i.test(id);
}

/**
 * Read the id wrangler recorded for our KV binding.
 *
 * The placeholder in the shipped wrangler.toml is NOT a real id, so it must
 * be rejected - otherwise the script would treat the config as already
 * configured and skip creating the namespace.
 */
function readKvIdFromConfig() {
  if (!existsSync(WRANGLER)) return null;
  const toml = readFileSync(WRANGLER, "utf8");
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
 */
function findKvIdByTitle(title) {
  const out = wrangler(["kv", "namespace", "list"], {
    quiet: true,
    allowFail: true,
  });
  if (!out) return null;
  // Look for a line containing the title, then take the first 32-hex id
  // on that line.
  for (const line of out.split(/\r?\n/)) {
    // Split the table row on its vertical bars. The first cell is the
    // title, the second is the id.
    const cells = line.split(/[\u2502|]/).map((c) => c.trim()).filter(Boolean);
    if (cells.length < 2) continue;
    // Exact title match only - "sermon-gate-members-old" must not win
    // over "sermon-gate-members".
    if (cells[0] !== title) continue;
    if (isRealKvId(cells[1])) return cells[1];
    const id = line.match(/\b[0-9a-f]{32}\b/i);
    if (id) return id[0];
  }
  // Fall back: if only one namespace exists, take its id.
  const ids = out.match(/\b[0-9a-f]{32}\b/gi) || [];
  if (ids.length === 1) return ids[0];
  return null;
}

let kvId = readKvIdFromConfig();
if (kvId) {
  console.log(`   ✓ using the namespace already in wrangler.toml (${kvId})`);
} else {
  // Look for it first. A previous run may have created it but failed before
  // writing the id into wrangler.toml, and re-creating it fails with
  // "a KV namespace with the title ... already exists".
  kvId = findKvIdByTitle(kvName);
  if (kvId) {
    console.log(`   ✓ found the existing namespace ${kvName} (${kvId})`);
  } else {
    try {
      wrangler(
        ["kv", "namespace", "create", kvName, "--binding", KV_BINDING],
        { quiet: true }
      );
    } catch {
      // wrangler already explained what went wrong.
      process.exit(1);
    }
    kvId = findKvIdByTitle(kvName);
    if (!kvId) {
      console.error(
        "\nThe namespace was created but its id could not be read back.\n" +
          "Run:  npx wrangler kv namespace list\n" +
          "and paste the id into wrangler.toml under [[kv_namespaces]].\n"
      );
      process.exit(1);
    }
    console.log(`   ✓ created namespace ${kvName} (${kvId})`);
  }
}

// --- 3. secrets ----------------------------------------------------------
console.log("\n3. Creating secrets...");
const feedSecret = randomSecret();
const adminSecret = randomSecret();
// The shared key IS the link everyone uses. In shared mode it is what the
// portal hands out, and what every audio URL carries.
const sharedKey = randomSecret(24);

// `wrangler secret put` reads from stdin.
function setSecret(name, value) {
  const proc = execFileSync(NPX, ["wrangler", "secret", "put", name], {
    encoding: "utf8",
    input: value + "\n",
    stdio: ["pipe", "ignore", "pipe"],
    shell: IS_WINDOWS,
  });
  return proc;
}

try {
  setSecret("FEED_SECRET", feedSecret);
  console.log("   ✓ FEED_SECRET set");
  setSecret("ADMIN_SECRET", adminSecret);
  console.log("   ✓ ADMIN_SECRET set");
  setSecret("SHARED_KEY", sharedKey);
  console.log("   ✓ SHARED_KEY set");
} catch (err) {
  console.error("\nCould not set secrets automatically:", err.stderr || err.message);
  console.error(
    "Run these yourself:\n" +
      "  npx wrangler secret put FEED_SECRET\n" +
      "  npx wrangler secret put ADMIN_SECRET\n"
  );
  process.exit(1);
}

// Cloudflare never shows a secret's value again after it is set. Keep our own
// copy on disk, in a gitignored file, so the admin password and the shared key
// are not lost. Without this, the admin page would be unreachable.
{
  const secretsFile = ".secrets.local.json";
  writeFileSync(
    secretsFile,
    JSON.stringify(
      {
        mode: "shared",
        PUBLIC_BASE: "",
        FEED_SECRET: feedSecret,
        ADMIN_SECRET: adminSecret,
        SHARED_KEY: sharedKey,
      },
      null,
      2
    ),
    "utf8"
  );
  console.log("   ✓ saved a local copy to .secrets.local.json (gitignored)");
}

// --- 4. confirm the config points at the namespace -----------------------
// wrangler wrote the id itself when it created the namespace. If the config
// still has the placeholder (because the namespace already existed and
// wrangler did not touch the file), fill it in now.
let toml = readFileSync(WRANGLER, "utf8");
if (!isRealKvId(readKvIdFromConfig())) {
  // No real id in the config - write ours in.
  if (/id\s*=\s*"[^"]*"/.test(toml)) {
    toml = toml.replace(/(id\s*=\s*)"[^"]*"/, `$1"${kvId}"`);
  } else {
    // The binding has no id line at all - add one.
    toml = toml.replace(
      /(\[\[kv_namespaces\]\][\s\S]*?binding\s*=\s*"MEMBERS")/,
      `$1\nid = "${kvId}"`
    );
  }
  writeFileSync(WRANGLER, toml, "utf8");
  console.log("   ✓ wrangler.toml now points at the namespace");
} else {
  console.log("   ✓ wrangler.toml already points at the namespace");
}

// --- 5. deploy ------------------------------------------------------------
console.log("\n4. Deploying the Worker...");
wrangler(["deploy"]);
console.log("   ✓ deployed");

// --- 6. report ------------------------------------------------------------
console.log(`
================================================================
 NEXT STEPS
================================================================

 1. Copy the Worker URL printed above and put it into wrangler.toml:

        [vars]
        PUBLIC_BASE = "https://sermons.YOUR-SUBDOMAIN.workers.dev"

    then run:  npx wrangler deploy

    (If you want it to read https://sermons.winnersrva.workers.dev , the
     account subdomain must be changed to "winnersrva" in the dashboard:
     Workers & Pages > Change next to Your subdomain.
     That moves EVERY worker in the account - including bible-app.
     See README.md before you do it.)

 2. Add your first member:

        node members.mjs add you@example.com "Your Name"

 3. IMPORTANT — close the public r2.dev door:

    Dashboard > R2 > my-church-sermons > Settings > Public Development URL
    -> Disable

    Until you do this, anyone who already has the old feed URL can still
    download every sermon directly from R2, bypassing the gate entirely.

 4. Upload feed.xml + cover.jpg into the bucket (bucket root):

        npx wrangler r2 object put my-church-sermons/feed.xml --file feed.xml
        npx wrangler r2 object put my-church-sermons/cover.jpg --file cover.jpg

    (The audio files are already there under /audio/ .)

 5. Test it:

        curl https://sermons.YOUR-SUBDOMAIN.workers.dev/api/health

================================================================
`);
console.log("Your ADMIN_SECRET (for the API) — save this now, it is not stored anywhere:");
console.log(`   ${adminSecret}\n`);
console.log("The one link your members will all use (after you set PUBLIC_BASE):");
console.log(`   https://sermons.YOUR-SUBDOMAIN.workers.dev/feed.xml?k=${sharedKey}\n`);
console.log("Anyone with that link can listen. Share it only with registered members.\n");
