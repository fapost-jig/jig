// Whether a hook is connected, in a worktree and in Jig's own tree (core/install/hook-connected.ts): `.claude/settings.local.json` is
// gitignored, so only the main checkout holds it, and the planner, `jig status` and `jig doctor` must all read it from there
// (adr-20261221-jig-connects-its-hooks-into-the-runtime-config). Layer 2: a repository with a linked worktree.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it as test } from "node:test";
import { adapterNamed } from "../src/core/install/adapters.ts";
import { hookConnected } from "../src/core/install/hook-connected.ts";
import { hookEntry } from "../src/core/install/hook-entries.ts";
import type { HookEntry } from "../src/core/install/hook-entries.ts";
import { planHooks } from "../src/core/install/hooks.ts";
import { git, writeFile } from "./kit.ts";
import { tiny } from "./upgrade-kit.ts";

const project = tiny("github");
const entry = hookEntry("claude", "check-on-edit") as HookEntry;
const LOCAL = '{ "hooks": { "PostToolUse": [ { "hooks": [ { "type": "command", "command": "bash x/.ai/scripts/jig-check-hook" } ] } ] } }\n';
/** A linked worktree of the project beside it, detached at main (the branch is held by the checkout); it goes with the directory. */
function worktree(dir: string, name: string): string {
  const wt = path.join(dir, name);
  git(dir, "worktree", "add", "-q", "--detach", wt, "main");
  return wt;
}
const claudeOf = (root: string): string | undefined => planHooks(root, ["claude"], { sessionHook: false, records: new Map() }).find((o) => o.entry === entry)?.action;

describe("a hook connected in the main checkout's settings.local.json", () => {
  test("is seen from a linked worktree, which has no such file: nothing to install, nothing pending, no hint", (t) => {
    const dir = project(t);
    writeFile(dir, ".claude/settings.local.json", LOCAL);
    const wt = worktree(dir, "wt");
    assert.equal(fs.existsSync(path.join(wt, ".claude/settings.local.json")), false, "the fixture's worktree must lack the file");
    assert.equal(hookConnected(wt, entry), true);
    assert.equal(claudeOf(wt), "nothing");
    assert.equal(adapterNamed("claude")?.checkHookHint(wt).text, "");
  });

  test("is seen from Jig's own tree the same way, and a refused settings.json is not reported either", (t) => {
    const dir = project(t);
    writeFile(dir, ".claude/settings.local.json", LOCAL);
    const tree = worktree(dir, "jig-tree");
    writeFile(tree, ".claude/settings.json", '{\n  // mine\n}\n');
    assert.equal(claudeOf(tree), "nothing");
  });

  test("is not there when the main checkout has no such file either: the worktree is offered the install", (t) => {
    const dir = project(t);
    const wt = worktree(dir, "wt");
    assert.equal(hookConnected(wt, entry), false);
    assert.equal(claudeOf(wt), "install");
    assert.match(adapterNamed("claude")?.checkHookHint(wt).text ?? "", /check hook: not connected/);
  });

  test("the tracked settings.json counts only in the worktree's own copy, not the main checkout's", (t) => {
    const dir = project(t);
    const wt = worktree(dir, "wt");
    // The group is in the main checkout's settings.json and not in the worktree's (a branch cut before it was committed).
    writeFile(dir, ".claude/settings.json", LOCAL);
    assert.equal(fs.existsSync(path.join(wt, ".claude/settings.json")), false);
    assert.equal(hookConnected(wt, entry), false);
    assert.equal(claudeOf(wt), "install");
    assert.match(adapterNamed("claude")?.checkHookHint(wt).text ?? "", /check hook: not connected/);
    assert.equal(hookConnected(dir, entry), true);
  });
});
