// The shared readers of `.ai/config.yaml` and `.ai/config.local.yaml` and the small helpers around them, as the port
// holds them (storage/config.ts, storage/revision.ts, verify/profiles.ts, housekeeping, install/init.ts, git/hash.ts,
// config/registry.ts): the flat YAML subset, a list read as words, the local layer and its whitelist, the clone root of
// a worktree, `agent.git`, durations, content hashes, relative link targets. Literal expectations only.
//
// Moved from tests/dispatcher.t.sh (task bash-tests-to-ts-7): test_cfg_*, test_jig_agent_git_*,
// test_jig_config_project_ignored_*, test_clone_root_*, test_jig_relpath_from_*, test_jig_has_line_*, test_duration_seconds,
// test_hash_matches_git_hash_object.
// Rests on adr-0038 (the local config layer: .ai/config.local.yaml, one file for every worktree of a clone).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { systemClock } from "../src/core/clock.ts";
import { LOCAL_KEYS, LOCAL_ONLY_KEYS, isKnownKey } from "../src/core/config/registry.ts";
import { agentGitLevel } from "../src/core/config/validate.ts";
import type { JigCtx } from "../src/core/context.ts";
import { exec } from "../src/core/exec.ts";
import { hashPaths } from "../src/core/git/hash.ts";
import { cfgBool } from "../src/core/housekeeping/branches.ts";
import { durationSeconds } from "../src/core/housekeeping/housekeeping.ts";
import { relpath, relpathFrom } from "../src/core/install/init.ts";
import { cfg, cfgList, localConfigFile } from "../src/core/storage/config.ts";
import { cloneRoot } from "../src/core/storage/revision.ts";
import { cfgWords } from "../src/core/verify/profiles.ts";
import { makeProject, tmpDir } from "./helpers.ts";
import { git, jig } from "./task-helpers.ts";
import { paths } from "../src/core/os/paths.ts";

type T = { after(fn: () => void): void };

const keys = { local: new Set(LOCAL_KEYS), localOnly: new Set(LOCAL_ONLY_KEYS) };

/** A project (a git repository with one commit) whose `.ai/config.yaml` is `config`, and the context the readers take. */
function project(t: T, config: string, local?: string): { root: string; ctx: JigCtx } {
  const root = makeProject(tmpDir(t), config);
  if (local !== undefined) fs.writeFileSync(path.join(root, ".ai", "config.local.yaml"), local);
  return { root, ctx: ctxAt(root) };
}

function ctxAt(root: string): JigCtx {
  return { root, exec, clock: systemClock({}), env: {}, keys, lib: undefined };
}

test("the flat YAML subset: a value loses its comment, a default fills a missing key, a list is read as words, a boolean as true/yes/1/on", (t) => {
  const { ctx } = project(t, "profiles: [generic, php]   # comment\nhousekeeping.trash_ttl: 7d\nhousekeeping.fetch: true\n");
  assert.equal(cfg(ctx, keys, "housekeeping.trash_ttl"), "7d");
  assert.deepEqual(cfgWords(ctx, "profiles"), ["generic", "php"]);
  assert.equal(cfg(ctx, keys, "missing.key", "dflt"), "dflt");
  assert.equal(cfg(ctx, keys, "profiles"), "[generic, php]");
  assert.equal(cfgBool(ctx, "housekeeping.fetch", false), true);
  assert.equal(cfgBool(ctx, "nope", false), false);
  assert.equal(cfgBool(ctx, "nope", true), true, "the default decides for an absent key");
  assert.deepEqual(cfgList(ctx, keys, "profiles"), ["generic", "php"]);
});

test("a list key reads as words whatever shape the list takes: brackets dropped wherever they stand, commas as blanks", (t) => {
  const { ctx } = project(
    t,
    [
      "plain: [generic, php]   # comment",
      "tight: [a,b,c]",
      "loose: [  a ,   b  ,c ]",
      "bare: a b",
      "commas: a, b",
      "empty: []",
      "holes: [a,,b, ]",
      "inner: [a[b]c, d]",
      "",
    ].join("\n"),
  );
  const got = ["plain", "tight", "loose", "bare", "commas", "empty", "holes", "inner", "absent"].map((k) => `${k}=<${cfgWords(ctx, k, "x, y").join(" ")}>`);
  assert.equal(
    got.join(" "),
    "plain=<generic php> tight=<a b c> loose=<a b c> bare=<a b> commas=<a b> empty=<> holes=<a b> inner=<abc d> absent=<x y>",
  );
});

test("the local file wins for a key it may answer for, falls through when empty or absent, and is not read for any other key", (t) => {
  const { ctx } = project(
    t,
    "housekeeping.cadence: 1d\nhousekeeping.fetch: true\ngit.base_branch: main\n",
    "housekeeping.cadence: 9d\ngit.base_branch: other\n",
  );
  // cadence: local overrides project. fetch: absent locally, the project answers. trash_ttl: absent from both, the default.
  assert.equal(`${cfg(ctx, keys, "housekeeping.cadence")}|${cfg(ctx, keys, "housekeeping.fetch")}|${cfg(ctx, keys, "housekeeping.trash_ttl", "dflt")}`, "9d|true|dflt");
  assert.equal(cfg(ctx, keys, "git.base_branch"), "main", "git.base_branch is not a local key: the local line is ignored");

  const empty = project(t, "housekeeping.cadence: 3d\n", "housekeeping.cadence:\n");
  assert.equal(cfg(empty.ctx, keys, "housekeeping.cadence"), "3d", "an empty local value falls through to the project");
});

test("a worktree reads the main checkout's local file, never one of its own, and the clone root follows each checkout it is asked about", (t) => {
  const main = project(t, "housekeeping.cadence: 1d\n", "housekeeping.cadence: 9d\n");
  const wt = path.join(tmpDir(t), "wt");
  git(main.root, "worktree", "add", "-q", wt, "-b", "wtbranch");
  // A local file placed inside the worktree itself must not be read: one local file serves every worktree of a clone.
  fs.mkdirSync(path.join(wt, ".ai"), { recursive: true });
  fs.writeFileSync(path.join(wt, ".ai", "config.local.yaml"), "housekeeping.cadence: 5d\n");
  const other = project(t, "housekeeping.cadence: 1d\n", "housekeeping.cadence: 3d\n");

  // Compared in the port's spelling of a path: on Windows a root git answered has forward slashes, one given back as it came
  // does not.
  const F = paths.fromOs;
  assert.equal(F(cloneRoot(main.root)), F(main.root), "a plain checkout's clone root is itself");
  assert.equal(F(cloneRoot(wt)), F(main.root));
  assert.equal(F(localConfigFile({ root: wt })), F(path.join(main.root, ".ai", "config.local.yaml")));
  // The port keeps no per-process cache of the root: a command that goes on to read another checkout is answered for that one.
  const answers = [wt, other.root, wt].map((root) => `${F(cloneRoot(root))}|${cfg(ctxAt(root), keys, "housekeeping.cadence")}`);
  assert.deepEqual(answers, [`${F(main.root)}|9d`, `${F(other.root)}|3d`, `${F(main.root)}|9d`]);
});

test("agent.git is never read from the project's config, only from the local file; none by default, any other value is read as it is and is no level", (t) => {
  const committed = project(t, "agent.git: pr\n");
  assert.equal(cfg(committed.ctx, keys, "agent.git", "none"), "none");

  const local = project(t, "agent.git: pr\n", "agent.git: commit\n");
  assert.equal(cfg(local.ctx, keys, "agent.git", "none"), "commit");

  const unset = project(t, "");
  assert.equal(cfg(unset.ctx, keys, "agent.git", "none"), "none");
  assert.equal(agentGitLevel("none"), true);

  const odd = project(t, "", "agent.git: yolo\n");
  const value = cfg(odd.ctx, keys, "agent.git", "none");
  assert.equal(value, "yolo", "the invalid value is still read, so it can be named");
  assert.equal(agentGitLevel(value), false);
  assert.deepEqual(["none", "commit", "push", "pr", "merge"].filter(agentGitLevel), ["none", "commit", "push", "pr", "merge"]);
});

test("doctor reports an agent.git set in .ai/config.yaml as ignored there, and an invalid local value as invalid", async (t) => {
  const committed = project(t, "agent.git: pr\n");
  const r = await jig(committed.root, ["doctor"]);
  assert.match(r.out, /^warn {2}agent\.git: set in \.ai\/config\.yaml, ignored there$/m, r.out);
  assert.match(r.out, /fix: move it to \.ai\/config\.local\.yaml/);

  const odd = project(t, "", "agent.git: yolo\n");
  const bad = await jig(odd.root, ["doctor"]);
  assert.match(bad.out, /^warn {2}agent\.git: invalid value: yolo \(expected none\|commit\|push\|pr\|merge\)$/m, bad.out);
});

test("a duration is a number of days, or a number with d, h, m or s", () => {
  assert.equal(["1d", "2h", "30m", "45"].map(durationSeconds).join(" "), "86400 7200 1800 3888000");
  assert.equal(durationSeconds("45s"), 45);
});

test("the content hash of a file is the one `git hash-object` gives", async (t) => {
  const { root, ctx } = project(t, "");
  fs.writeFileSync(path.join(root, "README.md"), "# fixture\n");
  const [got] = await hashPaths(ctx, ["README.md"]);
  assert.equal(got?.hash, git(root, "hash-object", "README.md").trim());
});

test("a relative link target is worked out by text, component by component, the odd paths included", () => {
  const cases: Array<[string, string, string]> = [
    ["/p/.ai", "/src/scripts", "../../src/scripts"],
    ["/p/.claude/skills", "/p/skills/jig-task", "../../skills/jig-task"],
    ["/p/a", "/p/a", "."],
    ["/p/a", "/p/a/b/c", "b/c"],
    ["/p/a/b/c", "/p/a", "../.."],
    ["/p/a/", "/p/a/b", "b"],
    ["/p/a", "/p/a/", "."],
    ["/p//a", "/p/a/b", "../a/b"],
    ["/p/a b/c", "/p/a b/d e", "../d e"],
    ["/", "/a", "a"],
    ["/a", "/", ".."],
    ["a/b", "a/c", "../c"],
    ["a", "b", "../b"],
    ["/p/a", "", "../.."],
    ["", "/p/a", "p/a"],
    ["", "", "."],
  ];
  for (const [from, to, want] of cases) assert.equal(relpathFrom(from, to), want, `<${from}> -> <${to}>`);
  assert.equal(relpathFrom("/p/.ai/profiles", "/src/profiles/shell"), "../../../src/profiles/shell");
  assert.deepEqual([relpath("/p/.ai/scripts", "/p"), relpath("/p/.ai/scripts", "/p/"), relpath("/q/.ai/scripts", "/p"), relpath("/p/x/y", "/p")], [".ai/scripts", ".ai/scripts", "/q/.ai/scripts", "x/y"]);
});

test("a name is looked up in a list of lines as a whole line and as a string, never as a pattern", () => {
  // `jig_has_line`: the registry's key column is asked through it (isKnownKey).
  const known = "housekeeping.cadence";
  assert.equal(isKnownKey(known), true);
  for (const miss of ["housekeeping", "cadence", "housekeeping.cadenc", "housekeeping.cadenc.", "housekeeping.*", "housekeeping.cadenc?", ""]) {
    assert.equal(isKnownKey(miss), false, JSON.stringify(miss));
  }
});
