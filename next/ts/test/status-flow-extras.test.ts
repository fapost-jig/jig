// What `jig status` says of idea drafts, the person's own pr-review skill, a gate hook path and hook waivers (task bash-tests-to-ts-5, block ST4).
// Moved from v0.51.2 tests/status.t.sh: says_nothing_of_drafts_when_there_are_none, reports_the_draft_count, a_terminal_lists_drafts_beside_the_specs_not_as_something_to_do,
// page_shows_drafts_only_when_there_are_some, and two live tests: a_dropped_draft_is_no_longer_counted, in_a_worktree_counts_the_main_checkouts_drafts;
// names_a_personal_pr_review_skill_that_shadows_the_projects (adr-20261112-the-pr-review-skill-is-installed-per-user);
// names_a_gate_hook_path_that_does_not_exist (adr-20261113-a-project-script-can-refuse-a-completion-gate); and the hook waivers
// (adr-20261114-a-person-waives-a-gate-hooks-refusal-for-one-task): names_a_waived_hook_in_the_head_and_under_the_task,
// a_waived_token_does_not_hide_the_words_at_the_end_of_the_line, a_terminal_lists_a_waived_hook_as_a_detail_of_its_task,
// a_task_without_waivers_has_no_waived_token, html_marks_a_task_with_a_waived_hook.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { noSymlinks } from "./fixture-helpers.ts";
import { fixtureTask, installed, onPath, status, stubGlobal } from "./status-head-helpers.ts";
import { terminal } from "./status-out-helpers.ts";
import { PAGE, draw } from "./status-page-helpers.ts";
import { statusText } from "./status-flow-helpers.ts";
import { taskNeeds } from "../src/core/status/terminal.ts";
import { tmpDir } from "./helpers.ts";
import { git, ok, readFile, writeFile } from "./task-helpers.ts";

const has = (out: string, part: string): void => assert.ok(out.includes(part), `no ${JSON.stringify(part)} in:\n${out}`);
const lacks = (out: string, part: string): void => assert.ok(!out.includes(part), `unexpected ${JSON.stringify(part)} in:\n${out}`);

const draft = (dir: string, name: string): Promise<string> => ok(dir, ["spec", "draft", "write", name, "--from", "in.md"]);

test("drafts are counted beside the specs, a dropped one is not, and a terminal lists them as a count and not as something to do", async (t) => {
  const dir = await installed(t);
  lacks(await statusText(dir), "drafts:");
  writeFile(dir, "in.md", "a conversation\n");
  await draft(dir, "idea-a");
  const term = await terminal(dir);
  has(term, "  drafts      1");
  has(term, "jig spec draft list");
  lacks(term, "drafts:");
  await draft(dir, "idea-b");
  // Neither is a draft: a name no command can address, and a directory with nothing to continue from.
  writeFile(dir, ".ai/workspace/ideas/.hidden/draft.md", "x\n");
  fs.mkdirSync(path.join(dir, ".ai", "workspace", "ideas", "empty"), { recursive: true });
  const out = await statusText(dir);
  has(out, "drafts: 2 (jig spec draft list)");
  // A draft is not a spec.
  has(out, "specs: none");
  await ok(dir, ["spec", "draft", "drop", "idea-a"]);
  await ok(dir, ["spec", "draft", "drop", "idea-b"]);
  lacks(await statusText(dir), "drafts:");
});

test("the status page shows idea drafts only when there are some, and a draft's write, rename and drop redraw the page that exists", async (t) => {
  const dir = await installed(t);
  lacks(await draw(dir), "Idea drafts");
  writeFile(dir, "in.md", "a conversation\n");
  // The write redraws the page that exists.
  await draft(dir, "idea-a");
  has(readFile(dir, PAGE), "Idea drafts</dt><dd>1</dd>");
  // A rename changes no count: the page is drawn again all the same, so a stale page is replaced.
  writeFile(dir, PAGE, "stale page\n");
  await ok(dir, ["spec", "draft", "rename", "idea-a", "idea-b"]);
  has(readFile(dir, PAGE), "Idea drafts</dt><dd>1</dd>");
  await ok(dir, ["spec", "draft", "drop", "idea-b"]);
  lacks(readFile(dir, PAGE), "Idea drafts");
});

test("in a worktree, status counts the main checkout's drafts", async (t) => {
  const dir = await installed(t);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "jig init snapshot");
  writeFile(dir, "in.md", "a conversation\n");
  await draft(dir, "idea-a");
  const wt = `${dir}.wt`;
  t.after(() => fs.rmSync(wt, { recursive: true, force: true }));
  git(dir, "worktree", "add", "-q", "-b", "side", wt);
  has(await statusText(wt), "drafts: 1 (jig spec draft list)");
});

test("status names a personal pr-review skill that shadows the project's, and says nothing when both are the same skill", noSymlinks, async (t) => {
  const dir = await installed(t);
  // The person's own skills get a home of their own, so the two .claude directories are not one.
  const stub = stubGlobal(t, 'JIG_VERSION="9.0.0"');
  const me = tmpDir(t);
  writeFile(dir, ".claude/skills/jig-pr-review/SKILL.md", "project\n");
  writeFile(stub.root, "skills/jig-pr-review/SKILL.md", "released\n");
  const mine = path.join(me, ".claude", "skills", "jig-pr-review");
  fs.mkdirSync(path.dirname(mine), { recursive: true });
  fs.symlinkSync(path.join(stub.root, "skills", "jig-pr-review"), mine);
  const o = { env: { ...onPath(stub.path).env, HOME: me } };
  const r = await status(dir, [], o);
  assert.equal(r.code, 0, r.out + r.err);
  has(r.out, `pr-review skill: personal 9.0.0 shadows this project's (${mine})`);
  // The same skill on both sides says nothing.
  fs.rmSync(path.join(dir, ".claude", "skills", "jig-pr-review"), { recursive: true });
  fs.cpSync(path.join(stub.root, "skills", "jig-pr-review"), path.join(dir, ".claude", "skills", "jig-pr-review"), { recursive: true });
  const same = await status(dir, [], o);
  assert.equal(same.code, 0, same.out + same.err);
  lacks(same.out, "pr-review skill");
});

test("status names a gate hook path that does not exist before anyone reaches the gate, and never runs a hook", async (t) => {
  const dir = await installed(t);
  writeFile(dir, ".ai/hooks/ok.sh", "#!/usr/bin/env bash\ntouch ran.txt\n");
  fs.chmodSync(path.join(dir, ".ai", "hooks", "ok.sh"), 0o755);
  fs.appendFileSync(path.join(dir, ".ai", "config.yaml"), "hooks.ship: [.ai/hooks/ok.sh, .ai/hooks/gone.sh]\n");
  const out = await statusText(dir);
  has(out, "gate hook: hooks.ship names .ai/hooks/gone.sh, which does not exist; every ship gate refuses until it is fixed");
  lacks(out, "names .ai/hooks/ok.sh");
  assert.ok(!fs.existsSync(path.join(dir, "ran.txt")), "jig status ran a hook");
});

/** `_status_waived_fixture`: a task with one waived hook. */
async function waived(t: Parameters<typeof installed>[0]): Promise<string> {
  const dir = await installed(t);
  fixtureTask(dir, "t-w", "task/t-w", "active", "class:T2");
  writeFile(dir, ".ai/workspace/tasks/t-w/waivers", "ready\t.ai/hooks/check.sh\t2026-11-14\tdocs land next\n");
  return dir;
}

test("a waived hook is named in the head and under its task, in the text, at a terminal and on the page, and a task without waivers has no waived token", async (t) => {
  const dir = await waived(t);
  fixtureTask(dir, "t-n", "task/t-n", "active", "class:T2");
  const out = await statusText(dir);
  has(out, "task t-w class=T2 status=active waived=1");
  has(out, "  hook waived: hooks.ready .ai/hooks/check.sh: docs land next");
  lacks(out.split("\n").filter((l) => l.startsWith("task t-n")).join("\n"), "waived");
  const term = await terminal(dir);
  has(term, "task t-w class=T2 status=active waived=1");
  has(term, "waived: hooks.ready .ai/hooks/check.sh: docs land next");
  lacks(term, "queue: hook waived");
  const page = await draw(dir);
  has(page, '<span class="badge warn">hook waived</span>');
  assert.equal(page.split("hook waived</span>").length - 1, 1);
});

test("a waived token does not hide the words at the end of the line, so the task still asks for the reader", async (t) => {
  const dir = await waived(t);
  writeFile(dir, ".ai/workspace/tasks/t-w/findings", "F1\tP1\topen\ta.sh:1\tsomething wrong\t2026-09-08\t\n");
  const out = await statusText(dir);
  has(out, "task t-w class=T2 status=active waived=1");
  has(out, "blocking=1");
  const verdicts = [
    "task a class=T2 status=active waived=1",
    "task a class=T2 status=active lowered=T3 waived=2 worktree=/x uncommitted=0",
    "task a class=T2 status=active waived=1 blocking=2",
    "task a class=T2 status=active worktree=/x/waived=1/ uncommitted=0",
    "task a class=T2 status=active paused (waived=1)",
  ].map((l) => (taskNeeds(l) ? "need" : "fine"));
  assert.deepEqual(verdicts, ["need", "need", "need", "fine", "need"]);
});
