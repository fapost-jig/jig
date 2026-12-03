// The generic module (core/verify/profiles/generic.ts): the fallback that checks only that the project is a git repository.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { generic } from "../src/core/verify/profiles/generic.ts";
import type { ProfileInput, ProfileResult } from "../src/core/verify/profile-run.ts";
import { tmpDir } from "./helpers.ts";

function run(root: string, over: Partial<ProfileInput> = {}): Promise<ProfileResult> {
  const input: ProfileInput = { name: "generic", dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: [], streams: "merged", ...over };
  const env: Record<string, string | undefined> = { PATH: process.env["PATH"], HOME: root, GIT_CEILING_DIRECTORIES: path.dirname(root) };
  return generic(input, { root, env, tmpDir: root });
}

test("in a git repository nothing applicable is checked: a skip line and 2", async (t) => {
  const root = path.join(tmpDir(t), "proj");
  fs.mkdirSync(root);
  execFileSync("git", ["init", "-q", root]);
  const r = await run(root);
  assert.equal(r.code, 2);
  assert.equal(r.output, "generic: repository: skip (no stack-specific checks: this profile verifies nothing about the code)\n");
  assert.equal(r.errors, "");
});

test("outside a git repository the guard fails: 1", async (t) => {
  const root = path.join(tmpDir(t), "proj");
  fs.mkdirSync(root);
  const r = await run(root);
  assert.equal(r.code, 1);
  assert.equal(r.output, "generic: repository: fail (not a git repository)\n");
});

test("a plan names the one check as a skip and ends 0", async (t) => {
  const root = path.join(tmpDir(t), "proj");
  fs.mkdirSync(root);
  const r = await run(root, { explain: true });
  assert.equal(r.code, 0);
  assert.equal(r.output, "PLAN generic: repository: skip (this fallback profile verifies nothing about the code)\n");
});

test("a narrowed plan with no changed files says so", async (t) => {
  const root = path.join(tmpDir(t), "proj");
  fs.mkdirSync(root);
  const r = await run(root, { explain: true, scope: { files: [], base: "", fullRun: "" } });
  assert.equal(r.output, "PLAN generic: repository: skip (scope: changed, no changed files)\n");
});
