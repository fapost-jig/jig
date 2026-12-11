// The close of a task as a program asks for it: `jig task set <id> status consolidated [--revision <n>] [--json]` — the
// envelope with the task as the listing reports it, the clone revision a close claims and raises, the refusals with their
// codes, and `--revision` / `--json` refused on every other key. Moved from tests/task.t.sh (task bash-tests-to-ts-3). The
// behaviour rests on adr-20261015-a-read-is-one-json-envelope, adr-20261016-the-clone-revision-is-a-claimed-name and
// adr-0030-every-route-ends-in-consolidation (the close needs the knowledge decision and a merged pull request). What the
// close asks of the forge, and the adoption of a replacing pull request, are in task-set.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { PrGh, fixtureTask } from "./park-helpers.ts";
import { forge, git, jigTask, ok, state, stateValue, taskDir, taskProject } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";
import { programsDir } from "./task-prdo-helpers.ts";

interface Env {
  readonly code: number;
  readonly out: string;
  readonly err: string;
  readonly data: Record<string, any>;
  readonly errCode: string | undefined;
  readonly errMessage: string | undefined;
}

/** `jig task set <args> --json`, its envelope parsed. */
async function close(dir: string, ...args: string[]): Promise<Env> {
  const r = await jigTask(dir, ["set", ...args, "--json"]);
  const env = JSON.parse(r.out) as Record<string, any>;
  return { ...r, data: env.data as Record<string, any>, errCode: env.error?.code as string | undefined, errMessage: env.error?.message as string | undefined };
}

/** The tasks `jig task list --all --json` lists, and the revision it read. */
async function listed(dir: string): Promise<{ revision: number; tasks: Record<string, any>[] }> {
  const e = JSON.parse(await ok(dir, ["task", "list", "--all", "--json"])) as { revision: number; data: { tasks: Record<string, any>[] } };
  return { revision: e.revision, tasks: e.data.tasks };
}
const revisionOf = async (dir: string): Promise<number> => (await listed(dir)).revision;
const stateTmp = (dir: string, id = "T-1"): string[] => fs.readdirSync(taskDir(dir, id)).filter((n) => n.startsWith("state.tmp"));

/** T-1 with its route done and its knowledge decision recorded (`_tc_closable`). */
async function closable(t: TestCtx): Promise<string> {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  await ok(dir, ["task", "set", "T-1", "class", "T0"]);
  await ok(dir, ["task", "set", "T-1", "status", "ready"]);
  await ok(dir, ["task", "set", "T-1", "knowledge_consolidated", "true"]);
  return dir;
}

test("close --json answers with the task as the listing reports it, as one write of two revisions", async (t) => {
  const dir = await closable(t);
  const before = await revisionOf(dir);
  const r = await close(dir, "T-1", "status", "consolidated");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.err, "");
  assert.equal(r.data.task.id, "T-1");
  assert.equal(r.data.task.status, "consolidated");
  assert.equal(stateValue(dir, "T-1", "status"), "consolidated");
  assert.deepEqual(Object.keys(r.data), ["task"]);
  assert.deepEqual(r.data.task, (await listed(dir)).tasks.find((x) => x.id === "T-1"));
  assert.deepEqual(stateTmp(dir), []);
  assert.equal((await revisionOf(dir)) - before, 2, "a close must raise the clone revision by exactly two");
});

test("close --revision: the current one succeeds in either order of --json, and without --json prints nothing and still checks it", async (t) => {
  const dir = await closable(t);
  const r = await close(dir, "T-1", "status", "consolidated", "--revision", String(await revisionOf(dir)));
  assert.equal(r.code, 0, r.err);
  assert.equal(r.data.task.status, "consolidated");
  const odd = await jigTask(dir, ["set", "--json", "T-1", "status", "consolidated", "--revision", String(await revisionOf(dir))]);
  assert.equal(odd.code, 0, odd.err);

  const quiet = await closable(t);
  const now = await revisionOf(quiet);
  const old = now + 7;
  const stale = await jigTask(quiet, ["set", "T-1", "status", "consolidated", "--revision", String(old)]);
  assert.equal(stale.code, 1);
  assert.ok(stale.err.includes(`the clone changed since revision ${old}`), stale.err);
  assert.notEqual(stateValue(quiet, "T-1", "status"), "consolidated");
  assert.deepEqual(stateTmp(quiet), []);
  const done = await jigTask(quiet, ["set", "T-1", "status", "consolidated", "--revision", String(now)]);
  assert.equal(done.code, 0, done.err);
  assert.equal(done.out, "");
  assert.equal(stateValue(quiet, "T-1", "status"), "consolidated");
});

test("a stale revision refuses the close with its code and changes nothing, also when another write came after the read", async (t) => {
  const dir = await closable(t);
  const now = await revisionOf(dir);
  const old = now + 7;
  const stateBefore = state(dir, "T-1");
  const r = await close(dir, "T-1", "status", "consolidated", "--revision", String(old));
  assert.equal(r.code, 1);
  assert.equal(r.errCode, "stale-revision");
  assert.ok(r.errMessage?.includes(`the clone changed since revision ${old}`), r.errMessage);
  assert.equal(state(dir, "T-1"), stateBefore, "a refused close changed the state");
  assert.equal(await revisionOf(dir), now, "a refused close moved the revision");
  assert.deepEqual(stateTmp(dir), [], "a refused close left its new state behind");

  // A revision read before another write is stale for the close.
  await ok(dir, ["task", "set", "T-1", "domains", "task"]);
  const late = await close(dir, "T-1", "status", "consolidated", "--revision", String(now));
  assert.equal(late.errCode, "stale-revision");
  assert.notEqual(stateValue(dir, "T-1", "status"), "consolidated");
});

test("a close with no knowledge decision is not-closable and moves nothing; with an open pull request too; with a merged one it closes", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  const now = await revisionOf(dir);
  const r = await close(dir, "T-1", "status", "consolidated", "--revision", String(now));
  assert.equal(r.code, 1);
  assert.equal(r.errCode, "not-closable");
  assert.ok(
    r.errMessage?.includes("requires knowledge_consolidated true; record the knowledge decision first: jig task set T-1 knowledge_consolidated true"),
    r.errMessage,
  );
  assert.equal(await revisionOf(dir), now, "a refused close moved the revision");

  const open = withPr(t);
  open.gh.state = "OPEN";
  const o = await closeWith(open);
  assert.equal(o.code, 1);
  assert.equal(o.errCode, "not-closable");
  assert.ok(o.errMessage?.includes("requires its pull request to be merged"), o.errMessage);
  assert.notEqual(stateValue(open.dir, "T-1", "status"), "consolidated");

  const merged = withPr(t);
  merged.gh.state = "MERGED";
  const m = await closeWith(merged);
  assert.equal(m.code, 0, m.err);
  assert.equal(m.data.task.status, "consolidated");
  assert.equal(stateValue(merged.dir, "T-1", "status"), "consolidated");
});

const GH = "https://github.com/example/example";

/** A project whose T-1 has a pull request, the forge github and the fake `gh` the test sets (`pr_check_ship_T1`). */
function withPr(t: TestCtx): { dir: string; gh: PrGh; env: Record<string, string> } {
  const dir = taskProject(t, "git.base_branch: main\nforge: github\n");
  git(dir, "remote", "add", "origin", `${GH}.git`);
  fixtureTask(dir, "T-1", "task/T-1", "active", { knowledge_consolidated: "true", pr_url: `${GH}/pull/7` });
  return { dir, gh: new PrGh(), env: { PATH: `${programsDir(t)}${path.delimiter}${process.env["PATH"] ?? ""}` } };
}

async function closeWith(c: { dir: string; gh: PrGh; env: Record<string, string> }): Promise<Env> {
  const f = forge([{ cmd: "gh", match: /^/, answer: (a) => c.gh.answer(a) }]);
  const r = await jigTask(c.dir, ["set", "T-1", "status", "consolidated", "--json"], { env: c.env, forge: f });
  const env = JSON.parse(r.out) as Record<string, any>;
  return { ...r, data: env.data as Record<string, any>, errCode: env.error?.code as string | undefined, errMessage: env.error?.message as string | undefined };
}

test("close --json refusals carry their codes: an unknown task and bad arguments", async (t) => {
  const none = taskProject(t);
  const r = await close(none, "NOPE", "status", "consolidated");
  assert.equal(r.code, 1);
  assert.equal(r.errCode, "not-found");
  assert.ok(r.errMessage?.includes("unknown task: NOPE"), r.errMessage);

  const dir = await closable(t);
  for (const [args, what] of [
    [["T-1", "status", "consolidated", "--revision", "08"], "08"],
    [["T-1", "status", "consolidated", "--revision", "x"], "x"],
    [["T-1", "status", "consolidated", "--revision"], "no value"],
    [["T-1", "status", "consolidated", "--revision", ""], "empty"],
    [["T-1", "status", "consolidated", "--bogus"], "unknown argument"],
    [["T-1", "status"], "missing value"],
    [["bad!id", "status", "consolidated"], "bad id"],
  ] as const) {
    const e = await close(dir, ...args);
    assert.equal(e.errCode, "usage", `${what}: ${e.out}`);
  }
  assert.notEqual(stateValue(dir, "T-1", "status"), "consolidated");
});

test("--revision and --json are for closing a task alone: any other key refuses them and writes nothing; the usage lists the close flags", async (t) => {
  const dir = await closable(t);
  const now = await revisionOf(dir);
  const stateBefore = state(dir, "T-1");
  const j = await close(dir, "T-1", "domains", "task");
  assert.equal(j.code, 1);
  assert.equal(j.errCode, "usage");
  assert.ok(j.errMessage?.includes("only for closing a task"), j.errMessage);
  for (const args of [
    ["T-1", "domains", "task", "--revision", String(now)],
    ["T-1", "status", "active", "--revision", String(now)],
    ["T-1", "knowledge_consolidated", "true", "--revision", String(now)],
  ]) {
    const r = await jigTask(dir, ["set", ...args]);
    assert.equal(r.code, 1, args.join(" "));
    assert.ok(r.err.includes("only for closing a task"), r.err);
  }
  assert.ok((await jigTask(dir, ["set", "T-1", "domains", "task", "--revision", String(now)])).err.includes("--revision and --json are only for closing a task"));
  assert.equal(state(dir, "T-1"), stateBefore);
  assert.equal(await revisionOf(dir), now);

  const usage = await jigTask(dir, ["set"]);
  assert.equal(usage.code, 1);
  assert.ok((usage.out + usage.err).includes("jig task set <id> status consolidated [--revision <n>] [--json]"), usage.err);
});

test("closing a triage task records its knowledge decision in the same write; closing a closed task lands again; an archived task fails", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1-findings"]);
  fs.appendFileSync(path.join(taskDir(dir, "T-1-findings"), "state"), "triage_of: T-1\n");
  const before = await revisionOf(dir);
  const r = await close(dir, "T-1-findings", "status", "consolidated", "--revision", String(before));
  assert.equal(r.code, 0, r.err);
  assert.equal(r.data.task.status, "consolidated");
  assert.equal(r.data.task.knowledge_consolidated, true);
  assert.equal(stateValue(dir, "T-1-findings", "knowledge_consolidated"), "true");
  assert.equal((await revisionOf(dir)) - before, 2, "the close of a triage task is one write under one claim");

  const done = await closable(t);
  assert.equal((await close(done, "T-1", "status", "consolidated")).code, 0);
  const again = await revisionOf(done);
  assert.equal((await close(done, "T-1", "status", "consolidated")).code, 0);
  assert.equal((await revisionOf(done)) - again, 2, "closing again raises the revision as any close does");

  await ok(done, ["task", "new", "T-2"]);
  await ok(done, ["task", "archive", "T-2"]);
  const a = await close(done, "T-2", "status", "consolidated");
  assert.equal(a.code, 1);
  assert.equal(a.errCode, "failed");
  assert.ok(a.errMessage?.includes("is archived"), a.errMessage);
});
