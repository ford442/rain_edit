// Build identity: which commit produced this bundle?
//
// `buildIdentityPlugin()` (used by vite.config.mjs, build only) writes
// `dist/version.json` ({ sha, shortSha, builtAt, version, dirty }) and injects
// `<meta name="build-sha">` into index.html. It throws instead of emitting a
// placeholder when the commit cannot be determined, so a deployed bundle can
// always be traced to a commit.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const projectRoot = resolve(import.meta.dirname, "..");
const SHA_PATTERN = /^[0-9a-f]{40}$/;

function runGit(args) {
  return execFileSync("git", args, {
    cwd: projectRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

/**
 * @param {object} [options]
 * @param {Record<string, string | undefined>} [options.env]
 * @param {(args: string[]) => string} [options.git]
 * @param {Date} [options.now]
 * @param {string} [options.version]
 */
export function resolveBuildIdentity({
  env = process.env,
  git = runGit,
  now = new Date(),
  version = JSON.parse(readFileSync(resolve(projectRoot, "package.json"), "utf8")).version,
} = {}) {
  // BUILD_SHA wins (CI sets it to the PR head, not GitHub's merge commit).
  let sha = (env.BUILD_SHA || env.GITHUB_SHA || "").trim().toLowerCase();
  if (!sha) {
    try {
      sha = git(["rev-parse", "HEAD"]).toLowerCase();
    } catch {
      sha = "";
    }
  }
  if (!SHA_PATTERN.test(sha)) {
    throw new Error(
      "Build identity: cannot determine the commit SHA. Build from a git checkout " +
        "or set BUILD_SHA to the full 40-character commit hash.",
    );
  }

  let dirty = false;
  try {
    dirty = git(["status", "--porcelain", "--untracked-files=no"]) !== "";
  } catch {
    dirty = false;
  }

  // SOURCE_DATE_EPOCH makes the timestamp reproducible when a caller needs it.
  const epoch = Number(env.SOURCE_DATE_EPOCH);
  const builtAt = (Number.isFinite(epoch) && epoch > 0 ? new Date(epoch * 1000) : now).toISOString();

  return { sha, shortSha: sha.slice(0, 7), builtAt, version, dirty };
}

/** @returns {import("vite").Plugin} */
export function buildIdentityPlugin(options) {
  /** @type {ReturnType<typeof resolveBuildIdentity>} */
  let identity;
  return {
    name: "rain-build-identity",
    apply: "build",
    buildStart() {
      identity = resolveBuildIdentity(options);
    },
    transformIndexHtml() {
      return [
        {
          tag: "meta",
          attrs: { name: "build-sha", content: identity.sha },
          injectTo: "head",
        },
      ];
    },
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "version.json",
        source: `${JSON.stringify(identity, null, 2)}\n`,
      });
    },
  };
}
