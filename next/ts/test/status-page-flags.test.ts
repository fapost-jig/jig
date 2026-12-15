// The flags a housekeeping run left in its log and the page and report borrow cards from (task bash-tests-to-ts-5, block ST2): a flag this
// disk disproves is forgotten (hklog_flagged_ids), one only the forge knows is kept as borrowed, and a log that holds a peer's bad data
// never fails the report. Moved from tests/status.t.sh at v0.51.2: status_forgets_*, status_card_for_an_archived_task_*, status_treats_an_
// archived_task_as_answered_*, status_still_borrows_*, status_keeps_a_flag_it_has_no_way_to_check, status_asks_you_to_close_the_pull_request_*,
// status_drops_the_open_pull_request_*, the two bad-id tests, status_reads_a_kept_worktree_path_that_holds_spaces, status_does_not_take_one_
// task_id_for_another and status_page_says_when_pull_request_data_is_stale.
//
// The cut is the cost of asking again. A task's own status and a worktree's existence are read for nothing while the page is drawn, so a card
// they contradict is not built; what the forge saw costs a request the page never makes, and stays borrowed. Each world below carries both
// halves, what the recheck must drop beside what it must leave alone, so a recheck taken out shows up as red.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { before, describe, test } from "node:test";
import { suiteCtx } from "./fixture-helpers.ts";
import { fixtureTask, installed, report, status } from "./status-head-helpers.ts";
import { PAGE, draw, hkLine, hkLog, runLine, section } from "./status-page-helpers.ts";
import { readFile } from "./task-helpers.ts";
import { whenLocal } from "../src/core/status/zone.ts";

const hasPart = (out: string, part: string): void => assert.ok(out.includes(part), `no ${JSON.stringify(part)} in:\n${out}`);
const lacks = (out: string, part: string): void => assert.ok(!out.includes(part), `unexpected ${JSON.stringify(part)} in:\n${out}`);
const card = (title: string, id: string): string => `${title}</h3><p><code>${id}</code>`;
const MERGED = "Merged: the task can be closed";
const CLOSED_UNMERGED = "The pull request was closed without merging";
const OPEN_BEFORE = "A pull request was open at the last housekeeping run";

describe("a consolidation flag, and the task state that disproves it", () => {
  let page = "";
  let needs = "";
  let text = "";
  before(async () => {
    const dir = await installed(suiteCtx());
    // Both were flagged by the same run, by the same line. Only one of them has been closed since.
    fixtureTask(dir, "closed-since", "task/closed-since", "consolidated", "class:T2");
    fixtureTask(dir, "open-still", "task/open-still", "active", "class:T2");
    fixtureTask(dir, "shelved", "task/shelved", "archived", "class:T2", "archived_from:active", "archived_reason:stale");
    // Housekeeping no longer flags these (housekeeping_decide), and a log line from a run before must not keep their card.
    fixtureTask(dir, "let-go", "task/let-go", "archived", "class:T2", "archived_reason:abandoned", "archived_from:abandoned");
    fixtureTask(dir, "taken-over", "task/taken-over", "archived", "class:T2", "archived_reason:absorbed", "archived_from:active");
    const flag = (id: string, status: string): string => hkLine(id, `status=${status} remote=merged via=forge action=preserve flags=needs-consolidation`);
    hkLog(dir, [runLine(), flag("closed-since", "active"), flag("open-still", "active"), flag("shelved", "archived"), flag("let-go", "archived"), flag("taken-over", "archived")]);
    page = await draw(dir);
    needs = section(page, "needs");
    text = await report(dir);
  });

  test("a task closed since the run has no consolidation card, and the counts name the same tasks as the cards, in both reports", () => {
    lacks(needs, `${MERGED}</h3><p><code>closed-since</code>`);
    hasPart(needs, `${MERGED}</h3><p><code>open-still</code>`);
    // A reader sent to look for a second task would find nothing: open-still and shelved are the two that remain.
    hasPart(page, "<dt>Needs consolidation</dt><dd>2</dd>");
    hasPart(text, "needs consolidation: 2 task(s)");
  });

  test("the card of an archived task that merged says to unarchive it first", () => {
    hasPart(needs, "<code>shelved</code>");
    hasPart(needs, "It is archived: run jig task unarchive shelved, then tell the agent to close it (jig-consolidate).");
    hasPart(needs, "Tell the agent to close this task (jig-consolidate).");
    lacks(needs, "unarchive open-still");
  });

  test("no consolidation card stays for a task archived as abandoned or absorbed", () => {
    lacks(needs, "<code>let-go</code>");
    lacks(needs, "<code>taken-over</code>");
  });
});

describe("a closed-pull-request flag, and a task that answered it", () => {
  let needs = "";
  before(async () => {
    const dir = await installed(suiteCtx());
    // housekeeping_decide drops this flag for a task already abandoned (abandoned:closed): it would ask a question that has been answered.
    fixtureTask(dir, "answered", "task/answered", "abandoned", "class:T2");
    fixtureTask(dir, "unanswered", "task/unanswered", "active", "class:T2");
    // An archived task is out of the work, so "abandoned?" is answered; its merged work still needs closing
    // (adr-20261027-a-task-nobody-finished-is-archived-not-purged).
    fixtureTask(dir, "shelved", "task/shelved", "archived", "class:T2", "archived_at:2026-10-01", "archived_reason:stale", "archived_from:active");
    hkLog(dir, [
      runLine(),
      hkLine("answered", "status=active remote=closed via=forge action=preserve flags=abandoned?"),
      hkLine("unanswered", "status=active remote=closed via=forge action=preserve flags=abandoned?"),
      hkLine("shelved", "status=active remote=closed via=forge action=preserve flags=abandoned?"),
      hkLine("shelved", "status=active remote=merged via=forge action=preserve flags=needs-consolidation"),
    ]);
    needs = section(await draw(dir), "needs");
  });

  test("the flag of a task already abandoned is forgotten, and the flag of one not abandoned stays", () => {
    lacks(needs, card(CLOSED_UNMERGED, "answered"));
    hasPart(needs, card(CLOSED_UNMERGED, "unanswered"));
  });

  test("an archived task is answered for a closed pull request but not for consolidation", () => {
    lacks(needs, card(CLOSED_UNMERGED, "shelved"));
    hasPart(needs, card(MERGED, "shelved"));
  });
});

describe("a pull request housekeeping saw open", () => {
  let needs = "";
  let json = "";
  let text = "";
  let said = "";
  before(async () => {
    const dir = await installed(suiteCtx());
    // `task abandon` never touches the forge, so the pull request stays open and the flag is right. `consolidated` beside it keeps the
    // merge ask, which is the half of this that must not move.
    fixtureTask(dir, "given-up", "task/given-up", "abandoned", "class:T2");
    fixtureTask(dir, "closed-clean", "task/closed-clean", "consolidated", "class:T2");
    // Closing a task with a pr_url needs the forge to answer `merged` (_task_close_refusal), so a task the run saw unclosed and that is
    // closed now had its pull request merged: the run's `open` is stale.
    fixtureTask(dir, "merged-since", "task/merged-since", "consolidated", "class:T1", "pr_url:https://example.com/o/r/pull/11");
    // The run already saw it closed: that close may predate the gate, and the forge still called the pull request open after it. Kept.
    fixtureTask(dir, "closed-before", "task/closed-before", "consolidated", "class:T1", "pr_url:https://example.com/o/r/pull/12");
    // No pr_url: the close never asked the forge. Kept.
    fixtureTask(dir, "no-url", "task/no-url", "consolidated", "class:T1");
    const open = (id: string, st: string): string => hkLine(id, `status=${st} remote=open via=forge action=preserve`, "2026-11-10T19:53:53Z");
    hkLog(dir, [
      runLine(),
      open("given-up", "abandoned"),
      open("closed-clean", "consolidated"),
      open("merged-since", "ready"),
      open("closed-before", "consolidated"),
      open("no-url", "ready"),
      // A report may not fail on a peer's data, and `task_dir` dies on an id like this: both readings (pr_url and status on the pull
      // request path, the recheck behind `flags=`) run on ids that came out of the log. The cards are kept and nothing is said on stderr.
      hkLine("../evil", "status=active remote=open via=forge action=preserve"),
      hkLine("../evil", "status=active remote=merged via=forge action=preserve flags=needs-consolidation"),
    ]);
    const r = await status(dir, ["--html"]);
    assert.equal(r.code, 0, r.err);
    said = r.out + r.err;
    needs = section(readFile(dir, PAGE), "needs");
    const j = await status(dir, ["--json"]);
    assert.equal(j.code, 0, j.err);
    json = j.out;
    const p = await status(dir);
    assert.equal(p.code, 0, p.err);
    text = p.out + p.err;
  });

  test("a pull request left open by a task you abandoned asks you to close it, borrowed as the forge's word and not claimed as present", () => {
    hasPart(needs, card("A pull request was open for a task you abandoned", "given-up"));
    hasPart(needs, "close on the forge what is still open, or reopen the task");
    // The card that replaced the wrong one must not carry the wrong ask, and must not claim in the present tense what it borrowed: the page
    // knows the task was abandoned, not that the pull request is open right now.
    const abandoned = needs.split("\n").filter((l) => l.includes("task you abandoned")).join("\n");
    for (const wrong of ["review and merge", "Review it and merge it", "is still open for a task"]) lacks(abandoned, wrong);
    hasPart(abandoned, "It may have been closed or merged since");
    // Still borrowed: only the forge knows the pull request is open.
    hasPart(needs, "<code>given-up</code> · open as of housekeeping at ");
    // A closed task with an open pull request is not the same thing, and keeps the merge ask.
    hasPart(needs, card(OPEN_BEFORE, "closed-clean"));
  });

  test("the open pull request of a task closed since the run is dropped, in the page and in the json cards, and one the run saw closed or without a url is kept", () => {
    lacks(needs, "<code>merged-since</code>");
    lacks(needs, "pull/11");
    hasPart(needs, card(OPEN_BEFORE, "closed-before"));
    hasPart(needs, card(OPEN_BEFORE, "no-url"));
    lacks(json, '"id":"merged-since"');
    hasPart(json, '"kind":"pull-request-was-open","subject":{"type":"task","id":"closed-before"}');
    hasPart(json, '"kind":"pull-request-was-open","subject":{"type":"task","id":"no-url"}');
  });

  test("a bad id in the log asks nothing and refuses nothing, on the pull request path and behind a flag alike", () => {
    // An unguarded read would take the id into a refusal, which redraws the page in the middle of drawing it.
    lacks(said, "invalid task id");
    lacks(text, "invalid task id");
    hasPart(needs, card(OPEN_BEFORE, "../evil"));
    hasPart(text, "needs consolidation: 1 task(s)");
  });
});

describe("a worktree a housekeeping run kept, and what only the forge or the log knows", () => {
  let needs = "";
  let page = "";
  let text = "";
  before(async () => {
    const dir = await installed(suiteCtx());
    const here = dir;
    for (const d of ["kept-tree", "tree with spaces", "wk-tree"]) fs.mkdirSync(path.join(here, d), { recursive: true });
    const kept = (id: string, tree: string): string[] => [
      hkLine(id, `worktree=${here}/${tree} action=keep reason=uncommitted-changes`),
      hkLine(id, "status=consolidated remote=merged via=forge action=preserve flags=worktree-kept"),
    ];
    // Closed exactly like the task whose consolidation card disappears, and this card stays: where the work landed cannot be read off this disk.
    fixtureTask(dir, "landed-elsewhere", "task/landed-elsewhere", "consolidated", "class:T2");
    hkLog(dir, [
      runLine(),
      ...kept("still-there", "kept-tree"),
      ...kept("deleted-by-hand", "no-such-tree"),
      // The log writes the path unquoted, so it cannot be read as a field: read that way this path comes back truncated, is not a
      // directory, and the card would vanish although the worktree is right there.
      ...kept("spaced", "tree with spaces"),
      // `task=wk` must not answer for `task=wk2`: the id is matched on the whole field.
      ...kept("wk", "wk-tree"),
      ...kept("wk2", "wk2-tree"),
      hkLine("landed-elsewhere", "status=ready remote=unknown via=forge action=preserve flags=wrong-base"),
      // A recheck may only contradict, never invent. No workspace for the first task, and no `worktree=` line for the second: the page
      // cannot tell, so it goes on saying what the run said.
      hkLine("no-workspace", "status=ready remote=merged via=forge action=preserve flags=needs-consolidation"),
      hkLine("no-path-logged", "status=consolidated remote=merged via=forge action=preserve flags=worktree-kept"),
    ]);
    page = await draw(dir);
    needs = section(page, "needs");
    text = await report(dir);
  });

  // Three tasks kept for one reason are one card that names each; the one whose keep line is missing is a card of its own.
  const GROUP = "3 worktrees were kept: each has uncommitted changes</h3><p>still-there (kept-tree), spaced (tree with spaces), wk (wk-tree)";
  const WORKTREE = "A worktree was kept";

  test("a worktree flag is forgotten once that worktree is gone, and the counts name the same tasks as the cards", () => {
    hasPart(needs, GROUP);
    lacks(needs, "deleted-by-hand");
    // still-there, spaced, wk and no-path-logged: four tasks, four in the count, in two cards.
    hasPart(page, "<dt>Worktrees kept</dt><dd>4</dd>");
    hasPart(text, "worktrees kept: 4 task(s)");
  });

  test("the path of a kept worktree may hold spaces", () => {
    hasPart(needs, "spaced (tree with spaces)");
  });

  test("one task id is not taken for another it begins with", () => {
    hasPart(needs, "wk (wk-tree)");
    lacks(needs, "wk2");
  });

  test("what only the forge knows stays borrowed, stamped with the run it came from", () => {
    hasPart(needs, card("The work landed on a different branch than planned", "landed-elsewhere"));
    hasPart(needs, "<code>landed-elsewhere</code> · housekeeping at ");
    hasPart(page, "<dt>Landed on the wrong base</dt><dd>1</dd>");
    hasPart(text, "wrong base: 1 task(s)");
  });

  test("a flag the page has no way to check is kept: a task with no workspace, a kept worktree with no logged path", () => {
    hasPart(needs, card(MERGED, "no-workspace"));
    hasPart(needs, card(WORKTREE, "no-path-logged"));
  });
});

test("the page says when pull request data is stale, or that there was nothing to ask", async (t) => {
  const dir = await installed(t);
  const logAt = (line: string): void => hkLog(dir, [line]);
  logAt(runLine("github", "2020-01-01T00:00:00Z"));
  let page = await draw(dir);
  hasPart(page, `Pull request data from housekeeping at ${whenLocal("2020-01-01T00:00:00Z")} <span class="badge warn">stale</span>`);
  hasPart(page, "Pull request data is stale, so a pull request waiting for you may be missing here.");

  logAt(runLine("failed"));
  hasPart(await draw(dir), '<span class="badge warn">stale</span>');

  logAt(runLine("github"));
  lacks(await draw(dir), "stale");

  logAt(runLine("none"));
  hasPart(await draw(dir), "with no GitHub or GitLab to ask");

  fs.rmSync(path.join(dir, ".ai", "runtime", "housekeeping.log"));
  page = await draw(dir);
  hasPart(page, "Housekeeping has not run yet");
});
