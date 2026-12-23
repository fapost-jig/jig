// The cards of the status page's "needs you" section and the sections an autopilot run draws (task bash-tests-to-ts-5, block ST2): a stopped
// run, a phase run and its question, a design at its gate, a finished task waiting for the reader's git step, the pull requests that wait,
// what housekeeping left for a person. Moved from tests/status.t.sh at v0.51.2 (page_shows_a_stopped_run_first_*, page_sends_a_phase_runs_
// question_*, page_gathers_a_phases_stops_*, page_has_no_phase_run_section_*, page_puts_a_stopped_run_before_a_design_*, page_shows_the_stage_
// and_repairs_*, html_shows_the_autopilot_state_*, page_shows_a_finished_task_waiting_*, the three pull request link tests, page_shows_what_
// housekeeping_left_*) and from the live file (a_handed_over_run_*, page_shows_a_design_waiting_*, page_shows_a_phase_run_with_its_waves_*).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { before, describe, test } from "node:test";
import { suiteCtx } from "./fixture-helpers.ts";
import { fixtureTask, installed } from "./status-head-helpers.ts";
import { draw, hkLine, hkLog, maskAges, runLine, section, startedTask } from "./status-page-helpers.ts";
import { appendFileSync } from "node:fs";
import { ackContext, git, jig, ok, writeFile } from "./task-helpers.ts";

const hasPart = (out: string, part: string): void => assert.ok(out.includes(part), `no ${JSON.stringify(part)} in:\n${out}`);
const lacks = (out: string, part: string): void => assert.ok(!out.includes(part), `unexpected ${JSON.stringify(part)} in:\n${out}`);

/** A task of class T2 filed and started. */
const startedT2 = (dir: string, id: string): Promise<void> => startedTask(dir, id, "--class", "T2");

/** A pull request URL appended to a state file: `task set` refuses `pr_url`, only `task ship` writes it from the forge. */
const prUrl = (dir: string, id: string, url: string): void => appendFileSync(path.join(dir, ".ai", "workspace", "tasks", id, "state"), `pr_url: ${url}\n`);

describe("a run that stopped, and a design at its gate", () => {
  let page = "";
  let needs = "";
  before(async () => {
    const dir = await installed(suiteCtx());
    // Filed first, so the workspaces list it first.
    fixtureTask(dir, "a-gate", "task/a-gate", "active", "class:T3");
    writeFile(dir, ".ai/workspace/tasks/a-gate/design.md", "# Design\n");
    await startedT2(dir, "z-run");
    await ok(dir, ["task", "new", "other", "--class", "T2"]);
    await ok(dir, ["task", "autopilot", "z-run", "start"]);
    await ok(dir, ["task", "autopilot", "z-run", "stop", "--reason", "which <db> to use & why"]);
    await startedT2(dir, "pr-run");
    await ok(dir, ["task", "autopilot", "pr-run", "start"]);
    await ok(dir, ["task", "autopilot", "pr-run", "stop", "--reason", "say which base to land on"]);
    prUrl(dir, "pr-run", "https://example.com/o/r/pull/9");
    page = await draw(dir);
    needs = maskAges(section(page, "needs"));
  });

  test("a stopped run is a card first, with its age and its reason after a colon, and is not also a row under Running now", () => {
    hasPart(needs, 'Autopilot stopped and is waiting for you <span class="badge warn">autopilot stopped</span>');
    // The age leads and the reason follows a colon: the reason is prose written once, at the stop, and nothing rechecks it. Read with the
    // age appended it claims to be true now.
    hasPart(needs, "<code>z-run</code> · stopped <age>: which &lt;db&gt; to use &amp; why");
    lacks(needs, "which &lt;db&gt; to use &amp; why (");
    hasPart(
      needs,
      "Answer from any session: jig task autopilot z-run answer --answer &lt;text&gt;; the run resumes when a session with a free slot runs jig task autopilot z-run resume (jig queue next lists it under resume first).",
    );
    // Shown once: a stopped run is a card, not also a row under "Running now".
    lacks(section(page, "tasks"), "<code>z-run</code>");
  });

  test("a stopped run comes before a design at its gate", () => {
    const order = [...needs.matchAll(/<p><code>([^<]*)</g)].map((m) => m[1]);
    // The world holds other cards too; of these two, each is shown once and the stopped run first.
    assert.deepEqual(order.filter((id) => id === "z-run" || id === "a-gate"), ["z-run", "a-gate"], order.join(" "));
  });

  test("a stopped run's pull request is linked, though the stop ends the loop that builds the cards", () => {
    hasPart(needs, "A pull request is waiting for review or merge</h3><p><code>pr-run</code>");
    hasPart(needs, '<a href="https://example.com/o/r/pull/9">https://example.com/o/r/pull/9</a>');
  });
});

describe("a phase run's stops", () => {
  test("a phase run sends its question to the coordinator, and its stopped task's pull request is linked", async (t) => {
    const dir = await installed(t);
    await startedT2(dir, "run-1");
    await ok(dir, ["task", "autopilot", "run-1", "start", "--phase", "alpha/1"]);
    await ok(dir, ["task", "autopilot", "run-1", "stop", "--reason", "which index to add"]);
    prUrl(dir, "run-1", "https://example.com/o/r/pull/10");
    const needs = section(await draw(dir), "needs");
    hasPart(needs, 'A phase run is waiting for you <span class="badge warn">autopilot stopped</span>');
    hasPart(needs, "Answer from any session: jig task autopilot &lt;id&gt; answer --answer &lt;text&gt;; the coordinator resumes it.");
    lacks(needs, "the run resumes when a session");
    // The stop held back for a phase run ends the loop that builds the cards too.
    hasPart(needs, "A pull request is waiting for review or merge</h3><p><code>run-1</code>");
    hasPart(needs, '<a href="https://example.com/o/r/pull/10">https://example.com/o/r/pull/10</a>');
  });

  test("several stops of one phase are one card, each line with its own stop's age", async (t) => {
    const dir = await installed(t);
    for (const id of ["run-1", "run-2"]) {
      await startedT2(dir, id);
      await ok(dir, ["task", "autopilot", id, "start", "--phase", "alpha/1"]);
      await ok(dir, ["task", "autopilot", id, "stop", "--reason", `question from ${id}`]);
    }
    const needs = maskAges(section(await draw(dir), "needs"));
    assert.equal(needs.split("\n").filter((l) => l.includes("A phase run is waiting for you")).length, 1, needs);
    // A wave's tasks stop at different moments and each reason is prose from that moment.
    hasPart(needs, "run-1 — stopped <age>: question from run-1");
    hasPart(needs, "run-2 — stopped <age>: question from run-2");
    hasPart(needs, "Answer each from any session: jig task autopilot &lt;id&gt; answer --answer &lt;text&gt;; the coordinator resumes them.");
  });

  test("the Phase run section shows the waves and the free slots, and a consolidated task gives its slot back", async (t) => {
    const dir = await installed(t);
    writeFile(dir, ".ai/specs/alpha/roadmap.md", "## Phase 1 — First\n\n- [ ] `run-1` — Alpha — goal\n- [ ] `run-2` — Bravo — goal\n\n## Waves\n\n1. Alpha; Bravo\n");
    await startedT2(dir, "run-1");
    await startedT2(dir, "run-2");
    await ok(dir, ["task", "autopilot", "run-1", "start", "--phase", "alpha/1"]);
    let phase = section(await draw(dir), "phase-run");
    hasPart(phase, "<h2>Phase run</h2>");
    hasPart(phase, "<code>alpha</code> · phase 1");
    hasPart(phase, "wave 1 open");
    hasPart(phase, "1 of 2 slots free");
    hasPart(phase, "<code>run-1</code>");
    // run-2 has no phase run of its own: it is not in this section.
    lacks(phase, "<code>run-2</code>");

    // Consolidated work gives its slot back and joins the ship queue.
    git(dir, "checkout", "-q", "task/run-1");
    await ok(dir, ["task", "receipt", "run-1", "--stage", "review"]);
    await ackContext(dir, "run-1");
    await ok(dir, ["task", "set", "run-1", "status", "ready"]);
    await ok(dir, ["task", "set", "run-1", "knowledge_consolidated", "true"]);
    phase = section(await draw(dir), "phase-run");
    hasPart(phase, "2 of 2 slots free");
    hasPart(phase, "waiting to ship");
  });
});

test("a running autopilot shows its badge, its stage and repairs; a stop turns the badge to a warning; a run without a phase draws no Phase run section", async (t) => {
  const dir = await installed(t);
  await startedT2(dir, "run-1");
  // The badge, not the autopilot.git line every page carries.
  let page = await draw(dir);
  lacks(page, 'badge">autopilot');
  lacks(page, 'badge warn">autopilot');

  await ok(dir, ["task", "autopilot", "run-1", "start"]);
  page = await draw(dir);
  hasPart(page, '<span class="badge">autopilot</span> starting');
  lacks(page, "<h2>Phase run</h2>");

  await ok(dir, ["task", "autopilot", "run-1", "stage", "implement"]);
  await ok(dir, ["task", "autopilot", "run-1", "repair", "--reason", "flaky test"]);
  // A stage reached minutes ago reads as such.
  fs.appendFileSync(path.join(dir, ".ai", "workspace", "tasks", "run-1", "autopilot"), "2026-01-01T00:00:00Z\tstage\tverify\n");
  const tasks = section(await draw(dir), "tasks");
  hasPart(tasks, '<span class="badge">autopilot</span> verify <span class="muted">for ');
  hasPart(tasks, '<span class="muted">repairs 1/2</span>');

  await ok(dir, ["task", "autopilot", "run-1", "stop", "--reason", "human gate"]);
  hasPart(await draw(dir), '<span class="badge warn">autopilot stopped</span>');
});

test("an unattended run at its repair limit stops waiting once a person takes it over, and its design that changed still waits at its gate", async (t) => {
  // adr-20261108-a-person-takes-over-a-stopped-run.
  const dir = await installed(t);
  appendFileSync(path.join(dir, ".ai", "config.local.yaml"), "autopilot.unattended: true\n");
  await ok(dir, ["task", "new", "run-1", "--class", "T3", "--goal", "The goal."]);
  await ok(dir, ["task", "start", "run-1"]);
  await ok(dir, ["task", "autopilot", "run-1", "start"]);
  writeFile(dir, ".ai/workspace/tasks/run-1/design.md", "# design\n");
  await ok(dir, ["task", "gate", "run-1", "approved", "--by", "agent"]);
  await ok(dir, ["task", "autopilot", "run-1", "repair", "--reason", "r1"]);
  await ok(dir, ["task", "autopilot", "run-1", "repair", "--reason", "r2"]);
  // The third repair is past the limit: the run stops, and the command says so.
  await jig(dir, ["task", "autopilot", "run-1", "repair", "--reason", "r3"]);
  writeFile(dir, ".ai/workspace/tasks/run-1/design.md", "# design\n\nrevised\n");
  let page = await draw(dir);
  let needs = section(page, "needs");
  hasPart(needs, "Autopilot stopped and is waiting for you");
  hasPart(
    needs,
    "Nothing resumes this run: it ships a draft. To finish the task yourself, tell the agent in this task&#39;s session; it hands the run over to you.",
  );

  await ok(dir, ["task", "autopilot", "run-1", "handover", "--by", "human", "--answer", "mine now"]);
  page = await draw(dir);
  needs = section(page, "needs");
  lacks(needs, "Autopilot stopped and is waiting for you");
  hasPart(needs, "A design changed after you approved it");
  hasPart(section(page, "tasks"), '<span class="badge">taken over by a person</span> <span class="badge warn">design changed after approval</span>');
});

test("a design waits at its gate only once it is written, and is approved or changed after its approval", async (t) => {
  const dir = await installed(t);
  await ok(dir, ["task", "new", "big", "--class", "T3", "--goal", "The goal."]);
  await ok(dir, ["task", "start", "big"]);
  // No design yet, nothing to decide.
  lacks(await draw(dir), "A design is waiting");

  writeFile(dir, ".ai/workspace/tasks/big/design.md", "# Design\n");
  hasPart(section(await draw(dir), "needs"), "A design is waiting for your decision</h3><p><code>big</code>");

  await ok(dir, ["task", "gate", "big", "approved"]);
  const page = await draw(dir);
  lacks(page, "A design is waiting");
  hasPart(page, '<span class="badge ok">design approved</span>');

  fs.appendFileSync(path.join(dir, ".ai", "workspace", "tasks", "big", "design.md"), "changed\n");
  hasPart(await draw(dir), "A design changed after you approved it");
});

test("a finished task waits for the reader's git step, in the words of agent.git; one not yet through consolidation does not", async (t) => {
  const dir = await installed(t);
  fixtureTask(dir, "done-1", "task/done-1", "ready", "class:T2", "knowledge_consolidated:true");
  fixtureTask(dir, "early", "task/early", "ready", "class:T2");
  const needs = section(await draw(dir), "needs");
  hasPart(needs, "Ready for your step in git</h3><p><code>done-1</code> · agent.git: none");
  hasPart(needs, "Review the changes and commit them");
  // `ready` before the knowledge decision is still the agent's to finish.
  lacks(needs, "<code>early</code>");

  writeFile(dir, ".ai/config.local.yaml", "agent.git: push\n");
  hasPart(await draw(dir), "Open a pull request for the task&#39;s branch");
});

describe("pull requests and what housekeeping left for a person", () => {
  let needs = "";
  before(async () => {
    const dir = await installed(suiteCtx());
    fixtureTask(dir, "shipped", "task/shipped", "ready", "class:T2", "knowledge_consolidated:true", "pr_url:https://example.com/o/r/pull/7");
    fixtureTask(dir, "waiting", "task/waiting", "consolidated", "class:T2");
    fixtureTask(dir, "landed", "task/landed", "ready", "class:T2", "knowledge_consolidated:true", "pr_url:https://example.com/o/r/pull/8");
    hkLog(dir, [
      "--- run 2026-09-01T00:00:00Z forge=github",
      hkLine("old", "status=ready remote=merged via=forge action=preserve flags=needs-consolidation", "2026-09-01T00:00:00Z"),
      runLine(),
      hkLine("waiting", "status=consolidated remote=open via=forge action=preserve", "2026-09-22T00:00:00Z"),
      hkLine("landed", "status=ready remote=merged via=forge action=preserve flags=needs-consolidation", "2026-09-22T00:00:00Z"),
      hkLine("wb", "status=ready remote=unknown via=forge action=preserve flags=wrong-base", "2026-09-22T00:00:00Z"),
      hkLine("wk", "status=consolidated remote=merged via=forge action=preserve flags=worktree-kept", "2026-09-22T00:00:00Z"),
      hkLine("cl", "status=active remote=closed via=forge action=preserve flags=abandoned?", "2026-09-22T00:00:00Z"),
    ]);
    needs = section(await draw(dir), "needs");
  });

  test("a pull request jig opened and one housekeeping saw are two cards that claim what each knows", () => {
    hasPart(needs, '<code>shipped</code> · opened by jig task ship</p><p><a href="https://example.com/o/r/pull/7">https://example.com/o/r/pull/7</a></p>');
    hasPart(needs, "<code>waiting</code> · open as of housekeeping at ");
    // jig opened `shipped`'s pull request itself, so the present tense and the imperative are earned. `waiting`'s state is borrowed from a
    // housekeeping run that may be a cadence old: it is stated in the past, and the first thing it asks for is a refresh, not a merge.
    hasPart(needs, "A pull request is waiting for review or merge</h3><p><code>shipped</code>");
    hasPart(needs, "A pull request was open at the last housekeeping run</h3><p><code>waiting</code>");
    hasPart(
      needs,
      "Run jig housekeeping to refresh, or see it now: jig task pr-status waiting --json; then, if it is still open: jig task merge-pr waiting --by human",
    );
    // Merged by housekeeping's last word: a task to close, not a pull request.
    lacks(needs, "pull/8");
    hasPart(needs, "Merged: the task can be closed</h3><p><code>landed</code>");
    // Not the git step either: jig already opened the pull request.
    lacks(needs, "Ready for your step in git</h3><p><code>shipped</code>");
  });

  test("housekeeping's last run is what it left for a person: a wrong base, a kept worktree, a pull request closed unmerged", () => {
    hasPart(needs, "The work landed on a different branch than planned</h3><p><code>wb</code>");
    hasPart(needs, "A worktree was kept</h3><p><code>wk</code>");
    hasPart(needs, "The pull request was closed without merging</h3><p><code>cl</code>");
    // Only the last run counts.
    lacks(needs, "<code>old</code>");
  });
});
