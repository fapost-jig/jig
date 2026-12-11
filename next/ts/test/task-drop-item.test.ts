// The drop-item action of the actions table: a task abandoned with an open roadmap item is offered `jig spec drop <id> --json`,
// and a task for which the command would refuse is shown withheld in the command's own words (the agent level, the item, the
// spec, the spec's branch, a write that still waits for another base, the epic the roadmap declares). The agreement tests run
// the commands to prove the table. Moved from tests/task.t.sh (task bash-tests-to-ts-3). The behaviour rests on adr-20261015-
// one-table-of-what-a-person-may-do (a row is offered only when its command accepts it, and says why not in the command's
// words), adr-20261029-an-abandoned-task-says-why-and-its-roadmap-item-follows (a spec-linked abandon leaves the item to
// `jig spec drop`) and adr-20261027-a-task-nobody-finished-is-archived-not-purged.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { agree } from "./task-archive-helpers.ts";
import { git, jig, jigTask, localConfig, ok, taskProject, writeFile } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";
import { tmpDir } from "./helpers.ts";

const OFFERED = '{"id":"drop-item","command":"jig spec drop T-1 --json","offered":true,"reason":null}';
const ITEM = "- [ ] `T-1` — the thing";
/** What the row costs a linked task in git calls: its own reads of the roadmap and the branch (7 when this was written). */
const PER_TASK = 10;

/** `ship_cfg_local <key> <value>`: the key of the clone's own settings, replaced when it is there. */
function setLocal(dir: string, key: string, value: string): void {
  const file = path.join(dir, ".ai", "config.local.yaml");
  const kept = (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n") : []).filter((l) => l !== "" && !l.startsWith(`${key}:`));
  fs.writeFileSync(file, `${[...kept, `${key}: ${value}`].join("\n")}\n`);
}

/**
 * `_tw_dropable [<roadmap-line>]`: agent.git commit, and T-1 abandoned and linked to spec alpha, whose roadmap on main holds the
 * line (an open item naming T-1 by default), committed. The abandon is the JSON one: the text form would close the item itself.
 */
async function dropable(t: TestCtx, line = ITEM): Promise<string> {
  const dir = taskProject(t);
  setLocal(dir, "agent.git", "commit");
  await ok(dir, ["task", "new", "T-1"]);
  writeFile(dir, ".ai/specs/alpha/roadmap.md", `${line}\n`);
  fs.appendFileSync(path.join(dir, ".ai", "workspace", "tasks", "T-1", "task.md"), "Spec: .ai/specs/alpha/ — Phase 1\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "a spec");
  await ok(dir, ["task", "abandon", "T-1", "--reason", "superseded", "--json"]);
  return dir;
}

/** `_tw_drop_item`: the drop-item row of T-1, as `jig task list --all --json` prints it, as text. */
async function dropItem(dir: string, id = "T-1"): Promise<string> {
  const r = await jigTask(dir, ["list", "--all", "--json"]);
  assert.equal(r.code, 0, r.err);
  const row = (JSON.parse(r.out) as { data: { tasks: Array<{ id: string; actions: Array<{ id: string }> }> } }).data.tasks.find((x) => x.id === id)?.actions.find((a) => a.id === "drop-item");
  return JSON.stringify(row);
}

/** The row withheld with a reason that starts with `start`. */
async function withheld(dir: string, start: string): Promise<void> {
  const row = await dropItem(dir);
  assert.ok(row.includes(`"offered":false,"reason":${JSON.stringify(start).slice(0, -1)}`), `${row}\nwanted a reason starting: ${start}`);
}

test("the row is offered for an abandoned task with an open item, and for one archived from abandoned, not from active", async (t) => {
  const dir = await dropable(t);
  assert.equal(await dropItem(dir), OFFERED);
  // Housekeeping archives abandoned tasks, and the command takes them.
  await ok(dir, ["task", "archive", "T-1"]);
  assert.equal(await dropItem(dir), OFFERED);
  await ok(dir, ["task", "unarchive", "T-1"]);
  await ok(dir, ["task", "set", "T-1", "status", "active"]);
  await ok(dir, ["task", "archive", "T-1"]);
  await withheld(dir, "spec drop: T-1 is archived; abandon it first");
});

test("the row withholds in the command's words: a live task, a task linked to no spec, agent.git none, a closed or missing item", async (t) => {
  // A live task, then abandoned and linked to no spec.
  const plain = taskProject(t);
  localConfig(plain, "agent.git: commit");
  await ok(plain, ["task", "new", "T-1"]);
  assert.equal(await dropItem(plain), '{"id":"drop-item","command":"jig spec drop T-1 --json","offered":false,"reason":"spec drop: T-1 is active; abandon it first: jig task abandon T-1 --reason <text>"}');
  await ok(plain, ["task", "abandon", "T-1"]);
  assert.equal(await dropItem(plain), '{"id":"drop-item","command":"jig spec drop T-1 --json","offered":false,"reason":"spec drop: T-1 is not linked to a spec"}');

  // agent.git none is the default: the command refuses before it opens a tree.
  let dir = await dropable(t);
  setLocal(dir, "agent.git", "none");
  assert.ok(
    (await dropItem(dir)).includes('"offered":false,"reason":"spec drop: agent.git is none in this clone, so Jig commits nothing; set it with `jig config set --local agent.git commit` (or higher), or make the change in an agent session"}'),
  );

  dir = await dropable(t, "- [x] `T-1` — the thing");
  await withheld(dir, "spec drop: every item in the roadmap of alpha on main that names T-1 is closed already");
  dir = await dropable(t, "- [ ] `T-7` — another");
  await withheld(dir, "spec drop: no item in the roadmap of alpha on main names T-1; read it again");
});

test("the row withholds for a spec the base does not have, and for two specs", async (t) => {
  const dir = taskProject(t);
  localConfig(dir, "agent.git: commit");
  await ok(dir, ["task", "new", "T-1"]);
  const md = path.join(dir, ".ai", "workspace", "tasks", "T-1", "task.md");
  fs.appendFileSync(md, "Spec: .ai/specs/alpha/\n");
  await ok(dir, ["task", "abandon", "T-1", "--reason", "why", "--json"]);
  await withheld(dir, "spec drop: no roadmap of alpha on main;");
  fs.appendFileSync(md, "Spec: .ai/specs/beta/\n");
  await withheld(dir, "spec drop: T-1 links to more than one spec in its task.md");
});

test("the row asks the spec's own branch whenever this clone has it: its item, the commits on it and a worktree that holds it", async (t) => {
  const dir = await dropable(t);
  git(dir, "branch", "spec/alpha", "main");
  assert.equal(await dropItem(dir), OFFERED);
  git(dir, "switch", "-q", "spec/alpha");
  writeFile(dir, ".ai/specs/alpha/roadmap.md", "- [x] `T-1` — the thing — dropped (2026-11-01)\n");
  git(dir, "commit", "-q", "-am", "closed on the branch");
  git(dir, "switch", "-q", "main");
  // Closed there by a text `spec drop`, whose local commit no write of Jig's made: the write would refuse the branch before it
  // read the item, and so does the row.
  const commits = "spec drop: spec/alpha has commits that no write of Jig's made and origin does not have";
  await withheld(dir, commits);
  // A person's commit on it that origin and the base do not hold: no write may use it.
  git(dir, "branch", "-f", "spec/alpha", "main");
  git(dir, "switch", "-q", "spec/alpha");
  writeFile(dir, "mine.txt", "x\n");
  git(dir, "add", "mine.txt");
  git(dir, "commit", "-q", "-m", "mine");
  git(dir, "switch", "-q", "main");
  await withheld(dir, commits);
  // Checked out in a worktree: Jig never moves a checkout.
  git(dir, "branch", "-f", "spec/alpha", "main");
  const wt = path.join(tmpDir(t), "wt-alpha");
  git(dir, "worktree", "add", "-q", wt, "spec/alpha");
  await withheld(dir, "spec drop: spec/alpha is checked out in ");
  git(dir, "worktree", "remove", "--force", wt);
});

/** The write `spec item add` makes on spec/alpha, and main's roadmap now declaring `epic/alpha` open, committed with the epic cut. */
async function waitingWrite(t: TestCtx): Promise<string> {
  const dir = await dropable(t, "## Phase 1\n\n- [ ] `T-1` — the thing");
  await ok(dir, ["spec", "item", "add", "alpha", "--phase", "1", "--text", "another", "--json"]);
  writeFile(dir, ".ai/specs/alpha/roadmap.md", `Epic: epic/alpha\n\n## Phase 1\n\n${ITEM}\n`);
  git(dir, "commit", "-q", "-am", "an epic");
  git(dir, "branch", "epic/alpha");
  return dir;
}

test("the row withholds while a write waits for another base, in the words the command refuses with", async (t) => {
  const dir = await waitingWrite(t);
  const row = await dropItem(dir);
  assert.ok(row.includes('"offered":false,"reason":"spec drop: spec/alpha still waits to go into main, and this edit goes into epic/alpha; merge or close what waits first'), row);
  const r = await jig(dir, ["spec", "drop", "T-1", "--json"]);
  assert.ok(r.out.includes('"code":"write-still-waits"'), r.out);
  const reason = (JSON.parse(row) as { reason: string }).reason;
  assert.ok(r.out.includes(JSON.stringify(reason).slice(1, -1)), `${r.out}\n${reason}`);
});

test("the row does not withhold a write that landed in its base, and reads the tip origin has when it is ahead of the local one", async (t) => {
  // The same write, landed in the default branch (its pull request merged, and the record does not know): the row does not hold
  // it either, and does not tell a person to merge what is merged.
  let dir = await waitingWrite(t);
  await withheld(dir, "spec drop: spec/alpha still waits to go into main");
  // The write reaches main: its tip is in main, not in the epic.
  git(dir, "merge", "-q", "-s", "ours", "spec/alpha", "-m", "merged the write");
  assert.equal(await dropItem(dir), OFFERED);

  // The row reads the tip as the judge does: origin's, when origin/spec/alpha is ahead of the local branch. The local tip is in
  // main; the one origin has, a commit further, is not, so the write still waits and the row says so.
  dir = await waitingWrite(t);
  git(dir, "merge", "-q", "-s", "ours", "spec/alpha", "-m", "merged the write");
  assert.equal(await dropItem(dir), OFFERED);
  const tree = git(dir, "rev-parse", "spec/alpha^{tree}").trim();
  const ahead = git(dir, "commit-tree", tree, "-p", "spec/alpha", "-m", "one commit further").trim();
  git(dir, "update-ref", "refs/remotes/origin/spec/alpha", ahead);
  await withheld(dir, "spec drop: spec/alpha still waits to go into");
});

test("the row names an epic git rejects, as `spec item` says it, not a missing epic", async (t) => {
  const dir = await dropable(t);
  writeFile(dir, ".ai/specs/alpha/roadmap.md", `Epic: bad..name\n\n${ITEM}\n`);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "a bad epic");
  assert.ok((await dropItem(dir)).includes('"offered":false,"reason":"spec item: git rejects the epic\'s name: bad..name"'));
});

/**
 * `_tw_write_for_old_epic`: spec alpha's roadmap declared epic/old open when `spec item add` wrote spec/alpha (the record's base
 * is epic/old); main now declares epic/alpha instead, so the write waits for another base than the one this edit goes into.
 */
async function writeForOldEpic(t: TestCtx): Promise<string> {
  const dir = await dropable(t, "Epic: epic/old\n\n## Phase 1\n\n- [ ] `T-1` — the thing");
  git(dir, "branch", "epic/old");
  await ok(dir, ["spec", "item", "add", "alpha", "--phase", "1", "--text", "another", "--json"]);
  writeFile(dir, ".ai/specs/alpha/roadmap.md", `Epic: epic/alpha\n\n## Phase 1\n\n${ITEM}\n`);
  git(dir, "commit", "-q", "-am", "another epic");
  git(dir, "branch", "epic/alpha");
  await withheld(dir, "spec drop: spec/alpha still waits to go into epic/old, and this edit goes into epic/alpha");
  return dir;
}

/** `_tw_land_by_squash <branch>`: the write's roadmap as one commit of `branch`, which is how a squash merge leaves it. */
function landBySquash(dir: string, branch: string): void {
  git(dir, "switch", "-q", branch);
  git(dir, "checkout", "-q", "spec/alpha", "--", ".ai/specs/alpha/roadmap.md");
  git(dir, "commit", "-q", "-m", "squashed the write");
  git(dir, "switch", "-q", "main");
}

test("the row sees a write that landed where one of its clauses looks: the default branch, the record's base, or either one squashed", async (t) => {
  // In the default branch that is not the record's base.
  let dir = await writeForOldEpic(t);
  git(dir, "merge", "-q", "-s", "ours", "spec/alpha", "-m", "merged the write");
  assert.equal(await dropItem(dir), OFFERED);
  // In the record's base.
  dir = await writeForOldEpic(t);
  git(dir, "switch", "-q", "epic/old");
  git(dir, "merge", "-q", "-s", "ours", "spec/alpha", "-m", "merged the write");
  git(dir, "switch", "-q", "main");
  assert.equal(await dropItem(dir), OFFERED);
  // Squashed into the base this edit goes into, and into the record's base.
  dir = await writeForOldEpic(t);
  landBySquash(dir, "epic/alpha");
  assert.equal(await dropItem(dir), OFFERED);
  dir = await writeForOldEpic(t);
  landBySquash(dir, "epic/old");
  assert.equal(await dropItem(dir), OFFERED);
});

test("the row reads the epic a roadmap declares open: missing here, open there, closed there", async (t) => {
  const dir = await dropable(t);
  writeFile(dir, ".ai/specs/alpha/roadmap.md", `Epic: epic/alpha\n\n${ITEM}\n`);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "an epic");
  // The epic is not here: withheld, and nothing is fetched.
  await withheld(dir, "spec item: alpha is built on epic/alpha, which is neither here nor on origin");
  git(dir, "branch", "epic/alpha");
  assert.equal(await dropItem(dir), OFFERED);
  // On the epic the item is checked: that is where the write goes.
  git(dir, "switch", "-q", "epic/alpha");
  writeFile(dir, ".ai/specs/alpha/roadmap.md", "Epic: epic/alpha\n\n- [x] `T-1` — the thing\n");
  git(dir, "commit", "-q", "-am", "checked on the epic");
  git(dir, "switch", "-q", "main");
  await withheld(dir, "spec drop: every item in the roadmap of alpha on epic/alpha that names T-1 is closed already");
});

test("the row costs a bounded number of git calls per linked task, whatever the roadmap holds", async (t) => {
  const dir = taskProject(t);
  localConfig(dir, "agent.git: commit");
  writeFile(dir, ".ai/specs/alpha/roadmap.md", "");
  const ids = [1, 2, 3, 4, 5, 6].map((i) => `D-${i}`);
  for (const id of ids) {
    await ok(dir, ["task", "new", id]);
    fs.appendFileSync(path.join(dir, ".ai", "specs", "alpha", "roadmap.md"), `- [ ] \`${id}\` — thing\n`);
    fs.appendFileSync(path.join(dir, ".ai", "workspace", "tasks", id, "task.md"), "Spec: .ai/specs/alpha/ — Phase 1\n");
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "items");
  for (const id of ids) await ok(dir, ["task", "abandon", id, "--reason", "superseded", "--json"]);
  const calls = async (): Promise<number> => {
    let n = 0;
    const r = await jig(dir, ["task", "list", "--all", "--json"], {
      wrapExec: (inner) => (cmd, args, opts) => {
        n++;
        return inner(cmd, args, opts);
      },
    });
    assert.equal(r.code, 0, r.err);
    return n;
  };
  await calls();
  const linked = await calls();
  for (const id of ids) fs.writeFileSync(path.join(dir, ".ai", "workspace", "tasks", id, "task.md"), `# ${id}\n`);
  const plain = await calls();
  // What the row costs a task is its own reads of the roadmap and the branch; the config, the agent level and the default
  // branch's ref are read once for the listing.
  const per = (linked - plain) / ids.length;
  assert.ok(per <= PER_TASK, `the drop-item row costs ${per} git calls per task (6 linked: ${linked}, unlinked: ${plain})`);
});

// --- the agreement: an offered row's command succeeds, a withheld row's command refuses with the row's words -------------

test("the actions of an abandoned task with an open item agree with their commands", async (t) => {
  const dir = await dropable(t);
  await agree(t, dir, "T-1", "archive reopen drop-item");
});

test("the actions of a task archived from abandoned agree with their commands", async (t) => {
  const dir = await dropable(t);
  await ok(dir, ["task", "archive", "T-1"]);
  await agree(t, dir, "T-1", "unarchive drop-item");
});

test("the actions that withhold drop-item (agent.git none, a spec branch already closed) agree with the command", async (t) => {
  let dir = await dropable(t);
  setLocal(dir, "agent.git", "none");
  await agree(t, dir, "T-1", "archive reopen");

  dir = await dropable(t);
  git(dir, "branch", "spec/alpha", "main");
  git(dir, "switch", "-q", "spec/alpha");
  writeFile(dir, ".ai/specs/alpha/roadmap.md", "- [x] `T-1` — the thing — dropped (2026-11-01)\n");
  git(dir, "commit", "-q", "-am", "closed on the branch");
  git(dir, "switch", "-q", "main");
  await agree(t, dir, "T-1", "archive reopen");
});
