// An epic is finished only over work its route reviewed (adr-20261216-an-epic-is-finished-only-over-reviewed-work): each
// commit the epic carries came by an item `jig task ship` shipped after its route, or the one task that finishes the
// epic reviews it all. What `spec epic --finish`, `spec ship` (final) and `task ship` refuse when a commit came around
// the route, and what lets a finishing task through; plus `shipped_head`, the commit `task ship` records.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { addOrigin, both, commitAll, exists, head, rev } from "./fixture-helpers.ts";
import { fixtureTask } from "./spec-epic-helpers.ts";
import { SpecShip, epicReady, hasRef, setLocal } from "./spec-ship-helpers.ts";
import { shipSetup } from "./task-prdo-helpers.ts";
import { Promo, useTemplate } from "./task-promote-helpers.ts";
import { git, jig, ok, stateValue, taskDir, writeFile } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";

const ID = "idea-x";
const EPIC = `epic/${ID}`;
const SENTENCE =
  "Turning down human reviewers for each item does not turn down Jig's review: an item reaches the epic by `jig task ship` after its route's review, or the whole epic is reviewed once by the task that finishes it.";
const FINISH = ["spec", "epic", ID, "--finish", "--leftovers-handled"];

const has = (text: string, part: string): void => assert.ok(text.includes(part), `expected "${part}" in:\n${text}`);
const lacks = (text: string, part: string): void => assert.ok(!text.includes(part), `did not expect "${part}" in:\n${text}`);

/** The epic checked out, with an origin that has it. */
async function epic(t: TestCtx): Promise<string> {
  const dir = await epicReady(t, ID);
  addOrigin(dir);
  return dir;
}

interface Item {
  /** The class its state records. */
  readonly cls: string;
  /** A review receipt in its workspace. */
  readonly receipt?: boolean;
  /** Whether `task ship` recorded what it shipped (a task shipped before Jig did has no `shipped_head`). */
  readonly shipped?: boolean;
}

/** A branch of an item cut from the epic's tip; its fork point. */
function branchItem(dir: string, id: string): string {
  git(dir, "checkout", "-q", "-b", `task/${id}`, EPIC);
  return rev(dir, "HEAD");
}

/** The item's own work committed on its branch (checked out), merged into the epic, and its workspace as `task ship` left it. */
function landItem(dir: string, id: string, base: string, o: Item, carryEpic = false): void {
  writeFile(dir, `${id}.txt`, `${id}\n`);
  commitAll(dir, `Work of ${id}`);
  if (carryEpic) {
    git(dir, "merge", "-q", "--no-edit", EPIC);
    writeFile(dir, `${id}-more.txt`, `${id}\n`);
    commitAll(dir, `More work of ${id}`);
  }
  const shipped = rev(dir, "HEAD");
  git(dir, "checkout", "-q", EPIC);
  git(dir, "merge", "-q", "--no-ff", "-m", `Merge ${id} into the epic`, `task/${id}`);
  fixtureTask(dir, id, `task/${id}`, "consolidated", {
    class: o.cls,
    base_branch: EPIC,
    base_commit: base,
    ...(o.shipped === false ? {} : { shipped_head: shipped }),
  });
  if (o.receipt === true) writeFile(dir, `.ai/workspace/tasks/${id}/receipt`, "stage: review\nstages: review\n");
}

/** An item cut, worked on and merged into the epic. */
function item(dir: string, id: string, o: Item): void {
  landItem(dir, id, branchItem(dir, id), o);
}

/** A commit made on the epic itself: no task, no route. */
function byHand(dir: string, file = "hand.txt"): void {
  git(dir, "checkout", "-q", EPIC);
  writeFile(dir, file, "by hand\n");
  commitAll(dir, "Hand-made change");
}

/** What a refusal at the finish says, and that it took nothing away. */
function refusedFinish(r: { code: number; out: string; err: string }, dir: string): string {
  assert.equal(r.code, 1, both(r));
  has(both(r), SENTENCE);
  assert.ok(exists(dir, `.ai/specs/${ID}/roadmap.md`), "the spec was removed by a refused finish");
  return both(r);
}

test("a commit merged into the epic by hand is refused at --finish, with the way out", async (t) => {
  const dir = await epic(t);
  item(dir, "it-1", { cls: "T1" });
  byHand(dir);

  const text = refusedFinish(await jig(dir, FINISH), dir);
  has(text, "1 commit");
  has(text, "Hand-made change");
  lacks(text, "Work of it-1");
  has(text, `jig task start <id> --finish-epic`);
  has(text, `jig spec epic ${ID} --finish`);
});

test("an epic whose every item shipped by its route finishes, and its spec leaves", async (t) => {
  const dir = await epic(t);
  item(dir, "it-1", { cls: "T1" });
  item(dir, "it-2", { cls: "T2", receipt: true });

  const r = await jig(dir, FINISH);
  assert.equal(r.code, 0, both(r));
  assert.ok(!exists(dir, `.ai/specs/${ID}/roadmap.md`));
});

test("an item merged without its review receipt is refused, and the hint names the item", async (t) => {
  const dir = await epic(t);
  item(dir, "it-1", { cls: "T2" });

  const text = refusedFinish(await jig(dir, FINISH), dir);
  has(text, "Work of it-1");
  has(text, "it-1");
  has(text, "no review receipt");
});

test("an item shipped before Jig recorded what it shipped is not accounted for", async (t) => {
  const dir = await epic(t);
  item(dir, "it-1", { cls: "T1", shipped: false });
  git(dir, "branch", "-D", "-q", "task/it-1");

  const text = refusedFinish(await jig(dir, FINISH), dir);
  has(text, "Work of it-1");
  has(text, "shipped_head");
});

test("an item that merged the epic into itself covers its own commits only", async (t) => {
  const dir = await epic(t);
  // B is cut first, A lands in the epic, then B carries the epic in and lands too: no false gap.
  const baseB = branchItem(dir, "it-b");
  git(dir, "checkout", "-q", EPIC);
  item(dir, "it-a", { cls: "T1" });
  git(dir, "checkout", "-q", "task/it-b");
  landItem(dir, "it-b", baseB, { cls: "T2", receipt: true }, true);

  const r = await jig(dir, FINISH);
  assert.equal(r.code, 0, both(r));
  assert.ok(!exists(dir, `.ai/specs/${ID}/roadmap.md`));
});

test("a hand-made commit an item merely carried in from the epic stays a gap", async (t) => {
  const dir = await epic(t);
  const base = branchItem(dir, "it-b");
  byHand(dir);
  git(dir, "checkout", "-q", "task/it-b");
  landItem(dir, "it-b", base, { cls: "T2", receipt: true }, true);

  const text = refusedFinish(await jig(dir, FINISH), dir);
  has(text, "Hand-made change");
  lacks(text, "Work of it-b");
});

test("commits that touch only specs and knowledge are no work of the epic", async (t) => {
  const dir = await epic(t);
  item(dir, "it-1", { cls: "T1" });
  writeFile(dir, `.ai/specs/${ID}/roadmap-note.md`, "a coordinator's mark\n");
  writeFile(dir, ".ai/knowledge/NOTE.md", "a consolidated note\n");
  commitAll(dir, "Mark the roadmap");

  const r = await jig(dir, FINISH);
  assert.equal(r.code, 0, both(r));
});

/** The spec removed and staged as `--finish` leaves it, without `--finish`'s own audit: what a bypassed finish looks like to `spec ship`. */
function removalStaged(dir: string): void {
  git(dir, "rm", "-rq", `.ai/specs/${ID}`);
  writeFile(dir, "msg.txt", `Finish ${ID}\n\nThe epic, finished.\n`);
  setLocal(dir, "agent.git", "pr");
}

test("spec ship final refuses before it cuts, commits, pushes or opens anything", async (t) => {
  const dir = await epic(t);
  item(dir, "it-1", { cls: "T1" });
  byHand(dir);
  removalStaged(dir);
  const before = rev(dir, "HEAD");
  const ship = new SpecShip(dir);

  const r = await ship.ship(ID, "--message-file", "msg.txt");
  assert.equal(r.code, 1, both(r));
  has(both(r), SENTENCE);
  has(both(r), "Hand-made change");
  assert.equal(head(dir), EPIC);
  assert.equal(rev(dir, "HEAD"), before);
  assert.ok(!hasRef(path.join(dir, "origin.git"), `refs/heads/finish/${ID}`), "finish/<id> was pushed");
  assert.ok(!hasRef(dir, `refs/heads/finish/${ID}`), "finish/<id> was cut");
  lacks(ship.calls(), "pr create");
});

test("spec ship final of an epic with no gap goes on as it did", async (t) => {
  const dir = await epic(t);
  item(dir, "it-1", { cls: "T1" });
  removalStaged(dir);
  const ship = new SpecShip(dir);

  const r = await ship.ship(ID, "--message-file", "msg.txt");
  assert.equal(r.code, 0, both(r));
  has(both(r), "pushed finish/idea-x");
});

/** The finishing task FIN, filed with its spec and started on the direct flow from the epic, classified `cls`. */
async function finishingTask(dir: string, cls: string): Promise<void> {
  await ok(dir, ["task", "new", "FIN", "--goal", "Finish the epic."]);
  fs.writeFileSync(path.join(taskDir(dir, "FIN"), "task.md"), `# FIN\n\nSpec: .ai/specs/${ID}/\n\n## Goal\n\nFinish ${ID}.\n`);
  const started = await jig(dir, ["task", "start", "FIN", "--finish-epic"]);
  assert.equal(started.code, 0, both(started));
  assert.equal(stateValue(dir, "FIN", "finishes_epic"), EPIC);
  assert.equal(stateValue(dir, "FIN", "base_branch"), "main");
  has(started.err, `jig spec ship ${ID}`);
  await ok(dir, ["task", "set", "FIN", "class", cls]);
}

/** FIN reviewed (a receipt), verified and its knowledge decision recorded. */
async function reviewed(dir: string): Promise<void> {
  await ok(dir, ["task", "receipt", "FIN", "--stage", "review"]);
  await ok(dir, ["task", "set", "FIN", "status", "ready"]);
  await ok(dir, ["task", "set", "FIN", "knowledge_consolidated", "true"]);
}

test("a finishing task with a current review receipt finishes an epic with gaps, and spec ship checks its gates", async (t) => {
  const dir = await epic(t);
  item(dir, "it-1", { cls: "T1" });
  byHand(dir);
  git(dir, "push", "-q", "origin", EPIC);
  await finishingTask(dir, "T2");
  await reviewed(dir);

  const f = await jig(dir, FINISH);
  assert.equal(f.code, 0, both(f));
  assert.ok(!exists(dir, `.ai/specs/${ID}/roadmap.md`));
  git(dir, "add", "-A", `.ai/specs/${ID}`);
  writeFile(dir, "msg.txt", `Finish ${ID}\n\nThe epic, finished.\n`);
  setLocal(dir, "agent.git", "pr");

  // The task's own gates stand in front of the epic's: a stale review stops the final pull request.
  writeFile(dir, "after-review.txt", "changed after the review\n");
  git(dir, "add", "after-review.txt");
  const ship = new SpecShip(dir);
  const stale = await ship.ship(ID, "--message-file", "msg.txt");
  assert.equal(stale.code, 1, both(stale));
  has(both(stale), "review is stale");
  assert.ok(!hasRef(path.join(dir, "origin.git"), `refs/heads/finish/${ID}`));
  lacks(ship.calls(), "pr create");

  git(dir, "commit", "-q", "-m", "Change after the review", "--", "after-review.txt");
  await ok(dir, ["task", "receipt", "FIN", "--stage", "review"]);
  const r = await ship.ship(ID, "--message-file", "msg.txt");
  assert.equal(r.code, 0, both(r));
  has(both(r), "mode: final");
  has(both(r), "pushed finish/idea-x");
  has(ship.calls(), "pr create");
});

test("a finishing task whose class has no review does not finish an epic with gaps", async (t) => {
  const dir = await epic(t);
  byHand(dir);
  await finishingTask(dir, "T1");
  await ok(dir, ["task", "set", "FIN", "status", "ready"]);

  const r = await jig(dir, FINISH);
  assert.equal(r.code, 1, both(r));
  has(both(r), SENTENCE);
  has(both(r), "jig task set FIN class T2");
  assert.ok(exists(dir, `.ai/specs/${ID}/roadmap.md`));
});

test("on the direct flow a finishing task is not shipped by task ship: the epic ships with spec ship", async (t) => {
  const dir = await epic(t);
  await finishingTask(dir, "T2");
  await reviewed(dir);
  writeFile(dir, "msg.txt", "Finish\n\nBody.\n");
  setLocal(dir, "agent.git", "commit");
  const before = rev(dir, "HEAD");

  const r = await jig(dir, ["task", "ship", "FIN", "--message-file", "msg.txt"]);
  assert.equal(r.code, 1, both(r));
  has(both(r), `on the direct flow an epic ships with \`jig spec ship ${ID}\` from this branch`);
  assert.equal(rev(dir, "HEAD"), before);
});

test("task ship records the commit it shipped, and a draft records none", async (t) => {
  const s = await shipSetup(t, "commit", "");
  const draft = await s.run("task", "ship", "T-1", "--message-file", "msg.txt", "--draft");
  assert.equal(draft.code, 0, draft.all);
  assert.equal(stateValue(s.dir, "T-1", "shipped_head"), undefined);

  const r = await s.run("task", "ship", "T-1", "--message-file", "msg.txt");
  assert.equal(r.code, 0, r.all);
  const sha = s.git("rev-parse", "HEAD").trim();
  assert.match(sha, /^[0-9a-f]{40}$/);
  assert.equal(stateValue(s.dir, "T-1", "shipped_head"), sha);
});

test("an item that took the epic in by a fast-forward does not claim a hand commit made on the epic", async (t) => {
  const dir = await epic(t);
  const base = branchItem(dir, "it-b");
  byHand(dir);
  git(dir, "checkout", "-q", "task/it-b");
  git(dir, "merge", "-q", "--ff-only", EPIC);
  landItem(dir, "it-b", base, { cls: "T2", receipt: true });

  const text = refusedFinish(await jig(dir, FINISH), dir);
  has(text, "Hand-made change");
  lacks(text, "Work of it-b");
});

test("an item shipped at agent.git none covers its own commits while its branch exists, and not once it is gone", async (t) => {
  let dir = await epic(t);
  item(dir, "it-1", { cls: "T1", shipped: false });
  const kept = await jig(dir, FINISH);
  assert.equal(kept.code, 0, both(kept));

  dir = await epic(t);
  item(dir, "it-1", { cls: "T1", shipped: false });
  git(dir, "branch", "-D", "-q", "task/it-1");
  const text = refusedFinish(await jig(dir, FINISH), dir);
  has(text, "Work of it-1");
});

test("an item at agent.git none whose branch changed after its review is a gap; unchanged it is covered", async (t) => {
  for (const changed of [false, true]) {
    const dir = await epic(t);
    item(dir, "it-1", { cls: "T2", receipt: true, shipped: false });
    const tree = git(dir, "rev-parse", "task/it-1^{tree}").trim();
    fs.appendFileSync(path.join(dir, ".ai/workspace/tasks/it-1/receipt"), `tree: ${tree}\n`);
    if (changed) {
      git(dir, "checkout", "-q", "task/it-1");
      writeFile(dir, "after-review.txt", "after the review\n");
      commitAll(dir, "Change after the review");
      git(dir, "checkout", "-q", EPIC);
    }
    const r = await jig(dir, FINISH);
    if (changed) has(refusedFinish(r, dir), "Work of it-1");
    else assert.equal(r.code, 0, both(r));
  }
});

test("a finishing task of class T3 needs a code review receipt to finish an epic with gaps", async (t) => {
  const dir = await epic(t);
  byHand(dir);
  await finishingTask(dir, "T3");

  const without = await jig(dir, FINISH);
  assert.equal(without.code, 1, both(without));
  has(both(without), SENTENCE);
  has(both(without), "code review");
  assert.ok(exists(dir, `.ai/specs/${ID}/roadmap.md`));

  writeFile(dir, ".ai/workspace/tasks/FIN/receipt", "stage: review\nstages: architecture-review,review\n");
  const withReceipt = await jig(dir, FINISH);
  assert.equal(withReceipt.code, 0, both(withReceipt));
});

test("a finishing task on the hotfix route has no code review in its route: it needs a receipt to finish an epic with gaps", async (t) => {
  const dir = await epic(t);
  byHand(dir);
  await finishingTask(dir, "T2");
  // A hotfix is filed as one; the state says so as `task new --hotfix` would have written it.
  fs.appendFileSync(path.join(taskDir(dir, "FIN"), "state"), "route_depth: hotfix\n");

  const without = await jig(dir, FINISH);
  assert.equal(without.code, 1, both(without));
  has(both(without), SENTENCE);
  has(both(without), "code review");

  writeFile(dir, ".ai/workspace/tasks/FIN/receipt", "stage: review\nstages: review\n");
  const withReceipt = await jig(dir, FINISH);
  assert.equal(withReceipt.code, 0, both(withReceipt));
});

test("a first spec ship that stopped after its commit is finished from finish/<id> by the finishing task", async (t) => {
  const dir = await epic(t);
  // A passing hooks.ship: it runs in the first pass, on the task's branch; on finish/<id> nothing of the audit is asked
  // again, as before this task (the ADR's "Not covered").
  writeFile(dir, ".ai/hooks/ship.sh", "#!/usr/bin/env bash\necho ran >> \"$JIG_TASK_DIR/hook-ran.log\"\nexit 0\n");
  fs.chmodSync(path.join(dir, ".ai/hooks/ship.sh"), 0o755);
  fs.appendFileSync(path.join(dir, ".ai/config.yaml"), "hooks.ship: [.ai/hooks/ship.sh]\n");
  commitAll(dir, "Add a ship hook");
  item(dir, "it-1", { cls: "T1" });
  byHand(dir);
  git(dir, "push", "-q", "origin", EPIC);
  await finishingTask(dir, "T2");
  await reviewed(dir);
  const f = await jig(dir, FINISH);
  assert.equal(f.code, 0, both(f));
  git(dir, "add", "-A", `.ai/specs/${ID}`);
  writeFile(dir, "msg.txt", `Finish ${ID}\n\nThe epic, finished.\n`);
  setLocal(dir, "agent.git", "pr");
  // The message file is part of the tree the review pins, so it is read again.
  await ok(dir, ["task", "receipt", "FIN", "--stage", "review"]);

  // The push fails after the commit on finish/<id>.
  const hook = path.join(dir, ".git", "hooks", "pre-push");
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const ship = new SpecShip(dir);
  const first = await ship.ship(ID, "--message-file", "msg.txt");
  assert.equal(first.code, 1, both(first));
  assert.equal(head(dir), `finish/${ID}`, both(first));

  const ranLog = path.join(taskDir(dir, "FIN"), "hook-ran.log");
  assert.ok(fs.readFileSync(ranLog, "utf8").includes("ran"), "the ship hook did not run in the first run");
  fs.writeFileSync(ranLog, "");

  fs.rmSync(hook);
  const again = await ship.ship(ID, "--message-file", "msg.txt");
  assert.equal(again.code, 0, both(again));
  lacks(both(again), "File a task");
  lacks(both(again), "is not checked out");
  assert.equal(fs.readFileSync(ranLog, "utf8"), "", "the ship hook ran again on finish/<id>");
  has(both(again), "pushed finish/idea-x");
});

test("with no finishing task, a first spec ship that stopped after its commit is shipped again from finish/<id> as before", async (t) => {
  const dir = await epic(t);
  item(dir, "it-1", { cls: "T1" });
  removalStaged(dir);
  const hook = path.join(dir, ".git", "hooks", "pre-push");
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const ship = new SpecShip(dir);
  const first = await ship.ship(ID, "--message-file", "msg.txt");
  assert.equal(first.code, 1, both(first));
  assert.equal(head(dir), `finish/${ID}`, both(first));

  fs.rmSync(hook);
  const again = await ship.ship(ID, "--message-file", "msg.txt");
  assert.equal(again.code, 0, both(again));
  lacks(both(again), SENTENCE);
  has(both(again), "pushed finish/idea-x");
});

/** A package.json with a version line: what a version file looks like. */
function packageJson(dir: string, version: string, scripts = "{}"): void {
  writeFile(dir, "package.json", `{\n  "name": "x",\n  "version": "${version}",\n  "scripts": ${scripts}\n}\n`);
}

/** package.json at 1.0.0 on the default branch, pushed, and merged into the epic. */
function packageOnMain(dir: string): void {
  git(dir, "checkout", "-q", "main");
  packageJson(dir, "1.0.0");
  git(dir, "add", "package.json");
  git(dir, "commit", "-q", "-m", "Add package.json");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "checkout", "-q", EPIC);
  git(dir, "merge", "-q", "--no-ff", "--no-edit", "main");
}

test("spec ship final with no finishing task lets a staged version file through only when its version line alone changed", async (t) => {
  // More than the version line: a script staged with the bump is refused before anything is cut.
  let dir = await epic(t);
  packageOnMain(dir);
  item(dir, "it-1", { cls: "T1" });
  removalStaged(dir);
  packageJson(dir, "1.0.0", `{ "postinstall": "./unreviewed.sh" }`);
  git(dir, "add", "package.json");
  let ship = new SpecShip(dir);
  let r = await ship.ship(ID, "--message-file", "msg.txt");
  assert.equal(r.code, 1, both(r));
  has(both(r), "staged beyond the spec's removal, knowledge and the version line: package.json");
  assert.ok(!hasRef(dir, `refs/heads/finish/${ID}`), "finish/<id> was cut");

  // The version line alone passes this check and meets the next one: a feature epic raises no version.
  dir = await epic(t);
  packageOnMain(dir);
  item(dir, "it-1", { cls: "T1" });
  removalStaged(dir);
  packageJson(dir, "1.1.0");
  git(dir, "add", "package.json");
  ship = new SpecShip(dir);
  r = await ship.ship(ID, "--message-file", "msg.txt");
  assert.equal(r.code, 1, both(r));
  lacks(both(r), "staged beyond");
  has(both(r), "a feature epic does not raise the version");
});

test("spec ship final with no finishing task refuses staged work beyond the spec's removal, knowledge and the version line", async (t) => {
  const dir = await epic(t);
  item(dir, "it-1", { cls: "T1" });
  removalStaged(dir);
  writeFile(dir, "fix.txt", "a fix nobody reviewed\n");
  git(dir, "add", "fix.txt");
  const before = rev(dir, "HEAD");
  const ship = new SpecShip(dir);

  const r = await ship.ship(ID, "--message-file", "msg.txt");
  assert.equal(r.code, 1, both(r));
  has(both(r), "fix.txt");
  has(both(r), "Nothing was committed, pushed or opened");
  assert.equal(head(dir), EPIC);
  assert.equal(rev(dir, "HEAD"), before);
  assert.ok(!hasRef(dir, `refs/heads/finish/${ID}`), "finish/<id> was cut");
  assert.ok(!hasRef(path.join(dir, "origin.git"), `refs/heads/finish/${ID}`), "finish/<id> was pushed");
  lacks(ship.calls(), "pr create");
});

test("a finishing task does not claim a hand commit on the local epic, not pushed, that it took in by a fast-forward", async (t) => {
  const dir = await epic(t);
  await finishingTask(dir, "T1");
  byHand(dir);
  git(dir, "checkout", "-q", "task/FIN");
  git(dir, "merge", "-q", "--ff-only", EPIC);

  const text = refusedFinish(await jig(dir, FINISH), dir);
  has(text, "Hand-made change");
  has(text, "jig task set FIN class T2");
});

test("a finishing task that took the epic in by a fast-forward does not claim a hand commit made on the epic", async (t) => {
  const dir = await epic(t);
  await finishingTask(dir, "T1");
  byHand(dir);
  git(dir, "push", "-q", "origin", EPIC);
  git(dir, "checkout", "-q", "task/FIN");
  git(dir, "merge", "-q", "--ff-only", EPIC);

  const r = await jig(dir, FINISH);
  const text = refusedFinish(r, dir);
  has(text, "Hand-made change");
  has(text, "jig task set FIN class T2");
});

test("spec ship from the finishing task's branch defers its open P2 and names it in the commit, as task ship does", async (t) => {
  const dir = await epic(t);
  byHand(dir);
  git(dir, "push", "-q", "origin", EPIC);
  await finishingTask(dir, "T2");
  await reviewed(dir);
  const f = await jig(dir, FINISH);
  assert.equal(f.code, 0, both(f));
  git(dir, "add", "-A", `.ai/specs/${ID}`);
  writeFile(dir, "msg.txt", `Finish ${ID}\n\nThe epic, finished.\n`);
  setLocal(dir, "agent.git", "pr");
  await ok(dir, ["task", "finding", "add", "FIN", "--severity", "P2", "--where", "-", "--summary", "left open"]);
  await ok(dir, ["task", "receipt", "FIN", "--stage", "review"]);
  const before = rev(dir, "HEAD");
  const ship = new SpecShip(dir);

  const r = await ship.ship(ID, "--message-file", "msg.txt");
  assert.equal(r.code, 0, both(r));
  lacks(both(r), "open P2/P3 finding");
  has(both(r), "spec ship: deferred F1 of FIN");
  assert.notEqual(rev(dir, "HEAD"), before);
  const ledger = fs.readFileSync(path.join(taskDir(dir, "FIN"), "findings"), "utf8");
  assert.equal(ledger.split("\t")[2], "deferred", ledger);
  has(git(dir, "log", "-1", "--format=%B", "HEAD"), "Deferred findings:\n- F1 P2 - — left open");
});

test("with no default branch here or on origin the finish and the final ship are refused", async (t) => {
  const dir = await epicReady(t, ID);
  git(dir, "branch", "-m", "main", "trunk");
  const f = await jig(dir, FINISH);
  assert.equal(f.code, 1, both(f));
  has(both(f), "exists neither here nor on origin");
  assert.ok(exists(dir, `.ai/specs/${ID}/roadmap.md`));

  removalStaged(dir);
  const ship = new SpecShip(dir);
  const r = await ship.ship(ID, "--message-file", "msg.txt");
  assert.equal(r.code, 1, both(r));
  has(both(r), "exists neither here nor on origin");
  lacks(ship.calls(), "pr create");
});

// --- the staging flow: `task ship` of the finishing task --------------------------------------------------------------

useTemplate({ before, after });

const SPEC = ".ai/specs/x";
const ROADMAP = "# Roadmap: x\n\nDestination: x works.\n\nEpic: epic/x\n\n## Phase 1 — all\n\n- [x] `T-2` — first\n";

test("on the staging flow a finishing task without a review in its route is refused over a hand-made commit, and with one it ships", async (t) => {
  const p = Promo.copy(t);
  // The epic, cut from main and pushed, with a commit nobody's route carries.
  p.git("checkout", "-q", "main");
  p.git("merge", "-q", "--no-ff", "-m", "Merge T-1", "task/T-1");
  p.write(`${SPEC}/roadmap.md`, ROADMAP);
  p.write(`${SPEC}/spec.md`, "# x\n");
  p.git("add", SPEC);
  p.git("commit", "-q", "-m", "Declare the epic");
  p.git("push", "-q", "origin", "main", "main:refs/heads/epic/x");
  p.git("fetch", "-q", "origin");
  p.colleague("epic/x", "hand.txt", "by hand", "Hand-made change");

  // FIN is filed with its spec and started from the epic; the spec's removal is committed without --finish's own audit.
  await p.ok("task", "new", "FIN");
  fs.writeFileSync(path.join(taskDir(p.dir, "FIN"), "task.md"), `# FIN\n\nSpec: ${SPEC}/\n\n## Goal\n\nDo FIN.\n`);
  await p.ok("task", "start", "FIN", "--finish-epic");
  await p.ok("task", "set", "FIN", "class", "T1");
  p.git("rm", "-rq", SPEC);
  p.git("commit", "-q", "-m", "Finish epic x");
  p.git("push", "-q", "origin", "task/FIN");
  p.rewriteState("FIN", (x) => x.replace(/^status: .*$/m, "status: ready").replace(/^knowledge_consolidated: .*$/m, "knowledge_consolidated: true").replace(/^route_evidence: .*\n/m, ""));
  p.write("msg.txt", "Finish epic x\n\nAll of it.\n");
  fs.appendFileSync(path.join(p.dir, ".git", "info", "exclude"), "msg.txt\n");
  const before = p.rev("HEAD");

  const refused = await p.run("task", "ship", "FIN", "--message-file", "msg.txt");
  assert.equal(refused.code, 1, refused.all);
  has(refused.all, SENTENCE);
  has(refused.all, "Hand-made change");
  has(refused.all, "jig task set FIN class T2");
  has(refused.all, "Nothing was committed");
  assert.equal(p.rev("HEAD"), before);
  assert.equal(p.rev("origin/task/FIN"), before);
  assert.equal(stateValue(p.dir, "FIN", "shipped_head"), undefined);

  // The same task at a class with a review, its review current: the audit lets it through.
  await p.ok("task", "set", "FIN", "class", "T2");
  await p.ok("task", "receipt", "FIN", "--stage", "review");
  const shipped = await p.run("task", "ship", "FIN", "--message-file", "msg.txt");
  assert.equal(shipped.code, 0, shipped.all);
  lacks(shipped.all, SENTENCE);
  assert.match(stateValue(p.dir, "FIN", "shipped_head") ?? "", /^[0-9a-f]{40}$/);
});
