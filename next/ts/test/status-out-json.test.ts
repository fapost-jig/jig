// `jig status --json` (task bash-tests-to-ts-5, block ST3): what needs the reader as data, the page that reads the same items, the origin
// a checkout is behind, a task started ahead of the queue, the refusals as envelopes, and that a read asks nobody and writes nothing.
// Moved from tests/status.t.sh at v0.51.2 (and two live tests of the same section): json_says_when_nothing_needs_you,
// json_pins_an_item_with_every_field, text_shows/json_names/html_marks_a_task_started_ahead_of_the_queue, the six json_origin_* tests,
// json_and_the_page_name_the_same_items, json_in_a_worktree_reads_the_main_checkout, the three refusal envelopes,
// json_never_reaches_the_network_and_writes_nothing and json_leaves_the_text_report_unchanged.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { commitAll, plainRepo } from "./fixture-helpers.ts";
import { fixtureTask, installed, onPath, status, stubGlobal } from "./status-head-helpers.ts";
import { TERMINAL, originAdvance, originRepo, outsideGit, savedCounts, statusJson } from "./status-out-helpers.ts";
import { PAGE, draw, hkLine, hkLog, installedNested, maskAges, runLine, section, unescapeHtml } from "./status-page-helpers.ts";
import { PINNED_NOW, forge, git, jig, ok, readFile, writeFile } from "./task-helpers.ts";

const hasPart = (out: string, part: string): void => assert.ok(out.includes(part), `no ${JSON.stringify(part)} in:\n${out}`);
const lacks = (out: string, part: string): void => assert.ok(!out.includes(part), `unexpected ${JSON.stringify(part)} in:\n${out}`);

test("status --json says when nothing needs you", async (t) => {
  const dir = await installed(t);
  savedCounts(dir);
  const r = await statusJson(dir);
  assert.equal(r.code, 0, r.err);
  assert.equal(
    r.text,
    '{"schema":1,"revision":R,"generated_at":"T","data":{"attention":[],"housekeeping":null,"knowledge_counts_at":"2026-10-15T08:00:00Z","origin":{"base":"main","fetched_at":null,"behind":null,"ahead":null}}}',
  );
});

test("status --json pins an item with every field", async (t) => {
  const dir = await installed(t);
  fixtureTask(dir, "shipped", "task/shipped", "ready", "class:T2", "knowledge_consolidated:true", "pr_url:https://example.com/o/r/pull/7");
  fixtureTask(dir, "given-up", "task/given-up", "abandoned", "class:T2");
  savedCounts(dir, 2);
  hkLog(dir, ["--- run 2026-10-01T09:30:00Z forge=github", "2026-10-01T09:30:00Z task=given-up status=abandoned remote=open via=forge action=preserve"]);
  // The time housekeeping ran is told in the zone the process is in, which the port reads from its own environment: UTC here (`export TZ=UTC`).
  const was = process.env["TZ"];
  process.env["TZ"] = "UTC";
  let r;
  try {
    r = await statusJson(dir);
  } finally {
    if (was === undefined) delete process.env["TZ"];
    else process.env["TZ"] = was;
  }
  assert.equal(r.code, 0, r.err);
  assert.equal(
    r.text,
    '{"schema":1,"revision":R,"generated_at":"T","data":{"attention":[{"kind":"pull-request-waiting","subject":{"type":"task","id":"shipped"},"tasks":["shipped"],"title":"A pull request is waiting for review or merge","detail":"opened by jig task ship","todo":"Merge it: jig task merge-pr shipped --by human; see why it waits: jig task pr-status shipped --json","url":"https://example.com/o/r/pull/7","pull_request":null,"actions":[{"id":"merge","command":"jig task merge-pr shipped --by human","offered":true,"reason":null},{"id":"pr-status","command":"jig task pr-status shipped --json","offered":true,"reason":null}]},{"kind":"pull-request-of-abandoned-task","subject":{"type":"task","id":"given-up"},"tasks":["given-up"],"title":"A pull request was open for a task you abandoned","detail":"open as of housekeeping at 2026-10-01 09:30 UTC","todo":"It may have been closed or merged since: jig last asked the forge then. Run jig housekeeping to refresh, then close on the forge what is still open, or reopen the task. Nothing here will merge it.","url":null},{"kind":"knowledge-proposed","subject":{"type":"project","id":null},"tasks":[],"title":"Knowledge is waiting for your decision","detail":"2 document(s) proposed","todo":"Ask the agent: what\'s proposed? (jig-accept)","url":null}],"housekeeping":{"ran_at":"2026-10-01T09:30:00Z","forge":"github","stale":true},"knowledge_counts_at":"2026-10-15T08:00:00Z","origin":{"base":"main","fetched_at":null,"behind":null,"ahead":null}}}',
  );
});

test("status --json leaves the text report unchanged", async (t) => {
  const dir = await installed(t);
  fixtureTask(dir, "done-1", "task/done-1", "ready", "class:T2", "knowledge_consolidated:true");
  const before = await status(dir);
  const r = await statusJson(dir);
  assert.equal(r.code, 0, r.err);
  const after = await status(dir);
  assert.equal(after.out + after.err, before.out + before.err);
});

test("a task started ahead of the queue is shown in the text report, the terminal report, the data and the page", async (t) => {
  const dir = await installed(t);
  fixtureTask(dir, "ooo", "task/ooo", "active", "class:T1", "out_of_order_over:task:first", "out_of_order_reason:the person asked for it <now> & here");
  fixtureTask(dir, "plain", "task/plain", "active", "class:T1");
  const text = await status(dir, [], { env: { LC_ALL: "C" } });
  assert.equal(text.code, 0, text.out + text.err);
  hasPart(text.out, "task ooo class=T1 status=active out_of_order=task:first");
  hasPart(text.out, "  started ahead of task:first: the person asked for it <now> & here");
  lacks(text.out, "task plain class=T1 status=active out_of_order");
  const term = await status(dir, [], { env: TERMINAL });
  assert.equal(term.code, 0, term.out + term.err);
  hasPart(term.out, "warn  task ooo class=T1 status=active out_of_order=task:first");
  hasPart(term.out, "started ahead of task:first: the person asked for it <now> & here");

  const json = await statusJson(dir);
  assert.equal(json.code, 0, json.err);
  hasPart(
    json.text,
    '{"kind":"started-out-of-order","subject":{"type":"task","id":"ooo"},"tasks":["ooo"],"title":"ooo was started ahead of the queue","detail":"ahead of task:first: the person asked for it <now> & here"',
  );
  hasPart(json.text, '"todo":"Check the reason; if it does not hold, pause ooo and take task:first."');
  lacks(json.text, '"id":"plain"');

  const page = await draw(dir);
  hasPart(page, '<span class="badge warn" title="ahead of task:first: the person asked for it &lt;now&gt; &amp; here">out of order</span>');
  hasPart(page, "ooo was started ahead of the queue");
  assert.equal(page.split("\n").filter((l) => l.includes("out of order</span>")).length, 1);
});

test("status --json origin: in step raises no item, a move not fetched is not seen, a fetched one names jig refresh and that clears it", async (t) => {
  const dir = await originRepo(t);
  let r = await statusJson(dir);
  assert.equal(r.code, 0, r.err);
  hasPart(r.text, '"origin":{"base":"main","fetched_at":"');
  hasPart(r.text, '"behind":0,"ahead":0}}}');
  lacks(r.text, "base-behind-origin");

  // Not fetched: origin moved, the clone does not know.
  originAdvance(dir);
  r = await statusJson(dir);
  lacks(r.text, "base-behind-origin");
  hasPart(r.text, '"behind":0,"ahead":0}}}');

  git(dir, "fetch", "-q", "origin");
  r = await statusJson(dir);
  assert.equal(r.code, 0, r.err);
  hasPart(r.text, '"behind":1,"ahead":0}}}');
  hasPart(
    r.text,
    '{"kind":"base-behind-origin","subject":{"type":"project","id":null},"tasks":[],"title":"This checkout is behind origin","detail":"main is 1 commit(s) behind origin/main, as of the fetch at ',
  );
  hasPart(r.text, '"todo":"jig refresh","url":null}');

  // What the command does clears it.
  await ok(dir, ["refresh"]);
  r = await statusJson(dir);
  lacks(r.text, "base-behind-origin");
  hasPart(r.text, '"behind":0,"ahead":0}}}');
});

test("status --json origin counts what the base has that origin lacks", async (t) => {
  const dir = await originRepo(t);
  writeFile(dir, "l.txt", "l\n");
  commitAll(dir, "local");
  const r = await statusJson(dir);
  hasPart(r.text, '"behind":0,"ahead":1}}}');
  lacks(r.text, "base-behind-origin");
});

test("status --json origin without an origin has no counts", async (t) => {
  const dir = await installed(t);
  const r = await statusJson(dir);
  hasPart(r.text, '"origin":{"base":"main","fetched_at":null,"behind":null,"ahead":null}}}');
  lacks(r.text, "base-behind-origin");
});

test("status --json origin fetched_at ignores an empty FETCH_HEAD", async (t) => {
  const dir = await originRepo(t);
  const fetchHead = path.join(dir, ".git", "FETCH_HEAD");
  fs.writeFileSync(fetchHead, "");
  let r = await statusJson(dir);
  hasPart(r.text, '"origin":{"base":"main","fetched_at":null,');
  fs.writeFileSync(fetchHead, "abc\t\tbranch main of origin\n");
  const old = new Date(2026, 0, 2, 3, 4, 5);
  fs.utimesSync(fetchHead, old, old);
  r = await statusJson(dir);
  hasPart(r.text, '"origin":{"base":"main","fetched_at":"2026-');
});

interface Item {
  readonly kind: string;
  readonly subject: { readonly type: string; readonly id: string | null };
  readonly title: string;
  readonly detail?: string | null;
  readonly todo: string;
  readonly url?: string | null;
}

/** `_st_json_cards`: an item drawn as the page draws its card (`_status_card`): the label is the task id, `phase <id>` for a phase and nothing for the project. */
function card(item: Item): string {
  const label = item.subject.type === "phase" ? `phase ${item.subject.id}` : (item.subject.id ?? "");
  const detail = item.detail ?? "";
  const url = item.url ?? "";
  let line = `<div class="card"><h3>${item.title}</h3>`;
  if (label !== "" || detail !== "") {
    line += "<p>";
    if (label !== "") line += `<code>${label}</code>`;
    if (label !== "" && detail !== "") line += " · ";
    line += `${detail}</p>`;
  }
  if (url.startsWith("https://")) line += `<p><a href="${url}">${url}</a></p>`;
  else if (url !== "") line += `<p><code>${url}</code></p>`;
  return `${line}<p class="todo">${item.todo}</p></div>`;
}

test("status --json and the page name the same items", async (t) => {
  const dir = await installed(t);
  for (const id of ["ph-1", "ph-2"]) {
    await ok(dir, ["task", "new", id, "--class", "T2"]);
    // The second start in this checkout is refused while the first one's record is fresh, as in the bash run.
    await jig(dir, ["task", "start", id]);
    await ok(dir, ["task", "autopilot", id, "start", "--phase", "alpha/1"]);
    await ok(dir, ["task", "autopilot", id, "stop", "--reason", `question from ${id}`]);
  }
  await ok(dir, ["task", "new", "solo", "--class", "T2"]);
  await ok(dir, ["task", "autopilot", "solo", "start"]);
  await ok(dir, ["task", "autopilot", "solo", "stop", "--reason", "a question & an answer"]);
  // A run on that shows nothing for hours: its files are aged, and the reads below are made two hours later.
  await ok(dir, ["task", "new", "quiet", "--class", "T2"]);
  await ok(dir, ["task", "autopilot", "quiet", "start"]);
  await ok(dir, ["task", "autopilot", "quiet", "stage", "implement"]);
  fixtureTask(dir, "gate-w", "task/gate-w", "active", "class:T3");
  writeFile(dir, ".ai/workspace/tasks/gate-w/design.md", "# Design\n");
  fixtureTask(dir, "gate-c", "task/gate-c", "active", "class:T3");
  writeFile(dir, ".ai/workspace/tasks/gate-c/design.md", "# Design\n");
  await ok(dir, ["task", "gate", "gate-c", "approved"]);
  fs.appendFileSync(path.join(dir, ".ai", "workspace", "tasks", "gate-c", "design.md"), "changed\n");
  fixtureTask(dir, "done-1", "task/done-1", "ready", "class:T2", "knowledge_consolidated:true");
  fixtureTask(dir, "shipped", "task/shipped", "ready", "class:T2", "knowledge_consolidated:true", "pr_url:https://example.com/o/r/pull/7");
  fixtureTask(dir, "waiting", "task/waiting", "consolidated", "class:T2", "pr_url:https://example.com/o/r/pull/9");
  fixtureTask(dir, "given-up", "task/given-up", "abandoned", "class:T2");
  fixtureTask(dir, "landed", "task/landed", "ready", "class:T2");
  fixtureTask(dir, "elsewhere", "task/elsewhere", "active", "class:T2");
  fixtureTask(dir, "unmerged", "task/unmerged", "active", "class:T2");
  const late = "2026-09-22T00:00:00Z";
  hkLog(dir, [
    runLine(),
    hkLine("waiting", "status=consolidated remote=open via=forge action=preserve", late),
    hkLine("given-up", "status=abandoned remote=open via=forge action=preserve", late),
    hkLine("landed", "status=ready remote=merged via=forge action=preserve flags=needs-consolidation", late),
    hkLine("elsewhere", "status=active remote=unknown via=forge action=preserve flags=wrong-base", late),
    hkLine("unmerged", "status=active remote=closed via=forge action=preserve flags=abandoned?", late),
    hkLine("no-path-logged", "status=consolidated remote=merged via=forge action=preserve flags=worktree-kept", late),
    // Two worktrees kept for one reason are one item, which the page draws as one card.
    ...["kept-a", "kept-b"].flatMap((id) => [
      hkLine(id, `worktree=${dir}/${id} action=keep reason=locked said=a%20session%20is%20running`, late),
      hkLine(id, "status=consolidated remote=merged via=forge action=preserve flags=worktree-kept", late),
    ]),
  ]);
  for (const id of ["kept-a", "kept-b"]) fs.mkdirSync(path.join(dir, id));
  // A newer jig is out than the one on PATH; it is newer than this project's too, so the project is also behind it.
  const stub = stubGlobal(t, 'JIG_VERSION="9.0.0"');
  // The reads are made two hours after the run's last record, and its files are as old as that record.
  const quietDir = path.join(dir, ".ai", "workspace", "tasks", "quiet");
  for (const f of fs.readdirSync(quietDir)) fs.utimesSync(path.join(quietDir, f), Number(PINNED_NOW), Number(PINNED_NOW));
  const base = onPath(stub.path);
  const o = { ...base, env: { ...base.env, JIG_NOW: String(Number(PINNED_NOW) + 7200) } };
  writeFile(dir, ".ai/runtime/latest-release", "latest=9.1.0\nchecked_at=2026-09-30T00:00:00Z\n");
  assert.equal((await status(dir, ["--html"], o)).code, 0);
  savedCounts(dir, 2, 1);
  const refreshed = await status(dir, ["--refresh"], o);
  assert.equal(refreshed.code, 0, refreshed.err);
  const json = await status(dir, ["--json"], o);
  assert.equal(json.code, 0, json.err);

  const needs = section(readFile(dir, PAGE), "needs");
  const pageCards = needs
    .split("\n")
    .filter((l) => l.startsWith('<div class="card">'))
    .map((l) => maskAges(unescapeHtml(l.replace(' <span class="badge warn">autopilot stopped</span>', ""))));
  const items = (JSON.parse(json.out) as { data: { attention: Item[] } }).data.attention;
  const jsonCards = items.map((i) => maskAges(card(i)));
  assert.deepEqual(items.map((i) => i.kind), [
    "release-available",
    "upgrade-available",
    "phase-stopped",
    "autopilot-stopped",
    "autopilot-stalled",
    "gate-changed",
    "gate-waiting",
    "git-step",
    "pull-request-waiting",
    "pull-request-was-open",
    "pull-request-of-abandoned-task",
    "needs-consolidation",
    "wrong-base",
    "closed-unmerged",
    "worktree-kept",
    "worktrees-kept",
    "knowledge-proposed",
    "sources-changed",
  ]);
  assert.deepEqual(pageCards, jsonCards);
  // The badge is the stopped kinds' and only theirs.
  assert.equal(needs.split("\n").filter((l) => l.includes('<span class="badge warn">autopilot stopped</span>')).length, 2);
  hasPart(needs, 'A phase run is waiting for you <span class="badge warn">autopilot stopped</span>');
  hasPart(needs, 'Autopilot stopped and is waiting for you <span class="badge warn">autopilot stopped</span>');
  hasPart(json.out, '"subject":{"type":"phase","id":"alpha/1"},"tasks":["ph-1","ph-2"]');
  hasPart(json.out, '"subject":{"type":"project","id":null},"tasks":[]');
});

test("status --json in a worktree reads the main checkout", async (t) => {
  // A task worktree borrows the owner's workspaces (ADR-0029), and reads the owner's housekeeping log and counts as the page does.
  const dir = await installedNested(t);
  await ok(dir, ["task", "new", "T-1", "--class", "T2"]);
  const started = await jig(dir, ["task", "start", "T-1", "--worktree"]);
  assert.equal(started.code, 0, started.err);
  const wt = started.out.split("\n").filter((l) => l !== "")[0] as string;
  hkLog(dir, [runLine(), hkLine("T-1", "status=active remote=closed via=forge action=preserve flags=abandoned?", "2026-09-22T00:00:00Z")]);
  savedCounts(dir, 3);
  const noClock = (s: string): string => s.replace(/"generated_at":"[^"]*"/, "");
  const main = await status(dir, ["--json"]);
  const inTree = await status(wt, ["--json"]);
  assert.equal(inTree.code, 0, inTree.err);
  hasPart(inTree.out, '"kind":"closed-unmerged","subject":{"type":"task","id":"T-1"}');
  hasPart(inTree.out, '"detail":"3 document(s) proposed"');
  hasPart(inTree.out, '"housekeeping":{"ran_at":"');
  assert.equal(noClock(inTree.out), noClock(main.out));
  assert.equal(fs.existsSync(path.join(wt, ".ai", "runtime", "status-counts")), false);
});

test("status --json reports a refusal as an envelope", async (t) => {
  const dir = await installed(t);
  let r = await statusJson(dir, ["--nope"]);
  assert.equal(r.code, 1);
  assert.equal(
    r.text,
    '{"schema":1,"revision":R,"generated_at":"T","error":{"code":"usage","message":"status --json: unknown argument: --nope (usage: jig status --json)"}}',
  );
  hasPart(r.err, "jig: error: status --json: unknown argument: --nope");
  // --json may stand anywhere; beside a page mode it is refused, and the refusal writes no page.
  r = await statusJson(dir, ["--html"]);
  assert.equal(r.code, 1);
  hasPart(r.text, '"code":"usage","message":"status --json: unknown argument: --html');
  assert.equal(fs.existsSync(path.join(dir, PAGE)), false);
});

test("status --json in an uninitialised project is an envelope", async (t) => {
  const dir = plainRepo(t);
  const r = await statusJson(dir);
  assert.equal(r.code, 1);
  hasPart(r.text, '"error":{"code":"not-initialised","message":"status --json: project is not initialised; run: jig init"}}');
  assert.equal(fs.existsSync(path.join(dir, ".ai")), false);
});

test("status --json outside git is an envelope", async (t) => {
  const r = await statusJson(outsideGit(t));
  assert.equal(r.code, 1);
  hasPart(r.text, '"error":{"code":"not-a-repository","message":"not inside a git repository"}}');
  lacks(r.text, '"data"');
});

/** Every file under `.ai` but the dispatcher's own record of who is working here (the one write a read may cause, convention json-output). */
function aiFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (rel: string): void => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const p = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else if (p !== ".ai/runtime/checkout" && !p.startsWith(".ai/runtime/working/")) out.push(p);
    }
  };
  walk(".ai");
  return out.sort();
}

test("status --json never reaches the network and writes nothing", async (t) => {
  const dir = await installed(t);
  fixtureTask(dir, "shipped", "task/shipped", "ready", "class:T2", "knowledge_consolidated:true", "pr_url:https://github.com/example/example/pull/7");
  git(dir, "remote", "add", "origin", "https://example.invalid/repo.git");
  const before = aiFiles(dir);
  // A forge call the run makes fails the run (the fake forge has no rule); every git call is kept to see none of them is a fetch.
  const gitCalls: string[] = [];
  const f = forge([]);
  const r = await statusJson(dir, [], {
    forge: f,
    wrapExec: (inner) => (cmd, args, opts) => {
      if (cmd === "git") gitCalls.push(args.join(" "));
      return inner(cmd, args, opts);
    },
  });
  assert.equal(r.code, 0, r.err);
  hasPart(r.text, '"kind":"pull-request-waiting"');
  assert.deepEqual(f.calls, []);
  assert.equal(fs.existsSync(path.join(dir, PAGE)), false);
  assert.equal(fs.existsSync(path.join(dir, ".ai", "runtime", "status-counts")), false);
  assert.deepEqual(aiFiles(dir), before);
  assert.ok(gitCalls.length > 0);
  for (const c of gitCalls) {
    assert.ok(!/(^|\s)fetch(\s|$)/.test(c), c);
    assert.ok(!c.includes("ls-remote"), c);
  }
});
