// What is "on staging" and what is "in the base" is told by content where ancestry does not answer: a squash or a rebase
// merge makes new commits, so the commits of a task are no ancestors of where its work went (task staging-squash; the
// faults were known-issues of 0.51.2). The status, parked and promote answers after a squash or rebase merge into the
// staging branch, and the staging drift report (and `jig staging ack`) after one into the base.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fix, Promo, stanzas, twoCommits, useTemplate } from "./task-promote-helpers.ts";

useTemplate({ before, after });

const OF_YOURS = "of yours on staging";

const stagingOf = (out: string, id: string): string => new RegExp(`^task ${id} .*staging=(\\w+)`, "m").exec(out)?.[1] ?? "";

async function parkedReason(p: Promo, id: string): Promise<unknown> {
  const r = await p.run("task", "list", "--json");
  const rows = (JSON.parse(r.out) as { data: { tasks: { id: string; parked: { reason: string } | null }[] } }).data.tasks;
  return rows.find((x) => x.id === id)?.parked?.reason ?? null;
}

/** The count `jig status` names as the person's own work no live task holds. */
async function drifted(p: Promo): Promise<number> {
  const r = await p.run("status");
  return Number(new RegExp(`(\\d+) commit\\(s\\) ${OF_YOURS}`).exec(r.out)?.[1] ?? "0");
}

/** The report and the acknowledgement agree: both name `n` commits. */
async function names(p: Promo, n: number): Promise<void> {
  assert.equal(await drifted(p), n);
  const a = await p.run("staging", "ack", "--dry-run");
  assert.equal(a.code, 0, a.all);
  if (n === 0) assert.ok(a.out.includes("nothing of yours on staging to acknowledge"), a.out);
  else assert.ok(a.out.includes(`staging: ${n} commit(s) of yours on staging would be acknowledged`), a.out);
}

function ready(p: Promo, id: string): void {
  p.rewriteState(id, (x) => x.replace(/^status: .*$/m, "status: ready"));
}

// --- the task's work reaches staging as a squash or a rebase ------------------------------------------------------------

for (const how of ["squash", "rebase"] as const) {
  const reach = (p: Promo): void => {
    if (how === "squash") p.squash("task/T-2", "staging", "T-2 (#2)");
    else {
      p.colleague("staging", "before.txt", "staging moves on first");
      p.rebase("task/T-2", "staging");
    }
    p.colleague("staging", "other.txt", "staging moves on");
  };

  test(`a ${how} merge of a task into staging is the task on staging`, async (t) => {
    const p = Promo.copy(t);
    await twoCommits(p);
    reach(p);
    const r = await p.run("status");
    assert.equal(stagingOf(r.out, "T-2"), "on", r.out);
    ready(p, "T-2");
    assert.equal(await parkedReason(p, "T-2"), "signal");
    await names(p, 0);
    const pr = await p.run("task", "promote", "T-2");
    assert.equal(pr.code, 0, pr.all);
    assert.ok(p.created("task/T-2"), p.calls());
  });

  test(`a fix after a ${how} merge into staging leaves the task behind with only the fix`, async (t) => {
    const p = Promo.copy(t);
    await twoCommits(p);
    reach(p);
    fix(p);
    const r = await p.run("status");
    assert.equal(stagingOf(r.out, "T-2"), "behind", r.out);
    const pr = await p.run("task", "promote", "T-2");
    assert.equal(pr.code, 1, pr.all);
    assert.ok(pr.all.includes("has commit(s) of its own that the tested commit"), pr.all);
    assert.ok(pr.all.includes("Fix after the test"), pr.all);
    assert.ok(!pr.all.includes("Second of T-2") && !pr.all.includes("Work of T-2"), pr.all);
    assert.equal(p.stub.createArgv, undefined);
  });
}

test("a fix that only changes whitespace is still a fix to test", async (t) => {
  const p = Promo.copy(t);
  await twoCommits(p);
  p.squash("task/T-2", "staging", "T-2 (#2)");
  fix(p, "first\n  second");
  const r = await p.run("status");
  assert.equal(stagingOf(r.out, "T-2"), "behind", r.out);
  const pr = await p.run("task", "promote", "T-2");
  assert.equal(pr.code, 1, pr.all);
  assert.ok(pr.all.includes("Fix after the test"), pr.all);
});

test("the fix squashed into staging too puts the task on staging again", async (t) => {
  const p = Promo.copy(t);
  await twoCommits(p);
  p.squash("task/T-2", "staging", "T-2 (#2)");
  const f = fix(p);
  p.squashPick([f], "staging", "Fix of T-2 (#3)");
  p.colleague("staging", "other.txt", "staging moves on");
  const r = await p.run("status");
  assert.equal(stagingOf(r.out, "T-2"), "on", r.out);
  const pr = await p.run("task", "promote", "T-2");
  assert.equal(pr.code, 0, pr.all);
});

// --- the task's work reaches the base as a squash or a rebase; staging holds it ---------------------------------------------

type Promotion = (p: Promo) => void;
const squashed: Promotion = (p) => p.squash("task/T-2", "main", "T-2 (#5)");
const rebased: Promotion = (p) => {
  p.colleague("main", "main-moves.txt", "main moves on");
  p.rebase("task/T-2", "main");
};

for (const [name, promote] of [["squash", squashed], ["rebase", rebased]] as const) {
  test(`staging names nothing of a task its ${name} promotion took to main, main merged back into staging after`, async (t) => {
    const p = Promo.copy(t);
    await twoCommits(p);
    p.land("T-2");
    promote(p);
    p.retire("T-2");
    // Still named before main comes back: the commits are no ancestors of main.
    await names(p, 0);
    p.merge("staging", "origin/main", "Merge main into staging");
    await names(p, 0);
  });
}

test("staging names nothing of a one-commit task its squash promotion took to main", async (t) => {
  const p = Promo.copy(t);
  await p.task("T-2", "two.txt", "only");
  p.land("T-2");
  p.squash("task/T-2", "main", "T-2 (#5)");
  p.retire("T-2");
  p.merge("staging", "origin/main", "Merge main into staging");
  await names(p, 0);
});

test("staging names nothing of a task squashed into staging and rebased into main", async (t) => {
  const p = Promo.copy(t);
  await twoCommits(p);
  p.squash("task/T-2", "staging", "T-2 (#2)");
  rebased(p);
  p.retire("T-2");
  p.merge("staging", "origin/main", "Merge main into staging");
  await names(p, 0);
});

// --- what the base does not have stays counted --------------------------------------------------------------------------------

test("a commit only staging has stays counted", async (t) => {
  const p = Promo.copy(t);
  await twoCommits(p);
  p.land("T-2");
  squashed(p);
  p.retire("T-2");
  p.own("staging", "staging-only.txt", "only here", "Staging only");
  p.merge("staging", "origin/main", "Merge main into staging");
  await names(p, 1);
});

test("a commit that touches a file main changed differently stays counted", async (t) => {
  const p = Promo.copy(t);
  p.colleague("main", "shared.txt", "main side");
  p.own("staging", "shared.txt", "staging side", "Staging changes shared.txt");
  await names(p, 1);
});

test("a commit that puts a file back to what main had earlier stays counted", async (t) => {
  const p = Promo.copy(t);
  p.colleague("main", "shared.txt", "v2");
  p.colleague("main", "shared.txt", "v3");
  p.colleague("staging", "shared.txt", "v2");
  p.own("staging", "shared.txt", "base", "Staging puts shared.txt back");
  await names(p, 1);
});

// --- what looks the same and is not -------------------------------------------------------------------------------------

/** main brought up to origin's in this checkout. */
function pullMain(p: Promo): void {
  p.git("checkout", "-q", "main");
  p.git("merge", "-q", "--no-edit", "origin/main");
}

test("the same edit at another place of the file is a fix to test", async (t) => {
  const p = Promo.copy(t);
  p.colleague("main", "conf.txt", stanzas("5", "5"));
  p.merge("staging", "origin/main", "Merge main");
  pullMain(p);
  await p.task("T-2", "conf.txt", stanzas("30", "5"));
  p.squash("task/T-2", "staging", "T-2 (#2)");
  p.git("checkout", "-q", "task/T-2");
  p.commit("conf.txt", stanzas("30", "30"), "The second stanza too");
  p.git("push", "-q", "origin", "task/T-2");
  assert.equal(stagingOf((await p.run("status")).out, "T-2"), "behind");
  const pr = await p.run("task", "promote", "T-2");
  assert.equal(pr.code, 1, pr.all);
  assert.ok(pr.all.includes("The second stanza too"), pr.all);
});

test("the same edit at another place, committed before the squash of the first was made, is a fix to test", async (t) => {
  const p = Promo.copy(t);
  p.colleague("main", "conf.txt", stanzas("5", "5"));
  p.merge("staging", "origin/main", "Merge main");
  pullMain(p);
  await p.task("T-2", "conf.txt", stanzas("30", "5"));
  const first = p.rev("task/T-2");
  p.commit("conf.txt", stanzas("30", "30"), "The second stanza too");
  p.git("push", "-q", "origin", "task/T-2");
  p.squash(first, "staging", "T-2 (#2)");
  assert.equal(stagingOf((await p.run("status")).out, "T-2"), "behind");
});

test("a squash into a file whose other lines moved is the task on staging", async (t) => {
  const p = Promo.copy(t);
  const text = (top: string, last: string): string => `${top}${["a", "b", "c", "d", "e", "f", "g", "h"].join("\n")}\n${last}`;
  p.colleague("main", "long.txt", text("", "end"));
  p.merge("staging", "origin/main", "Merge main");
  p.colleague("staging", "long.txt", text("top\n", "end"));
  pullMain(p);
  await p.task("T-2", "long.txt", text("", "new end"));
  p.squash("task/T-2", "staging", "T-2 (#2)");
  assert.equal(stagingOf((await p.run("status")).out, "T-2"), "on");
});

test("a change made again after its revert is not on staging by its first landing", async (t) => {
  const p = Promo.copy(t);
  await p.task("T-2", "flag.txt", "on");
  p.land("T-2");
  p.merge("main", "origin/task/T-2", "Promote T-2");
  pullMain(p);
  p.git("revert", "--no-edit", "-m", "1", "HEAD");
  p.git("push", "-q", "origin", "main");
  p.merge("staging", "origin/main", "Merge main");
  p.git("checkout", "-q", "task/T-2");
  p.git("merge", "-q", "--no-ff", "-m", "Merge main", "origin/main");
  p.write("flag.txt", "on\n");
  p.git("add", "flag.txt");
  p.gitAs({ GIT_COMMITTER_DATE: `${Math.floor(Date.now() / 1000) + 60} +0000` }, "commit", "-q", "-m", "On again");
  p.git("push", "-q", "origin", "task/T-2");
  assert.equal(stagingOf((await p.run("status")).out, "T-2"), "");
  const pr = await p.run("task", "promote", "T-2");
  assert.equal(pr.code, 1, pr.all);
  assert.ok(pr.all.includes("none of its own commits is there"), pr.all);
});

test("a change made by hand on staging again after main reverted it stays counted", async (t) => {
  const p = Promo.copy(t);
  p.colleague("main", "flag.txt", "off");
  p.colleague("main", "flag.txt", "on", "On");
  p.colleague("main", "flag.txt", "off", "Revert on");
  p.merge("staging", "origin/main", "Merge main");
  p.own("staging", "flag.txt", "on", "By hand: on again");
  // Older work of the person, its branch gone, reaches further back than the revert.
  pullMain(p);
  p.git("checkout", "-q", "-b", "feature/old", "main~3");
  p.commit("old.txt", "old", "Old work");
  p.merge("staging", "feature/old", "Merge old work");
  p.git("checkout", "-q", "main");
  p.git("branch", "-D", "-q", "feature/old");
  await names(p, 2);
});

test("work made resolving a conflict with main stays counted after the squash promotion", async (t) => {
  const p = Promo.copy(t);
  await twoCommits(p);
  p.land("T-2");
  p.squash("task/T-2", "main", "T-2 (#5)");
  p.colleague("main", "two.txt", "other");
  p.git("checkout", "-q", "task/T-2");
  p.gitTry(p.dir, "merge", "--no-edit", "origin/main");
  p.write("two.txt", "first and other\n");
  p.git("add", "two.txt");
  p.git("commit", "-q", "-m", "Merge main, resolved");
  p.commit("two.txt", "first and other, more", "More on the resolution");
  p.land("T-2");
  p.retire("T-2");
  await names(p, 1);
});

test("a change made on, off and on again stays counted when main has it off", async (t) => {
  const p = Promo.copy(t);
  p.colleague("main", "flag.txt", "off");
  p.merge("staging", "origin/main", "Merge main");
  pullMain(p);
  await p.task("T-2", "flag.txt", "on");
  p.land("T-2");
  p.squash("task/T-2", "main", "T-2 on (#5)");
  p.git("checkout", "-q", "task/T-2");
  p.commit("flag.txt", "off", "Off");
  p.land("T-2");
  p.squashPick([p.rev("task/T-2")], "main", "T-2 off (#6)");
  p.git("checkout", "-q", "task/T-2");
  p.write("flag.txt", "on\n");
  p.git("add", "flag.txt");
  p.gitAs({ GIT_COMMITTER_DATE: `${Math.floor(Date.now() / 1000) + 60} +0000` }, "commit", "-q", "-m", "On again");
  p.land("T-2");
  p.retire("T-2");
  const r = await p.run("staging", "ack", "--dry-run");
  assert.ok(r.out.includes("On again"), r.out);
});

test("a task squashed into staging and then landed by a merge still holds its squash", async (t) => {
  const p = Promo.copy(t);
  await twoCommits(p);
  p.squash("task/T-2", "staging", "T-2 (#2)");
  p.git("checkout", "-q", "task/T-2");
  p.commit("hot.txt", "hot", "Fix of T-2");
  p.land("T-2");
  assert.equal(stagingOf((await p.run("status")).out, "T-2"), "on");
  await names(p, 0);
});

test("a squash that brings a newer main along is the task on staging", async (t) => {
  const p = Promo.copy(t);
  p.colleague("main", "hotfix.txt", "hotfix");
  pullMain(p);
  await twoCommits(p);
  p.squash("task/T-2", "staging", "T-2 (#2)");
  // Staging takes main and moves on: what it had of the base when it took the squash is still looked from.
  p.merge("staging", "origin/main", "Merge main");
  for (let i = 0; i < 9; i++) p.colleague("staging", `more-${i}.txt`, "more");
  await names(p, 0);
  const pr = await p.run("task", "promote", "T-2");
  assert.equal(pr.code, 0, pr.all);
});
