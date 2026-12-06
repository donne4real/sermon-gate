/*
 * check-archive.mjs
 *
 * Confirms that the browsable archive is wired into src/index.js.
 * Run this after any edit to the Worker source:
 *
 *     node check-archive.mjs
 *
 * It exits 0 if everything is in place, and 1 with an explanation if not.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { findProject } from "./find-project.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
// Check the project folder's source, whichever folder this is run from.
const PROJECT = findProject(HERE) || HERE;
const SRC = join(PROJECT, "src", "index.js");

const checks = [
  ["the archive route exists", /path === "\/archive"/],
  ["the archive page function exists", /async function archivePage\(/],
  ["the archive parses the feed", /function parseEpisodes\(/],
  ["dates are formatted", /function formatDate\(/],
  ["the portal links to the archive", /id="browse"/],
  ["audio URLs are percent-encoded", /encodeURIComponent\(seg\)/],
  ["audio files get their own signed token", /makeAudioToken\(env, email, e\.key\)/],
  ["the shared key is used in shared mode", /isSharedMode\(env\)/],
];

let src;
try {
  src = readFileSync(SRC, "utf8");
} catch {
  console.error("✗ Could not read src/index.js");
  process.exitCode = 1;
}

if (src) {
  let bad = 0;
  for (const [name, re] of checks) {
    const ok = re.test(src);
    console.log(ok ? `  ok   ${name}` : `  FAIL ${name}`);
    if (!ok) bad += 1;
  }
  if (bad === 0) {
    console.log("\n✓ The browsable archive is fully wired in.");
    console.log("  Deploy with: npx wrangler deploy");
  } else {
    console.error(`\n✗ ${bad} check(s) failed. The archive is not ready.`);
    process.exitCode = 1;
  }
}
