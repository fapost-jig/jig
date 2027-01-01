// Who merges an epic's final pull request, and what the ship decides on the way (convention-test-layers, layer 1, and
// settings files with no git): `finalHold` and `finalMergePlan`, the git level `shipGit` reads, the issue in the message
// and title, the `Issue:` line's check and the roadmap's unchecked items. The whole ships are spec-final-*.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { finalHold, finalMergePlan, issueNamed, shipGit, uncheckedItems } from "../src/core/spec/ship.ts";
import { sharedIssueChecked } from "../src/core/spec/issue.ts";
import { paths } from "../src/core/os/paths.ts";
import { coreCtx, writeFile } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

const RELEASE_HUMAN = "not merged: release.merge is human in this clone; the release's merge is the person's\n";
const OUTSIDE_RELEASE = "not merged: the epic's final merge is the release, and outside an unattended run it is the human's\n";
const OUTSIDE = "not merged: the epic's final merge is the human's outside an unattended run\n";
const MAJOR = "not merged: a major release needs a human; the pull request is a draft\n";

test("only a merge-level unattended run merges, a major release is a draft a human merges, and release.merge holds releases alone", () => {
  const plan = (level: string, unattended: boolean, releaseMerge: string, release: string): unknown => finalHold({ level, unattended, releaseMerge, release });
  const left = (hold: string): unknown => ({ merges: false, draft: false, says: "", hold });
  for (const level of ["none", "commit", "push", "pr"]) assert.deepEqual(plan(level, true, "agent", "major"), left(""), level);
  assert.deepEqual(plan("merge", true, "human", "patch"), left(RELEASE_HUMAN));
  assert.deepEqual(plan("merge", true, "human", "major"), left(RELEASE_HUMAN));
  assert.deepEqual(plan("merge", false, "agent", "patch"), left(OUTSIDE_RELEASE));
  assert.deepEqual(plan("merge", false, "agent", "major"), left(OUTSIDE_RELEASE));
  assert.deepEqual(plan("merge", false, "agent", ""), left(OUTSIDE));
  assert.deepEqual(plan("merge", false, "human", ""), left(OUTSIDE));
  assert.deepEqual(plan("merge", true, "agent", "major"), { merges: false, draft: true, says: "release: major\n", hold: MAJOR });
  assert.deepEqual(plan("merge", true, "agent", "patch"), { merges: true, draft: false, says: "release: patch\n", hold: "" });
  assert.deepEqual(plan("merge", true, "human", ""), { merges: true, draft: false, says: "", hold: "" });
});

test("the plan takes the ship's level, and autopilot.unattended and release.merge from the clone's settings", (t) => {
  const dir = tmpDir(t);
  const settings = (...lines: string[]): void => writeFile(dir, ".ai/config.local.yaml", `${lines.join("\n")}\n`);
  const plan = (level: string, release: string): ReturnType<typeof finalMergePlan> => finalMergePlan(coreCtx(paths.fromOs(dir)), level, release);
  writeFile(dir, ".ai/config.yaml", "autopilot.unattended: true\n");
  settings("agent.git: merge");
  assert.equal(plan("merge", "").hold, OUTSIDE);
  settings("autopilot.unattended: true");
  assert.equal(plan("merge", "patch").merges, true);
  settings("autopilot.unattended: true", "release.merge: human");
  assert.equal(plan("merge", "patch").hold, RELEASE_HUMAN);
  // The level is the one handed in, whatever the settings say by now.
  settings("agent.git: merge", "autopilot.unattended: true");
  assert.deepEqual(plan("pr", "patch"), { merges: false, draft: false, says: "", hold: "" });
});

test("an unattended clone goes by autopilot.git and an attended one by agent.git", (t) => {
  const dir = tmpDir(t);
  const level = (...lines: string[]): unknown => {
    writeFile(dir, ".ai/config.local.yaml", `${lines.join("\n")}\n`);
    return shipGit(coreCtx(paths.fromOs(dir)));
  };
  assert.deepEqual(level("autopilot.unattended: true", "agent.git: merge", "autopilot.git: pr"), { level: "pr", key: "autopilot.git", ok: true });
  assert.deepEqual(level("autopilot.unattended: true", "agent.git: pr", "autopilot.git: merge"), { level: "merge", key: "autopilot.git", ok: true });
  assert.deepEqual(level("autopilot.unattended: true", "agent.git: pr"), { level: "pr", key: "agent.git", ok: true });
  assert.deepEqual(level("agent.git: pr", "autopilot.git: none"), { level: "pr", key: "agent.git", ok: true });
});

test("the epic's issue is put on the message's first line and the title once", () => {
  const made = (message: string, title: string): unknown => {
    const r = issueNamed(Buffer.from(message), title, "PROJ-12");
    return [r.message.toString(), r.title, r.added];
  };
  assert.deepEqual(made("Release x\n\nBody.\n", ""), ["PROJ-12 Release x\n\nBody.\n", "", true]);
  assert.deepEqual(made("Release x\n", "Title"), ["PROJ-12 Release x\n", "PROJ-12 Title", true]);
  assert.deepEqual(made("PROJ-12 Release x\n", "PROJ-12 Release x"), ["PROJ-12 Release x\n", "PROJ-12 Release x", false]);
});

test("an Issue: line is a whole issue by the project's pattern, and two must agree", () => {
  const checked = (roadmap: string, issueOf: (v: string) => string | undefined): string => sharedIssueChecked("spec ship", "x", roadmap, issueOf, () => undefined);
  const whole = (v: string): string => (/^PROJ-\d+$/.test(v) ? v : "");
  assert.equal(checked("Destination: x.\n", whole), "");
  assert.equal(checked("Issue: PROJ-12\n", whole), "PROJ-12");
  assert.throws(() => checked("Issue: PROJ-12\n", () => ""), /Issue: PROJ-12, which is not a whole issue by task\.issue_pattern/);
  assert.throws(() => checked("Issue: PROJ-12\nIssue: PROJ-13\n", whole), /Issue: lines that disagree/);
});

test("the unchecked items of a roadmap leave out fog and placeholders", () => {
  const roadmap = "- [x] `t-1` — done\n- [ ] `t-2` — left\n- [ ] fog: later\n- [ ] <task> — a placeholder\n  * [ ] `t-3` — also left\n";
  assert.deepEqual(uncheckedItems(roadmap), ["`t-2` — left", "`t-3` — also left"]);
});
