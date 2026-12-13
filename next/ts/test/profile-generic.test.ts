// The generic module (core/verify/profiles/generic.ts): the fallback that checks only that the project is a git repository.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { generic } from "../src/core/verify/profiles/generic.ts";
import type { ProfileInput, ProfileResult } from "../src/core/verify/profile-run.ts";
import { tmpDir } from "./helpers.ts";
import { fakeEnv } from "./runenv-fake-env.ts";
import { worktreeEnv, linkedWorktree } from "./profile-worktree.ts";

function run(root: string, over: Partial<ProfileInput> = {}): Promise<ProfileResult> {
  const input: ProfileInput = { name: "generic", dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: [], streams: "merged", ...over };
  return generic(input, { root, env: worktreeEnv(root), tmpDir: root });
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

// Under an environment (`run.exec`) git is still answered here, in the checkout: a linked worktree's `.git` names a host path a
// container does not have, and asked there it would fail the guard of a repository that is perfectly fine.
test("under an environment, a linked worktree is a repository: the skip line and 2, and git never reaches the environment", async (t) => {
  const { root } = linkedWorktree(t, { "a.txt": "a\n" });
  const env = fakeEnv(tmpDir(t), { tools: [] });
  const input: ProfileInput = { name: "generic", dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: [], streams: "merged" };
  const r = await generic(input, { root, env: worktreeEnv(root), tmpDir: root, exec: { prefix: env.prefix, token: "tok" } });
  assert.equal(r.code, 2);
  assert.equal(r.output, "generic: repository: skip (no stack-specific checks: this profile verifies nothing about the code)\n");
  assert.deepEqual(env.calls(), []);
});

test("under an environment, outside a repository the guard still fails: 1, asked on this machine", async (t) => {
  const root = path.join(tmpDir(t), "proj");
  fs.mkdirSync(root);
  const env = fakeEnv(tmpDir(t), { tools: [] });
  const input: ProfileInput = { name: "generic", dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: [], streams: "merged" };
  const r = await generic(input, { root, env: worktreeEnv(root), tmpDir: root, exec: { prefix: env.prefix, token: "" } });
  assert.equal(r.code, 1);
  assert.equal(r.output, "generic: repository: fail (not a git repository)\n");
  assert.deepEqual(env.calls(), []);
});
