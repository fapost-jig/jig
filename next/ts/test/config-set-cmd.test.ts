// `jig config set|unset|show --local` in-process, on a real repository: what the local file may hold, what each refusal leaves
// behind, and the readers that answer from it. Moved from v0.51.2 tests/config.t.sh (task bash-tests-to-ts-5, block CF1):
// the cases next/ts/test/config-command.test.ts does not pin on its own (a value table per key, the refusals of a repository
// that leave nothing written, an append, a dry run over an existing file, show of a file that holds only local keys, the
// help's unset line, the readers `jig_agent_git` and `jig_ci_timeout`).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { checkPairs } from "../src/core/config/command.ts";
import { JigError } from "../src/core/errors.ts";
import { agentGitLevel } from "../src/core/config/validate.ts";
import { agentGitLine } from "../src/core/status/report.ts";
import { cfg } from "../src/core/storage/config.ts";
import { shippingBegin } from "../src/core/task/shipsteps.ts";
import { accepts, configProject, jigConfig, jigCtx, local, rejects, tmpLeftovers } from "./config-helpers.ts";
import { jig } from "./task-helpers.ts";

const HEADER = "# Your own Jig settings for this clone: gitignored, never committed.\n# Only local keys are read from here (jig config set --local).\n";

test("set agent.git pr is read back by status as config.local, by the reader, and leaves the project's file alone", async (t) => {
  const dir = configProject(t);
  const project = fs.readFileSync(path.join(dir, ".ai/config.yaml"), "utf8");
  assert.equal(local(dir), undefined);
  const r = await jigConfig(dir, ["set", "agent.git", "pr", "--local"]);
  assert.equal(r.out, "config: agent.git: pr (.ai/config.local.yaml)\n");
  assert.equal(local(dir), `${HEADER}agent.git: pr\n`);
  const status = await jig(dir, ["status"]);
  assert.equal(status.code, 0, status.err);
  assert.ok(status.out.split("\n").includes("config.local: agent.git=pr"), status.out);
  assert.equal(cfg(jigCtx(dir), KEY_LISTS, "agent.git", "none"), "pr");
  assert.equal(fs.readFileSync(path.join(dir, ".ai/config.yaml"), "utf8"), project);
  assert.deepEqual(tmpLeftovers(dir), []);
});

test("set appends a key the file does not hold yet, after the lines it has", async (t) => {
  const dir = configProject(t);
  fs.writeFileSync(path.join(dir, ".ai/config.local.yaml"), "agent.git: commit\n");
  const r = await jigConfig(dir, ["set", "housekeeping.cadence", "5d", "--local"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(local(dir), "agent.git: commit\nhousekeeping.cadence: 5d\n");
  assert.deepEqual(tmpLeftovers(dir), []);
});

test("set --dry-run over an existing file prints the file with the pair replaced and leaves the file as it was", async (t) => {
  const dir = configProject(t);
  fs.writeFileSync(path.join(dir, ".ai/config.local.yaml"), "agent.git: commit\nhousekeeping.cadence: 1d\n");
  const r = await jigConfig(dir, ["set", "housekeeping.cadence", "9d", "--local", "--dry-run"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "agent.git: commit\nhousekeeping.cadence: 9d\n");
  assert.equal(r.err, "config: dry run, nothing written to .ai/config.local.yaml\n");
  assert.equal(local(dir), "agent.git: commit\nhousekeeping.cadence: 1d\n");
  assert.deepEqual(tmpLeftovers(dir), []);
});

test("in a repository, set and unset refuse a missing --local, a key of the team's file, an unknown flag and an odd pair, and write nothing", async (t) => {
  const dir = configProject(t);
  const project = fs.readFileSync(path.join(dir, ".ai/config.yaml"), "utf8");
  const cases: Array<[string[], string]> = [
    [["set", "agent.git", "pr"], "only --local is supported"],
    [["set", "agent.git", "pr"], ".ai/config.yaml is the team's file"],
    [["set", "git.base_branch", "other", "--local"], "is not a local key"],
    [["set", "agent.git", "pr", "--bogus"], "unknown flag: --bogus"],
    [["set", "agent.git", "--local"], "expected <key> <value> pairs"],
  ];
  for (const [args, message] of cases) {
    const r = await jigConfig(dir, args);
    assert.equal(r.code, 1, args.join(" "));
    assert.equal(r.out, "");
    assert.ok(r.err.includes(message), `${args.join(" ")}: ${r.err}`);
    assert.equal(local(dir), undefined, `${args.join(" ")} wrote the local file`);
    assert.equal(fs.readFileSync(path.join(dir, ".ai/config.yaml"), "utf8"), project, "project config was touched");
    assert.deepEqual(tmpLeftovers(dir), []);
  }
  // the same words from show and unset, and an unset that is refused leaves the file as it was
  const shown = await jigConfig(dir, ["show"]);
  assert.equal(shown.code, 1);
  assert.ok(shown.err.includes("only --local is supported"), shown.err);
  assert.ok(shown.err.includes(".ai/config.yaml is the team's file"), shown.err);
  fs.writeFileSync(path.join(dir, ".ai/config.local.yaml"), "agent.git: pr\n");
  const unset = await jigConfig(dir, ["unset", "agent.git"]);
  assert.equal(unset.code, 1);
  assert.ok(unset.err.includes("only --local is supported"), unset.err);
  assert.equal(local(dir), "agent.git: pr\n");
});

test("housekeeping.cadence takes whole days with or without the d, and nothing else", async (t) => {
  const dir = configProject(t);
  await accepts(dir, "housekeeping.cadence", "3d");
  await accepts(dir, "housekeeping.cadence", "2");
  await rejects(dir, "housekeeping.cadence", "12h");
  await rejects(dir, "housekeeping.cadence", "d");
  await rejects(dir, "housekeeping.cadence", "");
  await rejects(dir, "housekeeping.cadence", "3 d");
});

test("the duration keys take a whole number with d, h, m, s or none, and refuse anything else", async (t) => {
  const dir = configProject(t);
  for (const v of ["7d", "12h", "30m", "90s", "5"]) await accepts(dir, "housekeeping.trash_ttl", v);
  await rejects(dir, "housekeeping.trash_ttl", "7x");
  await rejects(dir, "housekeeping.trash_ttl", "-1d");
  // trash_ttl, abandoned_ttl and stale_after share one rule: the other two are spot-checked, so one dropped from it is caught
  await accepts(dir, "housekeeping.abandoned_ttl", "7d");
  await rejects(dir, "housekeeping.abandoned_ttl", "7x");
  await accepts(dir, "housekeeping.stale_after", "12h");
  await rejects(dir, "housekeeping.stale_after", "-1d");
});

test("hooks.timeout is a project key: set --local refuses it whatever the value, and writes nothing", async (t) => {
  const dir = configProject(t);
  for (const value of ["2m", "abc"]) {
    const r = await jigConfig(dir, ["set", "hooks.timeout", value, "--local"]);
    assert.equal(r.code, 1);
    assert.ok(r.err.includes("hooks.timeout is not a local key"), r.err);
  }
  assert.equal(local(dir), undefined);
});

test("the boolean keys take true and false and nothing else, case included", async (t) => {
  const dir = configProject(t);
  for (const key of ["housekeeping.fetch", "autopilot.unattended"]) {
    await accepts(dir, key, "true");
    await accepts(dir, key, "false");
    for (const v of ["yes", "1", "on", "TRUE"]) await rejects(dir, key, v);
  }
  await accepts(dir, "git.delete_merged_branches", "false");
  await rejects(dir, "git.delete_merged_branches", "no");
});

test("agent.git, autopilot.git and agent.git_staging take a level, in lower case", async (t) => {
  const dir = configProject(t);
  for (const v of ["none", "commit", "push", "pr", "merge"]) await accepts(dir, "agent.git", v);
  await accepts(dir, "autopilot.git", "pr");
  await accepts(dir, "autopilot.git", "merge");
  await rejects(dir, "autopilot.git", "yolo");
  await rejects(dir, "autopilot.git", "MERGE");
  await rejects(dir, "agent.git", "yolo");
  await rejects(dir, "agent.git", "PR");
  await accepts(dir, "agent.git_staging", "merge");
  await accepts(dir, "agent.git_staging", "none");
  await rejects(dir, "agent.git_staging", "yolo");
  await rejects(dir, "agent.git_staging", "MERGE");
});

test("autopilot.parallel takes 1 to 16 and refuses a number out of range, a word, a sign and a fraction", async (t) => {
  const dir = configProject(t);
  for (const v of ["1", "3", "16"]) await accepts(dir, "autopilot.parallel", v);
  for (const v of ["0", "17", "two", "-1", "1.5"]) await rejects(dir, "autopilot.parallel", v);
});

test("autopilot.parallel is local only: a project value is ignored and said so, and the plan counts slots against 2 until it is set", async (t) => {
  const dir = configProject(t);
  fs.appendFileSync(path.join(dir, ".ai/config.yaml"), "autopilot.parallel: 8\n");
  const status = await jig(dir, ["status"]);
  assert.equal(status.code, 0, status.err);
  assert.ok(
    status.out.split("\n").includes("config.local: autopilot.parallel in .ai/config.yaml is ignored (set it in .ai/config.local.yaml)"),
    status.out,
  );
  fs.mkdirSync(path.join(dir, ".ai/specs/alpha"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".ai/specs/alpha/roadmap.md"), "## Phase 1 - First\n\n- [ ] `T-a` - Alpha - goal\n\n## Waves\n\n1. Alpha\n");
  const plan = await jig(dir, ["spec", "plan", "alpha", "--phase", "1", "--format", "tsv"]);
  assert.equal(plan.code, 0, plan.err);
  assert.ok(plan.out.split("\n").includes("parallel\t2\t0"), plan.out);
  const set = await jigConfig(dir, ["set", "autopilot.parallel", "4", "--local"]);
  assert.equal(set.code, 0, set.err);
  const again = await jig(dir, ["spec", "plan", "alpha", "--phase", "1", "--format", "tsv"]);
  assert.ok(again.out.split("\n").includes("parallel\t4\t0"), again.out);
});

test("autopilot.runner takes subagent or session and refuses any other word", async (t) => {
  const dir = configProject(t);
  for (const v of ["subagent", "session"]) await accepts(dir, "autopilot.runner", v);
  for (const v of ["Session", "sessions", "agent", "true", "2"]) await rejects(dir, "autopilot.runner", v);
});

test("autopilot.runner is local only: a project value is ignored and said so, and the local file holds the value once it is set", async (t) => {
  const dir = configProject(t);
  fs.appendFileSync(path.join(dir, ".ai/config.yaml"), "autopilot.runner: session\n");
  const status = await jig(dir, ["status"]);
  assert.equal(status.code, 0, status.err);
  assert.ok(
    status.out.split("\n").includes("config.local: autopilot.runner in .ai/config.yaml is ignored (set it in .ai/config.local.yaml)"),
    status.out,
  );
  const before = await jigConfig(dir, ["show", "--local"]);
  assert.ok(!before.out.includes("autopilot.runner"), before.out);
  const set = await jigConfig(dir, ["set", "autopilot.runner", "session", "--local"]);
  assert.equal(set.code, 0, set.err);
  const after = await jigConfig(dir, ["show", "--local"]);
  assert.ok(after.out.split("\n").includes("autopilot.runner: session"), after.out);
});

test("agent.ci_timeout takes 0 to 9999 whole minutes", async (t) => {
  const dir = configProject(t);
  for (const v of ["0", "30", "9999"]) await accepts(dir, "agent.ci_timeout", v);
  for (const v of ["10000", "1.5", "abc"]) await rejects(dir, "agent.ci_timeout", v);
});

test("git.worktree_root keeps a Windows path's backslashes as written, and refuses quotes, a #, blanks at the ends and a line break", async (t) => {
  const dir = configProject(t);
  await accepts(dir, "git.worktree_root", "../wt");
  assert.ok((local(dir) ?? "").split("\n").includes("git.worktree_root: ../wt"));
  await accepts(dir, "git.worktree_root", "C:\\wt\\x");
  assert.ok((local(dir) ?? "").split("\n").includes("git.worktree_root: C:\\wt\\x"), `value not preserved verbatim: ${local(dir)}`);
  await rejects(dir, "git.worktree_root", '"../wt"');
  await rejects(dir, "git.worktree_root", "with#hash");
  await rejects(dir, "git.worktree_root", " leading-space");
  await rejects(dir, "git.worktree_root", "line\nbreak");
});

test("show --local of a file that holds only local keys prints it and calls nothing ignored", async (t) => {
  const dir = configProject(t);
  fs.writeFileSync(path.join(dir, ".ai/config.local.yaml"), "# comment\nagent.git: pr\nhousekeeping.cadence: 2d\n");
  const r = await jigConfig(dir, ["show", "--local"]);
  assert.deepEqual(r, { code: 0, out: "# comment\nagent.git: pr\nhousekeeping.cadence: 2d\n", err: "" });
});

test("help lists unset with its flags", async (t) => {
  const dir = configProject(t);
  const r = await jigConfig(dir, ["help"]);
  assert.equal(r.code, 0);
  assert.ok(r.out.includes("jig config unset <key> [<key>...] --local [--dry-run | --revision <n>] [--json]\n"), r.out);
});

test("agent.git is read as written, and a value that is no level is said to be one", async (t) => {
  const dir = configProject(t);
  fs.writeFileSync(path.join(dir, ".ai/config.local.yaml"), "agent.git: yolo\n");
  const c = jigCtx(dir);
  assert.equal(cfg(c, KEY_LISTS, "agent.git", "none"), "yolo");
  assert.equal(agentGitLevel("yolo"), false);
  assert.equal(agentGitLevel("pr"), true);
  assert.equal(agentGitLine(c), "agent.git: invalid value yolo (expected none|commit|push|pr|merge)");
  fs.rmSync(path.join(dir, ".ai/config.local.yaml"));
  assert.equal(agentGitLine(c), "agent.git: none (review queue: uncommitted files)");
});

test("agent.ci_timeout is 30 minutes by default, read without its leading zeros, and no deadline is recorded for a value that is no minutes", async (t) => {
  const dir = configProject(t);
  const deadline = async (): Promise<number | undefined> => {
    assert.equal(await shippingBegin(jigCtx(dir), "T-1", () => undefined), true);
    const m = /^deadline: (\d+)$/m.exec(fs.readFileSync(path.join(dir, ".ai/runtime/shipping/T-1"), "utf8"));
    return m === null ? undefined : Number(m[1]);
  };
  const near = (d: number | undefined, minutes: number): void => {
    assert.ok(d !== undefined, "a deadline was recorded");
    // the timeout plus a quarter of an hour from the real clock now
    assert.ok(Math.abs(d - (Date.now() / 1000 + minutes * 60 + 900)) < 120, `deadline ${d} for ${minutes} minutes`);
  };
  near(await deadline(), 30);
  fs.writeFileSync(path.join(dir, ".ai/config.local.yaml"), "agent.ci_timeout: 007\n");
  near(await deadline(), 7);
  fs.writeFileSync(path.join(dir, ".ai/config.local.yaml"), "agent.ci_timeout: abc\n");
  assert.equal(await deadline(), undefined);
});

test("set --local refuses two adjacent local keys joined by a blank as an unknown key, and writes nothing", async (t) => {
  const dir = configProject(t);
  for (const key of ["agent.git autopilot.git", "agent.git\tautopilot.git", "agent.git\nautopilot.git"]) {
    const r = await jigConfig(dir, ["set", key, "pr", "--local"]);
    assert.equal(r.code, 1, JSON.stringify(key));
    assert.equal(r.out, "");
    assert.ok(r.err.includes(`config set: ${key} is not a local key; the local file answers only for:`), r.err);
    assert.equal(local(dir), undefined, `${JSON.stringify(key)} wrote the local file`);
    assert.deepEqual(tmpLeftovers(dir), []);
  }
});

test("two adjacent local keys joined by a blank are refused with the code unknown-key, not not-local", () => {
  for (const key of ["agent.git autopilot.git", "agent.git\tautopilot.git", "agent.git\nautopilot.git", "housekeeping.cadence\nhousekeeping.fetch"]) {
    assert.throws(
      () => checkPairs([{ key, value: "pr" }]),
      (e: unknown) => e instanceof JigError && e.code === "unknown-key",
      JSON.stringify(key),
    );
  }
  assert.throws(() => checkPairs([{ key: "git.base_branch", value: "x" }]), (e: unknown) => e instanceof JigError && e.code === "not-local");
});
