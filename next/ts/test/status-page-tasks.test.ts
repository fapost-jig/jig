// What the status page draws of tasks and specs (task bash-tests-to-ts-5, block ST2): the findings and receipt states, the Base column, the rows
// of many tasks, the archive, a task's worktree, the spec progress and the epics, the summary, the escaping of what people wrote, and route
// depth. Moved from tests/status.t.sh at v0.51.2: status_html_shows_findings_lines_* (live), status_html_base_column_*, html_lists_many_tasks_*,
// html_shows_where_a_task_started_in_a_worktree_is, html_shows_spec_progress_*, html_summary_flags_*, html_escapes_every_value_*, html_leaves_
// plain_status_output_unchanged, html_names_open_epics_*, page_reads_the_phases_of_an_open_epic_* (live), status_counts_an_archived_task_*,
// status_omits_the_archive_*, page_orders_running_tasks_*, page_shows_spec_progress_by_phase, page_counts_a_closed_tasks_unchecked_item_done,
// page_escapes_the_new_values_*, and the three route depth tests (status_marks_a_lean_task_*, status_marks_every_task_lean_*, html_badges_a_lean_task).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { before, describe, test } from "node:test";
import { commitAll, copyProject, prototype, suiteCtx } from "./fixture-helpers.ts";
import { cutEpic, newSpecOnMain } from "./spec-epic-helpers.ts";
import { fixtureTask, installed, report, status } from "./status-head-helpers.ts";
import { draw, hkLog, installedNested, section } from "./status-page-helpers.ts";
import { git, jigTask, ok, writeFile } from "./task-helpers.ts";

const hasPart = (out: string, part: string): void => assert.ok(out.includes(part), `no ${JSON.stringify(part)} in:\n${out}`);
const lacks = (out: string, part: string): void => assert.ok(!out.includes(part), `unexpected ${JSON.stringify(part)} in:\n${out}`);
/** The row of one task, one line per row (`_status_html_task_row`), so a row can be asserted whole. */
const rowOf = (page: string, id: string): string => {
  const row = page.split("\n").find((l) => l.includes(`<code>${id}</code>`));
  assert.ok(row !== undefined, `no row for ${id}`);
  return row;
};
const rowIds = (tasks: string): string[] => tasks.split("\n").map((l) => /^<tr><td class="id"><code>([^<]*)</.exec(l)?.[1]).filter((id): id is string => id !== undefined);

test("the page shows blocking findings lines and every state of a task's review receipt", async (t) => {
  const dir = await installed(t);
  commitAll(dir, "jig init snapshot");
  await ok(dir, ["task", "new", "blocked", "--class", "T2"]);
  await ok(dir, ["task", "new", "reviewed", "--class", "T2"]);
  await ok(dir, ["task", "start", "reviewed"]);
  await ok(dir, ["task", "receipt", "reviewed", "--stage", "review"]);
  await ok(dir, ["task", "new", "t4-unreviewed", "--class", "T4"]);
  await ok(dir, ["task", "new", "t2-unreviewed", "--class", "T2"]);
  writeFile(
    dir,
    ".ai/workspace/tasks/blocked/findings",
    "F1\tP1\topen\ta.sh:1\tsomething wrong\t2026-09-08\t\nF2\tP2\topen\tb.sh:2\tminor\t2026-09-08\t\nF3\tP0\tfixed\t-\tworse\t2026-09-08\t\n",
  );
  const zero = "0".repeat(40);
  writeFile(dir, ".ai/workspace/tasks/blocked/receipt", `stage: review\nreviewed_at: 2026-09-08\ntree: ${zero}\nbase_commit: ${zero}\nhead: ${zero}\ndesign: -\nfindings: -\n`);

  const page = await draw(dir);
  // The blocking lines exactly as _task_blocking_findings prints them; a P2 does not block and is not listed.
  hasPart(page, "<li><code>F1 P1 open a.sh:1</code></li>");
  hasPart(page, "<li><code>F3 P0 fixed -</code></li>");
  lacks(page, "F2 P2");
  hasPart(page, "jig task findings blocked");
  // Receipt states as `jig task receipt --check` answers them.
  hasPart(page, '<span class="badge bad">stale (tree, findings, reviewed 2026-09-08)</span>');
  hasPart(page, '<span class="badge">not checked (knowledge not resolved; jig task receipt reviewed --check)</span>');
  hasPart(page, '<span class="badge bad">none (required for T4)</span>');
  hasPart(page, '<span class="badge">none</span>');
  hasPart(page, '<td class="id"><code>t2-unreviewed</code></td><td>T2</td><td>active</td><td><span class="muted">filed, not started</span></td><td class="muted">-</td>');
});

// The base is recorded by `jig task start` and by nothing else, and it is not always `git.base_branch`: a task linked to a spec with an open
// epic is cut from the epic. The page used to substitute the project default for a task that had not started, which shows a guess as a fact.
describe("the rows of many tasks", () => {
  let page = "";
  before(async () => {
    const dir = await installed(suiteCtx());
    fixtureTask(dir, "filed", "task/filed", "active", "class:T1");
    fixtureTask(dir, "started", "task/started", "active", "class:T1", "base_branch:main");
    fixtureTask(dir, "on-epic", "task/on-epic", "active", "class:T1", "base_branch:epic/autopilot");
    for (let i = 1; i <= 8; i++) fixtureTask(dir, `live-${i}`, `task/live-${i}`, "active", "class:T1");
    fixtureTask(dir, "done-1", "task/done-1", "consolidated");
    fixtureTask(dir, "gone-1", "task/gone-1", "abandoned");
    fixtureTask(dir, "waiting", "task/waiting", "active", "paused:true", "paused_reason:waiting for review", "base_branch:epic/x");
    page = await draw(dir);
  });

  test("the Base column is empty until the task starts, and prints a recorded base, the project's own included", () => {
    // The Base cell, then the Worktree cell: both empty, both muted, for a task that has not started.
    hasPart(rowOf(page, "filed"), '<td class="muted">-</td><td class="muted">-</td>');
    lacks(rowOf(page, "filed"), "<td>main</td>");
    hasPart(rowOf(page, "started"), "<td>main</td>");
    hasPart(rowOf(page, "on-epic"), "<td>epic/autopilot</td>");
  });

  test("many tasks are all listed, finished ones are counted and not listed, a paused one shows its reason", () => {
    for (let i = 1; i <= 8; i++) hasPart(page, `<code>live-${i}</code>`);
    lacks(page, "<code>done-1</code>");
    lacks(page, "<code>gone-1</code>");
    hasPart(page, "2 finished, not listed");
    hasPart(page, '<span class="badge warn">paused</span> <span class="muted">waiting for review</span>');
    hasPart(page, "<td>epic/x</td>");
  });
});

test("the running tasks are ordered, the paused ones folded, and the page has no archive while nothing is archived", async (t) => {
  const dir = await installed(t);
  fixtureTask(dir, "a-ready", "task/a-ready", "ready", "class:T2");
  fixtureTask(dir, "b-filed", "", "active", "class:T2");
  fixtureTask(dir, "c-active", "task/c-active", "active", "class:T2");
  fixtureTask(dir, "d-auto", "task/d-auto", "active", "class:T2", "autopilot:on");
  fixtureTask(dir, "e-paused", "task/e-paused", "active", "class:T2", "paused:true", "paused_reason:on hold");
  const page = await draw(dir);
  const tasks = section(page, "tasks");
  assert.deepEqual(rowIds(tasks), ["d-auto", "c-active", "a-ready", "b-filed", "e-paused"]);
  hasPart(tasks, '<details id="paused"><summary>Paused</summary>');
  hasPart(tasks, '<span class="muted">not tracked outside autopilot</span>');
  hasPart(tasks, '<span class="muted">filed, not started</span>');
  // Nothing is archived: no archive in the page, and none in the text report.
  lacks(page, 'id="archived"');
  lacks(await report(dir), "archived:");
});

test("an archived task is counted apart from the finished, in the report and on the page", async (t) => {
  const dir = await installed(t);
  fixtureTask(dir, "live-1", "task/live-1", "active", "class:T1");
  fixtureTask(dir, "done-1", "task/done-1", "consolidated");
  fixtureTask(dir, "old-1", "task/old-1", "archived", "archived_at:2026-10-01", "archived_reason:stale", "archived_from:active");
  const text = await report(dir);
  hasPart(text, "(1 finished; jig task list --all)");
  hasPart(text, "archived: 1 (jig task list --status archived)");
  lacks(text, "old-1");

  const page = await draw(dir);
  hasPart(page, '<details id="archived"><summary>Archive (1)</summary>');
  hasPart(page, "<code>old-1</code>");
  hasPart(page, "<td>2026-10-01</td><td>stale</td>");
  hasPart(page, "1 finished, not listed");
});

test("a task started in a worktree shows on the page where it is and how much is uncommitted", async (t) => {
  const dir = await installedNested(t);
  commitAll(dir, "jig init snapshot");
  await ok(dir, ["task", "new", "T-1"]);
  const started = await jigTask(dir, ["start", "T-1", "--worktree"]);
  assert.equal(started.code, 0, started.err);
  const wt = started.out.split("\n").filter((l) => l !== "")[0] as string;
  writeFile(wt, "a.txt", "a\n");
  hasPart(await draw(dir), `<code>${wt}</code><br><span class="muted">1 uncommitted</span>`);
});

describe("the specs of the page", () => {
  let specs = "";
  before(async () => {
    const dir = await installed(suiteCtx());
    writeFile(dir, ".ai/specs/idea-a/spec.md", "# Idea A\n");
    writeFile(
      dir,
      ".ai/specs/idea-a/roadmap.md",
      "# Roadmap\n\n## Phase 1 — First <step>\n\n- [x] one\n- [ ] `t-2` — two\n\n## Phase 2 — Second\n\n- [ ] fog: three\n\n## Phase 3 — Empty\n\n## Waves\n\n1. one\n",
    );
    writeFile(dir, ".ai/specs/idea-b/spec.md", "# Idea B\n");
    // A closed task's unchecked item counts done on the page: the rule `spec plan` reads (spec_merged_task_ids), so a merged wave shows at once.
    writeFile(dir, ".ai/specs/idea-m/spec.md", "# Idea M\n");
    writeFile(dir, ".ai/specs/idea-m/roadmap.md", "# Roadmap\n\n## Phase 1 — First\n\n- [ ] `m-1` — merged\n- [ ] `m-2` — open\n");
    fixtureTask(dir, "m-1", "task/m-1", "consolidated");
    specs = section(await draw(dir), "specs");
  });

  test("spec progress is what spec list answers, and a spec with no roadmap says so", () => {
    hasPart(specs, "<tr><td><code>idea-a</code></td><td>Idea A</td><td>roadmap 1/3 done, 1 filed, fog 1</td></tr>");
    hasPart(specs, "<tr><td><code>idea-b</code></td><td>Idea B</td><td>incomplete (no roadmap.md)</td></tr>");
    lacks(specs, "No specifications.");
  });

  test("spec progress is shown by phase, escaped, and the Waves section is not a phase", () => {
    hasPart(specs, "<h3><code>idea-a</code> Idea A</h3>");
    hasPart(specs, '<tr><td>1</td><td>First &lt;step&gt;</td><td><span class="bar"><span style="width: 50%"></span></span>1/2 done</td><td>1</td><td>0</td></tr>');
    hasPart(specs, '<tr><td>2</td><td>Second</td><td><span class="bar"><span style="width: 0%"></span></span>0/1 done</td><td>0</td><td>1</td></tr>');
    hasPart(specs, "<tr><td>3</td><td>Empty</td>");
    lacks(specs, "Waves");
  });

  test("a closed task's unchecked item counts done", () => {
    hasPart(
      specs.slice(specs.indexOf("<code>idea-m</code> Idea M")),
      '<tr><td>1</td><td>First</td><td><span class="bar"><span style="width: 50%"></span></span>1/2 done</td><td>1</td><td>0</td></tr>',
    );
  });
});

describe("an epic on the page", () => {
  const epicSpec = (): Promise<string> =>
    prototype("status-page-epic-spec", async (t) => {
      const dir = await installed(t);
      commitAll(dir, "jig init snapshot");
      await newSpecOnMain(dir, "idea-x");
      return dir;
    });

  test("an open epic is named as status names it, in the summary and in the specs", async (t) => {
    const dir = copyProject(t, await epicSpec());
    await ok(dir, ["spec", "epic", "idea-x"]);
    commitAll(dir, "declare epic");
    const page = await draw(dir);
    hasPart(page, "<li>epic: idea-x on epic/idea-x, branch missing</li>");
    hasPart(page, "<td>epic/idea-x — branch missing</td>");
  });

  test("the phases of an open epic are read from its branch, not the default branch's stale copy", async (t) => {
    const dir = copyProject(t, await epicSpec());
    await cutEpic(dir, "idea-x");
    fs.appendFileSync(path.join(dir, ".ai", "specs", "idea-x", "roadmap.md"), "\n## Phase 9 — On the epic\n\n- [x] done there\n");
    commitAll(dir, "progress on the epic");
    git(dir, "checkout", "-q", "main");
    const specs = section(await draw(dir), "specs");
    hasPart(specs, '<p class="muted">From epic/idea-x.</p>');
    hasPart(specs, "<tr><td>9</td><td>On the epic</td>");
  });
});

test("the summary flags what needs attention, and says none for what does not", async (t) => {
  const dir = await installed(t);
  // A log with no run line: only the flag counts.
  hkLog(dir, ["2026-09-10T00:00:00Z task=t1 status=active remote=merged via=ancestry action=preserve flags=needs-consolidation"]);
  const page = await draw(dir);
  hasPart(page, '<div class="item attention"><dt>Needs consolidation</dt><dd>1</dd></div>');
  hasPart(page, '<div class="item"><dt>Worktrees kept</dt><dd>none</dd></div>');
  hasPart(page, '<div class="item"><dt>Knowledge awaiting decision</dt><dd>none</dd></div>');
});

describe("what people wrote is escaped", () => {
  let page = "";
  before(async () => {
    const dir = await installed(suiteCtx());
    fixtureTask(dir, "esc", "task/esc", "active", "class:T2", "paused:true", "paused_reason:<b>wait</b> & see");
    writeFile(dir, ".ai/workspace/tasks/esc/findings", `F1\tP1\topen\t<script>alert(1)</script> & "q" 's\tx\t2026-09-08\t\n`);
    writeFile(dir, ".ai/specs/idea/spec.md", `# <i>Idea</i> & "co"\n`);
    writeFile(dir, ".ai/specs/idea/roadmap.md", "- [ ] one\n");
    fixtureTask(dir, "esc2", "task/esc2", "ready", "class:T2", "knowledge_consolidated:true", 'pr_url:javascript:alert("x")<b>');
    page = await draw(dir);
  });

  test("a paused reason, a finding, a spec title are escaped, and the embedded text report too", () => {
    assert.equal(page.split("\n").filter((l) => l.includes("<script>")).length, 1);
    lacks(page, "<script>alert");
    lacks(page, "<b>wait</b>");
    lacks(page, "<i>Idea</i>");
    hasPart(page, "F1 P1 open &lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;q&quot; &#39;s");
    hasPart(page, "&lt;b&gt;wait&lt;/b&gt; &amp; see");
    hasPart(page, "&lt;i&gt;Idea&lt;/i&gt; &amp; &quot;co&quot;");
    // The embedded text report is escaped too: its task line carries the reason.
    hasPart(page, "paused (&lt;b&gt;wait&lt;/b&gt; &amp; see)");
  });

  test("a pull request url that is not a link is shown escaped as text and never as a href", () => {
    lacks(page, "<b>");
    lacks(page, 'href="javascript');
    hasPart(page, '<p><code>javascript:alert(&quot;x&quot;)&lt;b&gt;</code></p>');
  });
});

test("drawing the page leaves the plain status output unchanged", async (t) => {
  const dir = await installed(t);
  fixtureTask(dir, "t1", "task/t1", "active", "class:T2");
  const plain = await report(dir);
  await draw(dir);
  assert.equal(await report(dir), plain);
});

describe("route depth", () => {
  test("a lean task is marked and a full one says nothing, in the report and as a badge on the page", async (t) => {
    // adr-20261002-route-depth-is-a-personal-choice.
    const dir = await installed(t);
    await ok(dir, ["task", "new", "T-lean", "--class", "T2", "--lean"]);
    await ok(dir, ["task", "new", "T-full", "--class", "T2"]);
    const text = await report(dir);
    hasPart(text, "task T-lean class=T2 status=active depth=lean");
    hasPart(text, "task T-full class=T2 status=active");
    lacks(text, "T-full class=T2 status=active depth");
    hasPart(await draw(dir), '<td>T2 <span class="badge">lean</span></td>');
  });

  test("every task is marked lean under a lean setting unless the task says full", async (t) => {
    const dir = await installed(t);
    await ok(dir, ["task", "new", "T-a", "--class", "T1"]);
    await ok(dir, ["task", "new", "T-b", "--class", "T1"]);
    await ok(dir, ["task", "set", "T-b", "route_depth", "full"]);
    await ok(dir, ["config", "set", "route.depth", "lean", "--local"]);
    const r = await status(dir);
    assert.equal(r.code, 0, r.out + r.err);
    hasPart(r.out, "task T-a class=T1 status=active depth=lean");
    lacks(r.out, "T-b class=T1 status=active depth");
  });
});
