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
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { findProject } from "./find-project.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

// wrangler reads wrangler.toml from the CURRENT folder. Run this script
// from anywhere else and it talks to the WRONG namespace - and a read that
// silently comes back empty would wipe the member list on the next write.
// So always work in the project folder, wherever the script was started from.
const PROJECT = findProject(HERE);
if (PROJECT && PROJECT !== process.cwd()) {
  try {
    process.chdir(PROJECT);
  } catch {
    /* keep the current folder - the read guard will catch a wrong one */
  }
}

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

/**
 * Quote one argument for cmd.exe.
 *
 * Node hands a shell command to cmd.exe verbatim, so cmd.exe re-parses it
 * with its own rules and an argument containing a space would be split in
 * two. The temp file path is the one argument that can contain a space
 * (a Windows user name may have one), and a split path fails with a
 * confusing "file not found" from wrangler.
 *
 * Inside double quotes cmd.exe treats spaces, &, |, < and > as ordinary
 * characters, so quoting is enough.
 */
function cmdQuote(arg) {
  const s = String(arg);
  if (!/[\s"&|<>^()]/.test(s)) return s;
  return '"' + s.replace(/"/g, '""') + '"';
}

function wrangler(args, { allowFail = false } = {}) {
  try {
    if (IS_WINDOWS) {
      // Call cmd.exe directly instead of using execFileSync's "shell"
      // option, so the command line is built here and quoted properly.
      const command = [NPX, "wrangler", ...args].map(cmdQuote).join(" ");
      return execFileSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${command}"`], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        windowsVerbatimArguments: true,
      });
    }
    return execFileSync(NPX, ["wrangler", ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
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
    // Keep the reason so callers can tell "the key is not there yet" from
    // "the read failed".
    failure.detail = detail;
    throw failure;
  }
}

function readMembers() {
  // --text is required: without it wrangler returns the value base64-encoded
  // and the JSON below would not parse.
  //
  // A FAILED read must never be treated as "no members". Every change here
  // is a read-then-write, so an empty read followed by a write would replace
  // the whole member list with just the entry being added. The only safe
  // reading of "nothing came back" is "the key genuinely does not exist".
  let out;
  try {
    out = wrangler([
      "kv", "key", "get", `--binding=${BINDING}`, KEY, "--remote", "--text",
    ]);
  } catch (err) {
    const detail = (err && err.detail) || "";
    // 404 on the values URL means the key genuinely has no value yet - that is
    // the one failure that really does mean "no members". Everything else
    // (no such binding, not logged in, no network, wrong folder) is a real
    // failure and must stop the command before anything is written.
    if (/\b404\b/.test(detail)) return {};
    console.error("\n  Could not read the member list, so NOTHING was changed.\n");
    console.error("  Every change is a read-then-write, so a failed read would");
    console.error("  replace the whole list with a single entry. Check that");
    console.error("  wrangler is logged in, and that this is being run from the");
    console.error("  project folder (the one holding wrangler.toml).\n");
    process.exit(1);
  }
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

/** The public address of the Worker - wrangler.toml [vars] PUBLIC_BASE. */
function publicBase() {
  const fromEnv = (process.env.PUBLIC_BASE || "").replace(/\/+$/, "");
  if (fromEnv) return fromEnv;
  if (existsSync("wrangler.toml")) {
    const m = readFileSync("wrangler.toml", "utf8").match(
      /PUBLIC_BASE\s*=\s*"([^"]+)"/
    );
    if (m) return m[1].replace(/\/+$/, "");
  }
  return "";
}

/**
 * Is the Worker still in shared-key mode?
 *
 * In shared mode there is ONE secret URL and every member gets it. In
 * per-member mode each person gets a URL signed to their email, so one can
 * be revoked without touching the others. The Worker decides the mode from
 * whether the SHARED_KEY secret is set, so the CLI asks Cloudflare.
 */
function isSharedMode() {
  const out = wrangler(["secret", "list"], { allowFail: true });
  return /"name"\s*:\s*"SHARED_KEY"/.test(out || "");
}

/**
 * Ask the live Worker to sign a personal link for one member.
 *
 * The signing key is a Worker secret the CLI does not have, so the only way
 * to get a link is through the portal - exactly how a member gets it.
 */
async function personalLink(email, base) {
  try {
    const form = new FormData();
    form.set("email", email);
    const res = await fetch(`${base}/login`, { method: "POST", body: form });
    if (res.status !== 200) return null;
    const html = await res.text();
    const feed = (html.match(/id="feedurl"[^>]*value="([^"]+)"/) || [])[1];
    const browse = (html.match(/id="browseurl"[^>]*value="([^"]+)"/) || [])[1];
    if (!feed || !browse) return null;
    return {
      feed: feed.replace(/&amp;/g, "&"),
      browse: browse.replace(/&amp;/g, "&"),
    };
  } catch {
    return null;
  }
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

    // In per-member mode, hand them their own link straight away - that is
    // the whole point of it. In shared mode there is one link for everyone,
    // so "node members.mjs link" prints it.
    if (!isSharedMode()) {
      const base = publicBase();
      const link = base ? await personalLink(email, base) : null;
      console.log("");
      if (link) {
        console.log(`   ${email}'s own link (send them this one):`);
        console.log(`     browser      : ${link.browse}`);
        console.log(`     Pocket Casts : ${link.feed}`);
        console.log("");
        console.log("   It is signed to that email only. Removing them from the");
        console.log("   list kills it immediately.");
      } else {
        console.log("   Could not sign their link. Check the site is up, then run:");
        console.log("     node members.mjs link");
      }
      console.log("");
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
    // The public address is in wrangler.toml under [vars].
    let base = publicBase();

    // --- per-member mode: one link per person --------------------------
    if (!isSharedMode()) {
      console.log("");
      console.log("  ==========================================================");
      console.log("   ONE LINK PER MEMBER  -  give each person their own");
      console.log("  ==========================================================");
      console.log("");
      if (!base) {
        console.log("  Could not work out the address. PUBLIC_BASE is in");
        console.log("  wrangler.toml under [vars].\n");
        break;
      }
      console.log("  The Worker is in per-member mode. Every link is signed to");
      console.log("  one email address, so you can revoke one person without");
      console.log("  touching anybody else. Each member needs their own link.");
      console.log("");
      const roster = Object.entries(readMembers()).sort(([a], [b]) =>
        a.localeCompare(b)
      );
      for (const [email, meta] of roster) {
        const link = await personalLink(email, base);
        console.log(`   ${email}${meta && meta.name ? `  (${meta.name})` : ""}`);
        if (link) {
          console.log(`     browser : ${link.browse}`);
          console.log(`     Pocket Casts : ${link.feed}`);
        } else {
          console.log("     (could not sign in - is the site up?)");
        }
        console.log("");
      }
      console.log("  The browser link opens the sermons with play buttons.");
      console.log("  The Pocket Casts link is the one to paste into the app.");
      console.log("");
      break;
    }

    // --- shared mode: one link for everyone ----------------------------
    // SHARED_KEY comes from the local copy that setup-domain.mjs saved,
    // because Cloudflare NEVER shows a secret's value again after it is set.
    let key = (process.env.SHARED_KEY || "").trim();

    // The local copy written by setup-domain.mjs.
    const secretsFile = ".secrets.local.json";
    if (!key && existsSync(secretsFile)) {
      try {
        const saved = JSON.parse(readFileSync(secretsFile, "utf8"));
        if (saved && typeof saved.SHARED_KEY === "string") {
          key = saved.SHARED_KEY.trim();
          if (!base && saved.PUBLIC_BASE) {
            base = String(saved.PUBLIC_BASE).replace(/\/+$/, "");
          }
        }
      } catch {
        /* ignore a corrupt file */
      }
    }

    if (!key) {
      // Last resort: some wrangler versions do print the value.
      const out = wrangler(["secret", "list"], { allowFail: true });
      const m = out && out.match(/SHARED_KEY[^\n]*"?([A-Za-z0-9_\-]{16,})"?/);
      if (m) key = m[1];
    }

    if (!base || !key) {
      console.log("\nCould not work out the link automatically.\n");
      console.log("PUBLIC_BASE is in wrangler.toml under [vars].");
      console.log(
        "SHARED_KEY is a Worker secret. Cloudflare never shows its value again,"
      );
      console.log("so it is kept in a local file next to this script:\n");
      console.log("   .secrets.local.json\n");
      console.log("If that file is missing, re-run setup-domain.mjs - it will");
      console.log("reuse the key it already set rather than rotating it.");
      console.log("Or set it by hand:");
      console.log(
        "   $env:SHARED_KEY=\"<the key>\"; node members.mjs link\n"
      );
      break;
    }
    console.log("");
    console.log("  ==========================================================");
    console.log("   THE ONE LINK  -  give this to every registered member");
    console.log("  ==========================================================");
    console.log("");
    console.log(`   ${base}/?k=${key}`);
    console.log("");
    console.log("  Open this in a browser to see every sermon with a play button.");
    console.log("  That is the link to give members.");
    console.log("");
    console.log("  The secret part is everything after  ?k= :");
    console.log("");
    console.log(`      ${key}`);
    console.log("");
    console.log("  - Every member gets this exact same link.");
    console.log("  - Only people on your email list can obtain it from the portal.");
    console.log("  - Without the key, the feed and every audio file return 403.");
    console.log("  - It is saved in .secrets.local.json, because Cloudflare will");
    console.log("    never show it again.");
    console.log("");
    console.log("  To change it (locks out every saved link at once):");
    console.log("     npx wrangler secret put SHARED_KEY");
    console.log("");
    console.log("  For Pocket Casts, use the feed link instead:");
    console.log(`     ${base}/feed.xml?k=${key}`);
    console.log("");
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
