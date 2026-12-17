// What the hooks and `jig doctor` ask of a project: would its launcher start the port (core/hooks.ts, hookStartsPort). It asks
// every `node` on PATH, as scripts/jig does, so a Node too old standing before a new one does not make the hooks silent
// (task launcher-old-node).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { jigCtx } from "./config-helpers.ts";
import { hookStartsPort } from "../src/core/hooks.ts";
import { tmpDir } from "./helpers.ts";

const posixOnly = { skip: process.platform === "win32" ? "the stand-in nodes are shell scripts" : false };

/** A project whose launcher has its bundle beside it, and a HOME with no runtime anywhere. */
function project(dir: string): string {
  const root = path.join(dir, "project");
  const scripts = path.join(root, ".ai", "scripts");
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(path.join(scripts, "jig"), "#!/bin/sh\n", { mode: 0o755 });
  fs.writeFileSync(path.join(scripts, "jig.mjs"), "");
  fs.mkdirSync(path.join(dir, "home"));
  return root;
}

/** `node` in a directory of its own, a script that answers `--version` with `answer` and exits `code`. */
function nodeAnswering(dir: string, name: string, answer: string, code = 0): string {
  const bin = path.join(dir, name);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "node"), `#!/bin/sh\necho ${answer}\nexit ${code}\n`, { mode: 0o755 });
  return bin;
}

const starts = (dir: string, root: string, bins: readonly string[]): Promise<boolean> =>
  hookStartsPort({ ...jigCtx(root), env: { HOME: path.join(dir, "home"), PATH: bins.join(path.delimiter) } });

test("a Node too old first on PATH does not hide a new one behind it", posixOnly, async (t) => {
  const dir = tmpDir(t);
  const root = project(dir);
  const old = nodeAnswering(dir, "old", "v18.17.1");
  const broken = nodeAnswering(dir, "broken", "v26.0.0", 3);
  const fresh = nodeAnswering(dir, "fresh", "v24.15.0");
  assert.equal(await starts(dir, root, [old, fresh]), true);
  assert.equal(await starts(dir, root, [old, broken, "", fresh]), true);
  assert.equal(await starts(dir, root, [fresh, old]), true);
  // Every line's floor, and later: 24.15, 25.7, 26 and on (adr-20261217-jig-needs-node-24-15).
  for (const version of ["v24.99.0", "v25.7.0", "v26.0.0", "v30.1.0"]) {
    assert.equal(await starts(dir, root, [old, nodeAnswering(dir, `ok-${version}`, version)]), true, version);
  }
});

test("with no new enough node on PATH, however many there are, the hooks would do nothing", posixOnly, async (t) => {
  const dir = tmpDir(t);
  const root = project(dir);
  const old = nodeAnswering(dir, "old", "v18.17.1");
  const older = nodeAnswering(dir, "older", "v22.17.9");
  const lts = nodeAnswering(dir, "lts", "v24.14.9");
  const current = nodeAnswering(dir, "current", "v25.6.9");
  const broken = nodeAnswering(dir, "broken", "v26.0.0", 3);
  assert.equal(await starts(dir, root, [old, older, lts, current, broken]), false);
  assert.equal(await starts(dir, root, []), false);
});

test("a first node that does not tell its version ends the launcher, whatever stands behind it", posixOnly, async (t) => {
  const dir = tmpDir(t);
  const root = project(dir);
  const fresh = nodeAnswering(dir, "fresh", "v24.15.0");
  assert.equal(await starts(dir, root, [nodeAnswering(dir, "unset", "no version set", 126), fresh]), false);
  assert.equal(await starts(dir, root, [nodeAnswering(dir, "noisy", "not a version"), fresh]), false);
});

test("a version manager's shim last on PATH finds its interpreter before it", posixOnly, async (t) => {
  const dir = tmpDir(t);
  const root = project(dir);
  const bin = path.join(dir, "shims");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "node"), "#!/usr/bin/env only-there\n", { mode: 0o755 });
  const tools = path.join(dir, "tools");
  fs.mkdirSync(tools);
  fs.writeFileSync(path.join(tools, "only-there"), "#!/bin/sh\necho v24.15.0\n", { mode: 0o755 });
  assert.equal(await starts(dir, root, [tools, bin]), true);
  assert.equal(await starts(dir, root, [nodeAnswering(dir, "old", "v18.17.1"), tools, bin]), true);
});

test("a node that hangs is given up on after ten seconds, and the next one is asked", posixOnly, async (t) => {
  const dir = tmpDir(t);
  const root = project(dir);
  const hang = path.join(dir, "hang");
  fs.mkdirSync(hang);
  fs.writeFileSync(path.join(hang, "node"), "#!/bin/sh\nexec sleep 60\n", { mode: 0o755 });
  const began = Date.now();
  const bins = [nodeAnswering(dir, "old", "v18.17.1"), hang, nodeAnswering(dir, "fresh", "v24.15.0"), "/usr/bin", "/bin"];
  assert.equal(await starts(dir, root, bins), true);
  assert.ok(Date.now() - began < 50_000, "not waited out");
});
