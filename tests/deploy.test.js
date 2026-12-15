import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const deployPy = resolve(import.meta.dirname, "..", "deploy.py");
const hasPython = (() => {
  try {
    execFileSync("python3", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], {
    cwd,
    encoding: "utf8",
  }).trim();

/** A throwaway repo whose dist/version.json matches HEAD. */
function fixtureRepo({ sha, dirtyBuild = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "deploy-test-"));
  git(dir, "init", "-q");
  writeFileSync(join(dir, "a.txt"), "a");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "init");
  const head = git(dir, "rev-parse", "HEAD");
  mkdirSync(join(dir, "dist", "assets"), { recursive: true });
  writeFileSync(join(dir, "dist", "index.html"), "<html></html>");
  writeFileSync(join(dir, "dist", "assets", "app.js"), "1");
  writeFileSync(join(dir, "dist", "assets", "app.js.map"), "{}");
  writeFileSync(
    join(dir, "dist", "version.json"),
    JSON.stringify({ sha: sha ?? head, shortSha: head.slice(0, 7), version: "0", dirty: dirtyBuild }),
  );
  return { dir, head };
}

function run(args, env = {}) {
  return new Promise((done) => {
    const child = spawn("python3", [deployPy, ...args], {
      env: { PATH: process.env.PATH, ...env },
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => done({ code, out, err }));
  });
}

const skip = hasPython ? false : "python3 not available";

test("deploy refuses before any network call when credentials are missing", { skip }, async () => {
  const { dir } = fixtureRepo();
  const res = await run(["--target", "preview", "--repo-root", dir]);
  assert.equal(res.code, 1);
  assert.match(res.err, /missing environment variable\(s\): DEPLOY_TOKEN, DEPLOY_ENDPOINT, DEPLOY_PREVIEW_URL/);
});

test("dry run passes on a clean tree with a fresh dist and excludes source maps", { skip }, async () => {
  const { dir, head } = fixtureRepo();
  const res = await run(["--target", "preview", "--dry-run", "--repo-root", dir]);
  assert.equal(res.code, 0, res.err);
  assert.match(res.out, new RegExp(`sha:\\s+${head}`));
  assert.match(res.out, /3 files/); // index.html, app.js, version.json — not app.js.map
  assert.match(res.out, /nothing uploaded/);
});

test("deploy refuses a stale dist, a dirty build and a dirty tree", { skip }, async () => {
  const stale = fixtureRepo({ sha: "f".repeat(40) });
  let res = await run(["--target", "preview", "--dry-run", "--repo-root", stale.dir]);
  assert.equal(res.code, 1);
  assert.match(res.err, /dist\/ is stale/);

  const dirtyBuild = fixtureRepo({ dirtyBuild: true });
  res = await run(["--target", "preview", "--dry-run", "--repo-root", dirtyBuild.dir]);
  assert.match(res.err, /built from a dirty tree/);

  const dirtyTree = fixtureRepo();
  writeFileSync(join(dirtyTree.dir, "a.txt"), "changed");
  res = await run(["--target", "preview", "--dry-run", "--repo-root", dirtyTree.dir]);
  assert.match(res.err, /uncommitted changes/);
});

test("production needs --yes and --keep must preserve a previous release", { skip }, async () => {
  const { dir } = fixtureRepo();
  const env = {
    DEPLOY_TOKEN: "test-token",
    DEPLOY_ENDPOINT: "http://127.0.0.1:9",
    DEPLOY_PRODUCTION_URL: "http://127.0.0.1:9",
  };
  let res = await run(["--target", "production", "--repo-root", dir], env);
  assert.match(res.err, /production deploys need --yes/);
  res = await run(["--target", "preview", "--keep", "1", "--dry-run", "--repo-root", dir]);
  assert.match(res.err, /--keep must be at least 2/);
});

test("deploy uploads to the receiver and verifies the live sha", { skip }, async () => {
  const { dir, head } = fixtureRepo();
  const seen = {};
  let live = "old";
  const server = createServer((req, res) => {
    if (req.method === "POST") {
      seen.path = req.url;
      seen.headers = req.headers;
      let size = 0;
      req.on("data", (c) => (size += c.length));
      req.on("end", () => {
        seen.size = size;
        live = req.headers["x-release-sha"];
        res.writeHead(201).end();
      });
    } else {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ sha: live }));
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const res = await run(["--target", "preview", "--repo-root", dir], {
      DEPLOY_TOKEN: "test-token",
      DEPLOY_ENDPOINT: base,
      DEPLOY_PREVIEW_URL: `${base}/rain-edit/`,
    });
    assert.equal(res.code, 0, res.err);
    assert.equal(seen.path, "/releases/preview");
    assert.equal(seen.headers.authorization, "Bearer test-token");
    assert.equal(seen.headers["x-release-sha"], head);
    assert.equal(seen.headers["x-keep-releases"], "3");
    assert.ok(seen.size > 0);
    assert.match(res.out, new RegExp(`live sha: ${head}`));
    assert.doesNotMatch(res.out + res.err, /test-token/);
  } finally {
    server.close();
  }
});
