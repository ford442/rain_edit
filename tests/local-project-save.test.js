import assert from "node:assert/strict";
import test from "node:test";
import { LocalProject } from "../src/workspace/LocalProject.js";
import { WorkspaceSession } from "../src/workspace/WorkspaceSession.js";

function setup() {
  let text = "first edit";
  const file = { id: 1, name: "test.js", dirty: true, model: { getValue: () => text } };
  const tabs = { files: [file], activeId: 1, _renderTabs() {} };
  const session = new WorkspaceSession({ tabManager: tabs });
  session.schedulePersist = () => {};
  const project = new LocalProject({ tabManager: tabs, workspaceSession: session });
  return { file, tabs, project, setText: (value) => { text = value; } };
}

function directory(write) {
  return {
    async getFileHandle(name, options) {
      assert.deepEqual(options, { create: true });
      return { async createWritable() { return { write: (text) => write(name, text), async close() {} }; } };
    },
  };
}

for (const mode of ["opfs", "fsa"]) {
  test(`saves the active document to the ${mode} workspace`, async () => {
    const { file, project } = setup();
    const writes = [];
    project.mode = mode;
    project.dirHandle = directory((name, text) => writes.push([name, text]));
    assert.equal(await project.saveActiveLocal(), true);
    assert.deepEqual(writes, [["test.js", "first edit"]]);
    assert.equal(file.dirty, false);
    assert.equal(file.savedContent, "first edit");
    assert.equal(file.opfsPath, mode === "opfs" ? "test.js" : undefined);
  });
}

test("keeps later edits dirty while a file write is pending", async () => {
  const { file, project, setText } = setup();
  let finishWrite;
  project.mode = "fsa";
  project.dirHandle = directory(() => new Promise((resolve) => { finishWrite = resolve; }));
  const saving = project.saveActiveLocal();
  await new Promise((resolve) => setImmediate(resolve));
  setText("later edit");
  finishWrite();
  await saving;
  assert.equal(file.savedContent, "first edit");
  assert.equal(file.dirty, true);
});

test("failed writes do not clear the dirty marker", async () => {
  const { file, project } = setup();
  project.mode = "fsa";
  project.dirHandle = directory(() => { throw new Error("permission denied"); });
  await assert.rejects(project.saveActiveLocal(), /permission denied/);
  assert.equal(file.dirty, true);
});

test("rejects unsafe workspace paths", async () => {
  const { file, project } = setup();
  file.localPath = "../test.js";
  project.mode = "fsa";
  project.dirHandle = directory(() => assert.fail("must not write"));
  await assert.rejects(project.saveActiveLocal(), /Invalid local file path/);
  assert.equal(file.dirty, true);
});

test("restores an OPFS file by its original nested path", async (t) => {
  const { file, project } = setup();
  file.opfsPath = "nested/test.js";
  const writes = [];
  const previous = Object.getOwnPropertyDescriptor(navigator, "storage");
  Object.defineProperty(navigator, "storage", {
    configurable: true,
    value: {
      async getDirectory() {
        return {
          async getDirectoryHandle(name, options) {
            assert.equal(name, "rain-edit-project");
            assert.equal(options, undefined);
            return {
              async getDirectoryHandle(name, options) {
                assert.equal(name, "nested");
                assert.equal(options, undefined);
                return directory((name, text) => writes.push([name, text]));
              },
            };
          },
        };
      },
    },
  });
  t.after(() => {
    if (previous) Object.defineProperty(navigator, "storage", previous);
    else delete navigator.storage;
  });
  assert.equal(await project.saveActiveLocal(), true);
  assert.deepEqual(writes, [["test.js", "first edit"]]);
  assert.equal(file.dirty, false);
});
