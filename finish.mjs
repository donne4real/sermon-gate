/*
 * finish.mjs - close the remaining doors and print the member link.
 *
 * Run this once the custom domain is live:
 *
 *     node finish.mjs
 *
 * It does three things:
 *
 *   1. Deploys with workers_dev = false, so the raw workers.dev hostname
 *      (sermons.<account>.workers.dev) stops answering. Right now that
 *      hostname still works and is a second door into the feed.
 *
 *   2. Checks whether the R2 public development URL is still open. If it
 *      is, it tells you exactly where to click - because that one is a
 *      genuine bypass and only you can close it (it is a dashboard
 *      setting, not something wrangler can do).
 *
 *   3. Prints the one link to give your members.
 *
 * It is safe to run more than once.
 */

import { execFileSync } from "node:child_process";
import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  copyFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const NPX = process.platform === "win32" ? "npx.cmd" : "npx";
const R2_PUBLIC = "https://pub-e0671bc100674681b486cc94de5cf8bf.r2.dev";
const CF_API = "https://api.cloudflare.com/client/v4";

/**
 * Close the raw workers.dev door.
 *
 * The raw `<worker>.<account>.workers.dev` hostname is a second door into
 * the feed - it answers without the custom domain, and the custom domain is
 * the one you actually publish. `workers_dev = false` in wrangler.toml is
 * supposed to close it, but a plain deploy leaves it open, so it is closed
 * here explicitly after every deploy and then checked.
 *
 * It uses the same credential wrangler already has, read through
 * `wrangler auth token` - no extra token to manage.
 */
async function closeWorkersDevDoor(scriptName) {
  let token = "";
  try {
    token = execFileSync(NPX, ["wrangler", "auth", "token"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      shell: process.platform === "win32",
      // Run in the project folder, like the deploy below, so it uses the
      // same wrangler.
      cwd: PROJECT,
    })
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^[A-Za-z0-9_\-.,]{40,}$/.test(l))
      .pop() || "";
  } catch {
    /* handled below */
  }
  if (!token) return { ok: false, why: "could not read the wrangler token" };

  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };

  let accountId = "";
  try {
    const res = await fetch(`${CF_API}/accounts`, { headers });
    const body = await res.json();
    const list = (body && body.result) || [];
    if (!list.length) return { ok: false, why: "no Cloudflare account found" };
    accountId = list[0].id;
  } catch (err) {
    return { ok: false, why: err.message };
  }

  // The account subdomain is what the raw hostname is built from.
  let subdomain = "";
  try {
    const res = await fetch(`${CF_API}/accounts/${accountId}/workers/subdomain`, { headers });
    const body = await res.json();
    subdomain = (body && body.result && body.result.subdomain) || "";
  } catch {
    /* the hostname check below is optional */
  }

  try {
    const res = await fetch(
      `${CF_API}/accounts/${accountId}/workers/scripts/${scriptName}/subdomain`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ enabled: false, previews_enabled: false }),
      }
    );
    const body = await res.json();
    if (!res.ok || !body.success) {
      const e = body && body.errors && body.errors[0];
      return { ok: false, why: (e && e.message) || `HTTP ${res.status}`, subdomain };
    }
    return { ok: true, subdomain };
  } catch (err) {
    return { ok: false, why: err.message, subdomain };
  }
}

// The scripts may be run from the project folder OR from the update
// folder. Always work on the folder that actually holds wrangler.toml.
import { findProject } from "./find-project.mjs";
const PROJECT = findProject(HERE);
if (!PROJECT) {
  console.log("");
  console.log("  Could not find the project folder (the one with wrangler.toml).");
  console.log("");
  console.log("  Looked next to this script, and in the parent folder.");
  console.log("  Unzip the whole package so wrangler.toml is there, then try again.");
  console.log("");
  process.exitCode = 1;
}

console.log("");
console.log("=".repeat(64));
console.log("  Finishing the setup");
console.log("=".repeat(64));
console.log("");

/* --- 1. Make sure the project has THIS source, then deploy -------------- */

// The script may be running from an update folder while the project folder
// still holds an older src/index.js. Deploying the project's copy would
// ship the old code. So copy this script's own source across first.
const mySrc = join(HERE, "src", "index.js");
const projectSrc = join(PROJECT, "src", "index.js");
if (existsSync(mySrc) && resolve(mySrc) !== resolve(projectSrc)) {
  try {
    mkdirSync(dirname(projectSrc), { recursive: true });
    copyFileSync(mySrc, projectSrc);
    console.log("   ✓ copied the new src/index.js into the project folder");
  } catch (err) {
    console.log(`   (could not copy src/index.js: ${err.message})`);
  }
}

console.log("1. Deploying with workers_dev = false...");
const tomlPath = join(PROJECT, "wrangler.toml");
let toml = readFileSync(tomlPath, "utf8");

/* --- 0. Refuse to deploy a placeholder config --------------------------- */

// A wrangler.toml that still has the template placeholders would deploy a
// broken Worker: the feed would point at the wrong address and the member
// list would not be found. Stop here and say exactly what to do.
const placeholderBase = /PUBLIC_BASE\s*=\s*"[^"]*YOUR-SUBDOMAIN[^"]*"/.test(toml);
const placeholderId = /id\s*=\s*"REPLACE_WITH[^"]*"/.test(toml);
const wrongName = !/^\s*name\s*=\s*"sermons"/m.test(toml);
if (placeholderBase || placeholderId || wrongName) {
  console.log("");
  console.log("  STOPPED - this wrangler.toml is still the untouched template.");
  console.log("");
  console.log(`    Folder: ${PROJECT}`);
  console.log("");
  if (placeholderBase) {
    console.log("    PUBLIC_BASE is still the placeholder. It must be:");
    console.log('      PUBLIC_BASE = "https://sermons.winnersrva.org"');
    console.log("");
  }
  if (placeholderId) {
    console.log("    The KV namespace id is still the placeholder. It must be:");
    console.log('      id = "574cb22b43a94b9a80d8d8eb235f3fb0"');
    console.log("");
  }
  if (wrongName) {
    console.log("    The Worker name is not \"sermons\". Deploying would update the");
    console.log("    WRONG worker - the one your custom domain does not point at.");
    console.log("    It must be:");
    console.log('      name = "sermons"');
    console.log("");
  }
  console.log("  Fix it with one command:");
  console.log("     node repair-config.mjs");
  console.log("");
  console.log("  (Your key is not touched. Nothing is deployed.)");
  console.log("");
  process.exitCode = 1;
  throw new Error("placeholder wrangler.toml");
}

const wdPattern = /^([ \t]*workers_dev[ \t]*=[ \t]*)(\w+)[ \t]*$/m;
if (wdPattern.test(toml)) {
  toml = toml.replace(wdPattern, "$1false");
  writeFileSync(tomlPath, toml, "utf8");
  console.log("   ✓ workers_dev = false");
} else {
  toml += "\n# Close the raw workers.dev hostname - the custom domain is the only door.\nworkers_dev = false\n";
  writeFileSync(tomlPath, toml, "utf8");
  console.log("   ✓ added workers_dev = false");
}

let deployOut = "";
try {
  deployOut = execFileSync(NPX, ["wrangler", "deploy"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    shell: process.platform === "win32",
    cwd: PROJECT,
    maxBuffer: 10 * 1024 * 1024,
    timeout: 5 * 60 * 1000,
  });
} catch (err) {
  deployOut = (err.stdout || "").toString() + (err.stderr || "").toString();
  console.log("   (deploy reported a problem - see below)");
  console.log(
    deployOut
      .split(/\r?\n/)
      .slice(0, 12)
      .map((l) => "      " + l)
      .join("\n")
  );
}
if (/Total Upload|Uploaded|Deployed/i.test(deployOut)) {
  console.log("   ✓ deployed");
}
console.log("");

/* --- 2. Close the raw workers.dev door ------------------------------------ */

console.log("2. Closing the raw workers.dev door...");
const scriptName = (toml.match(/^\s*name\s*=\s*"([^"]+)"/m) || [])[1] || "";
if (!scriptName) {
  console.log("   ? Could not work out the Worker name from wrangler.toml.");
} else {
  const door = await closeWorkersDevDoor(scriptName);
  if (!door.ok) {
    console.log(`   ? Could not close it automatically: ${door.why}`);
    console.log("     Close it by hand:");
    console.log("       Cloudflare dashboard -> Workers & Pages -> " + scriptName);
    console.log("         -> Settings -> Preview URLs -> Disable");
  } else {
    console.log("   ✓ the workers.dev subdomain is disabled");
    if (door.subdomain) {
      const hostname = `${scriptName}.${door.subdomain}.workers.dev`;
      // Closing the subdomain is not instant at the edge, so give it a
      // moment and check again rather than crying wolf.
      let status = "no response";
      for (let attempt = 0; attempt < 4; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 5000));
        try {
          const res = await fetch(`https://${hostname}/api/health`, {
            redirect: "manual",
          });
          status = `HTTP ${res.status}`;
        } catch {
          status = "no response";
        }
        if (status !== "HTTP 200") break;
      }
      if (status === "HTTP 200") {
        console.log(`   ✗ ${hostname} is STILL answering. That is a second door`);
        console.log("     into the feed - close it in the dashboard.");
      } else {
        console.log(`   ✓ ${hostname} no longer answers (${status})`);
      }
    }
  }
}
console.log("");

/* --- 3. Is the R2 public door still open? ------------------------------- */

console.log("3. Checking the R2 public development URL...");
let r2Status = 0;
try {
  const res = await fetch(`${R2_PUBLIC}/feed.xml`, {
    method: "GET",
    redirect: "manual",
  });
  r2Status = res.status;
} catch (err) {
  console.log(`   ? Could not reach it: ${err.message}`);
}

if (r2Status === 200) {
  console.log("   ✗ IT IS STILL OPEN.");
  console.log("");
  console.log("     The whole feed and every audio file are being served straight");
  console.log("     from R2 with no key. The Worker in front protects nothing while");
  console.log("     this is on.");
  console.log("");
  console.log("     Close it here:");
  console.log("       Cloudflare dashboard -> R2 -> my-church-sermons");
  console.log("         -> Settings -> Public Development URL -> Disable");
  console.log("");
  console.log("     Then run this script again to confirm.");
} else if (r2Status === 403 || r2Status === 404) {
  console.log(`   ✓ CLOSED (HTTP ${r2Status}).`);
  console.log("");
  console.log("     Nothing can reach the audio except through the Worker.");
} else {
  console.log(`   ? Returned HTTP ${r2Status}.`);
  console.log("     Check it in the dashboard.");
}
console.log("");

/* --- 3. The member link ------------------------------------------------ */

console.log("4. The link for your members:");
let base = "";
let key = "";
let mode = "";
if (existsSync(tomlPath)) {
  const t = readFileSync(tomlPath, "utf8");
  const m = t.match(/PUBLIC_BASE\s*=\s*"([^"]+)"/);
  if (m) base = m[1].replace(/\/+$/, "");
  // A placeholder means it was never set - fall back to the saved value.
  if (/YOUR-SUBDOMAIN|YOUR-ACCOUNT/i.test(base)) base = "";
}
const secretsFile = join(HERE, ".secrets.local.json");
if (existsSync(secretsFile)) {
  try {
    const saved = JSON.parse(readFileSync(secretsFile, "utf8"));
    if (saved.SHARED_KEY) key = saved.SHARED_KEY;
    if (saved.mode) mode = String(saved.mode);
    if (!base && saved.PUBLIC_BASE) base = String(saved.PUBLIC_BASE).replace(/\/+$/, "");
  } catch {
    /* ignore */
  }
}

// In per-member mode there is no shared key and one link per member.
// Printing "?k=..." here would hand out a link that only shows the
// sign-in form, so print the per-member instructions instead.
if (mode === "per-member") {
  console.log("");
  console.log("   ============================================================");
  console.log("    PER-MEMBER MODE  -  one link per person");
  console.log("   ============================================================");
  console.log("");
  console.log(`   Site: ${base || "(set PUBLIC_BASE)"}`);
  console.log("");
  console.log("   Each member has their OWN link. To print them all:");
  console.log("     node members.mjs link");
  console.log("");
  console.log("   To add someone new:");
  console.log("     node members.mjs add their@email.com \"Full Name\"");
  console.log("");
  console.log("   Members sign in at the site by typing their email -");
  console.log("   there is no shared link to pass around any more.");
  console.log("");
  console.log("   ============================================================");
  console.log("    CHECKS  -  run these, they do not change anything");
  console.log("   ============================================================");
  console.log("");
  console.log("   1. The site is up (expect ok:true and mode:per-member):");
  console.log(`      curl.exe -s "${base}/api/health"`);
  console.log("");
  console.log("   2. No credential means no access (expect 403 on the feed):");
  console.log(`      curl.exe -s -o NUL -w "%{http_code}" "${base}/feed.xml"`);
  console.log("");
  console.log("   3. The old workers.dev door is shut (expect NOT 200):");
  console.log(`      curl.exe -s -o NUL -w "%{http_code}" "https://sermons.leyesapps.workers.dev/api/health"`);
  console.log("");
  console.log("   4. The R2 back door is shut (expect NOT 200):");
  console.log(`      curl.exe -s -o NUL -w "%{http_code}" "https://pub-e0671bc100674681b486cc94de5cf8bf.r2.dev/feed.xml"`);
  console.log("");
  console.log("   If 3 or 4 still return 200, the feed is still reachable");
  console.log("   without a member's link. See the README.");
  console.log("");
  process.exit(process.exitCode || 0);
}

if (base && key) {
  console.log("");
  console.log("   ============================================================");
  console.log("    THE MEMBER LINK  -  give this to every member");
  console.log("   ============================================================");
  console.log("");
  console.log(`   ${base}/?k=${key}`);
  console.log("");
  console.log("   Open that in a browser and the recordings are right there -");
  console.log("   every sermon with a play button. No app needed.");
  console.log("");
  console.log("   Everyone gets this exact same link. The key is the secret");
  console.log("   part after  ?k=  -  do not post it publicly.");
  console.log("");
  console.log("   For Pocket Casts, use the feed link instead:");
  console.log(`   ${base}/feed.xml?k=${key}`);
  console.log("");
  console.log("   ============================================================");
  console.log("    CHECKS  -  run these, they do not change anything");
  console.log("   ============================================================");
  console.log("");
  console.log("   1. The feed works (expect the XML to print):");
  console.log(`      curl.exe -s "${base}/feed.xml?k=${key}" | Select-Object -First 3`);
  console.log("");
  console.log("   2. The member link shows the recordings (expect 200):");
  console.log(`      curl.exe -s -o NUL -w "%{http_code}" "${base}/?k=${key}"`);
  console.log("");
  console.log("   3. No key means no access (expect 403 on the feed):");
  console.log(`      curl.exe -s -o NUL -w "%{http_code}" "${base}/feed.xml"`);
  console.log("");
  console.log("   4. The old workers.dev door is shut (expect NOT 200):");
  console.log(`      curl.exe -s -o NUL -w "%{http_code}" "https://sermons.leyesapps.workers.dev/api/health"`);
  console.log("");
  console.log("   5. The R2 back door is shut (expect NOT 200):");
  console.log(`      curl.exe -s -o NUL -w "%{http_code}" "https://pub-e0671bc100674681b486cc94de5cf8bf.r2.dev/feed.xml"`);
  console.log("");
  console.log("   If 4 or 5 still return 200, the feed is still reachable");
  console.log("   without the key. See the README.");
  console.log("");
} else {
  console.log("   Could not work out the member link.");
  console.log("");
  console.log("   Run this instead, it prints the link:");
  console.log("     node members.mjs link");
  console.log("");
}

// The Cloudflare API calls leave keep-alive sockets open, and Node waits for
// them before it exits - so the script printed everything and then sat
// there, which looks like a hang. Nothing is left to do at this point, so
// exit cleanly instead of leaving the terminal hanging.
process.exit(process.exitCode || 0);
