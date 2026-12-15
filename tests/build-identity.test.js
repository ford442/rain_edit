import assert from "node:assert/strict";
import test from "node:test";

import { resolveBuildIdentity } from "../scripts/build-identity.mjs";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const base = { version: "1.2.3", now: new Date("2026-01-02T03:04:05.000Z") };

test("build identity prefers BUILD_SHA over GITHUB_SHA and git", () => {
  const other = "f".repeat(40);
  const id = resolveBuildIdentity({
    ...base,
    env: { BUILD_SHA: SHA, GITHUB_SHA: other },
    git: () => {
      throw new Error("git must not be consulted");
    },
  });
  assert.equal(id.sha, SHA);
  assert.equal(id.shortSha, SHA.slice(0, 7));
  assert.equal(id.version, "1.2.3");
  assert.equal(id.builtAt, "2026-01-02T03:04:05.000Z");
});

test("build identity falls back to git and reports a dirty tree", () => {
  const id = resolveBuildIdentity({
    ...base,
    env: {},
    git: (args) => (args[0] === "rev-parse" ? `${SHA}\n`.trim() : " M src/main.js"),
  });
  assert.equal(id.sha, SHA);
  assert.equal(id.dirty, true);
});

test("build identity fails loudly instead of emitting unknown", () => {
  assert.throws(
    () =>
      resolveBuildIdentity({
        ...base,
        env: { CI: "true" },
        git: () => {
          throw new Error("not a git repository");
        },
      }),
    /cannot determine the commit SHA/,
  );
  assert.throws(
    () => resolveBuildIdentity({ ...base, env: { BUILD_SHA: "unknown" }, git: () => "" }),
    /cannot determine the commit SHA/,
  );
});

test("SOURCE_DATE_EPOCH makes builtAt reproducible", () => {
  const id = resolveBuildIdentity({
    ...base,
    env: { BUILD_SHA: SHA, SOURCE_DATE_EPOCH: "1700000000" },
    git: () => "",
  });
  assert.equal(id.builtAt, "2023-11-14T22:13:20.000Z");
});
