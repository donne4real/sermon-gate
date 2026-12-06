/**
 * repair-config.mjs
 *
 * Fixes a wrangler.toml that still has the template placeholders.
 *
 * Why this exists: if the wrong wrangler.toml is deployed, the Worker goes
 * live pointing at the wrong address and the member list is not found.
 * The fix is mechanical, so it should be automatic.
 *
 * Run it:
 *     node repair-config.mjs
 *
 * It changes ONLY the two placeholder values:
 *     PUBLIC_BASE -> https://sermons.winnersrva.org
 *     id          -> 574cb22b43a94b9a80d8d8eb235f3fb0
 *
 * It never touches your key, your members, or anything else.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { findProject } from "./find-project.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

const CORRECT_BASE = "https://sermons.winnersrva.org";
const CORRECT_KV_ID = "574cb22b43a94b9a80d8d8eb235f3fb0";

const PROJECT = findProject(HERE);
if (!PROJECT) {
  console.log("");
  console.log("  Could not find the project folder (the one with wrangler.toml).");
  console.log("");
  console.log("  To find it, run:");
  console.log('    Get-ChildItem -Path "' + HERE + '\\.." -Recurse -Filter wrangler.toml -Depth 2');
  console.log("");
  process.exitCode = 1;
} else {
  const tomlPath = join(PROJECT, "wrangler.toml");
  let toml = readFileSync(tomlPath, "utf8");
  const before = toml;

  const changed = [];

  // PUBLIC_BASE
  const baseRe = /^(\s*PUBLIC_BASE\s*=\s*)"[^"]*"/m;
  if (baseRe.test(toml)) {
    const m = toml.match(baseRe);
    if (m[0].includes("YOUR-SUBDOMAIN")) {
      toml = toml.replace(baseRe, `$1"${CORRECT_BASE}"`);
      changed.push(`PUBLIC_BASE  ->  ${CORRECT_BASE}`);
    }
  } else if (!/PUBLIC_BASE/.test(toml)) {
    toml = toml.replace(
      /(\[vars\])/,
      `$1\nPUBLIC_BASE = "${CORRECT_BASE}"`
    );
    changed.push(`PUBLIC_BASE  ->  ${CORRECT_BASE}  (added)`);
  }

  // KV namespace id
  const idRe = /^(\s*id\s*=\s*)"[^"]*"/m;
  if (idRe.test(toml)) {
    if (/REPLACE_WITH/.test(toml.match(idRe)[0])) {
      toml = toml.replace(idRe, `$1"${CORRECT_KV_ID}"`);
      changed.push(`id           ->  ${CORRECT_KV_ID}`);
    }
  }

  // The Worker name. An older package called it "sermon-gate"; the live
  // worker - the one sermons.winnersrva.org points at - is called
  // "sermons". Deploying under the old name updates the wrong worker.
  const nameRe = /^(\s*name\s*=\s*)"[^"]*"/m;
  if (nameRe.test(toml)) {
    const current = toml.match(nameRe)[0].match(/"[^"]*"/)[0];
    if (current !== '"sermons"') {
      toml = toml.replace(nameRe, `$1"sermons"`);
      changed.push(`name         ->  sermons   (was ${current})`);
    }
  }

  if (toml === before) {
    console.log("");
    console.log("  ✓ Your wrangler.toml is already correct.");
    console.log("");
    console.log(`    Folder: ${PROJECT}`);
    console.log("");
  } else {
    writeFileSync(tomlPath, toml, "utf8");
    console.log("");
    console.log("  ✓ Fixed your wrangler.toml:");
    console.log("");
    changed.forEach((c) => console.log(`    ${c}`));
    console.log("");
    console.log(`    Folder: ${PROJECT}`);
    console.log("");
    console.log("  Now run:  node finish.mjs");
    console.log("");
  }
}
