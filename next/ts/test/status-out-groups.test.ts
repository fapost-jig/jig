// `jig status`, the running tasks grouped by epic and spec, and a task's tracker issue (task bash-tests-to-ts-5, block ST3). Moved from
// tests/status.t.sh at v0.51.2: a_terminal_groups_tasks_by_epic_and_spec, a_terminal_draws_the_groups_tree_in_utf8_and_colour,
// a_terminal_draws_only_groups_that_have_rows, a_pipe_does_not_group_tasks, page_groups_running_tasks_by_epic_and_spec,
// a_terminal_groups_without_a_count_or_a_guess and names_a_tasks_tracker_issue (adr-20261010-a-task-carries-its-tracker-issue).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixtureTask, installed, report, reportLines, status } from "./status-head-helpers.ts";
import { ESC, UTF8_LOCALE, groupsFixture, tasksSection, terminal } from "./status-out-helpers.ts";
import { draw, section } from "./status-page-helpers.ts";
import { git, ok } from "./task-helpers.ts";

const hasPart = (out: string, part: string): void => assert.ok(out.includes(part), `no ${JSON.stringify(part)} in:\n${out}`);
const lacks = (out: string, part: string): void => assert.ok(!out.includes(part), `unexpected ${JSON.stringify(part)} in:\n${out}`);

test("a terminal groups tasks by epic and spec, draws the tree in UTF-8 and colour, and a pipe does not group", async (t) => {
  const dir = await groupsFixture(t);
  const out = await terminal(dir);
  assert.equal(
    tasksSection(out),
    [
      "-- Tasks  (5 active) -----------------------------------------------------------",
      "  Release 0.20.0  (epic | 3/5 done)",
      "  |- T3  b-rel",
      "  `- T2  d-rel",
      "  Terminal output people can read  (spec | 1/5 done)",
      "  `- T2  c-term",
      "  Other tasks",
      "  |- T2  a-loose",
      "  `- T0  e-gone",
      "  .   current task: none",
    ].join("\n"),
  );

  // The tree and the rule are UTF-8 in a UTF-8 locale.
  const mid = "├─";
  const end = "└─";
  const dot = "·";
  const wide = await status(dir, [], { env: UTF8_LOCALE });
  assert.equal(wide.code, 0, wide.err);
  const utf8 = wide.out;
  hasPart(utf8, `  Release 0.20.0  (epic ${dot} 3/5 done)`);
  hasPart(utf8, `  ${mid} T3  b-rel`);
  hasPart(utf8, `  ${end} T2  d-rel`);

  // And coloured: the group's name bold, its kind and count dim, the branch dim, a class above the lowest in yellow.
  const colour = await status(dir, [], { env: { LC_ALL: "C", TERM: "xterm", JIG_TERMINAL: "1" } });
  assert.equal(colour.code, 0, colour.err);
  hasPart(colour.out, `  ${ESC}[1mRelease 0.20.0${ESC}[0m  ${ESC}[2m(epic | 3/5 done)${ESC}[0m`);
  hasPart(colour.out, `  ${ESC}[2m|-${ESC}[0m ${ESC}[33mT3${ESC}[0m  ${ESC}[1mb-rel${ESC}[0m`);
  hasPart(colour.out, `  ${ESC}[1mOther tasks${ESC}[0m`);

  // The plain report keeps its `task ...` lines, in their order, ungrouped.
  const piped = await status(dir, [], { env: { JIG_TERMINAL: "0" } });
  assert.equal(piped.code, 0, piped.err);
  lacks(piped.out, "Other tasks");
  lacks(piped.out, "Release 0.20.0");
  assert.deepEqual(reportLines(piped.out).filter((l) => l.startsWith("task ")), [
    "task a-loose class=T2 status=active",
    "task b-rel class=T3 status=active",
    "task c-term class=T2 status=active",
    "task d-rel class=T2 status=active",
    "task e-gone class=T0 status=active",
  ]);
});

test("a terminal draws only groups that have rows", async (t) => {
  // A task that needs the reader is under "Needs you", and a group left with none of its tasks is not drawn; with no task of a spec left, no group is.
  const dir = await groupsFixture(t);
  fixtureTask(dir, "c-term", "task/c-term", "active", "class:T2", "paused:true");
  fs.appendFileSync(path.join(dir, ".ai", "workspace", "tasks", "c-term", "task.md"), "\nSpec: .ai/specs/term/\n");
  let out = await terminal(dir);
  lacks(tasksSection(out), "Terminal output");
  hasPart(out, "  warn  task c-term class=T2 status=active paused");
  fs.rmSync(path.join(dir, ".ai", "workspace", "tasks", "b-rel", "task.md"));
  fs.rmSync(path.join(dir, ".ai", "workspace", "tasks", "d-rel", "task.md"));
  out = await terminal(dir);
  lacks(out, "Other tasks");
  hasPart(tasksSection(out), "  T2  a-loose\n  T3  b-rel");
});

test("the status page groups running tasks by epic and spec", async (t) => {
  const dir = await groupsFixture(t);
  const tasks = section(await draw(dir), "tasks");
  hasPart(
    tasks,
    '<h3><code>rel</code> Release 0.20.0 <span class="badge">epic</span> <span class="muted"><span class="bar"><span style="width: 60%"></span></span>3/5 done</span></h3>',
  );
  hasPart(
    tasks,
    '<h3><code>term</code> Terminal output people can read <span class="badge">spec</span> <span class="muted"><span class="bar"><span style="width: 20%"></span></span>1/5 done</span></h3>',
  );
  const order: string[] = [];
  for (const line of tasks.split("\n")) {
    const group = /^<h3><code>([^<]*)<.*/.exec(line);
    if (group?.[1] !== undefined) order.push(`[${group[1]}]`);
    else if (line === "<h3>Other tasks</h3>") order.push("[other]");
    const row = /^<tr><td class="id"><code>([^<]*)<.*/.exec(line);
    if (row?.[1] !== undefined) order.push(row[1]);
  }
  assert.deepEqual(order, ["[rel]", "b-rel", "d-rel", "[term]", "c-term", "[other]", "a-loose", "e-gone"]);
});

test("a terminal groups without a count or a guess: an epic whose branch is not here has only its kind, and a task linked to two specs belongs to neither", async (t) => {
  const dir = await groupsFixture(t);
  git(dir, "branch", "-q", "-D", "epic/rel");
  fs.appendFileSync(path.join(dir, ".ai", "workspace", "tasks", "c-term", "task.md"), "\nSpec: .ai/specs/rel/\n");
  const out = await terminal(dir);
  hasPart(
    out,
    [
      "  Release 0.20.0  (epic)",
      "  |- T3  b-rel",
      "  `- T2  d-rel",
      "  Other tasks",
      "  |- T2  a-loose",
      "  |- T2  c-term",
      "  `- T0  e-gone",
    ].join("\n"),
  );
  lacks(out, "Terminal output people can read");
});

test("a task's tracker issue is named in its report line, and a task with none has none", async (t) => {
  const dir = await installed(t);
  fs.appendFileSync(path.join(dir, ".ai", "config.yaml"), "task.issue_pattern: [A-Z]+-[0-9]+\n");
  await ok(dir, ["task", "new", "SRD-9-fix", "--class", "T1"]);
  await ok(dir, ["task", "new", "other", "--class", "T1"]);
  const out = await report(dir);
  hasPart(out, "task SRD-9-fix class=T1 status=active issue=SRD-9");
  hasPart(out, "task other class=T1 status=active");
  lacks(out, "task other class=T1 status=active issue");
});
