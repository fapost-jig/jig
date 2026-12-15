// The shared git-and-files helpers the commands lean on, as the port holds them: where a thing thrown away goes
// (trashDest), the base branch of a task and the ref a base resolves to (taskBase, baseRef), the `Epic:` line of a
// roadmap (epicLine), the branches fetched from origin without ever waiting for a prompt (Forge.fetchBranches), and the
// rule that the repository is where the command runs, not what the environment names (exec's GIT_LOCATION_ENV, projectRoot).
// Literal expectations only.
//
// Moved from tests/dispatcher.t.sh (task bash-tests-to-ts-7): test_jig_trash_dest_*, test_jig_task_base_*, test_jig_base_ref_*,
// test_jig_spec_epic_*, test_jig_fetch_branches_*, test_jig_require_repo_*.
// Rests on adr-0039 (a task has its own base), adr-0040 (epic branches), adr-20261130-the-typescript-port-reaches-the-os-only-through-core-os.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { systemClock } from "../src/core/clock.ts";
import type { JigCtx } from "../src/core/context.ts";
import { exec } from "../src/core/exec.ts";
import type { ExecCmd, ExecFn } from "../src/core/exec.ts";
import { Forge } from "../src/core/forge/forge.ts";
import { baseRef } from "../src/core/git/refs.ts";
import { LOCAL_KEYS, LOCAL_ONLY_KEYS } from "../src/core/config/registry.ts";
import { epicLine } from "../src/core/spec/roadmap.ts";
import { trashDest } from "../src/core/spec/draft.ts";
import { projectRoot } from "../src/core/storage/project.ts";
import { taskBase } from "../src/core/task/current.ts";
import { PINNED_DAY, addOrigin } from "./fixture-helpers.ts";
import { makeProject, tmpDir } from "./helpers.ts";
import { PINNED_NOW, execWith, git, writeFile } from "./task-helpers.ts";
import { paths } from "../src/core/os/paths.ts";

type T = { after(fn: () => void): void };

const keys = { local: new Set(LOCAL_KEYS), localOnly: new Set(LOCAL_ONLY_KEYS) };

/** A project on `main` with one commit and the given `.ai/config.yaml`, and the context the readers take (git isolated, clock pinned). */
function project(t: T, config = "profiles: [generic]\n"): { root: string; ctx: JigCtx } {
  const root = makeProject(tmpDir(t), config);
  return { root, ctx: ctxAt(root, execWith(root, undefined)) };
}

function ctxAt(root: string, run: ExecFn): JigCtx {
  return { root, exec: run, clock: systemClock({ JIG_NOW: PINNED_NOW }), env: {}, keys, lib: undefined };
}

const slashes = (p: string): string => p.replaceAll("\\", "/");

test("a trash destination is .ai/runtime/trash/<today>/<name>, then -2, -3 for a name taken, and nothing is created", (t) => {
  const { root, ctx } = project(t);
  const day = path.join(root, ".ai", "runtime", "trash", PINNED_DAY);
  assert.equal(slashes(trashDest(root, ctx.clock, "foo")), slashes(path.join(day, "foo")));
  assert.equal(fs.existsSync(path.join(root, ".ai", "runtime", "trash")), false, "asking creates nothing");

  fs.mkdirSync(day, { recursive: true });
  fs.writeFileSync(path.join(day, "foo"), "");
  assert.equal(slashes(trashDest(root, ctx.clock, "foo")), slashes(path.join(day, "foo-2")));
  fs.mkdirSync(path.join(day, "foo-2"));
  assert.equal(slashes(trashDest(root, ctx.clock, "foo")), slashes(path.join(day, "foo-3")));
});

test("a task's base is the field of its state, else the configured base, else main; an id that is no id never reaches a path", (t) => {
  const { root, ctx } = project(t, "profiles: [generic]\n");
  writeFile(root, ".ai/workspace/tasks/T-1/state", "task_id: T-1\nbranch: task/T-1\nbase_branch: epic/x\n");
  assert.equal(taskBase(ctx, "T-1"), "epic/x");
  assert.equal(taskBase(ctx, "no-such-task"), "main", "a missing state file falls back");
  // Planted where a traversal would land: none of these may be read.
  for (const trap of [".ai/workspace/etc/state", ".ai/workspace/tasks/-x/state", ".ai/workspace/tasks/state"]) writeFile(root, trap, "base_branch: evil\n");
  assert.equal(["", "-x", "../etc"].map((id) => `${id}=${taskBase(ctx, id)}`).join(" "), "=main -x=main ../etc=main");

  // A workspace started before base_branch existed carries no such line; a project may configure a base other than main.
  const other = project(t, "profiles: [generic]\ngit.base_branch: develop\n");
  writeFile(other.root, ".ai/workspace/tasks/T-1/state", "task_id: T-1\nbranch: task/T-1\n");
  assert.equal(taskBase(other.ctx, "T-1"), "develop");
});

test("a base resolves to its remote-tracking ref first, then the local branch, and to nothing when neither exists", async (t) => {
  const { root, ctx } = project(t);
  git(root, "branch", "feature");
  git(root, "branch", "local-only");
  // Landed means landed on the remote. Faked without a real remote: only whether the ref resolves to a commit is asked.
  git(root, "update-ref", "refs/remotes/origin/feature", git(root, "rev-parse", "HEAD").trim());
  assert.equal(await baseRef(ctx, "feature"), "refs/remotes/origin/feature");
  assert.equal(await baseRef(ctx, "local-only"), "refs/heads/local-only");
  assert.equal(await baseRef(ctx, "does-not-exist"), "");
  assert.equal(await baseRef(ctx, ""), "", "an empty name asks nothing");
});

/** An epic line as the port reads a roadmap: a byte string, one character per byte (`—` is its three UTF-8 bytes). */
const bytes = (s: string): string => Buffer.from(s, "utf8").toString("latin1");

test("a roadmap's Epic: line gives its branch and whether it is open or finished, with — - or -- before finished", () => {
  assert.equal(epicLine(bytes("Destination: x\n\nEpic: epic/alpha\n")), "epic/alpha open");
  assert.equal(epicLine(bytes("Destination: x\n\nEpic: epic/alpha — finished\n")), "epic/alpha finished");
  for (const sep of ["—", "-", "--"]) assert.equal(epicLine(bytes(`Destination: x\n\nEpic: epic/alpha ${sep} finished\n`)), "epic/alpha finished", `separator [${sep}]`);
  assert.equal(epicLine(bytes("Destination: x\n\nNothing here.\n")), "", "no line: nothing, and that is no failure");
  assert.equal(epicLine(bytes("Destination: x\n\nEpic: epic/alpha\nEpic: epic/alpha\n")), "epic/alpha open", "the same line repeated is fine");
  // Two lines that disagree are a guess about which base a task is cut from, so they are refused: on the branch, or on the state alone.
  assert.equal(epicLine(bytes("Destination: x\n\nEpic: epic/alpha\nEpic: epic/beta\n")), undefined);
  assert.equal(epicLine(bytes("Destination: x\n\nEpic: epic/alpha\nEpic: epic/alpha — finished\n")), undefined);
});

/** A Forge whose git calls are the real ones, recorded when they fetch. Warnings land in `said`. */
function forgeAt(root: string): { forge: Forge; fetches: Array<{ args: readonly string[]; env: Record<string, string | undefined> }>; said: string[] } {
  const fetches: Array<{ args: readonly string[]; env: Record<string, string | undefined> }> = [];
  const inner = execWith(root, undefined);
  const run: ExecFn = (cmd: ExecCmd, args, opts = {}) => {
    if (cmd === "git" && args.includes("fetch")) fetches.push({ args, env: { ...opts.env } });
    return inner(cmd, args, opts);
  };
  const said: string[] = [];
  return { forge: new Forge(ctxAt(root, run), { at: undefined }, (s) => said.push(s)), fetches, said };
}

test("fetching branches does nothing without an origin; a failure is a warning, not a stop", async (t) => {
  const none = project(t);
  const a = forgeAt(none.root);
  await a.forge.fetchBranches("who", ["main"]);
  assert.deepEqual([a.fetches.length, a.said], [0, []]);

  const broken = project(t);
  git(broken.root, "remote", "add", "origin", path.join(broken.root, "no-such-remote"));
  const b = forgeAt(broken.root);
  await b.forge.fetchBranches("spec epic", ["main"]);
  assert.deepEqual(b.said, ["jig: warning: spec epic: could not fetch main from origin; using the refs this checkout has\n"]);
});

test("a fetch never waits for a prompt, and a branch origin does not have does not stop the ones it has", async (t) => {
  const { root } = project(t);
  addOrigin(root);
  git(root, "branch", "real-branch");
  git(root, "push", "-q", "origin", "real-branch");
  // refs/remotes/origin/real-branch does not exist here yet: it can only appear through fetchBranches' own fetch.
  const f = forgeAt(root);
  await f.forge.fetchBranches("who", ["no-such-branch", "real-branch"]);
  assert.deepEqual(f.said, ["jig: warning: who: could not fetch no-such-branch from origin; using the refs this checkout has\n"]);
  assert.equal(f.fetches.length, 2, "each branch is fetched on its own");
  for (const call of f.fetches) {
    assert.ok(call.args.join(" ").includes("fetch --quiet origin"), call.args.join(" "));
    assert.equal(call.env["GIT_TERMINAL_PROMPT"], "0");
    assert.ok((call.env["GIT_SSH_COMMAND"] ?? "").includes("BatchMode=yes"), `GIT_SSH_COMMAND must carry -o BatchMode=yes: ${call.env["GIT_SSH_COMMAND"]}`);
  }
  assert.equal(await baseRef(ctxAt(root, execWith(root, undefined)), "real-branch"), "refs/remotes/origin/real-branch");
});

/** Runs `fn` with `vars` set on this process, and puts the process back as it was. */
async function withProcessEnv<R>(vars: Record<string, string>, fn: () => Promise<R>): Promise<R> {
  const was: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    was[k] = process.env[k];
    process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(was)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test("the repository is where the command runs: a GIT_DIR naming another repository, or a ceiling that hides this one, change nothing", async (t) => {
  const { root } = project(t);
  const foreign = makeProject(tmpDir(t));
  fs.mkdirSync(path.join(root, "sub"));
  const env = { GIT_DIR: path.join(foreign, ".git"), GIT_WORK_TREE: foreign };
  assert.equal(await withProcessEnv(env, () => projectRoot({ exec }, root)), paths.fromOs(root));
  // GIT_CEILING_DIRECTORIES does not redirect the search, it stops it: discovery from a subdirectory would find nothing.
  assert.equal(await withProcessEnv({ GIT_CEILING_DIRECTORIES: root }, () => projectRoot({ exec }, path.join(root, "sub"))), paths.fromOs(root));
});

test("a program Jig starts gets none of git's location variables, and keeps the ones that are configuration", async () => {
  const location = [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_INDEX_FILE",
    "GIT_NAMESPACE",
    "GIT_CEILING_DIRECTORIES",
    "GIT_DISCOVERY_ACROSS_FILESYSTEM",
  ];
  const nowhere = path.join(path.parse(process.cwd()).root, "nowhere");
  const set = Object.fromEntries(location.map((k) => [k, k === "GIT_NAMESPACE" ? "other" : k === "GIT_DISCOVERY_ACROSS_FILESYSTEM" ? "1" : nowhere]));
  const config = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(nowhere, "gitconfig") };
  // The child is Node, which prints the environment it was given. Configuration is not location: the test suite isolates
  // itself with GIT_CONFIG_NOSYSTEM, so clearing these would break the runner.
  const r = await withProcessEnv({ ...set, ...config }, () => exec("node", ["-p", "JSON.stringify(process.env)"]));
  assert.equal(r.code, 0, r.stderr.toString());
  const seen = JSON.parse(r.stdout.toString()) as Record<string, string>;
  assert.deepEqual(location.filter((k) => k in seen), []);
  assert.deepEqual([seen["GIT_CONFIG_NOSYSTEM"], seen["GIT_CONFIG_GLOBAL"]], ["1", config.GIT_CONFIG_GLOBAL]);
});
