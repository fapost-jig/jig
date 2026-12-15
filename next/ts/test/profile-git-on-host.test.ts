// Questions about the checkout itself (git) are answered on this machine, in the checkout, whatever the environment
// (core/verify/profile-lib.ts `git()`). A linked worktree's `.git` is a file naming an absolute path on the host that a container
// (`run.exec`, a Devilbox `docker exec`) does not have, so a git asked behind the prefix answers "not a git repository" and the
// profile silently loses the listing or the diff. 0.51.2 ran these git calls bare, on the host; the TypeScript port sent them
// into the environment. The environment here is the fake of runenv-fake-env.ts: it logs every command it is handed and exits 127
// for a tool it does not hold, as a container without git (or without the path) fails.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ProfileRun } from "../src/core/verify/profile-lib.ts";
import type { ProfileInput } from "../src/core/verify/profile-run.ts";
import { fakeEnv } from "./runenv-fake-env.ts";
import { tmpDir } from "./helpers.ts";
import { worktreeEnv, linkedWorktree } from "./profile-worktree.ts";

const INPUT: ProfileInput = { name: "x", dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: [], streams: "merged" };

test("files() in a linked worktree under an environment is git's listing, and git never reaches the environment", async (t) => {
  const { root } = linkedWorktree(t, { "src/a.txt": "a\n", ".gitignore": "node_modules/\nbuild/\n" });
  // Only a directory walk would see these: git ignores them (a walk prunes node_modules and build too, so a nested one is used).
  fs.mkdirSync(path.join(root, "pkg/node_modules"), { recursive: true });
  fs.writeFileSync(path.join(root, "pkg/node_modules/x.js"), "x\n");
  fs.mkdirSync(path.join(root, "out"), { recursive: true });
  fs.writeFileSync(path.join(root, "out/generated.txt"), "g\n");
  fs.appendFileSync(path.join(root, ".gitignore"), "out/\n");
  fs.writeFileSync(path.join(root, "new.txt"), "untracked\n");
  const env = fakeEnv(tmpDir(t), { tools: [] });
  const p = new ProfileRun("x", INPUT, { root, env: worktreeEnv(root), tmpDir: root, exec: { prefix: env.prefix, token: "tok" } });
  const files = await p.files();
  assert.deepEqual([...files].sort(), [".gitignore", "new.txt", "src/a.txt"]);
  assert.ok(!files.some((f) => f.includes("node_modules") || f.startsWith("out/")), files.join("\n"));
  assert.deepEqual(env.calls().filter((c) => c.startsWith("git")), []);
  assert.deepEqual(env.calls(), [], "nothing at all was asked of the environment");
});

test("git() answers on this machine, with no prefix and no token", async (t) => {
  const { root } = linkedWorktree(t, { "a.txt": "a\n" });
  const env = fakeEnv(tmpDir(t), { tools: [] });
  const p = new ProfileRun("x", INPUT, { root, env: worktreeEnv(root), tmpDir: root, exec: { prefix: env.prefix, token: "tok" } });
  const r = await p.git(["rev-parse", "--is-inside-work-tree"]);
  assert.equal(r.code, 0);
  assert.equal(r.stdout.trim(), "true");
  assert.deepEqual(env.rawCalls(), []);
});

test("git() that cannot be started answers 127", async (t) => {
  const dir = tmpDir(t);
  const root = path.join(dir, "proj");
  fs.mkdirSync(root);
  fs.mkdirSync(path.join(dir, "empty"));
  const p = new ProfileRun("x", INPUT, { root, env: { PATH: path.join(dir, "empty"), HOME: root }, tmpDir: root });
  assert.deepEqual(await p.git(["rev-parse", "--show-toplevel"]), { code: 127, stdout: "" });
});

test("ask() stays in the environment: a tool of the project is asked behind the prefix", async (t) => {
  const dir = tmpDir(t);
  const root = path.join(dir, "proj");
  fs.mkdirSync(root);
  const env = fakeEnv(dir, { tools: ["cargo"] });
  const p = new ProfileRun("x", INPUT, { root, env: worktreeEnv(root), tmpDir: root, exec: { prefix: env.prefix, token: "tok" } });
  assert.equal((await p.ask(["cargo", "metadata"])).code, 0);
  assert.deepEqual(env.calls(), ["cargo metadata"]);
  assert.deepEqual(env.rawCalls(), ["env JIG_VERIFY_RUN=tok cargo metadata"]);
});

// The guard of this task: no git question may go through `ask`, `exec`, `run` or `version` again — they start where the checks run,
// which is the environment, and the first worktree under a container fails. `git()` is the only way a profile asks git.
test("no profile or the library asks git through ask, exec, run or version", () => {
  const dir = path.resolve(import.meta.dirname, "../src/core/verify");
  const files = [path.join(dir, "profile-lib.ts"), ...fs.readdirSync(path.join(dir, "profiles")).filter((f) => f.endsWith(".ts")).map((f) => path.join(dir, "profiles", f))];
  assert.ok(files.length > 5);
  // `ask(["git"`, `p.exec(["git"`, `p.run("check", "", ["git"`, `version("git"`, `have("git"` with any blanks or newlines between the tokens.
  const call = /\b(?:ask|exec|run|version|have)\s*\(\s*(?:(?:"[^"]*"|'[^']*'|`[^`]*`|[\w.]+)\s*,\s*){0,2}(?:\[\s*)?["'`]git["'`]/;
  for (const f of files) {
    const text = fs.readFileSync(f, "utf8").replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, "");
    assert.ok(!call.test(text), `${path.relative(dir, f)} asks git through the environment: use p.git([...])`);
  }
  // The pattern itself catches what it should.
  for (const bad of ['p.ask(["git", "x"])', 'p.ask( [ "git" , "x" ] )', 'await p.run("x", "", ["git", "log"])', 'p.exec(\n  ["git", "log"])', 'p.version("git", "--version")']) {
    assert.ok(call.test(bad), bad);
  }
  for (const ok of ['p.git(["rev-parse"])', 'p.ask(["cargo", "git"])', 'p.run("x", "", ["gitlab"])']) assert.ok(!call.test(ok), ok);
});
