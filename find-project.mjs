/**
 * find-project.mjs
 *
 * Finds the REAL project folder - the one the Worker actually lives in.
 *
 * Why this exists: the scripts may be run from the project folder OR from
 * an update folder. Both times they must act on the same folder.
 *
 * How it tells them apart (a folder is the project only if ALL of these
 * are true):
 *   1. It has a wrangler.toml
 *   2. It has src/index.js
 *   3. It is NOT an update folder (its name does not contain "update")
 *
 * The third rule is what makes this reliable. There is deliberately only
 * ONE wrangler.toml in the whole setup - the real one - so there is never
 * any question about which file is being edited.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

/** A folder is the project only if it has both of these. */
function isProject(dir) {
  return (
    existsSync(join(dir, "wrangler.toml")) &&
    existsSync(join(dir, "src", "index.js"))
  );
}

/** An update folder is never the project. */
function isUpdateFolder(dir) {
  return /update/i.test(dirname(dir) + "/" + dir.split(/[\\/]/).pop());
}

/**
 * Is this wrangler.toml a real, configured one - or the untouched template?
 *
 * The template has these placeholders:
 *     PUBLIC_BASE = "https://sermons.YOUR-SUBDOMAIN.workers.dev"
 *     id          = "REPLACE_WITH_KV_NAMESPACE_ID"
 *
 * Deploying the template would push a broken Worker. So a folder whose
 * config still has placeholders is NOT the project.
 */
export function isConfigured(dir) {
  try {
    const toml = readFileSync(join(dir, "wrangler.toml"), "utf8");
    const base = toml.match(/PUBLIC_BASE\s*=\s*"([^"]*)"/);
    const id = toml.match(/id\s*=\s*"([^"]*)"/);
    const baseOk = Boolean(base) && !/YOUR-SUBDOMAIN|your-subdomain/i.test(base[1]);
    const idOk = Boolean(id) && !/^REPLACE_WITH/i.test(id[1]);
    return baseOk && idOk;
  } catch {
    return false;
  }
}

/**
 * Look for the project in a folder and in its direct children.
 * Returns the first match, or null.
 */
function searchIn(dir) {
  if (!dir) return null;
  if (isProject(dir) && !isUpdateFolder(dir)) return dir;
  try {
    const children = readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => join(dir, d.name))
      .filter((d) => isProject(d) && !isUpdateFolder(d));
    if (children.length) {
      const named = children.filter((d) => /sermons?-gate/i.test(d));
      if (named.length) return named[0];
      return children.sort((a, b) => a.length - b.length)[0];
    }
  } catch {
    /* ignore */
  }
  return null;
}

export function findProject(startDir = HERE) {
  const start = resolve(startDir);

  // 1. This folder, if it is a configured project.
  if (isProject(start) && !isUpdateFolder(start) && isConfigured(start)) {
    return start;
  }

  // 2. The parent folder and its children.
  //    This covers both layouts:
  //        Minimax/sermon-gate-update/sermon-gate/  (unzipped into a subfolder)
  //        Minimax/sermon-gate-update/              (unzipped flat)
  let level = dirname(start);
  for (let depth = 0; depth < 3 && level; depth++) {
    const hit = searchIn(level);
    if (hit) {
      // Prefer a configured one if there are several.
      const all = [
        hit,
        ...(() => {
          try {
            return readdirSync(level, { withFileTypes: true })
              .filter((d) => d.isDirectory())
              .map((d) => join(level, d.name))
              .filter((d) => isProject(d) && !isUpdateFolder(d));
          } catch {
            return [];
          }
        })(),
      ];
      const configured = all.filter(isConfigured);
      if (configured.length) {
        const named = configured.filter((d) => /sermons?-gate/i.test(d));
        return named[0] || configured[0];
      }
      return hit;
    }
    const next = dirname(level);
    if (next === level) break;
    level = next;
  }

  // 3. This folder, even if it looks like an update folder - the caller
  //    will report the problem clearly.
  if (isProject(start)) return start;

  return null;
}
