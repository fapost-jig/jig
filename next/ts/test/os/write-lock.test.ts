// The operating system's lock under a task's writes (core/os/sqlite.ts, lockFile), on every platform: one holder at a time
// across processes, freed when the holder is killed, and refused, not granted, where the file cannot be locked.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { paths } from "../../src/core/os/paths.ts";
import { lockFile } from "../../src/core/os/sqlite.ts";
import type { FileLock } from "../../src/core/os/sqlite.ts";
import { packageRoot, tmpDir } from "../helpers.ts";

const moduleUrl = pathToFileURL(path.join(packageRoot, "src", "core", "os", "sqlite.ts")).href;
const pathsUrl = pathToFileURL(path.join(packageRoot, "src", "core", "os", "paths.ts")).href;

const script = (file: string, then: string): string[] => [
  "--input-type=module",
  "-e",
  `import { lockFile } from ${JSON.stringify(moduleUrl)}; import { paths } from ${JSON.stringify(pathsUrl)};
   const lock = lockFile(paths.fromOs(${JSON.stringify(file)}), 0); process.stdout.write(lock.state); ${then}`,
];

/** What another process is answered when it asks for `file` without waiting. */
function elsewhere(file: string): string {
  const r = spawnSync(process.execPath, script(file, ""), { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

const release = (lock: FileLock): void => {
  if (lock.state === "taken") lock.release();
};

test("lockFile: one holder across processes until it is released, nothing beside the empty file, the folder removable", (t) => {
  const dir = path.join(tmpDir(t), "task");
  fs.mkdirSync(dir);
  const file = path.join(dir, ".write.lock");
  const lock = lockFile(paths.fromOs(file), 0);
  t.after(() => release(lock));
  assert.equal(lock.state, "taken");
  assert.equal(elsewhere(file), "busy", "another process while it is held");
  const second = lockFile(paths.fromOs(file), 0);
  t.after(() => release(second));
  assert.equal(second.state, "busy", "the same process while it is held");
  assert.deepEqual(fs.readdirSync(dir), [".write.lock"]);
  assert.equal(fs.statSync(file).size, 0);
  release(lock);
  assert.equal(elsewhere(file), "taken", "after it is released");
  fs.rmSync(dir, { recursive: true });
  assert.equal(fs.existsSync(dir), false);
});

test("lockFile: a holder that is killed leaves the file free at once", async (t) => {
  const file = path.join(tmpDir(t), ".write.lock");
  const child: ChildProcess = spawn(process.execPath, script(file, "setTimeout(() => {}, 20000);"), { stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => child.kill("SIGKILL"));
  const said = await new Promise<string>((resolve) => child.stdout?.once("data", (d) => resolve(String(d))));
  assert.equal(said, "taken");
  const while_ = lockFile(paths.fromOs(file), 50);
  t.after(() => release(while_));
  assert.equal(while_.state, "busy");
  const gone = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGKILL");
  await gone;
  const after = lockFile(paths.fromOs(file), 500);
  assert.equal(after.state, "taken");
  // Before the folder is removed: Windows does not remove a file held open.
  release(after);
});

test("lockFile: a file that is no lock file, or may not be written, cannot be taken and says why", (t) => {
  const dir = tmpDir(t);
  const damaged = path.join(dir, "damaged");
  fs.writeFileSync(damaged, "not a database, and long enough to have a header that SQLite reads\n".repeat(20));
  const a = lockFile(paths.fromOs(damaged), 0);
  t.after(() => release(a));
  assert.equal(a.state === "cannot" ? a.why : a.state, "damaged");

  const readOnly = path.join(dir, "read-only");
  fs.writeFileSync(readOnly, "");
  fs.chmodSync(readOnly, 0o444);
  if (process.getuid?.() !== 0) {
    const b = lockFile(paths.fromOs(readOnly), 0);
    release(b);
    assert.equal(b.state === "cannot" ? b.why : b.state, "read-only");
  }
  fs.chmodSync(readOnly, 0o644);

  const c = lockFile(paths.fromOs(path.join(dir, "no-such-folder", ".write.lock")), 0);
  t.after(() => release(c));
  assert.equal(c.state === "cannot" ? c.why : c.state, "other");
});
