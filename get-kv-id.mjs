/*
 * get-kv-id.mjs - print the id of the members KV namespace.
 *
 * Run this if setup-domain.mjs says it cannot read the namespace id:
 *
 *     node get-kv-id.mjs
 *
 * It tries several ways of getting the id and prints whichever works.
 * If you already know the id you can skip this and run:
 *
 *     node setup-domain.mjs --kv-id <the id>
 */

import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const NPX = process.platform === "win32" ? "npx.cmd" : "npx";
const TITLE = "sermon-gate-members";

function isRealKvId(v) {
  return typeof v === "string" && /^[0-9a-f]{32}$/i.test(v.trim());
}

/**
 * Some wrangler versions print the namespace list as JSON:
 *   [{ "id": "574cb22b...", "title": "sermon-gate-members", ... }]
 */
function idFromJson(text) {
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
    if (item && item.title === TITLE && isRealKvId(item.id)) return item.id;
  }
  if (parsed.length === 1 && isRealKvId(parsed[0]?.id)) return parsed[0].id;
  return null;
}

/** Pull the id out of a wrangler table row. */
function idFromTable(text) {
  for (const line of String(text).split(/\r?\n/)) {
    const cells = line
      .split(/[\u2502|]/)
      .map((c) => c.trim())
      .filter(Boolean);
    if (cells.length >= 2 && cells[0] === TITLE && isRealKvId(cells[1])) {
      return cells[1];
    }
  }
  // Only one namespace in the account? Use it.
  const ids = String(text).match(/\b[0-9a-f]{32}\b/gi) || [];
  if (ids.length === 1) return ids[0];
  return null;
}

/* --- 1. Is it already in wrangler.toml? ---------------------------------- */
const tomlPath = join(HERE, "wrangler.toml");
if (existsSync(tomlPath)) {
  const toml = readFileSync(tomlPath, "utf8");
  const block = toml.match(
    /\[\[kv_namespaces\]\][\s\S]*?binding\s*=\s*"MEMBERS"[\s\S]*?id\s*=\s*"([^"]+)"/
  );
  if (block && isRealKvId(block[1])) {
    console.log("Found in wrangler.toml:");
    console.log("");
    console.log("   " + block[1]);
    console.log("");
    console.log("Nothing else to do - setup-domain.mjs will pick it up.");
    process.exit(0);
  }
}

/* --- 2. Ask wrangler, several ways -------------------------------------- */
const attempts = [
  { label: "npx wrangler kv namespace list", args: ["wrangler", "kv", "namespace", "list"] },
  {
    label: "npx wrangler kv namespace list (with --config)",
    args: ["wrangler", "kv", "namespace", "list", "--config", tomlPath],
  },
];

for (const attempt of attempts) {
  console.log("Trying: " + attempt.label + " ...");
  let stdout = "";
  let stderr = "";
  try {
    stdout = execFileSync(NPX, attempt.args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      shell: process.platform === "win32",
      maxBuffer: 10 * 1024 * 1024,
    });
  } catch (err) {
    stdout = (err.stdout || "").toString();
    stderr = (err.stderr || "").toString();
  }

  const id =
    idFromJson(stdout) ||
    idFromJson(stderr) ||
    idFromTable(stdout) ||
    idFromTable(stderr);
  if (id) {
    console.log("");
    console.log("  ✓ FOUND IT");
    console.log("");
    console.log("     " + id);
    console.log("");
    console.log("  Now run:");
    console.log("");
    console.log("     node setup-domain.mjs --kv-id " + id);
    console.log("");
    process.exit(0);
  }

  if (!stdout.trim() && !stderr.trim()) {
    console.log("   (no output at all)");
  } else {
    const shown = (stdout || stderr).split(/\r?\n/).slice(0, 10);
    console.log("   Output:");
    shown.forEach((l) => console.log("     " + l));
  }
}

/* --- 3. Last resort: the dashboard --------------------------------------- */
console.log("");
console.log("Could not read it automatically.");
console.log("");
console.log("Get it from the dashboard:");
console.log("  Cloudflare dashboard -> Workers & Pages -> KV -> Sermon-Gate-Members");
console.log("  (or Storage & Databases -> KV -> Namespace -> your namespace)");
console.log("");
console.log("Then run:");
console.log("");
console.log("  node setup-domain.mjs --kv-id <the id>");
console.log("");
