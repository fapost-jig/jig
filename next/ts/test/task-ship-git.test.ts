// What `jig task ship` does with the checkout at each level of `agent.git`, and what it refuses before it commits or sends
// anything: the level, the message file, the branch, the index (what is staged, what the index leaves out, a new file nobody
// staged), the pull request's account, the forge's answers, the shipping record while a ship waits for CI, and the one
// line it says about a project no profile verifies. Moved from tests/task.t.sh (task bash-tests-to-ts-3); the project is the
// one of task-prdo-helpers.ts (a bare origin and a fake forge). The behaviour rests on
// adr-20260925-a-ship-refuses-before-it-sends (nothing leaves the machine before the ship says what it sends),
// adr-20260922-unattended-runs-ask-nothing-and-merge-on-green-ci (the merge level) and adr-20261110-a-clone-names-its-github-account
// (the account GitHub is asked as).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { shipSetup } from "./task-prdo-helpers.ts";
import type { Ship } from "./task-prdo-helpers.ts";
import { deadPid, rewriteState } from "./task-staging-helpers.ts";
import { jig, jigTask, ok, stateValue, taskProject, writeFile } from "./task-helpers.ts";
import type { Result } from "./task-helpers.ts";
import { Forge } from "../src/core/forge/forge.ts";
import type { JigCtx } from "../src/core/context.ts";
import type { ExecCmd, ExecFn, ExecResult } from "../src/core/exec.ts";
import { gitConfigEnv } from "./helpers.ts";

const SHIP = ["task", "ship", "T-1", "--message-file", "msg.txt"];
const WHO = "task ship";
const PR = "https://github.com/example/example/pull/99";

type T = { after(fn: () => void): void };

/** `ship_setup` and friends: the base flow on GitHub, T-1 started and routed, a change staged, shipping at `level`. */
const setup = (t: T, level: string): Promise<Ship> => shipSetup(t, level, "");
const head = (s: Ship): string => s.git("rev-parse", "HEAD").trim();
/** The bare origin has the branch (read there, so a project whose origin reads as GitHub's is not asked over the network). */
const originHas = (s: Ship, branch: string): boolean => s.originGit("for-each-ref", "--format=%(refname)", `refs/heads/${branch.replace(/^refs\/heads\//, "")}`).trim() !== "";

test("at none the ship exits 3 and changes nothing; an invalid level, a missing or absent message file and an unknown task are refused", async (t) => {
  const s = await setup(t, "none");
  const before = head(s);
  let r = await s.run(...SHIP);
  assert.equal(r.code, 3, r.all);
  assert.ok(r.all.includes("task ship: agent.git is none in this clone; the human commits"), r.all);
  assert.equal(head(s), before);
  assert.ok(s.git("status", "--porcelain", "--", "ship.txt").includes("A  ship.txt"));

  s.local("agent.git", "yolo");
  r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("task ship: invalid agent.git: yolo (expected none|commit|push|pr|merge)"), r.all);

  r = await s.run("task", "ship", "T-1");
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("--message-file is required"), r.all);
  r = await s.run("task", "ship", "T-1", "--message-file", "nope.txt");
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("--message-file: no such file: nope.txt"), r.all);
  r = await s.run("task", "ship", "NOPE", "--message-file", "msg.txt");
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("unknown task: NOPE"), r.all);
  assert.equal(head(s), before);
});

test("a ship refuses before it commits: no knowledge decision, the wrong branch, a task on its own base, a staged workspace path", async (t) => {
  const s = await setup(t, "commit");
  const before = head(s);
  const stateText = fs.readFileSync(path.join(s.dir, ".ai", "workspace", "tasks", "T-1", "state"), "utf8");

  rewriteState(s, (x) => x.replace("knowledge_consolidated: true", "knowledge_consolidated: false"));
  let r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("requires knowledge_consolidated true"), r.all);
  assert.ok(r.all.includes("jig task set T-1 knowledge_consolidated true"), r.all);
  rewriteState(s, () => stateText);

  s.git("checkout", "-q", "main");
  r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("current branch is main, but T-1 is on task/T-1"), r.all);
  s.git("checkout", "-q", "task/T-1");

  // One shared branch (git.branch_per_task false): the task's branch is the base itself.
  rewriteState(s, (x) => x.replace("branch: task/T-1", "branch: main"));
  r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("is its own base"), r.all);
  rewriteState(s, () => stateText);

  // .ai/workspace is ignored; -f is the one way such a path could still end up staged.
  writeFile(s.dir, ".ai/workspace/tasks/T-1/scratch.md", "oops\n");
  s.git("add", "-f", ".ai/workspace/tasks/T-1/scratch.md");
  r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("staged changes under .ai/workspace/ or .ai/runtime/ are not shippable"), r.all);
  assert.ok(r.all.includes(".ai/workspace/tasks/T-1/scratch.md"), r.all);
  assert.equal(head(s), before);
});

test("at commit only what is staged is committed, nothing is pushed, and what the index leaves out is named", async (t) => {
  const s = await setup(t, "commit");
  writeFile(s.dir, "untouched.txt", "not staged\n");
  fs.appendFileSync(path.join(s.dir, ".ai", "config.yaml"), "edit\n");
  const r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("committed "), r.out);
  assert.ok(r.out.includes("stopped at commit: push is the human's"), r.out);
  assert.ok(!r.out.includes("pushed "), r.out);
  assert.ok(r.all.includes("not part of this commit"), r.all);
  assert.ok(r.all.includes(".ai/config.yaml") && r.all.includes("untouched.txt"), r.all);
  assert.ok(!r.all.includes("msg.txt"), "the message file is the ship's own input, not a change left out");
  assert.equal(s.git("status", "--porcelain", "--", "ship.txt"), "");
  assert.ok(s.git("status", "--porcelain", "--", ".ai/config.yaml").includes(" M .ai/config.yaml"));
  assert.ok(s.git("status", "--porcelain", "--", "untouched.txt").includes("?? untouched.txt"));
  assert.ok(!originHas(s, "task/T-1"));
});

test("an empty branch refuses before anything leaves the machine, at merge and at commit", async (t) => {
  const s = await setup(t, "merge");
  s.git("rm", "-q", "--cached", "ship.txt");
  fs.rmSync(path.join(s.dir, "ship.txt"));
  const before = head(s);
  let r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("nothing to ship"), r.all);
  assert.ok(r.all.includes("The index was empty"), r.all);
  assert.ok(!originHas(s, "task/T-1"), "the branch must not be pushed");
  assert.deepEqual(s.forge.calls, [], "the forge must not be asked anything");
  assert.equal(s.stub.createArgv, undefined);

  s.local("agent.git", "commit");
  r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("nothing to ship"), r.all);
  assert.equal(head(s), before);
});

test("with nothing staged the ship goes on from the earlier commit, stages what is tracked, and refuses a new file nobody staged", async (t) => {
  const s = await setup(t, "push");
  s.git("commit", "-q", "-m", "committed by an earlier run");
  const earlier = head(s);

  // An empty index with a clean tree: the earlier commit is what ships.
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("nothing staged; no commit"), r.out);
  assert.ok(r.out.includes("pushed task/T-1"), r.out);
  assert.equal(head(s), earlier);

  // A tracked change nobody staged is staged by the ship; the message file stays untracked.
  fs.appendFileSync(path.join(s.dir, "ship.txt"), "the line the agent forgot to stage\n");
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("nothing was staged; staged the tracked changes:"), r.out);
  assert.ok(r.out.includes("ship.txt"), r.out);
  assert.ok(r.out.includes("committed "), r.out);
  assert.ok(r.out.includes("pushed task/T-1"), r.out);
  assert.equal(s.git("status", "--porcelain", "--", "ship.txt"), "");
  assert.ok(s.git("show", "HEAD:ship.txt").includes("the line the agent forgot to stage"));
  assert.ok(s.git("status", "--porcelain", "--", "msg.txt").includes("?? msg.txt"));

  // Inputs in a subdirectory or outside the tree are not new files; a tracked file under the workspace is never staged.
  s.local("agent.git", "push");
  fs.rmSync(path.join(s.dir, "msg.txt"));
  writeFile(s.dir, "notes/body.txt", "Body of the pull request.\n");
  const outside = path.join(path.dirname(s.dir), `${path.basename(s.dir)}.empty`);
  writeFile(outside, "msg.txt", "Ship T-1\n\nMessage kept outside the tree.\n");
  writeFile(s.dir, ".ai/workspace/kept.md", "workspace note\n");
  s.git("add", "-f", ".ai/workspace/kept.md");
  s.git("commit", "-q", "-m", "a tracked file under the workspace");
  fs.appendFileSync(path.join(s.dir, ".ai", "workspace", "kept.md"), "edited later\n");
  fs.appendFileSync(path.join(s.dir, "ship.txt"), "another forgotten line\n");
  r = await s.run("task", "ship", "T-1", "--message-file", path.join(outside, "msg.txt"), "--body-file", "notes/body.txt");
  assert.equal(r.code, 0, r.all);
  assert.ok(!r.all.includes("are not tracked by git"), r.all);
  assert.ok(r.out.includes("nothing was staged; staged the tracked changes:"), r.out);
  assert.equal(s.git("status", "--porcelain", "--", "ship.txt"), "");
  assert.ok(!s.git("show", "--name-only", "--format=", "HEAD").includes(".ai/workspace"));
  assert.ok(s.git("status", "--porcelain", "--", ".ai/workspace/kept.md").includes(" M .ai/workspace/kept.md"));
  assert.ok(s.git("status", "--porcelain", "--", "notes/body.txt").includes("?? notes/"));

  // An untracked file with nothing staged: refused, with nothing staged, pushed or asked of the forge.
  writeFile(s.dir, "msg.txt", "Ship T-1\n\nBody.\n");
  s.local("agent.git", "merge");
  fs.appendFileSync(path.join(s.dir, "ship.txt"), "tracked edit\n");
  writeFile(s.dir, "new.txt", "new\n");
  const pushed = s.remoteRef("refs/heads/task/T-1");
  const tip = head(s);
  r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("nothing is staged, and these files are not tracked by git:"), r.all);
  assert.ok(r.all.includes("new.txt"), r.all);
  assert.ok(!r.all.includes("msg.txt"), r.all);
  assert.ok(r.all.includes("git add -u"), "a refusal for a new file says to stage the tracked changes too");
  assert.equal(head(s), tip);
  assert.equal(s.git("diff", "--cached", "--name-only"), "");
  assert.equal(s.remoteRef("refs/heads/task/T-1"), pushed, "the branch must not move");
  assert.deepEqual(s.forge.calls, [], "the forge must not be asked anything");
});

/** The files of the commit the merge level shipped: the one by its message, which the reflog still holds after the merge. */
const shippedFiles = (s: Ship): string => s.git("show", "--name-only", "--format=", s.git("log", "-g", "-1", "--format=%H", "--grep=^Ship T-1", "HEAD").trim());

/** A tracked change in the project's config that the index leaves out, beside the staged ship.txt. */
const leaveOut = (s: Ship): void => fs.appendFileSync(path.join(s.dir, ".ai", "config.yaml"), "tracked edit\n");

test("at merge an index that leaves a change out is refused naming it, and goes through once the whole change is staged", async (t) => {
  const s = await setup(t, "merge");
  const before = head(s);
  const sentNothing = (): void => {
    assert.equal(head(s), before, "nothing may be committed");
    assert.ok(!originHas(s, "task/T-1"), "the branch must not be pushed");
    assert.deepEqual(s.forge.calls, [], "the forge must not be asked anything");
  };

  // A new file nobody staged.
  writeFile(s.dir, "forgotten.txt", "forgotten\n");
  let r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("forgotten.txt"), r.all);
  sentNothing();
  fs.rmSync(path.join(s.dir, "forgotten.txt"));

  // A tracked change nobody staged.
  leaveOut(s);
  r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("this commit would merge without these changes:"), r.all);
  assert.ok(r.all.includes(".ai/config.yaml"), r.all);
  assert.ok(r.all.includes("--partial"), r.all);
  assert.ok(!r.all.includes("msg.txt"), r.all);
  sentNothing();
  assert.equal(s.git("diff", "--cached", "--name-only").trim(), "ship.txt", "the index stays as the caller left it");

  s.git("add", "-u");
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`merged ${PR}`), r.out);
  assert.ok(!r.all.includes("not part of this commit"), r.all);
  const files = shippedFiles(s);
  assert.ok(files.includes(".ai/config.yaml") && files.includes("ship.txt"), files);
});

test("with --partial the merge takes what is staged and names the rest; a draft is committed and never refused for what the index leaves out", async (t) => {
  let s = await setup(t, "merge");
  leaveOut(s);
  let r = await s.run(...SHIP, "--partial");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`merged ${PR}`), r.out);
  assert.ok(r.all.includes("not part of this commit"), r.all);
  assert.ok(r.all.includes(".ai/config.yaml"), r.all);
  assert.ok(!r.all.includes("would merge without"), r.all);
  assert.equal(shippedFiles(s).trim(), "ship.txt");

  s = await setup(t, "merge");
  leaveOut(s);
  r = await s.run(...SHIP, "--draft");
  assert.equal(r.code, 0, r.all);
  assert.ok(!r.all.includes("would merge without"), r.all);
  assert.ok(r.out.includes("committed "), r.out);
  assert.ok(r.all.includes("not part of this commit"), r.all);
  assert.equal(s.stub.mergeArgv, undefined);
});

const done = (code: number, stdout = "", stderr = ""): Promise<ExecResult> => Promise.resolve({ code, stdout: Buffer.from(stdout), stderr: Buffer.from(stderr) });

/**
 * `ship_ambiguous_setup`'s `gh`: three accounts, alice (active) and bob and carol, of which only bob and carol may push;
 * the token of each is `tok-<login>`, and `api user` answers as the token says (carol without one, as the account the
 * environment's own token names). The project reads as GitHub's example/example to Jig while git still reaches the bare
 * origin. Every `gh` call is logged as `<arguments> GH_TOKEN=<value>`; `refuse` makes `pr create` fail the way GitHub does
 * for an account that is not a collaborator.
 */
function accounts(s: Ship, o: { refuse?: boolean } = {}): { run(argv: string[], env?: Record<string, string>): Promise<Result & { all: string }>; tokenLog: string[] } {
  // Fetches go to GitHub's URL (rewritten to the bare repository below); pushes go to the bare repository itself.
  s.git("remote", "set-url", "origin", "https://github.com/example/example.git");
  s.git("remote", "set-url", "--push", "origin", s.origin);
  const tokenLog: string[] = [];
  const wrapExec = (inner: ExecFn): ExecFn => (cmd: ExecCmd, args, opts = {}) => {
    if (cmd === "gh") {
      const token = opts.env?.["GH_TOKEN"] ?? "";
      if (args[0] === "auth" && args[1] === "status") {
        tokenLog.push(`${args.join(" ")} GH_TOKEN=${token}`);
        return done(0, ["github.com", ...["alice", "bob", "carol"].flatMap((a) => [`  Logged in to github.com account ${a} (keyring)`, `  - Active account: ${a === "alice"}`])].join("\n") + "\n");
      }
      if (args[0] === "auth" && args[1] === "token") {
        tokenLog.push(`${args.join(" ")} GH_TOKEN=${token}`);
        const user = args[args.indexOf("--user") + 1] ?? "";
        return ["alice", "bob", "carol"].includes(user) ? done(0, `tok-${user}\n`) : done(1);
      }
      tokenLog.push(`${args.join(" ")} GH_TOKEN=${token}`);
      if (args[0] === "api" && args.includes("user")) return done(0, token.startsWith("tok-") ? `${token.slice(4)}\n` : "carol\n");
      if (args[0] === "api") return done(0, token === "tok-bob" || token === "tok-carol" ? "true false false\n" : "false false false\n");
      if (o.refuse === true && args[0] === "pr" && args[1] === "create") return done(1, "", "pull request create failed: GraphQL: must be a collaborator (createPullRequest)\n");
    }
    if (cmd === "git" && !args.includes("get-url") && !args.includes("config")) {
      const env = { ...opts.env, ...gitConfigEnv(`url.${s.origin}.insteadOf`, "https://github.com/example/example.git") };
      return inner(cmd, args, { ...opts, env });
    }
    return inner(cmd, args, opts);
  };
  return {
    tokenLog,
    run: async (argv, env = {}) => {
      const r = await jig(s.dir, argv, { env: { ...s.env, ...env }, forge: s.forge, wrapExec });
      return { ...r, all: r.out + r.err };
    },
  };
}

test("at commit and at push the ship never asks which GitHub account is the clone's", async (t) => {
  for (const level of ["commit", "push"]) {
    const s = await setup(t, level);
    const as = accounts(s);
    const r = await as.run(SHIP);
    assert.equal(r.code, 0, `${level}: ${r.all}`);
    assert.ok(!r.all.includes("several gh accounts"), r.all);
    assert.deepEqual(as.tokenLog, [], `${level}: gh was asked something`);
  }
});

test("at pr a ship that cannot tell the account refuses before it pushes, and naming one is the way out", async (t) => {
  const s = await setup(t, "pr");
  const as = accounts(s);
  const before = head(s);
  let r = await as.run(SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("several gh accounts may push"), r.all);
  assert.ok(r.all.includes("github.account"), r.all);
  assert.ok(r.all.includes("Nothing was sent; the commit is on this machine"), r.all);
  // The commit stays local: a ship that refuses for its own reasons has not asked the forge anything yet.
  assert.equal(s.git("rev-parse", "HEAD~1").trim(), before, "the refusal left more or less than the one local commit");
  assert.ok(!originHas(s, "refs/heads/task/T-1"), "origin got a new branch");
  assert.equal(as.tokenLog.filter((l) => l.startsWith("pr create")).length, 0, "a pull request was opened");

  s.local("github.account", "bob");
  r = await as.run(SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(as.tokenLog.filter((l) => l.startsWith("pr create")).join("\n").includes("GH_TOKEN=tok-bob"), as.tokenLog.join("\n"));
});

test("a github.account the machine does not hold refuses before the push", async (t) => {
  const s = await setup(t, "pr");
  const as = accounts(s);
  s.local("github.account", "dave");
  const before = head(s);
  const r = await as.run(SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("github.account is dave"), r.all);
  assert.ok(r.all.includes("Nothing was sent; the commit is on this machine"), r.all);
  assert.equal(s.git("rev-parse", "HEAD~1").trim(), before);
  assert.equal(as.tokenLog.filter((l) => l.startsWith("pr create")).length, 0);
});

test("a pull request GitHub refuses to create names the account it asked as: the environment's token, or the clone's github.account", async (t) => {
  const s = await setup(t, "pr");
  const as = accounts(s, { refuse: true });
  s.local("github.account", "bob");
  let r = await as.run(SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("gh pr create failed"), r.all);
  assert.ok(r.all.includes("must be a collaborator"), r.all);
  assert.ok(r.all.includes("It asked GitHub as bob (github.account)."), r.all);
  assert.ok(!r.all.includes("tok-"), r.all);

  // The environment's token overrides every account of gh, and the message says so without printing it.
  r = await as.run(SHIP, { GH_TOKEN: "from-a-direnv-envrc" });
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("must be a collaborator"), r.all);
  assert.ok(r.all.includes("It asked GitHub as carol: GH_TOKEN is set in the environment Jig runs in"), r.all);
  assert.ok(r.all.includes("Remove GH_TOKEN from that environment"), r.all);
  assert.ok(!r.all.includes("from-a-direnv-envrc"), r.all);
});

test("the pull request is opened as the account the clone names", async (t) => {
  const s = await setup(t, "pr");
  const as = accounts(s);
  s.local("github.account", "bob");
  const r = await as.run(SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`pr ${PR}`), r.out);
  const log = as.tokenLog;
  assert.ok(log.filter((l) => l.startsWith("pr create")).join("\n").includes("GH_TOKEN=tok-bob"), log.join("\n"));
  assert.ok(log.filter((l) => l.startsWith("pr list")).join("\n").includes("GH_TOKEN=tok-bob"), log.join("\n"));
  assert.ok(!r.all.includes("tok-"), r.all);
  assert.ok(!log.join("\n").includes("GH_TOKEN=tok-alice"), log.join("\n"));
});

test("at push the branch is pushed and the ship stops, and git is never allowed to wait for a prompt", async (t) => {
  const s = await setup(t, "push");
  const pushes: { args: readonly string[]; env: Record<string, string | undefined> }[] = [];
  const wrapExec = (inner: ExecFn): ExecFn => (cmd: ExecCmd, args, opts = {}) => {
    if (cmd === "git" && args.includes("push")) pushes.push({ args, env: { ...opts.env } });
    return inner(cmd, args, opts);
  };
  const r = await jig(s.dir, SHIP, { env: s.env, forge: s.forge, wrapExec });
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes("committed "), r.out);
  assert.ok(r.out.includes("pushed task/T-1"), r.out);
  assert.ok(r.out.includes("stopped at push: the pull request is the human's"), r.out);
  assert.ok(s.remoteRef("refs/heads/task/T-1").length > 0, "the branch is on origin");
  assert.deepEqual(s.forge.calls, [], "the forge is asked nothing at push");
  const push = pushes.find((p) => p.args.join(" ").endsWith("push -u origin task/T-1"));
  assert.ok(push !== undefined, JSON.stringify(pushes));
  assert.equal(push.env["GIT_TERMINAL_PROMPT"], "0");
  assert.ok((push.env["GIT_SSH_COMMAND"] ?? "").includes("BatchMode=yes"), `GIT_SSH_COMMAND must carry -o BatchMode=yes: ${push.env["GIT_SSH_COMMAND"]}`);
});

test("at pr the pull request goes into the base branch and its url is recorded; one already open is reported, not duplicated, and recorded too", async (t) => {
  const s = await setup(t, "pr");
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("committed ") && r.out.includes("pushed task/T-1"), r.out);
  assert.ok(r.out.includes(`pr ${PR}`), r.out);
  const argv = s.stub.createArgv ?? "";
  assert.ok(argv.includes("--base\nmain\n"), `the pull request must target the task's own base: ${argv}`);
  assert.ok(argv.includes("--head\ntask/T-1\n"), argv);
  assert.ok(argv.includes("--title\nShip T-1\n"), argv);
  assert.equal(stateValue(s.dir, "T-1", "pr_url"), PR);

  // Shipped again with a pull request open: the forge's answer is reported, not a second one created.
  const open = "https://github.com/example/example/pull/7";
  s.stub.existing = open;
  s.stub.createArgv = undefined;
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`pr ${open} (already open)`), r.out);
  assert.equal(s.stub.createArgv, undefined);
  assert.equal(s.stub.readyArgv, undefined, "a ship that is not a draft leaves the open pull request ready for review");
  assert.equal(s.stub.editArgv, undefined, "and does not replace its body");
  assert.equal(stateValue(s.dir, "T-1", "pr_url"), open);
});

/** The project of `ship_stub_glab`: GitLab is the forge, the config change staged with the task's. */
async function gitlab(t: T): Promise<Ship> {
  const s = await setup(t, "pr");
  s.cfg("forge", "gitlab");
  s.git("add", ".ai/config.yaml");
  return s;
}

test("on GitLab a merge request is opened into the base, one already open is reported with its own url, and a refusal of the create dies", async (t) => {
  let s = await gitlab(t);
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("committed ") && r.out.includes("pushed task/T-1"), r.out);
  assert.ok(r.out.includes("pr https://gitlab.example/example/example/-/merge_requests/99"), r.out);
  const argv = s.stub.glabCreateArgv ?? "";
  assert.ok(argv.includes("--target-branch\nmain\n"), `the merge request must target the task's own base: ${argv}`);
  assert.ok(argv.includes("--source-branch\ntask/T-1\n"), argv);
  assert.ok(argv.includes("--title\nShip T-1\n"), argv);

  s = await gitlab(t);
  s.forge.rules.unshift({
    cmd: "glab",
    match: /^mr list/,
    answer: { stdout: '[{"web_url":"https://gitlab.example/x/-/merge_requests/7","author":{"web_url":"https://gitlab.example/joe"}}]\n' },
  });
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("pr https://gitlab.example/x/-/merge_requests/7 (already open)"), r.out);
  assert.ok(!r.out.includes("gitlab.example/joe"), "the author's web_url is not the merge request's");
  assert.equal(s.stub.glabCreateArgv, undefined);
  assert.equal(s.stub.glabUpdateArgv, undefined, "a ship that is not a draft does not touch the open merge request");

  s = await gitlab(t);
  s.forge.rules.unshift({ cmd: "glab", match: /^mr create/, answer: { code: 1, stderr: "error: not authorized\n" } });
  r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("glab mr create failed"), r.all);
});

test("at merge the pull request is merged at the shipped commit on green checks, by the method the repository allows, and by no override", async (t) => {
  let s = await setup(t, "merge");
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`pr ${PR}`) && r.out.includes(`merged ${PR}`), r.out);
  let argv = s.stub.mergeArgv ?? "";
  assert.ok(argv.includes(PR), argv);
  // The shipped commit by its message: after the merge the checkout is back on main and the task's branch is gone.
  const shipped = s.git("log", "-g", "-1", "--format=%H", "--grep=^Ship T-1", "HEAD").trim();
  assert.ok(argv.includes(`--match-head-commit\n${shipped}\n`), argv);
  assert.ok(argv.includes("--merge"), argv);
  for (const flag of ["--admin", "--auto ", "--auto-merge=true"]) assert.ok(!s.calls().includes(flag), `${flag}: ${s.calls()}`);

  // A repository that allows no merge commit takes the squash, and only it.
  s = await setup(t, "merge");
  s.stub.repo = "false true true";
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("merged "), r.out);
  argv = s.stub.mergeArgv ?? "";
  assert.ok(argv.includes("--squash") && !argv.includes("--merge"), argv);
});

/**
 * The shipping record as the ship's wait for CI sees it: the first `pr checks` of the forge copies what the record
 * holds then (its text and the files beside it), as the bash tests' `gh-hook-checks.sh` did.
 */
function watchRecord(s: Ship): { text: string | undefined; listing: string[] | undefined } {
  const seen: { text: string | undefined; listing: string[] | undefined } = { text: undefined, listing: undefined };
  const dir = path.join(s.dir, ".ai", "runtime", "shipping");
  s.forge.rules.unshift({
    cmd: "gh",
    match: /^pr checks/,
    answer: (args) => {
      if (seen.text === undefined && fs.existsSync(path.join(dir, "T-1"))) {
        seen.text = fs.readFileSync(path.join(dir, "T-1"), "utf8");
        seen.listing = fs.readdirSync(dir);
      }
      return s.stub.gh(args);
    },
  });
  return seen;
}

test("a ship waiting for CI to merge keeps a shipping record, with its pid, start and deadline, and removes it when the wait ends", async (t) => {
  // The staging flow: the landing waits.
  let s = await shipSetup(t, "merge");
  s.stub.review = "APPROVED|APPROVED";
  let seen = watchRecord(s);
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`landed ${PR} on staging`), r.out);
  assert.ok(seen.text !== undefined, "no record while the ship waited");
  assert.ok(/^pid: /m.test(seen.text), seen.text);
  assert.ok(/^since: 20/m.test(seen.text), seen.text);
  assert.equal(seen.text.split("\n").filter((l) => /^deadline: [0-9]+$/.test(l)).length, 1, "the record carries a numeric deadline");
  assert.deepEqual(seen.listing, ["T-1"], "no temporary file is left beside the record");
  assert.ok(!fs.existsSync(path.join(s.dir, ".ai", "runtime", "shipping", "T-1")), "the record goes when the wait ends");

  // The direct flow: the merge waits.
  s = await setup(t, "merge");
  seen = watchRecord(s);
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`merged ${PR}`), r.out);
  assert.ok(/^since: 20/m.test(seen.text ?? ""), seen.text);
  assert.ok(!fs.existsSync(path.join(s.dir, ".ai", "runtime", "shipping", "T-1")));
});

test("task list --json reports a ship that lives as its start, and null for a dead pid, a past, missing or malformed deadline, deleting nothing", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  const list = async (): Promise<string> => (await jigTask(dir, ["list", "--json"])).out;
  const record = path.join(dir, ".ai", "runtime", "shipping", "T-1");
  const write = (lines: string): void => writeFile(dir, ".ai/runtime/shipping/T-1", lines);
  const since = "since: 2026-11-13T10:00:00Z\n";
  const future = Math.floor(Date.now() / 1000) + 3600;
  const live = `pid: ${process.pid}\n`;

  assert.ok((await list()).includes('"shipping":null'));

  write(`${live}${since}deadline: ${future}\n`);
  assert.ok((await list()).includes('"pull_request":null,"shipping":{"since":"2026-11-13T10:00:00Z"},"housekeeping_flags"'));

  // The ship is gone: its pid is of a process that ran and ended.
  write(`pid: ${await deadPid()}\n${since}deadline: ${future}\n`);
  assert.ok((await list()).includes('"shipping":null'));
  assert.ok(fs.existsSync(record), "a read deletes nothing");

  // A live pid with a deadline in the past is a recycled pid of a killed ship; no deadline, or one that is no number, reads the same.
  for (const lines of [`${live}${since}deadline: 1000\n`, `${live}${since}`, `${live}${since}deadline: abc\n`]) {
    write(lines);
    assert.ok((await list()).includes('"shipping":null'), lines);
    assert.ok(fs.existsSync(record), "a read deletes nothing");
  }
});

test("a ship says so when no profile covers the project, and is silent once a profile, or a listed layer's base, does", async (t) => {
  const s = await setup(t, "commit");
  const configFile = path.join(s.dir, ".ai", "config.yaml");

  // The fixture project names no profiles, so it runs `generic` alone, which declares `detect: always` and so covers no stack. Said, never enforced.
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("committed "), r.out);
  assert.ok(r.out.includes("no profile covers this project, so nothing verifies it; this ships unverified"), r.out);

  // A profile that claims a stack rather than covering everything.
  const profiles = async (name: string, files: Record<string, string>, list: string): Promise<void> => {
    for (const [n, text] of Object.entries(files)) writeFile(s.dir, `.ai/profiles/${n}/profile.yaml`, text);
    fs.writeFileSync(configFile, `${fs.readFileSync(configFile, "utf8").replace(/^profiles:.*\n/gm, "")}profiles: ${list}\n`);
    assert.match(fs.readFileSync(configFile, "utf8"), new RegExp(`^profiles: ${list.replace(/[[\]]/g, "\\$&")}$`, "m"), name);
    s.git("add", ".ai/profiles", ".ai/config.yaml");
  };
  await profiles("stack", { stack: "name: stack\ndescription: fixture profile that covers a stack.\ndetect: [stack.toml]\n" }, "[generic, stack]");
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("committed "), r.out);
  assert.ok(!r.all.includes("ships unverified"), r.all);

  // A layer that verifies nothing itself, listed instead of the profile it extends.
  await profiles("layer", { layer: "name: layer\nextends: stack\nverifies: nothing\n" }, "[generic, layer]");
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("committed "), r.out);
  assert.ok(!r.all.includes("ships unverified"), r.all);
});

test("every step that leaves the machine refuses until the ship has said what it sends", async () => {
  // The guard fires before the forge reads anything of the project, so no project is needed to reach it.
  const forge = new Forge({} as JigCtx, { at: undefined }, () => undefined);
  const expected = "a step that leaves this machine was reached before the ship checked what it has to send";
  await assert.rejects(forge.shipPush(WHO, "task/T-1", () => undefined), { message: new RegExp(expected) });
  await assert.rejects(forge.shipPr(WHO, "task/T-1", "main", "title", "msg.txt", () => undefined), { message: new RegExp(expected) });
  await assert.rejects(forge.shipMerge(WHO, "https://example.invalid/pull/1", "deadbeef", "any", () => undefined), { message: new RegExp(expected) });
});
