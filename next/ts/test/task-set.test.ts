// `jig task set`: the keys it writes and refuses, the close (`status consolidated`) and what it asks of the forge, a closed
// pull request replaced by a merged one, and lowering a class with a reason. Moved from tests/task.t.sh (task
// bash-tests-to-ts-3). The behaviour rests on ADR-0005 and schemas/state.md (the keys), adr-0030-every-route-ends-in-
// consolidation (the close needs the knowledge decision and a merged pull request) and adr-20261004-a-route-stage-is-proven-
// by-its-record (the route a class names).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { PrGh, fixtureTask } from "./park-helpers.ts";
import { forge, git, jigTask, localConfig, ok, readFile, routeTask, state, stateValue, taskDir, taskProject } from "./task-helpers.ts";
import type { Forge, ForgeAnswer, Result, TestCtx } from "./task-helpers.ts";
import { programsDir } from "./task-prdo-helpers.ts";

const TODAY = "2026-11-27";
const T = "\t";

const keysOf = (s: string): string =>
  s
    .split("\n")
    .map((l) => /^([a-z_]+):/.exec(l)?.[1])
    .filter((k) => k !== undefined)
    .join(" ");

/** A filed task with a class (what `task_route_class` does for a test that needs a route to sign off). */
async function filed(t: TestCtx, ...newArgs: string[]): Promise<string> {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1", ...newArgs]);
  return dir;
}

/** `task_route_done`: a class, then the sign-off. */
async function routeDone(dir: string, id = "T-1"): Promise<void> {
  if (stateValue(dir, id, "class") === undefined) await ok(dir, ["task", "set", id, "class", "T0"]);
  await ok(dir, ["task", "set", id, "status", "ready"]);
}

const refused = async (dir: string, args: string[], message: RegExp): Promise<Result> => {
  const r = await jigTask(dir, ["set", ...args]);
  assert.equal(r.code, 1, `task set ${args.join(" ")}`);
  assert.match(r.err, message);
  return r;
};

// --- the keys ------------------------------------------------------------------------------------------------------------

test("task set writes class, status, knowledge_consolidated and domains, and refreshes updated_at", async (t) => {
  const dir = await filed(t);
  await ok(dir, ["task", "set", "T-1", "class", "T0"]);
  assert.equal(stateValue(dir, "T-1", "class"), "T0");
  fs.writeFileSync(path.join(taskDir(dir, "T-1"), "state"), state(dir, "T-1").replace(/^updated_at:.*/m, "updated_at: 2020-01-01"));
  await ok(dir, ["task", "set", "T-1", "status", "ready"]);
  assert.equal(stateValue(dir, "T-1", "status"), "ready");
  assert.equal(stateValue(dir, "T-1", "updated_at"), TODAY);

  await ok(dir, ["task", "set", "T-1", "knowledge_consolidated", "true"]);
  assert.equal(stateValue(dir, "T-1", "knowledge_consolidated"), "true");
  assert.deepEqual(fs.readdirSync(taskDir(dir, "T-1")).filter((n) => n.startsWith("state.tmp")), []);

  // A key the state lacks goes in before created_at.
  const d2 = await filed(t);
  await ok(d2, ["task", "set", "T-1", "domains", "flow,triggers"]);
  assert.equal(stateValue(d2, "T-1", "domains"), "flow,triggers");
  assert.equal(keysOf(state(d2, "T-1")), "task_id status knowledge_consolidated route_evidence red_first context_guard domains created_at updated_at");
});

test("task set refuses an invalid class, status, knowledge_consolidated and domains and writes nothing", async (t) => {
  const dir = await filed(t);
  const before = state(dir, "T-1");
  await refused(dir, ["T-1", "class", "nope"], /invalid class/);
  await refused(dir, ["T-1", "status", "nope"], /invalid status/);
  await refused(dir, ["T-1", "knowledge_consolidated", "maybe"], /invalid knowledge_consolidated/);
  await refused(dir, ["T-1", "domains", "Bad Domain"], /invalid domains/);
  assert.equal(state(dir, "T-1"), before);
});

test("task set refuses the keys the commands own, an unknown key and an unknown task", async (t) => {
  const dir = await filed(t);
  const before = state(dir, "T-1");
  await refused(dir, ["T-1", "task_id", "T-2"], /not writable/);
  await refused(dir, ["T-1", "branch", "other"], /not writable/);
  await refused(dir, ["T-1", "created_at", "2020-01-01"], /not writable/);
  await refused(dir, ["T-1", "updated_at", "2020-01-01"], /not writable/);
  for (const key of ["paused", "paused_at", "paused_reason", "paused_stash"]) await refused(dir, ["T-1", key, "x"], /not writable/);
  await refused(dir, ["T-1", "bogus", "value"], /unknown key/);
  await refused(dir, ["NOPE", "status", "ready"], /unknown task/);
  assert.equal(state(dir, "T-1"), before);
});

test("task set status consolidated needs the knowledge decision; once recorded it closes, and closing again stays closed", async (t) => {
  const dir = await filed(t);
  await refused(dir, ["T-1", "status", "consolidated"], /requires knowledge_consolidated true/);
  assert.equal(stateValue(dir, "T-1", "status"), "active");

  await routeDone(dir);
  await ok(dir, ["task", "set", "T-1", "knowledge_consolidated", "true"]);
  await ok(dir, ["task", "set", "T-1", "status", "consolidated"]);
  assert.equal(stateValue(dir, "T-1", "status"), "consolidated");
  // Idempotent: re-setting it on a closed task whose flag is still true succeeds.
  await ok(dir, ["task", "set", "T-1", "status", "consolidated"]);
  assert.equal(stateValue(dir, "T-1", "status"), "consolidated");

  // And the decision cannot be taken back from a closed task.
  await refused(dir, ["T-1", "knowledge_consolidated", "false"], /knowledge_consolidated cannot be false on a consolidated task/);
  assert.equal(stateValue(dir, "T-1", "knowledge_consolidated"), "true");
});

// --- the close asks the forge ---------------------------------------------------------------------------------------------

const GH = "https://github.com/example/example";
const PR7 = `${GH}/pull/7`;
const PR8 = `${GH}/pull/8`;

/** A project whose T-1 has the pull request `pr_url`, the forge github, and the fake `gh` the test sets (`adopt_fixture`). */
function closing(t: TestCtx, pr = PR7, extra: Record<string, string> = {}): { dir: string; gh: PrGh; f: Forge; env: Record<string, string> } {
  const dir = taskProject(t, "git.base_branch: main\nforge: github\n");
  git(dir, "remote", "add", "origin", `${GH}.git`);
  fixtureTask(dir, "T-1", "task/T-1", "active", { knowledge_consolidated: "true", pr_url: pr, ...extra });
  const gh = new PrGh();
  return { dir, gh, f: forge([{ cmd: "gh", match: /^/, answer: (a) => gh.answer(a) }]), env: { PATH: `${programsDir(t)}${path.delimiter}${process.env["PATH"] ?? ""}` } };
}

type Closing = ReturnType<typeof closing>;
const close = (c: Closing, ...extra: string[]): Promise<Result> => jigTask(c.dir, ["set", "T-1", "status", "consolidated", ...extra], { env: c.env, forge: c.f });
const merged8 = `main${T}${PR8}${T}2026-06-01T00:00:00Z`;
const IN_PLACE = `task set: T-1: ${PR7} was closed unmerged; ${PR8} from the same branch, merged into main, is recorded in its place`;
const revisionOf = async (dir: string): Promise<number> => (JSON.parse(await ok(dir, ["task", "list", "--json"])) as { revision: number }).revision;

test("the close of a task with a pull request waits for it: open is refused, merged closes", async (t) => {
  const open = closing(t);
  open.gh.state = "OPEN";
  let r = await close(open);
  assert.equal(r.code, 1);
  assert.match(r.err, /requires its pull request to be merged/);
  assert.match(r.err, /is open/);
  assert.equal(stateValue(open.dir, "T-1", "status"), "active");

  const done = closing(t);
  done.gh.state = "MERGED";
  r = await close(done);
  assert.equal(r.code, 0, r.err);
  assert.equal(stateValue(done.dir, "T-1", "status"), "consolidated");
});

test("the close names why the forge could not be asked: gh's own first line only, or its exit with no message", async (t) => {
  const down = closing(t);
  down.gh.state = "FAIL";
  let r = await close(down);
  assert.equal(r.code, 1);
  assert.match(r.err, /is unknown, the forge could not be asked \(gh exited 1 with no message\)/);
  assert.match(r.err, /it may already be merged: run this same command again once the forge answers/);
  assert.equal(stateValue(down.dir, "T-1", "status"), "active");

  const denied = closing(t);
  denied.gh.state = "DENIED";
  r = await close(denied);
  assert.equal(r.code, 1);
  assert.match(r.err, /pull\/7 is unknown, the forge could not be asked \(gh: HTTP 401: Bad credentials \(https:\/\/api\.github\.com\/graphql\)\); it may already be merged/);
  assert.doesNotMatch(r.err, /Try authenticating/);
  assert.equal(stateValue(denied.dir, "T-1", "status"), "active");
});

test("the close names a missing forge: the setting, or the forge's CLI not signed in", async (t) => {
  const c = closing(t);
  c.gh.state = "MERGED";
  fs.writeFileSync(path.join(c.dir, ".ai", "config.yaml"), "git.base_branch: main\nforge: none\n");
  let r = await close(c);
  assert.equal(r.code, 1);
  assert.match(r.err, /is unknown, the forge could not be asked \(no forge configured \(forge: none\)\); it may already be merged/);

  fs.writeFileSync(path.join(c.dir, ".ai", "config.yaml"), "git.base_branch: main\nforge: github\n");
  const signedOut = forge([{ cmd: "gh", match: /^/, answer: (): ForgeAnswer => ({ code: 1 }) }]);
  r = await jigTask(c.dir, ["set", "T-1", "status", "consolidated"], { env: c.env, forge: signedOut });
  assert.equal(r.code, 1);
  assert.match(r.err, /\(gh is not signed in: gh auth status failed\)/);
  assert.equal(stateValue(c.dir, "T-1", "status"), "active");
});

test("a closed pull request is replaced by one merged into the base from the same branch, and the close records it", async (t) => {
  const c = closing(t);
  c.gh.state = "CLOSED";
  c.gh.merged = merged8;
  const r = await close(c);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes(IN_PLACE), r.out);
  assert.equal(stateValue(c.dir, "T-1", "pr_url"), PR8);
  assert.equal(stateValue(c.dir, "T-1", "pr_into"), "main");
  assert.equal(stateValue(c.dir, "T-1", "status"), "consolidated");
});

test("the adoption under a claimed revision is not made stale by its own write; a stale revision writes nothing", async (t) => {
  const c = closing(t);
  c.gh.state = "CLOSED";
  c.gh.merged = merged8;
  const rev = await revisionOf(c.dir);
  const r = await close(c, "--revision", String(rev));
  assert.equal(r.code, 0, r.err);
  assert.equal(stateValue(c.dir, "T-1", "pr_url"), PR8);
  assert.equal(stateValue(c.dir, "T-1", "status"), "consolidated");

  const stale = closing(t);
  stale.gh.state = "CLOSED";
  stale.gh.merged = merged8;
  const old = await revisionOf(stale.dir);
  await ok(stale.dir, ["task", "set", "T-1", "knowledge_consolidated", "true"]);
  const s = await close(stale, "--revision", String(old));
  assert.equal(s.code, 1);
  assert.match(s.err, new RegExp(`the clone changed since revision ${old}`));
  const after = state(stale.dir, "T-1");
  assert.match(after, new RegExp(`^pr_url: ${PR7}$`, "m"));
  assert.doesNotMatch(after, /pr_into|status: consolidated/);
});

test("closing an abandoned task drops its abandoned_at, abandoned_reason and moved_to, adopted or not, with or without a revision", async (t) => {
  const abandoned = { status: "abandoned", abandoned_at: "2026-01-02", abandoned_reason: "replaced by hand", moved_to: "T-2" };
  const adopted = closing(t, PR7, abandoned);
  adopted.gh.state = "CLOSED";
  adopted.gh.merged = merged8;
  let r = await close(adopted);
  assert.equal(r.code, 0, r.err);
  assert.equal(stateValue(adopted.dir, "T-1", "pr_url"), PR8);
  assert.equal(stateValue(adopted.dir, "T-1", "status"), "consolidated");
  assert.doesNotMatch(state(adopted.dir, "T-1"), /abandoned_at|abandoned_reason|moved_to/);
  assert.deepEqual(fs.readdirSync(taskDir(adopted.dir, "T-1")).filter((n) => n.startsWith("state.tmp")), []);

  const plain = closing(t, PR7, abandoned);
  plain.gh.state = "MERGED";
  r = await close(plain, "--revision", String(await revisionOf(plain.dir)));
  assert.equal(r.code, 0, r.err);
  assert.equal(stateValue(plain.dir, "T-1", "status"), "consolidated");
  assert.doesNotMatch(state(plain.dir, "T-1"), /abandoned_at|abandoned_reason|moved_to/);
});

test("the refusal stands when no pull request stands in: none merged, one merged elsewhere, one merged before, a list that fails", async (t) => {
  const stands = async (c: Closing, why: string): Promise<void> => {
    const r = await close(c);
    assert.equal(r.code, 1, why);
    assert.match(r.err, /pull\/7 is closed; merge it, then run this again/, why);
    assert.doesNotMatch(r.out, /recorded in its place/, why);
    assert.equal(stateValue(c.dir, "T-1", "pr_url"), PR7, why);
    assert.equal(stateValue(c.dir, "T-1", "pr_into"), undefined, why);
    assert.equal(stateValue(c.dir, "T-1", "status"), "active", why);
  };
  for (const [why, merged] of [
    ["no replacement", ""],
    ["merged into another branch", `release${T}${PR8}${T}2026-06-01T00:00:00Z`],
    ["merged before the recorded one was opened", `main${T}${GH}/pull/5${T}2025-12-01T00:00:00Z`],
    ["the merged list fails", "FAIL"],
  ] as const) {
    const c = closing(t);
    c.gh.state = "CLOSED";
    c.gh.merged = merged;
    await stands(c, why);
  }
});

test("a replacement is looked for only when the recorded pull request is closed: open stays the one waited for, an unanswered forge changes nothing", async (t) => {
  const c = closing(t);
  c.gh.merged = merged8;
  c.gh.state = "OPEN";
  let r = await close(c);
  assert.equal(r.code, 1);
  assert.match(r.err, /pull\/7 is open; merge it, then run this again/);
  assert.equal(stateValue(c.dir, "T-1", "pr_url"), PR7);

  c.gh.state = "FAIL";
  r = await close(c);
  assert.equal(r.code, 1);
  assert.match(r.err, /is unknown, the forge could not be asked/);
  assert.equal(stateValue(c.dir, "T-1", "pr_url"), PR7);
});

test("close --json says the adoption on stderr and keeps stdout an envelope", async (t) => {
  const c = closing(t);
  c.gh.state = "CLOSED";
  c.gh.merged = merged8;
  const r = await close(c, "--json");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.err.includes(IN_PLACE), r.err);
  assert.doesNotMatch(r.out, /recorded in its place/);
  const e = JSON.parse(r.out) as { schema: number; data: { task: { id: string } } };
  assert.equal(e.schema, 1);
  assert.equal(e.data.task.id, "T-1");
  assert.equal(stateValue(c.dir, "T-1", "pr_url"), PR8);
});

/** glab's answers for the merge requests of the adoption: !7 closed, !8 merged, the list's JSON rows. */
function gitlab(rows: string): Forge {
  return forge([
    {
      cmd: "glab",
      match: /^/,
      answer: (a): ForgeAnswer => {
        if (a[0] === "auth") return { code: 0 };
        if (a[0] === "mr" && a[1] === "view") {
          const iid = a[2] ?? "";
          const st = iid === "8" ? "merged" : "closed";
          return { stdout: `{"iid":${iid},"state":"${st}","created_at":"2026-01-01T00:00:00.000Z","author":{"id":3,"web_url":"https://gitlab.example/joe"}}\n` };
        }
        if (a[0] === "mr" && a[1] === "list") return { stdout: `${rows}\n` };
        return { code: 1, stderr: `glab stub: unexpected call: ${a.join(" ")}` };
      },
    },
  ]);
}

test("on GitLab a merged merge request stands in for the closed one, the row whole with two assignees and two reviewers", async (t) => {
  const MR = "https://gitlab.example/example/example/-/merge_requests";
  const author = '"author":{"id":3,"web_url":"https://gitlab.example/joe"}';
  const tail = `"web_url":"${MR}/8","merged_at":"2026-06-01T00:00:00.000Z"}]`;
  const people =
    '"assignees":[{"id":1,"web_url":"https://gitlab.example/ann"},{"id":2,"web_url":"https://gitlab.example/bob"}],' +
    '"reviewers":[{"id":4,"web_url":"https://gitlab.example/cy"},{"id":5,"web_url":"https://gitlab.example/di"}],';
  for (const row of [`[{"iid":8,"target_branch":"main",${author},${tail}`, `[{"iid":8,"target_branch":"main",${people}${author},${tail}`]) {
    const dir = taskProject(t, "git.base_branch: main\nforge: gitlab\n");
    git(dir, "remote", "add", "origin", "https://gitlab.example/example/example.git");
    fixtureTask(dir, "T-1", "task/T-1", "active", { knowledge_consolidated: "true", pr_url: `${MR}/7` });
    const env = { PATH: `${programsDir(t)}${path.delimiter}${process.env["PATH"] ?? ""}` };
    const r = await jigTask(dir, ["set", "T-1", "status", "consolidated"], { env, forge: gitlab(row) });
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes(`${MR}/8 from the same branch, merged into main`), r.out);
    assert.equal(stateValue(dir, "T-1", "pr_url"), `${MR}/8`);
    assert.equal(stateValue(dir, "T-1", "pr_into"), "main");
    assert.equal(stateValue(dir, "T-1", "status"), "consolidated");
  }
});

// --- lowering a class ------------------------------------------------------------------------------------------------------

test("lowering a class needs a reason, and says how to give it", async (t) => {
  const dir = await routeTask(t, "--class", "T3");
  await refused(dir, ["T-1", "class", "T1"], /task set: lowering T-1 from T3 to T1 sheds stages of its route; say why: jig task set T-1 class T1 --reason <text>/);
  assert.equal(stateValue(dir, "T-1", "class"), "T3");
});

test("a lowered class records where it came from and why, the route and status show it, raising back clears it", async (t) => {
  const dir = await routeTask(t, "--class", "T3");
  await ok(dir, ["task", "set", "T-1", "class", "T1", "--reason", "only a message changes"]);
  assert.equal(stateValue(dir, "T-1", "class"), "T1");
  assert.equal(stateValue(dir, "T-1", "class_lowered_from"), "T3");
  assert.equal(stateValue(dir, "T-1", "class_lowered_reason"), "only a message changes");
  assert.match(await ok(dir, ["task", "route", "T-1"]), /lowered: from T3: only a message changes/);
  assert.match(await ok(dir, ["status"]), /task T-1 class=T1 status=active lowered=T3/);

  // Lowering again keeps the highest class it came from.
  await ok(dir, ["task", "set", "T-1", "class", "T0", "--reason", "nothing to analyze"]);
  assert.equal(stateValue(dir, "T-1", "class_lowered_from"), "T3");
  // Raising back to where it came from clears the record.
  await ok(dir, ["task", "set", "T-1", "class", "T3"]);
  assert.doesNotMatch(state(dir, "T-1"), /class_lowered_from|class_lowered_reason/);
});

test("--reason is only for lowering a class", async (t) => {
  const dir = await routeTask(t, "--class", "T1");
  await refused(dir, ["T-1", "class", "T2", "--reason", "x"], /--reason is only for lowering a class/);
  await refused(dir, ["T-1", "status", "active", "--reason", "x"], /--reason is only for lowering a class/);
});

test("an unattended run does not lower a class out of the gate; T4 to T3 keeps the gate, so it may, and the run journals and reports it", async (t) => {
  const gate = await routeTask(t, "--class", "T3");
  localConfig(gate, "autopilot.unattended: true");
  await ok(gate, ["task", "autopilot", "T-1", "start"]);
  await refused(gate, ["T-1", "class", "T2", "--reason", "small after all"], /an unattended run does not lower T-1 from T3 below T3/);
  assert.equal(stateValue(gate, "T-1", "class"), "T3");

  const dir = await routeTask(t, "--class", "T4");
  localConfig(dir, "autopilot.unattended: true");
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  await ok(dir, ["task", "set", "T-1", "class", "T3", "--reason", "no money involved"]);
  assert.ok(readFile(dir, ".ai/workspace/tasks/T-1/autopilot").includes(`${T}lower${T}T4 to T3: no money involved`));
  assert.ok((await ok(dir, ["task", "autopilot", "T-1", "report"])).includes("Class lowered:\n- from T4 to T3: no money involved"));
});

// --- one run asks the forge once ---------------------------------------------------------------------------------------------

/** How many of the forge calls a run made start with `prefix`. */
const asked = (f: Forge, prefix: string): number => f.calls.filter((c) => c.startsWith(prefix)).length;

test("closing a task asks GitLab once whether it is signed in and once about the merge request", async (t) => {
  const MR = "https://gitlab.example/example/example/-/merge_requests";
  const dir = taskProject(t, "git.base_branch: main\nforge: gitlab\n");
  git(dir, "remote", "add", "origin", "https://gitlab.example/example/example.git");
  fixtureTask(dir, "T-1", "task/T-1", "active", { knowledge_consolidated: "true", pr_url: `${MR}/7` });
  const env = { PATH: `${programsDir(t)}${path.delimiter}${process.env["PATH"] ?? ""}` };
  const f = forge([
    {
      cmd: "glab",
      match: /^/,
      answer: (a): ForgeAnswer => {
        if (a[0] === "auth") return { code: 0 };
        if (a[0] === "mr" && a[1] === "view") return { stdout: `{"iid":${a[2] ?? ""},"state":"merged"}\n` };
        return { code: 1, stderr: `glab stub: unexpected call: ${a.join(" ")}` };
      },
    },
  ]);
  const r = await jigTask(dir, ["set", "T-1", "status", "consolidated"], { env, forge: f });
  assert.equal(r.code, 0, r.err);
  assert.equal(stateValue(dir, "T-1", "status"), "consolidated");
  assert.equal(asked(f, "glab auth status"), 1, f.calls.join("\n"));
  assert.equal(asked(f, "glab mr view 7 "), 1, f.calls.join("\n"));
  assert.equal(f.calls.length, 2, f.calls.join("\n"));
});

test("closing a task asks GitHub once whether it is signed in and once about the pull request", async (t) => {
  const c = closing(t);
  c.gh.state = "MERGED";
  const r = await close(c);
  assert.equal(r.code, 0, r.err);
  assert.equal(stateValue(c.dir, "T-1", "status"), "consolidated");
  assert.equal(asked(c.f, "gh auth status"), 2, `the signed-in check and the accounts of the host: ${c.f.calls.join("\n")}`);
  assert.equal(asked(c.f, "gh auth status --hostname"), 1, c.f.calls.join("\n"));
  assert.equal(asked(c.f, "gh pr view"), 1, c.f.calls.join("\n"));
  assert.equal(c.f.calls.length, 3, c.f.calls.join("\n"));
});
