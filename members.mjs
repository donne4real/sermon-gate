#!/usr/bin/env node
/**
 * members.mjs — manage the member allowlist.
 *
 * The list lives in Cloudflare KV under one key, as JSON:
 *   { "alice@example.com": { "name": "Alice", "added": "2026-11-23" } }
 *
 * Usage (from this folder, after `npx wrangler login`):
 *
 *   node members.mjs add alice@example.com ["Alice"]
 *   node members.mjs remove alice@example.com
 *   node members.mjs list
 *   node members.mjs import members.json
 *
 * `import` takes a JSON file that is either an array of emails or an object
 * of email -> { name } entries.
 *
 * It reads the current list via `wrangler kv key get`, merges the change,
 * and writes it back. Safe to run repeatedly.
 */

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const BINDING = process.env.KV_BINDING || "MEMBERS";
const KEY = "members";
// Put the scratch file in the OS temp dir. If this project sits in a synced
// folder (OneDrive), a stray file here would be uploaded - and wrangler's
// own state folder causes file-lock problems with sync clients.
const TMP = join(tmpdir(), `sermon-gate-members-${process.pid}.json`);

/**
 * On Windows "npx" is really "npx.cmd", which execFileSync cannot spawn
 * without a shell - it fails with "spawnSync npx ENOENT".
 */
const IS_WINDOWS = process.platform === "win32";
const NPX = IS_WINDOWS ? "npx.cmd" : "npx";

function wrangler(args, { allowFail = false } = {}) {
  try {
    return execFileSync(NPX, ["wrangler", ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      shell: IS_WINDOWS,
    });
  } catch (err) {
    if (allowFail) return "";
    const detail = (err.stderr || err.message || "").toString();
    console.error("\nCould not talk to Cloudflare.\n");
    if (/not logged in|login|oauth/i.test(detail)) {
      console.error("  You are not logged in to wrangler. Run:");
      console.error("      npx wrangler login\n");
    } else if (/CLOUDFLARE_API_TOKEN|non-interactive/i.test(detail)) {
      console.error("  wrangler cannot open a browser here. Log in first:");
      console.error("      npx wrangler login\n");
    } else {
      console.error("  " + detail.trim().split("\n").slice(-6).join("\n  ") + "\n");
    }
    // Throw rather than exit, so the caller's cleanup (finally) still runs.
    const failure = new Error("wrangler failed");
    failure.silent = true;
    throw failure;
  }
}

function readMembers() {
  // --text is required: without it wrangler returns the value base64-encoded
  // and the JSON below would not parse.
  const out = wrangler(
    ["kv", "key", "get", `--binding=${BINDING}`, KEY, "--remote", "--text"],
    { allowFail: true }
  );
  if (!out || !out.trim()) return {};
  try {
    return JSON.parse(out);
  } catch {
    console.error("Could not parse the stored member list. Check it with:");
    console.error(`  npx wrangler kv key get --binding=${BINDING} ${KEY} --remote`);
    process.exit(1);
  }
}

function writeMembers(members) {
  writeFileSync(TMP, JSON.stringify(members, null, 2), "utf8");
  try {
    wrangler(["kv", "key", "put", `--binding=${BINDING}`, KEY, `--path=${TMP}`, "--remote"]);
  } catch {
    // wrangler() already printed the reason. Fall through to the cleanup
    // below, then stop.
    process.exitCode = 1;
    return;
  } finally {
    // Always clean up, even when the upload failed - otherwise the scratch
    // file is left behind in the temp directory.
    try {
      unlinkSync(TMP);
    } catch {
      /* best effort */
    }
  }
  console.log(`✓ Saved ${Object.keys(members).length} member(s).`);
}

const [, , command, ...rest] = process.argv;

switch (command) {
  case "add": {
    const email = String(rest[0] || "").trim().toLowerCase();
    const name = (rest[1] || "").trim();
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      console.error("Usage: node members.mjs add <email> [\"Name\"]");
      process.exit(1);
    }
    const members = readMembers();
    if (members[email]) {
      console.log(`• ${email} was already on the list.`);
    } else {
      members[email] = { name, added: new Date().toISOString().slice(0, 10) };
      writeMembers(members);
      console.log(`✓ Added ${email}${name ? ` (${name})` : ""}`);
    }
    break;
  }

  case "remove": {
    const email = String(rest[0] || "").trim().toLowerCase();
    if (!email) {
      console.error("Usage: node members.mjs remove <email>");
      process.exit(1);
    }
    const members = readMembers();
    if (!members[email]) {
      console.log(`• ${email} was not on the list.`);
    } else {
      delete members[email];
      writeMembers(members);
      console.log(`✓ Removed ${email}. Their existing feed link stops working immediately.`);
    }
    break;
  }

  case "list": {
    const members = readMembers();
    const rows = Object.entries(members).sort(([a], [b]) => a.localeCompare(b));
    if (!rows.length) {
      console.log("No members yet.");
      break;
    }
    console.log(`\n${rows.length} member(s):\n`);
    for (const [email, meta] of rows) {
      console.log(
        `  ${email.padEnd(38)} ${(meta.name || "").padEnd(22)} ${meta.added || ""}`
      );
    }
    console.log("");
    break;
  }

  case "import": {
    const file = rest[0];
    if (!file || !existsSync(file)) {
      console.error("Usage: node members.mjs import <members.json>");
      process.exit(1);
    }
    const raw = JSON.parse(readFileSync(file, "utf8"));
    const members = readMembers();
    let added = 0;
    if (Array.isArray(raw)) {
      for (const item of raw) {
        const email = String(item).trim().toLowerCase();
        if (!email) continue;
        if (!members[email]) added++;
        members[email] = members[email] || {
          name: "",
          added: new Date().toISOString().slice(0, 10),
        };
      }
    } else {
      for (const [email, meta] of Object.entries(raw)) {
        const key = email.trim().toLowerCase();
        if (!members[key]) added++;
        members[key] = {
          name: (meta && meta.name) || "",
          added: (meta && meta.added) || new Date().toISOString().slice(0, 10),
        };
      }
    }
    writeMembers(members);
    console.log(`✓ Imported. ${added} new, ${Object.keys(members).length} total.`);
    break;
  }

  case "link": {
    // Show the one URL every member uses (simple mode).
    // PUBLIC_BASE comes from wrangler.toml; SHARED_KEY from the environment
    // or from `npx wrangler secret list`.
    let base = (process.env.PUBLIC_BASE || "").replace(/\/+$/, "");
    let key = process.env.SHARED_KEY || "";

    if (!base && existsSync("wrangler.toml")) {
      const toml = readFileSync("wrangler.toml", "utf8");
      const m = toml.match(/PUBLIC_BASE\s*=\s*"([^"]+)"/);
      if (m) base = m[1].replace(/\/+$/, "");
    }

    if (!key) {
      // Ask wrangler. `secret list` prints the values.
      const out = wrangler(["secret", "list"], { allowFail: true });
      const m = out && out.match(/SHARED_KEY[^\n]*"?([A-Za-z0-9_\-]{16,})"?/);
      if (m) key = m[1];
    }

    if (!base || !key) {
      console.log("\nCould not work out the link automatically.\n");
      console.log("PUBLIC_BASE is in wrangler.toml under [vars].");
      console.log("SHARED_KEY is a Worker secret - see it with:");
      console.log("   npx wrangler secret list\n");
      console.log("Or set both and run this again:");
      console.log("   PUBLIC_BASE=https://... SHARED_KEY=... node members.mjs link\n");
      break;
    }
    console.log("\nThe one link to give your registered members:\n");
    console.log(`   ${base}/feed.xml?k=${key}\n`);
    console.log("  - Everyone gets the SAME link.");
    console.log("  - The email list only decides who can obtain it from the portal.");
    console.log("  - Rotating it (npx wrangler secret put SHARED_KEY) invalidates");
    console.log("    the old one for everyone at once.\n");
    break;
  }

  default:
    console.log(`
Members CLI — manage who can listen.

  node members.mjs add <email> ["Name"]    Add someone
  node members.mjs remove <email>           Remove someone (their link dies at once)
  node members.mjs list                     Show everyone
  node members.mjs import <file.json>       Bulk add from a file
  node members.mjs link                     Show the one link members use
`);
}
