// `jig status` at a terminal (task bash-tests-to-ts-5, block ST3: the terminal form, adr-20261005-output-is-decorated-only-on-a-terminal).
// Moved from the section "the terminal form" of tests/status.t.sh at v0.51.2: a_pipe_gets_the_report_byte_for_byte_as_before,
// a_terminal_reads_in_sections, says_nothing_needs_you_when_nothing_does, on_an_uninitialised_project_says_what_to_run, colours_the_sections,
// colours_a_lower_class_dim_and_a_deviation_yellow, puts_an_invalid_agent_git_first, draws_utf8_marks_only_in_a_utf8_locale,
// folds_related_settings_into_one_row, wraps_a_long_settings_row, shows_the_activity_folded, folds_the_activity, fits_the_ids_it_names,
// says_who_holds_head, the three page_*_keeps_the_plain_report_for_a_terminal_reader, still_refreshes_the_pages_counts,
// counts_a_changed_section_as_fine, judges_a_task_by_its_own_words_only and keeps_a_pause_reason_whole.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Out } from "../src/core/output.ts";
import { activityFold, fitIds, taskNeeds } from "../src/core/status/terminal.ts";
import { commitAll, plainRepo } from "./fixture-helpers.ts";
import { asInstalled, fixtureTask, installed, projectVersion, report, reportLines, status, withNode } from "./status-head-helpers.ts";
import { ESC, UTF8_LOCALE, formPath, formScenario, heading, terminal } from "./status-out-helpers.ts";
import { installedNested } from "./status-page-helpers.ts";
import { jig, jigTask, ok, readFile, writeFile } from "./task-helpers.ts";

const hasPart = (out: string, part: string): void => assert.ok(out.includes(part), `no ${JSON.stringify(part)} in:\n${out}`);
const lacks = (out: string, part: string): void => assert.ok(!out.includes(part), `unexpected ${JSON.stringify(part)} in:\n${out}`);
const name = (dir: string): string => path.basename(fs.realpathSync(dir));
const nth = (out: string, n: number): string => out.split("\n")[n - 1] ?? "";

/** The place the project was installed from, which its manifest records and a report names. */
function sourceOf(dir: string): string {
  const m = /^jig\.source: (.*)$/m.exec(readFile(dir, ".ai/manifest"));
  assert.ok(m?.[1] !== undefined, "no jig.source in the manifest");
  return m[1];
}

test("a pipe gets the report byte for byte as before, and a terminal reads it in sections", async (t) => {
  const dir = await formScenario(t);
  const v = projectVersion(dir);
  const env = formPath();

  const piped = await status(dir, [], { env, entryDir: asInstalled(dir).entryDir });
  assert.equal(piped.code, 0, piped.err);
  assert.equal(
    piped.out,
    [
      `jig ${v}`,
      "initialised: yes",
      "config.local: housekeeping.cadence=3d",
      "config.local: ignored git.base_branch (not a local key)",
      "agent.git: none (review queue: uncommitted files)",
      "autopilot.git: none (from agent.git)",
      `manifest: version=${v} mode=copy source=${sourceOf(dir)}`,
      `framework versions: project=${v} global=0.1.0 mismatch`,
      "hint: the project is newer than the global framework; run `jig self-update`",
      "hint: jig v0.2.0 is out; run `jig self-update`, then `jig upgrade`",
      "drift: 1 modified, 1 missing, 1 pending",
      "modified:",
      "  .claude/skills/jig-task/SKILL.md",
      "missing:",
      "  .codex/skills/jig-review/SKILL.md",
      "proposals: none",
      "specs: none",
      "task t-a class=T2 status=active",
      "task t-b class=T1 status=active paused (waiting for a decision)",
      "(1 finished; jig task list --all)",
      "current task: none",
      "sessions: not observable (no active runtime names its sessions here)",
      "housekeeping: never",
      "needs consolidation: 1 task(s) (see .ai/runtime/housekeeping.log)",
      "session hook (claude): not installed",
      "check-on-edit hook (claude): installed",
      "check-on-edit hook (codex): installed",
      "instructions (claude): ok",
      "instructions (codex): ok",
      "",
    ].join("\n"),
  );

  const sections = await terminal(dir, formPath(), asInstalled(dir));
  const rule = (title: string): string => `-- ${title}`.padEnd(80, "-");
  assert.equal(
    sections,
    [
      heading(`jig ${v} | ${name(dir)} | copy mode`, "7 items need you"),
      "",
      rule("Needs you  (7) "),
      "  warn  config.local: ignored git.base_branch (not a local key)",
      `  warn  framework versions: project=${v} global=0.1.0 mismatch`,
      "        hint: the project is newer than the global framework; run `jig self-update`",
      "  warn  jig v0.2.0 is out",
      "        hint: run `jig self-update`, then `jig upgrade`",
      "  warn  drift: 1 modified, 1 missing, 1 pending",
      "        modified: .claude/skills/jig-task/SKILL.md",
      "        missing: .codex/skills/jig-review/SKILL.md",
      "  warn  task t-b class=T1 status=active paused (waiting for a decision)",
      "  warn  needs consolidation: 1 task(s)",
      "        see: .ai/runtime/housekeeping.log",
      "  warn  session hook (claude): not installed",
      "",
      rule("Install "),
      "  ok    hooks         check-on-edit hook (claude) | check-on-edit hook (codex) | instructions (claude, codex)",
      "  ok    housekeeping  never ran",
      "",
      rule("Settings  (config.local) "),
      "  agent.git              none | review queue: uncommitted files",
      "  autopilot.git          none | from agent.git",
      "  housekeeping.cadence   3d",
      "",
      rule("Tasks  (2 active | 1 finished) "),
      "  T2  t-a",
      "  .   current task: none",
      "",
      rule("Knowledge & specs "),
      "  proposals   none",
      "  specs       none",
      "",
      rule("Recent activity here  (no records) "),
      "  .     nothing here holds HEAD | sessions not observable",
      "",
    ].join("\n"),
  );
});

test("a terminal says nothing needs you when nothing does", async (t) => {
  const dir = await installed(t);
  const v = projectVersion(dir);
  writeFile(
    dir,
    ".claude/settings.json",
    [
      '{ "hooks": {',
      '  "SessionStart": [ { "hooks": [ { "type": "command", "command": ".ai/scripts/jig-session-hook" } ] } ],',
      '  "SessionEnd": [ { "hooks": [ { "type": "command", "command": "bash \\"$CLAUDE_PROJECT_DIR\\"/.ai/scripts/jig-session-end-hook" } ] } ]',
      "} }",
      "",
    ].join("\n"),
  );
  // The install carries the bundle beside the project's launcher, so both hooks reach the port; without it they would reach bash, which the
  // port does not run (status-report-lines.test.ts holds that word).
  const out = await terminal(dir, {}, { ...asInstalled(dir), ...withNode });
  assert.equal(nth(out, 1), heading(`jig ${v} | ${name(dir)} | copy mode`, "nothing needs you"));
  lacks(out, "Needs you");
  lacks(out, "warn  ");
  hasPart(out, "-- Tasks  (no active tasks) ---");
  hasPart(out, `  ok    framework     ${v} (global jig unavailable)`);
  hasPart(out, "  ok    drift         0 modified | 0 missing | ");
  hasPart(out, "  ok    hooks         session hook (claude) | check-on-edit hook (codex) | instructions (claude, codex)");
});

test("a terminal on an uninitialised project says what to run", async (t) => {
  const dir = plainRepo(t);
  const r = await status(dir, [], { env: { LC_ALL: "C", JIG_TERMINAL: "1", NO_COLOR: "1" } });
  assert.equal(r.code, 0, r.err);
  assert.equal(
    r.out,
    [
      heading(`jig ${projectVersion(await installed(t))} | ${name(dir)} | not initialised`, "1 item needs you"),
      "",
      `-- Needs you  (1) ${"-".repeat(80 - "-- Needs you  (1) ".length)}`,
      "  warn  initialised: no",
      "        hint: run `jig init` to bootstrap this project",
      "",
    ].join("\n"),
  );
});

test("a terminal colours the sections, a lower class dim and a deviation yellow", async (t) => {
  const dir = await formScenario(t);
  fixtureTask(dir, "t-d", "task/t-d", "active", "class:T4");
  const env = { ...formPath(), LC_ALL: "C", TERM: "xterm", JIG_TERMINAL: "1" };
  const r = await status(dir, [], { env });
  assert.equal(r.code, 0, r.err);
  hasPart(r.out, `${ESC}[33m7 items need you${ESC}[0m`);
  hasPart(r.out, `${ESC}[2m--${ESC}[0m ${ESC}[1;36mNeeds you${ESC}[0m  (7) ${ESC}[2m---`);
  hasPart(r.out, `  ${ESC}[33mwarn${ESC}[0m  jig v0.2.0 is out`);
  hasPart(r.out, `  ${ESC}[32mok${ESC}[0m    housekeeping  never ran`);
  hasPart(r.out, `  T2  ${ESC}[1mt-a${ESC}[0m`);
  hasPart(r.out, `  ${ESC}[33mT4${ESC}[0m  ${ESC}[1mt-d${ESC}[0m`);

  // A class below the highest in flight is dim, and a task off its base is told in yellow.
  const dim = await installed(t);
  fixtureTask(dim, "t-a", "task/t-a", "active", "class:T1", "base_branch:epic/x");
  const d = await status(dim, [], { env: { LC_ALL: "C", TERM: "xterm", JIG_TERMINAL: "1" } });
  assert.equal(d.code, 0, d.err);
  hasPart(d.out, `  ${ESC}[2mT1${ESC}[0m  ${ESC}[1mt-a${ESC}[0m`);
  hasPart(d.out, `${ESC}[33mbase epic/x${ESC}[0m`);
});

test("a terminal puts an invalid agent.git first", async (t) => {
  const dir = await installed(t);
  writeFile(dir, ".ai/config.local.yaml", "agent.git: sometimes\n");
  const out = await terminal(dir);
  assert.equal(nth(out, 4), "  fail  agent.git: invalid value sometimes (expected none|commit|push|pr|merge)");
  // The refused key is all config.local holds: no Settings section, and the report goes on to its end (`terminal` checks stderr is empty).
  lacks(out, "-- Settings");
  hasPart(out, "-- Recent activity here");
});

test("a terminal draws UTF-8 marks only in a UTF-8 locale", async (t) => {
  const dir = await installed(t);
  const rule = "─";
  const dot = "·";
  const run = async (env: Record<string, string>): Promise<string> => {
    const r = await status(dir, [], { env });
    assert.equal(r.code, 0, r.err);
    return r.out;
  };
  let out = await run(UTF8_LOCALE);
  hasPart(out, `${rule}${rule} Install ${rule}${rule}`);
  hasPart(out, `0 modified ${dot} 0 missing`);
  hasPart(out, `  ${dot}   current task: none`);
  // LC_CTYPE says C before LANG is asked, and LC_ALL before both.
  out = await run({ LC_CTYPE: "C", LANG: "en_US.UTF-8", JIG_TERMINAL: "1", NO_COLOR: "1" });
  hasPart(out, "-- Install --");
  lacks(out, rule);
  lacks(out, dot);
  out = await run({ LC_ALL: "C", LANG: "en_US.UTF-8", JIG_TERMINAL: "1", NO_COLOR: "1" });
  hasPart(out, "0 modified | 0 missing");
  // A pipe never gets anything but the plain report, whatever the locale.
  out = await run({ LC_ALL: "en_US.UTF-8", JIG_TERMINAL: "0" });
  lacks(out, rule);
  hasPart(out, "drift: 0 modified, 0 missing");
});

test("a terminal folds related settings into one row, and wraps a row too long for the section", async (t) => {
  const dir = await installed(t);
  writeFile(
    dir,
    ".ai/config.local.yaml",
    "agent.git: pr\nhousekeeping.cadence: 1d\nhousekeeping.fetch: true\nclaude.implement_model: sonnet\nclaude.review_model: opus\nautopilot.parallel: 2\n",
  );
  const out = await terminal(dir);
  hasPart(out, "-- Settings  (config.local) --");
  hasPart(out, "  agent.git            pr | review queue: open pull requests");
  hasPart(out, "  housekeeping         cadence 1d | fetch true");
  hasPart(out, "  claude               implement_model sonnet | review_model opus");
  hasPart(out, "  autopilot.parallel   2");
  lacks(out, "agent.git=pr");

  // A row of several keys too long for the section goes on under itself; the column is as wide as the longest label, autopilot.git.
  writeFile(
    dir,
    ".ai/config.local.yaml",
    "housekeeping.cadence: 1d\nhousekeeping.fetch: true\nhousekeeping.trash_ttl: 0d\nhousekeeping.abandoned_ttl: 7d\nhousekeeping.stale_after: 30d\n",
  );
  hasPart(
    await terminal(dir),
    "  housekeeping    cadence 1d | fetch true | trash_ttl 0d | abandoned_ttl 7d\n                  stale_after 30d",
  );
});

test("a terminal shows the activity folded: records of work here, who holds HEAD", async (t) => {
  const dir = await installed(t);
  for (const id of ["t-1", "t-2", "t-3"]) {
    fixtureTask(dir, id, `task/${id}`, "active", "class:T1");
    writeFile(dir, `.ai/runtime/working/${id}`, "command: task show\n");
  }
  const out = await terminal(dir);
  hasPart(out, "-- Recent activity here  (3 records, last ");
  hasPart(out, "task show   2 tasks: t-");
  hasPart(out, "  .     nothing here holds HEAD | sessions not observable");
  lacks(out, "seen here");

  // Who holds HEAD is the rule a refusal uses (checkoutOccupants).
  const held = await installed(t);
  commitAll(held, "jig init snapshot");
  await ok(held, ["task", "new", "T-1"]);
  await jigTask(held, ["start", "T-1"]);
  const h = await terminal(held);
  hasPart(h, "  .     task T-1 holds HEAD here | sessions not observable");
  hasPart(h, "-- Recent activity here  (no records) --");
  lacks(h, "checkout held by");
});

test("the records of work here fold by command and hour, the latest on its own row", () => {
  const rows = activityFold(
    [
      ["task a", "task show", "2h"],
      ["task b", "task show", "1h"],
      ["task c", "artifact append", "40s"],
      ["task d", "task show", "1h"],
      ["another session", "context", "3h"],
      ["another session", "context", "3h"],
      ["task e", "task show", "1h"],
      ["task f", "task show", "1h"],
      ["task g", "task set", "50m"],
    ],
    "...",
  );
  assert.deepEqual(rows.rows, [
    ["40s", "c", "artifact append", ""],
    ["50m", "g", "task set", ""],
    ["1h", "4 tasks", "task show", "b, d, e, ..."],
    ["2h", "a", "task show", ""],
    ["3h", "2 sessions", "context", ""],
  ]);
  assert.equal(rows.oldest, "3h");
});

test("the ids a row names are cut whole to the room there is", () => {
  const out = new Out({ JIG_TERMINAL: "0" }, false);
  assert.equal(fitIds(out, 32, "composer-overlay, fix-guard, other, ..."), "composer-overlay, fix-guard, ...");
  assert.equal(fitIds(out, 25, "composer-overlay, fix-guard"), "composer-overlay, ...");
  assert.equal(fitIds(out, 27, "composer-overlay, fix-guard"), "composer-overlay, fix-guard");
  assert.equal(fitIds(out, 5, "composer-overlay, fix-guard"), "...");
  assert.equal(fitIds(out, 80, "a, b"), "a, b");
});

test("the status page keeps the plain report for a terminal reader: drawn by --html, by a command's redraw and from a worktree", async (t) => {
  const plain = (page: string): void => {
    hasPart(page, "task t-a class=T2 status=active");
    hasPart(page, "drift: 0 modified, 0 missing");
    lacks(page, "Tasks  (");
    lacks(page, "nothing needs you");
    lacks(page, ESC);
  };
  const reader = { JIG_TERMINAL: "1", TERM: "xterm" };
  const page = ".ai/runtime/status.html";

  const dir = await installed(t);
  fixtureTask(dir, "t-a", "task/t-a", "active", "class:T2");
  const drawn = await status(dir, ["--html"], { env: reader });
  assert.equal(drawn.code, 0, drawn.err);
  plain(readFile(dir, page));

  // Every command's redraw (jig_status_page_touch) is the plain report too.
  const redrawn = await jig(dir, ["task", "new", "t-d", "--class", "T1"], { env: reader });
  assert.equal(redrawn.code, 0, redrawn.err);
  hasPart(readFile(dir, page), "task t-d class=T1 status=active");
  plain(readFile(dir, page));

  // And from a task's worktree, the page is the main checkout's.
  const main = await installedNested(t);
  fixtureTask(main, "t-a", "task/t-a", "active", "class:T2");
  commitAll(main, "jig init snapshot");
  await ok(main, ["task", "new", "T-1"]);
  const started = await jigTask(main, ["start", "T-1", "--worktree"]);
  assert.equal(started.code, 0, started.err);
  const wt = started.out.split("\n").filter((l) => l !== "")[0] as string;
  const fromTree = await status(wt, ["--html"], { env: reader });
  assert.equal(fromTree.code, 0, fromTree.err);
  plain(readFile(main, page));
});

test("a terminal still refreshes the page's counts", async (t) => {
  const dir = await installed(t);
  const drawn = await status(dir, ["--html"]);
  assert.equal(drawn.code, 0, drawn.err);
  writeFile(dir, ".ai/runtime/status-counts", "at: 2000-01-01T00:00:00Z\nproposals: 9\nsources_changed: 0\npending: 0\n");
  await terminal(dir);
  const counts = readFile(dir, ".ai/runtime/status-counts");
  hasPart(counts, "proposals: 0");
  lacks(counts, "2000-01-01");
});

test("a terminal counts a changed instruction section as fine", async (t) => {
  const dir = await installed(t);
  writeFile(dir, "AGENTS.md", readFile(dir, "AGENTS.md").replace(/^## Read first$/m, "## Read first (our version)"));
  const out = await terminal(dir);
  hasPart(out, "instructions changed here (claude, codex)");
  lacks(out, "warn  instructions");
});

test("a terminal judges a task by its own words only", () => {
  const verdicts = [
    "task a class=T2 status=active",
    "task a class=T2 status=active worktree=/x/is paused uncommitted=0",
    "task a class=T2 status=active worktree=/x lowered=T3 uncommitted=0 autopilot=on",
    "task a class=T2 status=active paused (see blocking=2 and review=stale)",
    "task a class=T2 status=active paused",
    "task a class=T2 status=active lowered=T3",
    "task a class=T2 status=active out_of_order=task:b worktree=/x",
    "task a class=T2 status=active worktree=/x uncommitted=1 blocking=2",
    "task a class=T2 status=active review=stale autopilot=on",
    "task a class=T2 status=active autopilot=stopped",
    "task a class=T2 status=active blocking=1 autopilot=answered",
    "task a class=T2 status=active autopilot=answered",
  ].map((l) => (taskNeeds(l) ? "need" : "fine"));
  // A stopped or answered run is no need of its own: the `waiting for you:` block carries it, and blocking findings left of the marker still count.
  assert.deepEqual(verdicts, ["fine", "fine", "fine", "need", "need", "need", "need", "need", "need", "fine", "need", "fine"]);
});

test("a terminal keeps a pause reason whole", async (t) => {
  const dir = await installed(t);
  fixtureTask(dir, "t-p", "task/t-p", "active", "class:T1", "paused:true", "paused_reason:waiting (fix: CI)");
  const out = await terminal(dir);
  hasPart(out, "  warn  task t-p class=T1 status=active paused (waiting (fix: CI))");
  lacks(out, "      fix: ");
  assert.ok(reportLines(await report(dir)).includes("task t-p class=T1 status=active paused (waiting (fix: CI))"));
});
