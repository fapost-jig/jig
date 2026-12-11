// `jig status`, the open epics and the roadmaps behind their merged tasks (task bash-tests-to-ts-5, block ST1). Moved from tests/status.t.sh at
// v0.51.2 (and two live tests of the same section): one `epic:` line per spec with an open epic, how far behind the default branch it has
// fallen or that its branch is missing; `roadmap behind:` for an item still unchecked although its task merged, read from the epic's ref
// when the checkout is elsewhere, and from the base when a worktree was cut before the checkmark. A clean tree is needed throughout, as in
// spec epic's own tests: `jig spec epic` checks out and branches.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { commitAll } from "./fixture-helpers.ts";
import { cutEpic, fixtureTask, newSpecOnMain } from "./spec-epic-helpers.ts";
import { installed, report } from "./status-head-helpers.ts";
import { git, jig, ok, readFile, writeFile } from "./task-helpers.ts";

const hasPart = (out: string, part: string): void => assert.ok(out.includes(part), `no ${JSON.stringify(part)} in:\n${out}`);
const lacks = (out: string, part: string): void => assert.ok(!out.includes(part), `unexpected ${JSON.stringify(part)} in:\n${out}`);
const BEHIND = "roadmap behind: idea-a — 1 merged but unchecked (jig spec item check idea-a --merged)";

/** `status_epic_setup`: an installed project, its snapshot committed, with the spec idea-x on main. */
async function epicSetup(t: { after(fn: () => void): void }): Promise<string> {
  const dir = await installed(t);
  commitAll(dir, "jig init snapshot");
  await newSpecOnMain(dir, "idea-x");
  return dir;
}

const roadmap = (...items: string[]): string => ["## Phase 1 — One", "", ...items, ""].join("\n");

test("an open epic is named with how many commits the default branch is ahead of it, and with a missing branch when it was never cut", async (t) => {
  const dir = await epicSetup(t);
  // The Epic: line reached main, but the branch itself was never cut.
  await ok(dir, ["spec", "epic", "idea-x"]);
  commitAll(dir, "declare epic");
  hasPart(await report(dir), "epic: idea-x on epic/idea-x, branch missing");

  await ok(dir, ["spec", "epic", "idea-x"]);
  // Advance main two commits past the epic's fork point.
  writeFile(dir, "a.txt", "a\n");
  commitAll(dir, "a");
  writeFile(dir, "b.txt", "b\n");
  commitAll(dir, "b");
  hasPart(await report(dir), "epic: idea-x on epic/idea-x, 2 commits behind main");
});

test("a finished epic and a spec with no epic have no epic line", async (t) => {
  const dir = await epicSetup(t);
  await cutEpic(dir, "idea-x");
  hasPart(await report(dir), "epic: idea-x");
  const finished = await jig(dir, ["spec", "epic", "idea-x", "--finish", "--leftovers-handled"]);
  assert.equal(finished.code, 0, finished.err + finished.out);
  lacks(await report(dir), "epic: idea-x");

  const none = await epicSetup(t);
  lacks(await report(none), "epic:");
});

test("a roadmap item still unchecked although its task merged is named with the command that checks it, in the text and on the page", async (t) => {
  const dir = await installed(t);
  writeFile(dir, ".ai/specs/idea-a/spec.md", "# Idea A\n");
  writeFile(dir, ".ai/specs/idea-a/roadmap.md", roadmap("- [x] `t-1` — checked", "- [ ] `t-2` — merged, unchecked", "- [ ] `t-3` — still active"));
  fixtureTask(dir, "t-2", "task/t-2", "consolidated");
  fixtureTask(dir, "t-3", "task/t-3", "active");
  hasPart(await report(dir), BEHIND);
  const html = await jig(dir, ["status", "--html"]);
  assert.equal(html.code, 0, html.err);
  hasPart(readFile(dir, ".ai/runtime/status.html"), "roadmap behind: idea-a — 1 merged but unchecked");

  // Nothing is behind while the only unchecked item is a task still active.
  writeFile(dir, ".ai/specs/idea-a/roadmap.md", roadmap("- [x] `t-1` — checked", "- [ ] `t-3` — still active"));
  lacks(await report(dir), "roadmap behind");
});

test("a worktree cut before a task merged does not name a checkmark the base already holds, in status and in spec list alike", async (t) => {
  const dir = await installed(t);
  writeFile(dir, ".ai/specs/idea-a/spec.md", "# Idea A\n");
  writeFile(dir, ".ai/specs/idea-a/roadmap.md", roadmap("- [ ] `t-a` — first", "- [ ] `t-b` — second"));
  // The worktree reads a project that is installed: the whole snapshot is committed.
  commitAll(dir, "spec");
  const wt = `${dir}-wt-base-holds`;
  t.after(() => fs.rmSync(wt, { recursive: true, force: true }));
  git(dir, "worktree", "add", "-q", wt, "-b", "wt");
  writeFile(dir, ".ai/specs/idea-a/roadmap.md", roadmap("- [x] `t-a` — first", "- [ ] `t-b` — second"));
  git(dir, "add", "-A", ".ai/specs");
  git(dir, "commit", "-q", "-m", "check t-a");
  writeFile(
    dir,
    ".ai/runtime/housekeeping.log",
    [
      "--- run 2026-11-18T14:00:00Z forge=github",
      "2026-11-18T14:40:30Z task=t-a status=consolidated remote=merged via=forge action=purge dest=x class=T3 created=2026-11-17 consolidated=true",
      "2026-11-18T14:40:31Z task=t-b status=consolidated remote=merged via=forge action=purge dest=x class=T3 created=2026-11-17 consolidated=true",
      "--- run 2026-11-19T09:00:00Z forge=github",
      "",
    ].join("\n"),
  );
  // The worktree still reads t-a unchecked, while the base holds the checkmark: only t-b, unchecked in both, is named.
  let r = await jig(wt, ["status"]);
  assert.equal(r.code, 0, r.out + r.err);
  hasPart(r.out, BEHIND);
  r = await jig(wt, ["spec", "list"]);
  assert.equal(r.code, 0, r.out + r.err);
  hasPart(r.out, "roadmap 2/2 done, 0 filed, fog 0, 1 merged but unchecked");
  // The base has no more to check once t-b is checked there too.
  writeFile(dir, ".ai/specs/idea-a/roadmap.md", roadmap("- [x] `t-a` — first", "- [x] `t-b` — second"));
  git(dir, "add", "-A", ".ai/specs");
  git(dir, "commit", "-q", "-m", "check t-b");
  r = await jig(wt, ["status"]);
  assert.equal(r.code, 0, r.out + r.err);
  lacks(r.out, "roadmap behind");
  r = await jig(wt, ["spec", "list"]);
  lacks(r.out, "merged but unchecked");
});

test("an open epic's roadmap is read from the epic's ref when the checkout is elsewhere: progress is made there, and main's copy is stale by design", async (t) => {
  const setup = async (): Promise<string> => {
    const dir = await installed(t);
    writeFile(dir, ".ai/specs/idea-a/spec.md", "# Idea A\n");
    writeFile(dir, ".ai/specs/idea-a/roadmap.md", `# Roadmap\n\nEpic: epic/idea-a\n\n${roadmap("- [ ] `t-2` — merged")}`);
    commitAll(dir, "spec with an epic");
    git(dir, "branch", "epic/idea-a");
    fixtureTask(dir, "t-2", "task/t-2", "consolidated");
    return dir;
  };
  const checked = `# Roadmap\n\nEpic: epic/idea-a\n\n${roadmap("- [x] `t-2` — merged")}`;

  // main's copy says checked, the epic's does not: only the epic counts.
  const ahead = await setup();
  writeFile(ahead, ".ai/specs/idea-a/roadmap.md", checked);
  commitAll(ahead, "main is ahead of the epic");
  hasPart(await report(ahead), BEHIND);

  // The epic's copy says checked, main still holds the stale `[ ]`: the epic is where progress is.
  const behind = await setup();
  git(behind, "checkout", "-q", "epic/idea-a");
  writeFile(behind, ".ai/specs/idea-a/roadmap.md", checked);
  commitAll(behind, "check t-2 on the epic");
  git(behind, "checkout", "-q", "main");
  lacks(await report(behind), "roadmap behind");
});
