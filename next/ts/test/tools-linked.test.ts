// A tool of tools/ started through a linked checkout does its work: node resolves the link in the module's address and argv
// keeps it. affected-tests.ts has its own test of this (affected-tests-here.test.ts).

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { packageRoot, tmpDir } from "./helpers.ts";

test("a tool started through a link runs, and is not silent with status 0", { skip: process.platform === "win32" }, (t) => {
  const link = path.join(tmpDir(t), "linked");
  fs.symlinkSync(packageRoot, link);
  const start = (tool: string, ...args: string[]) => spawnSync(process.execPath, [path.join(link, "tools", `${tool}.ts`), ...args], { encoding: "utf8" });
  for (const tool of ["budget", "test", "test-layers", "test-delta", "git-count"]) {
    // Arguments every one of them refuses at once.
    const r = start(tool, "--nope", "--nope");
    assert.equal(r.status, 2, `${tool}: status ${r.status} ${r.stderr}`);
    assert.match(r.stderr, new RegExp(`${tool}\\.ts`), tool);
  }
  // These two say what they found, whatever it is; bundle.ts writes dist/ and takes the same guard.
  for (const [tool, ...args] of [["check-deps"], ["gen-schemas", "--check"]] as const) {
    const r = start(tool, ...args);
    assert.match(`${r.stdout}${r.stderr}`, new RegExp(`${tool}:`), `${tool} said nothing, status ${r.status}`);
  }
});
