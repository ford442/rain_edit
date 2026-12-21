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
  assert.match(res.err, /missing environment variable\(s\): DEPLOY_TOKEN, DEPLOY_PREVIEW_URL$/m);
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

test("production needs --yes and its own target folder", { skip }, async () => {
  const { dir } = fixtureRepo();
  const env = {
    DEPLOY_TOKEN: "test-token",
    DEPLOY_ENDPOINT: "http://127.0.0.1:9",
    DEPLOY_PRODUCTION_URL: "http://127.0.0.1:9",
  };
  let res = await run(["--target", "production", "--repo-root", dir], env);
  assert.equal(res.code, 1);
  assert.match(res.err, /missing environment variable\(s\): DEPLOY_PRODUCTION_FOLDER/);
  res = await run(["--target", "production", "--repo-root", dir], {
    ...env,
    DEPLOY_PRODUCTION_FOLDER: "rain-edit-prod",
  });
  assert.match(res.err, /production deploys need --yes/);
});

test("deploy uploads the zip to the storage manager and verifies the live sha", { skip }, async () => {
  const { dir, head } = fixtureRepo();
  const seen = {};
  let live = "old";
  const server = createServer((req, res) => {
    if (req.method === "POST") {
      seen.path = req.url;
      seen.headers = req.headers;
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        seen.body = Buffer.concat(chunks).toString("latin1");
        live = head;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ uploaded: 3, failed: [] }));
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
    assert.equal(seen.path, "/api/deploy/rain-edit/bundle");
    assert.equal(seen.headers["x-deploy-token"], "test-token");
    assert.match(seen.headers["content-type"], /^multipart\/form-data; boundary=/);
    assert.match(seen.body, /name="target_folder"\r\n\r\nrain-edit\r\n/);
    assert.match(seen.body, /name="bundle"; filename="build.zip"/);
    assert.match(seen.body, /PK\x03\x04/); // a zip archive
    assert.match(seen.body, /assets\/app\.js/);
    assert.doesNotMatch(seen.body, /app\.js\.map/);
    assert.match(res.out, /uploaded: 3 files/);
    assert.match(res.out, new RegExp(`live sha: ${head}`));
    assert.doesNotMatch(res.out + res.err, /test-token/);
  } finally {
    server.close();
  }
});

test("deploy fails when the storage manager reports failed files", { skip }, async () => {
  const { dir } = fixtureRepo();
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ uploaded: 2, failed: [{ path: "assets/app.js", error: "timeout" }] }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const res = await run(["--target", "preview", "--repo-root", dir], {
      DEPLOY_TOKEN: "test-token",
      DEPLOY_ENDPOINT: base,
      DEPLOY_PREVIEW_URL: `${base}/rain-edit/`,
    });
    assert.equal(res.code, 1);
    assert.match(res.err, /1 file\(s\) failed to upload: assets\/app\.js/);
  } finally {
    server.close();
  }
});
