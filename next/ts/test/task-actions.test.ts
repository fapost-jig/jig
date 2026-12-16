// The table of what a person may do next (`actions` of `jig task list --json`): an action is offered only when its command
// accepts it on the task's state, and a withheld one says why in the words the command's own guard refuses with. Each test
// runs the commands to prove it (`agree` of task-archive-helpers.ts) rather than restating the table. Also: the gate of an
// unattended clone, the close read from the forge cache, a table that never reaches the network, and the ship it offers.
// Moved from tests/task.t.sh and, for two tests only the 0.51.2 replay held, from v0.51.2:tests/task.t.sh (task
// bash-tests-to-ts-3). The behaviour rests on adr-20261015-one-table-of-what-a-person-may-do and
// adr-20261004-a-route-stage-is-proven-by-its-record (inside an unattended run the approval is the agent's).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { agree } from "./task-archive-helpers.ts";
import { PrGh, fixtureTask } from "./park-helpers.ts";
import { forge, git, jig, localConfig, ok, readFile, state, taskDir, taskProject } from "./task-helpers.ts";
import type { Forge } from "./task-helpers.ts";
import { programsDir, shipSetup } from "./task-prdo-helpers.ts";
import { nestedProject, startWorktree } from "./task-worktree-helpers.ts";

type T = { after(fn: () => void): void };

/** The listing with every task, whole, as text (the tests look for a row's exact words in it). */
async function listAll(dir: string, o: { forge?: Forge; env?: Record<string, string> } = {}): Promise<string> {
  const r = await jig(dir, ["task", "list", "--all", "--json"], o);
  assert.equal(r.code, 0, r.err);
  return r.out;
}

const writeDesign = (dir: string, id: string): Promise<string> => ok(dir, ["task", "artifact", "write", id, "design", "--from", "-"], { stdin: "the design\n" });
const appendState = (dir: string, id: string, text: string): void => fs.appendFileSync(path.join(taskDir(dir, id), "state"), text);
const rewriteState = (dir: string, id: string, fn: (s: string) => string): void => fs.writeFileSync(path.join(taskDir(dir, id), "state"), fn(state(dir, id)));

test("a task not started offers its start, pause, class, abandon and archive, and each command agrees", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "fresh"]);
  await agree(t, dir, "fresh", "start pause set-class abandon archive");
});

test("an attended run stopped at a T3 gate, on a paused task started here: the person approves, answers, unpauses; the ship and the close wait for the knowledge decision", async (t) => {
  const dir = taskProject(t);
  localConfig(dir, "agent.git: commit");
  await ok(dir, ["task", "new", "big", "--class", "T3", "--goal", "The goal."]);
  await ok(dir, ["task", "start", "big"]);
  await writeDesign(dir, "big");
  appendState(dir, "big", "autopilot: stopped\nautopilot_mode: attended\nautopilot_repairs: 1\npaused: true\n");
  await agree(t, dir, "big", "resume approve-gate answer-gate answer-stop handover set-class abandon archive");
});

test("a pending pause request can be cancelled and not asked again, a direct pause stays offered, and the listing carries the request with its time", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "asked"]);
  await ok(dir, ["queue", "request", "asked", "pause", "--reason", "standup"]);
  await agree(t, dir, "asked", "start pause cancel-pause-request set-class abandon archive");
  const at = readFile(dir, ".ai/runtime/queue")
    .split("\n")
    .map((l) => l.split("\t"))
    .find((c) => c[0] === "request")?.[3];
  assert.ok(at !== undefined && at !== "", "the queue holds the request with its time");
  const out = await listAll(dir);
  assert.ok(out.includes(`"paused":false,"pause_request":{"requested_at":"${at}","reason":"standup"},`), out.slice(0, 600));
  assert.ok(
    out.includes(`{"id":"request-pause","command":"jig queue request task:asked pause","offered":false,"reason":"queue request: a pause of task:asked is already requested, at ${at}"}`),
    "request-pause says since when",
  );
});

test("where nobody answers a run that spent its repairs is not resumed and its gate is not the person's; a task with its knowledge decision recorded and no pull request can be closed; a ship is refused for the record its route is missing", async (t) => {
  const dir = taskProject(t);
  localConfig(dir, "agent.git: commit");
  localConfig(dir, "autopilot.unattended: true");
  await ok(dir, ["task", "new", "run", "--class", "T3", "--goal", "The goal."]);
  await ok(dir, ["task", "start", "run"]);
  await writeDesign(dir, "run");
  rewriteState(dir, "run", (s) => s.replace(/^knowledge_consolidated: false/m, "knowledge_consolidated: true"));
  appendState(dir, "run", "autopilot: stopped\nautopilot_mode: unattended\nautopilot_repairs: 2\n");
  await agree(t, dir, "run", "pause request-pause handover set-class close abandon archive");
  const out = await listAll(dir);
  assert.ok(
    out.includes(
      '"command":"jig task autopilot run answer --answer <text> --by human","offered":false,"reason":"task autopilot answer: run exhausted its unattended repair limit; ship a draft, or, if a person takes the task on: jig task autopilot run handover --by human --answer <text>"',
    ),
  );
  assert.ok(out.includes('{"id":"handover","command":"jig task autopilot run handover --by human --answer <text>","offered":true,"reason":null}'));
  assert.ok(out.includes('"id":"ship","command":"jig task ship run --message-file <file>","offered":false,"reason":"task ship: the route of run (T3) is missing: '));
});

test("a clone set to autopilot.unattended still has a person in it: a task worked without a run is approved by that person; inside the task's unattended run the approval stays the agent's", async (t) => {
  const dir = taskProject(t);
  localConfig(dir, "autopilot.unattended: true");
  await ok(dir, ["task", "new", "big", "--class", "T3"]);
  await writeDesign(dir, "big");
  assert.ok((await listAll(dir)).includes('"id":"approve-gate","command":"jig task gate big approved","offered":true,"reason":null}'));
  // The status says the design waits for the person, and the table offers it.
  const s = await jig(dir, ["status", "--json"]);
  assert.equal(s.code, 0, s.err);
  assert.ok(s.out.includes('"gate-waiting"'), s.out.slice(0, 400));

  let r = await jig(dir, ["task", "gate", "big", "approved", "--by", "agent"]);
  assert.equal(r.code, 1, "an agent approved outside an unattended run");
  assert.ok((r.out + r.err).includes("has no unattended autopilot run on, so the gate is the human's"), r.err);
  r = await jig(dir, ["task", "gate", "big", "approved", "--by", "human"]);
  assert.equal(r.code, 0, `the person could not approve in an unattended clone: ${r.err}`);
  assert.ok(r.out.includes("gate: approved"), r.out);
  assert.ok(state(dir, "big").includes("gate_by: human"));

  // Inside the task's own unattended run the approval is the agent's, whoever types it.
  const run = taskProject(t);
  await ok(run, ["task", "new", "big", "--class", "T3"]);
  await writeDesign(run, "big");
  appendState(run, "big", "autopilot: on\nautopilot_mode: unattended\n");
  r = await jig(run, ["task", "gate", "big", "approved", "--by", "human"]);
  assert.equal(r.code, 1, "a human approval was recorded inside an unattended run");
  assert.ok((r.out + r.err).includes("big's run is unattended, so this approval is the agent's"), r.err);
});

test("a finished task offers nothing but reopening an abandoned one (and leaving its branch, in leave-finished-branch.test.ts)", async (t) => {
  const dir = taskProject(t);
  fixtureTask(dir, "gone", "", "abandoned");
  await agree(t, dir, "gone", "archive reopen");
  fs.rmSync(taskDir(dir, "gone"), { recursive: true, force: true });
  fixtureTask(dir, "done-1", "", "consolidated");
  await agree(t, dir, "done-1", "");
  assert.ok((await listAll(dir)).includes('"id":"abandon","command":"jig task abandon done-1","offered":false,"reason":"task done-1 is consolidated"}'));
});

test("a request left on a finished task can still be taken back, and nothing else is offered", async (t) => {
  const dir = taskProject(t);
  // Asked while the task was live; it was closed before a stage came.
  fixtureTask(dir, "done-2", "", "active");
  await ok(dir, ["queue", "request", "done-2", "pause"]);
  rewriteState(dir, "done-2", (s) => s.replace(/^status: active/m, "status: consolidated"));
  await agree(t, dir, "done-2", "cancel-pause-request");
});

test("an approval already given is withheld, though the command would record it again; a design changed after it is offered once more", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "big", "--class", "T3"]);
  await writeDesign(dir, "big");
  await ok(dir, ["task", "gate", "big", "approved"]);
  assert.ok((await listAll(dir)).includes('"id":"approve-gate","command":"jig task gate big approved","offered":false,"reason":"task gate: big\'s design is approved; nothing waits at its gate"}'));
  fs.appendFileSync(path.join(taskDir(dir, "big"), "design.md"), "changed\n");
  assert.ok((await listAll(dir)).includes('"id":"approve-gate","command":"jig task gate big approved","offered":true,"reason":null}'));
});

/** A project on GitHub whose `gh` is the stub of `pr_check_stub_gh`: `gh.state` is what the pull request is, as the forge says. */
function githubProject(t: T): { dir: string; gh: PrGh; f: Forge; env: Record<string, string> } {
  const dir = taskProject(t, "git.base_branch: main\nforge: github\n");
  git(dir, "remote", "add", "origin", "https://github.com/example/example.git");
  const gh = new PrGh();
  return { dir, gh, f: forge([{ cmd: "gh", match: /^/, answer: (a) => gh.answer(a) }]), env: { PATH: `${programsDir(t)}${path.delimiter}${process.env["PATH"] ?? ""}` } };
}

const CLOSE = '"id":"close","command":"jig task set T-1 status consolidated","offered":';
const PR7 = "https://github.com/example/example/pull/7";
const UNMERGED = (what: string): string => `task set: status consolidated requires its pull request to be merged: ${PR7} is ${what}; merge it, then run this again`;

test("close is the one guard that asks the forge; the table reads the forge cache and the command confirms it: a merged cache is final, an open or missing one withholds in the command's own words", async (t) => {
  const { dir, gh, f, env } = githubProject(t);
  const filed = (): void => fixtureTask(dir, "T-1", "task/T-1", "active", { knowledge_consolidated: "true", pr_url: PR7 });
  const cache = path.join(dir, ".ai", "runtime", "forge-cache");
  fs.mkdirSync(path.dirname(cache), { recursive: true });
  filed();
  fs.writeFileSync(cache, "task/T-1\tmain\tmerged\t-\t2026-10-15T10:00:00Z\n");
  assert.ok((await listAll(dir, { forge: f, env })).includes(`${CLOSE}true,"reason":null}`));
  gh.state = "MERGED";
  let r = await jig(dir, ["task", "set", "T-1", "status", "consolidated"], { forge: f, env });
  assert.equal(r.code, 0, r.err);

  filed();
  fs.writeFileSync(cache, "task/T-1\tmain\topen\tgreen\t2026-10-15T10:00:00Z\n");
  assert.ok((await listAll(dir, { forge: f, env })).includes(`${CLOSE}false,"reason":"${UNMERGED("open")}"}`));
  gh.state = "OPEN";
  r = await jig(dir, ["task", "set", "T-1", "status", "consolidated"], { forge: f, env });
  assert.equal(r.code, 1);
  assert.ok(r.err.includes(`jig: error: ${UNMERGED("open")}`), r.err);

  fs.rmSync(cache);
  assert.ok((await listAll(dir, { forge: f, env })).includes(`"reason":"${UNMERGED("unknown")}"}`));
  gh.state = "FAIL";
  r = await jig(dir, ["task", "set", "T-1", "status", "consolidated"], { forge: f, env });
  assert.ok(r.err.includes("is unknown, the forge could not be asked (gh exited 1 with no message); it may already be merged"), r.err);
});

test("the guards the table asks never reach the network: not the close's forge question, not the ship's receipt check", async (t) => {
  const dir = taskProject(t, "git.base_branch: main\nforge: github\n");
  localConfig(dir, "agent.git: pr");
  fixtureTask(dir, "t1", "task/t1", "active", { knowledge_consolidated: "true", pr_url: PR7 });
  fs.writeFileSync(path.join(taskDir(dir, "t1"), "receipt"), "stage: review\ndiff: x\ncontext: x\ndesign: -\nfindings: -\n");
  git(dir, "remote", "add", "origin", "https://example.invalid/repo.git");
  const f = forge([]);
  const calls: string[] = [];
  const r = await jig(dir, ["task", "list", "--json"], {
    forge: f,
    wrapExec: (inner) => (cmd, args, opts) => {
      calls.push(`${cmd} ${args.join(" ")}`);
      return inner(cmd, args, opts);
    },
  });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(f.calls, []);
  assert.ok(r.out.includes(`${CLOSE.replace("T-1", "t1")}false,"reason":"${UNMERGED("unknown")}"}`));
  assert.ok(r.out.includes('"id":"ship","command":"jig task ship t1 --message-file <file>","offered":false,"reason":"task ship: review is stale: '));
  assert.ok(calls.length > 0);
  for (const c of calls) assert.ok(!/ (fetch|ls-remote|push|pull)( |$)/.test(c) && !c.startsWith("gh") && !c.startsWith("glab"), c);
});

test("an invalid git level withholds the ship in the words `task ship` refuses with", async (t) => {
  const dir = taskProject(t);
  localConfig(dir, "agent.git: bogus");
  await ok(dir, ["task", "new", "lvl"]);
  await agree(t, dir, "lvl", "start pause set-class abandon archive");
  assert.ok((await listAll(dir)).includes('"reason":"task ship: invalid agent.git: bogus (expected none|commit|push|pr|merge)"}'));
});

test("the table offers a ship the command carries out", async (t) => {
  const s = await shipSetup(t, "commit", "");
  assert.equal((await s.run("task", "set", "T-1", "knowledge_consolidated", "true")).code, 0);
  const r = await s.run("task", "list", "--json");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes('"id":"ship","command":"jig task ship T-1 --message-file <file>","offered":true,"reason":null}'));
  const ship = await s.run("task", "ship", "T-1", "--message-file", "msg.txt");
  assert.equal(ship.code, 0, ship.all);
  assert.equal(s.git("log", "-1", "--format=%s").trim(), "Ship T-1");
});

test("listing a task whose worktree is elsewhere leaves no checkout record in that worktree", async (t) => {
  const dir = nestedProject(t);
  localConfig(dir, "agent.git: commit");
  const { wt } = await startWorktree(dir, "x");
  fs.writeFileSync(path.join(wt, "work.txt"), "work\n");
  rewriteState(dir, "x", (s) => s.replace(/^knowledge_consolidated: false/m, "knowledge_consolidated: true"));
  fs.writeFileSync(path.join(taskDir(dir, "x"), "receipt"), "stage: review\ndiff: x\ncontext: x\ndesign: -\nfindings: -\n");
  const record = (): string => {
    const runtime = path.join(wt, ".ai", "runtime");
    const files = fs.existsSync(runtime) ? fs.readdirSync(runtime, { recursive: true }).map(String).filter((f) => fs.statSync(path.join(runtime, f)).isFile()).sort() : [];
    const checkout = path.join(runtime, "checkout");
    return `${files.join("\n")}\n${fs.existsSync(checkout) ? fs.readFileSync(checkout, "utf8") : ""}`;
  };
  const before = record();
  const r = await jig(dir, ["task", "list", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes('"reason":"task ship: review is stale: '));
  assert.equal(record(), before);
});
