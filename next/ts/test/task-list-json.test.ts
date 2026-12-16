// `jig task list --json` (adr-20261015-a-read-is-one-json-envelope): which tasks it lists, what it says of housekeeping, a
// refusal as an envelope, a read that never reaches the network, the pull request joined to the forge cache and, on the
// staging flow, the pull request into the staging branch, the promotion and the landing hint. Moved from tests/task.t.sh
// (task bash-tests-to-ts-2).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { forge, git as realGit, jig, taskProject } from "./task-helpers.ts";
import type { Forge } from "./task-helpers.ts";
import { Park, fixtureTask } from "./park-helpers.ts";
import { programsDir } from "./task-prdo-helpers.ts";
import { linkScene } from "./task-worktree-helpers.ts";
import type { Envelope, Row } from "./park-helpers.ts";
import { tmpDir } from "./helpers.ts";

const text = (dir: string, ...argv: string[]): Promise<{ code: number; out: string; err: string }> => jig(dir, ["task", ...argv]);

/** `_tl_json`: the listing as parsed JSON, after the envelope's own head was checked. */
async function listJson(dir: string, ...extra: string[]): Promise<{ code: number; out: string; err: string; env: Envelope; tasks: Row[] }> {
  const r = await text(dir, "list", "--json", ...extra);
  assert.match(r.out, /^\{"schema":1,"revision":[0-9]+,"generated_at":"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z",/, r.out);
  const env = JSON.parse(r.out) as Envelope;
  return { ...r, env, tasks: env.data?.tasks ?? [] };
}

/** The text of a listing with the head's revision and time pinned (`R`, `T`). */
const pinned = (out: string): string => out.replace(/"generated_at":"[^"]*"/, '"generated_at":"T"').replace(/^\{"schema":1,"revision":[0-9]+,/, '{"schema":1,"revision":"R",');

const ids = (tasks: Row[]): string => tasks.map((x) => x.id).join(" ");

test("an empty project lists no tasks, as one envelope", async (t) => {
  const dir = taskProject(t);
  const r = await listJson(dir);
  assert.equal(r.code, 0, r.err);
  assert.equal(pinned(r.out.trimEnd()), '{"schema":1,"revision":"R","generated_at":"T","data":{"tasks":[],"hidden":0,"archived":0,"housekeeping":null}}');
});

test("the tasks listed are the text listing's, with the count of what it hid; --all and --status mean what they mean there, sorted by id", async (t) => {
  const dir = taskProject(t);
  fixtureTask(dir, "b-live", "", "active");
  fixtureTask(dir, "a-ready", "", "ready");
  fixtureTask(dir, "c-done", "", "consolidated");
  fixtureTask(dir, "d-gone", "", "abandoned");
  let r = await listJson(dir);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.env.data?.hidden, 2);
  assert.equal(ids(r.tasks), "a-ready b-live");
  r = await listJson(dir, "--all");
  assert.equal(r.env.data?.hidden, 0);
  assert.equal(ids(r.tasks), "a-ready b-live c-done d-gone");
  // --json may come anywhere among the arguments.
  const s = await text(dir, "list", "--status", "consolidated", "--json");
  assert.equal(s.code, 0, s.err);
  assert.equal(ids((JSON.parse(s.out) as Envelope).data?.tasks ?? []), "c-done");
});

test("the housekeeping flags that still stand are listed: one this disk already disproves is gone, one it cannot disprove stays", async (t) => {
  const dir = taskProject(t);
  fixtureTask(dir, "closed-since", "task/closed-since", "consolidated");
  fixtureTask(dir, "open-still", "task/open-still", "active");
  fs.mkdirSync(path.join(dir, ".ai", "runtime"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".ai", "runtime", "housekeeping.log"),
    [
      "--- run 2026-09-01T00:00:00Z forge=github",
      "2026-09-01T00:00:00Z task=open-still status=active remote=closed via=forge action=preserve flags=abandoned?",
      "--- run 2026-09-25T12:00:00Z forge=failed",
      "2026-09-25T12:00:00Z task=closed-since status=active remote=merged via=forge action=preserve flags=needs-consolidation",
      "2026-09-25T12:00:00Z task=open-still status=active remote=merged via=forge action=preserve flags=needs-consolidation",
      "",
    ].join("\n"),
  );
  const r = await listJson(dir, "--all");
  assert.equal(r.code, 0, r.err);
  const [closed, open] = r.tasks;
  assert.equal(closed?.id, "closed-since");
  assert.equal(JSON.stringify([closed?.pull_request, closed?.shipping, closed?.housekeeping_flags, closed?.waivers]), '[null,null,[],[]]');
  // Only the last run counts: the older abandoned? is not repeated.
  assert.equal(open?.id, "open-still");
  assert.deepEqual(open?.housekeeping_flags, ["needs-consolidation"]);
  assert.equal(JSON.stringify(r.env.data?.housekeeping), '{"ran_at":"2026-09-25T12:00:00Z","forge":"failed"}');
});

test("a refusal of the listing is one envelope with its code, and the message goes to stderr too", async (t) => {
  const dir = taskProject(t);
  let r = await text(dir, "list", "--json", "--status", "bogus");
  assert.equal(r.code, 1);
  assert.equal(pinned(r.out.trimEnd()), '{"schema":1,"revision":"R","generated_at":"T","error":{"code":"usage","message":"task list: invalid status: bogus"}}');
  assert.ok(r.err.includes("jig: error: task list: invalid status: bogus"), r.err);
  r = await text(dir, "list", "--json", "--nope");
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('"error":{"code":"usage","message":"task list: unknown argument: --nope"}}'), r.out);
  r = await text(dir, "list", "--json", "--status");
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('"error":{"code":"usage","message":"task list: --status requires a value"}}'), r.out);
});

test("a project without Jig, and a directory outside git, are refused as envelopes with their own codes", async (t) => {
  const root = tmpDir(t);
  const plain = path.join(root, "plain");
  fs.mkdirSync(plain);
  realGit(plain, "init", "-q");
  let r = await text(plain, "list", "--json");
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('"error":{"code":"not-initialised","message":"project is not initialised; run: jig init"}}'), r.out);
  assert.ok(!r.out.includes('"data"'), r.out);
  const bare = path.join(root, "bare");
  fs.mkdirSync(bare);
  r = await text(bare, "list", "--json");
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('"error":{"code":"not-a-repository","message":"not inside a git repository"}}'), r.out);
});

test("reading never touches the network: no forge call, no fetch, no ls-remote; an old cache is reported with its time, never refreshed", async (t) => {
  const dir = taskProject(t);
  fixtureTask(dir, "t1", "task/t1", "active", { pr_url: "https://github.com/example/example/pull/7" });
  realGit(dir, "remote", "add", "origin", "https://example.invalid/repo.git");
  fs.mkdirSync(path.join(dir, ".ai", "runtime"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".ai", "runtime", "forge-cache"), "task/t1\tmain\topen\tpending\t2026-10-01T00:00:00Z\n");
  const f: Forge = forge([]);
  const gitCalls: string[] = [];
  const { code, out } = await jig(dir, ["task", "list", "--json"], {
    forge: f,
    wrapExec: (inner) => (cmd, args, opts) => {
      gitCalls.push(`${cmd} ${args.join(" ")}`);
      return inner(cmd, args, opts);
    },
  });
  assert.equal(code, 0, out);
  assert.deepEqual(f.calls, []);
  assert.ok(out.includes('"state":"open","ci":"pending","fetched_at":"2026-10-01T00:00:00Z"'), out);
  assert.ok(gitCalls.length > 0);
  for (const c of gitCalls) assert.ok(!/ (fetch|ls-remote)( |$)/.test(c) && !c.startsWith("gh") && !c.startsWith("glab"), c);
});

test("the pull request joins the forge cache by the task's branch and base: the newest entry wins, another base is not the task's, what the cache does not say is null", async (t) => {
  const dir = taskProject(t);
  fixtureTask(dir, "a-open", "task/a-open", "active", { pr_url: "https://github.com/example/example/pull/1" });
  fixtureTask(dir, "b-merged", "task/b-merged", "active", { pr_url: "https://github.com/example/example/pull/2", base_branch: "epic/x" });
  fixtureTask(dir, "c-unheard", "task/c-unheard", "active", { pr_url: "https://github.com/example/example/pull/3" });
  fixtureTask(dir, "d-no-pr", "task/d-no-pr", "active");
  fixtureTask(dir, "e-bare", "task/e-bare", "active");
  fs.mkdirSync(path.join(dir, ".ai", "runtime"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".ai", "runtime", "forge-cache"),
    [
      "# jig forge cache",
      "task/a-open\tmain\topen\tpending\t2026-10-15T10:00:00Z",
      "task/a-open\tmain\tclosed\tred\t2026-10-01T10:00:00Z",
      "task/b-merged\tmain\tclosed\t-\t2026-10-15T10:00:00Z",
      "task/b-merged\tepic/x\tmerged\t-\t2026-10-14T10:00:00Z",
      "task/d-no-pr\tmain\topen\tgreen\t2026-10-15T10:00:00Z",
      "",
    ].join("\n"),
  );
  const r = await listJson(dir);
  assert.equal(r.code, 0, r.err);
  const pr = (id: string): string => JSON.stringify(r.tasks.find((x) => x.id === id)?.pull_request);
  assert.equal(pr("a-open"), '{"url":"https://github.com/example/example/pull/1","state":"open","ci":"pending","fetched_at":"2026-10-15T10:00:00Z","base":"main","mergeable":null,"review":null}');
  assert.equal(pr("b-merged"), '{"url":"https://github.com/example/example/pull/2","state":"merged","ci":null,"fetched_at":"2026-10-14T10:00:00Z","base":"epic/x","mergeable":null,"review":null}');
  assert.equal(pr("c-unheard"), '{"url":"https://github.com/example/example/pull/3","state":null,"ci":null,"fetched_at":null,"base":"main","mergeable":null,"review":null}');
  // A pull request opened outside `jig task ship` is the task's all the same: the cache has it by the branch, with no address.
  assert.equal(pr("d-no-pr"), '{"url":null,"state":"open","ci":"green","fetched_at":"2026-10-15T10:00:00Z","base":"main","mergeable":null,"review":null}');
  // Nothing opened and nothing cached: the cache does not invent one.
  const bare = r.tasks.find((x) => x.id === "e-bare");
  assert.equal(r.tasks.at(-1)?.id, "e-bare", "the tasks are listed in order, e-bare last");
  assert.equal(JSON.stringify([bare?.pull_request, bare?.shipping, bare?.housekeeping_flags, bare?.waivers]), "[null,null,[],[]]");
});

test("--json changes nothing for a reader of the text listing", async (t) => {
  const dir = taskProject(t);
  fixtureTask(dir, "t1", "", "active", { class: "T1" });
  const r = await text(dir, "list", "--goals");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.trimEnd(), "t1 class=T1 status=active not-started\n  goal: (none)");
});

test("the autopilot mode is the one the gates read: anything but unattended, an absent key or a stray capital, is an attended run", async (t) => {
  const dir = taskProject(t);
  fixtureTask(dir, "odd", "", "active", { autopilot: "on", autopilot_mode: "Unattended" });
  fixtureTask(dir, "old", "", "active", { autopilot: "done" });
  const r = await listJson(dir);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes('"id":"odd",'));
  assert.ok(!r.out.includes('"mode":"Unattended"'), r.out);
  assert.equal(r.out.split('"mode":"attended"').length - 1, 2);
});

test("the pull request an owner linked is read from the cache by its url: an old cache line without the url column is found by branch and base, and the url wins over a newer line going elsewhere", async (t) => {
  const p = new Park(t);
  const url = "https://forge.test/pr/7";
  p.appendState("on", `pr_url: ${url}\n`);
  const want = (state: string, ci: string, at: string): string => `{"url":"${url}","state":"${state}","ci":${ci},"fetched_at":"${at}"`;
  const prOf = async (): Promise<string> => JSON.stringify((await p.row("on")).pull_request);
  p.writeCache(`task/on\tstaging\topen\tgreen\t2026-11-12T10:00:00Z\t-\t${url}\tmergeable\n`);
  assert.ok((await prOf()).startsWith(want("open", '"green"', "2026-11-12T10:00:00Z")), await prOf());
  p.writeCache("task/on\tstaging\topen\tgreen\t2026-11-12T10:00:00Z\n");
  assert.ok((await prOf()).startsWith(want("open", '"green"', "2026-11-12T10:00:00Z")), await prOf());
  p.writeCache(
    `task/on\tmain\tmerged\t-\t2026-11-12T11:00:00Z\t-\thttps://forge.test/pr/8\tmergeable\ntask/on\tstaging\tmerged\t-\t2026-11-12T10:00:00Z\t-\t${url}\t-\n`,
  );
  assert.ok((await prOf()).startsWith(want("merged", "null", "2026-11-12T10:00:00Z")), await prOf());
});

test("the landing hint waits for the review as the forge cache holds it, or for none asked for; whom a pending review waits for rides in parked.review", async (t) => {
  const p = new Park(t);
  p.cache("task/behind", "staging", "open", "-", "waiting", "ann,bo");
  assert.equal(await p.parked("behind"), '{"reason":"review","hint":null,"review":{"state":"waiting","waiting_for":["ann","bo"]}}');
  p.cache("task/behind", "staging", "open", "-", "changes");
  assert.equal(await p.parked("behind"), '{"reason":"review","hint":null,"review":{"state":"changes","waiting_for":[]}}');
  p.cache("task/behind", "staging", "open", "-", "none");
  assert.equal(await p.parked("behind"), '{"reason":"review","hint":null,"review":{"state":"none","waiting_for":[]}}');
  const r = await p.jig("task", "list");
  assert.ok(r.out.includes("behind class=T2 status=ready branch=task/behind parked=review\n"), r.out);
  assert.ok(!r.out.includes("parked=review,landing"), r.out);
  // A person who asks for no review lands what nobody has reviewed.
  p.appendConfig("git.staging_review: none");
  assert.equal(await p.parked("behind"), '{"reason":"review","hint":"landing","review":{"state":"none","waiting_for":[]}}');
  p.writeCache("");
  p.cache("task/behind", "staging", "open");
  assert.equal(await p.parked("behind"), '{"reason":"review","hint":"landing","review":null}');
  // The task's own address is how its pull request is found, by its base.
  fs.writeFileSync(p.file(".ai/config.yaml"), fs.readFileSync(p.file(".ai/config.yaml"), "utf8").replace(/^git\.staging_review:.*\n/m, ""));
  p.appendState("behind", "pr_url: https://forge.test/pr/21\n");
  p.cache("task/other", "staging", "open", "https://forge.test/pr/21", "approved");
  assert.equal(await p.parked("behind"), '{"reason":"review","hint":"landing","review":{"state":"approved","waiting_for":[]}}');
});

test("the landing hint reads the git level of a task landing on staging: agent.git_staging when set, agent.git otherwise", async (t) => {
  const p = new Park(t);
  p.cache("task/behind", "staging", "open", "-", "approved");
  const approved = '"review":{"state":"approved","waiting_for":[]}}';
  // agent.git_staging merge: the agent lands it, whatever agent.git says.
  p.local("agent.git: pr\nagent.git_staging: merge\n");
  assert.equal(await p.parked("behind"), `{"reason":"review","hint":null,${approved}`);
  // agent.git_staging below merge: the person lands it, even at agent.git merge.
  p.local("agent.git: merge\nagent.git_staging: pr\n");
  assert.equal(await p.parked("behind"), `{"reason":"review","hint":"landing",${approved}`);
});

test("a pull request nobody opened with the ship is the task's all the same, found by its branch into the staging branch; the promotion has its own key", async (t) => {
  const p = new Park(t);
  p.cache("task/never", "main", "open", "https://forge.test/pr/12", "-", "-");
  p.cache("task/never", "staging", "open", "https://forge.test/pr/11", "approved");
  let l = await p.list();
  assert.equal(l.r.code, 0, l.r.err);
  assert.ok(
    l.r.out.includes(
      '"pull_request":{"url":"https://forge.test/pr/11","state":"open","ci":null,"fetched_at":"2026-11-12T10:00:00Z","base":"staging","mergeable":"mergeable","review":{"state":"approved","waiting_for":[]}},"promotion":{"url":"https://forge.test/pr/12","state":"open","ci":null,"mergeable":"mergeable","fetched_at":"2026-11-12T10:00:00Z"},"shipping"',
    ),
    l.r.out,
  );
  // With a recorded address the cache is asked for it first; a promotion the owner opened and the cache has not heard of is the recorded one.
  p.appendState("never", "pr_url: https://forge.test/pr/11\n");
  p.appendState("on", "promote_url: https://forge.test/pr/13\n");
  l = await p.list();
  assert.ok(
    l.r.out.includes(
      '"pull_request":{"url":"https://forge.test/pr/11","state":"open","ci":null,"fetched_at":"2026-11-12T10:00:00Z","base":"staging","mergeable":"mergeable","review":{"state":"approved","waiting_for":[]}},"promotion":{"url":"https://forge.test/pr/12"',
    ),
    l.r.out,
  );
  assert.ok(l.r.out.includes('"promotion":{"url":"https://forge.test/pr/13","state":null,"ci":null,"mergeable":null,"fetched_at":null},"shipping"'), l.r.out);
  // No pull request and no promotion: both null.
  assert.ok(l.r.out.includes('"pull_request":null,"promotion":null,"shipping"'), l.r.out);
  // A recorded address the cache no longer holds borrows nothing from another pull request of the same branch.
  p.appendState("behind", "pr_url: https://forge.test/pr/3\n");
  p.cache("task/behind", "staging", "open", "https://forge.test/pr/31", "approved");
  l = await p.list();
  assert.ok(
    l.r.out.includes('"pull_request":{"url":"https://forge.test/pr/3","state":null,"ci":null,"fetched_at":null,"base":"staging","mergeable":null,"review":null}'),
    l.r.out,
  );
  // An epic's task is never promoted.
  p.rewriteState("never", (s) => s.replace(/^status: ready$/m, "status: ready\nbase_branch: epic/x"));
  l = await p.list();
  assert.ok(!l.r.out.includes('"promotion":{"url":"https://forge.test/pr/12"'), l.r.out);
  // Off the staging flow the object has no `promotion` and its pull request goes into the task's base.
  p.cfg("git.flow", "direct");
  l = await p.list();
  assert.ok(!l.r.out.includes('"promotion"'), l.r.out);
});

test("a task listed from its worktree reads the owner's forge cache, and housekeeping there writes nowhere but the owner's",
  linkScene,
  async (t) => {
    const dir = taskProject(t);
    const f = forge([
      { cmd: "gh", match: "auth", answer: { code: 0 } },
      { cmd: "gh", match: /^/, answer: { code: 0, stdout: "task/T-1\tmain\tMERGED\tabc\n" } },
    ]);
    const env = { PATH: `${programsDir(t)}${path.delimiter}${process.env["PATH"] ?? ""}` };
    assert.equal((await jig(dir, ["task", "new", "T-1"])).code, 0);
    const started = await jig(dir, ["task", "start", "T-1", "--worktree"]);
    assert.equal(started.code, 0, started.err);
    const wt = started.out.trim();
    assert.ok(fs.existsSync(wt), started.out);
    fs.appendFileSync(path.join(dir, ".ai", "workspace", "tasks", "T-1", "state"), "pr_url: https://github.com/example/example/pull/9\n");
    fs.mkdirSync(path.join(dir, ".ai", "runtime"), { recursive: true });
    const cachePath = path.join(dir, ".ai", "runtime", "forge-cache");
    const line = "task/T-1\tmain\topen\tgreen\t2026-10-15T10:00:00Z\n";
    fs.writeFileSync(cachePath, line);
    const r = await jig(wt, ["task", "list", "--json"], { forge: f });
    assert.equal(r.code, 0, r.err);
    assert.ok(
      r.out.includes('"pull_request":{"url":"https://github.com/example/example/pull/9","state":"open","ci":"green","fetched_at":"2026-10-15T10:00:00Z","base":"main","mergeable":null,"review":null}'),
      r.out,
    );
    assert.equal(fs.existsSync(path.join(wt, ".ai", "runtime", "forge-cache")), false);
    // The forge is asked from the worktree, and what it says goes nowhere: the owner's cache stays as it was.
    fs.writeFileSync(path.join(wt, ".ai", "config.yaml"), "git.base_branch: main\nforge: github\nhousekeeping.fetch: false\n");
    realGit(dir, "remote", "add", "origin", "https://github.com/example/example.git");
    await jig(wt, ["housekeeping"], { forge: f, env });
    assert.ok(f.calls.some((c) => c.includes("pr list")), f.calls.join("\n"));
    assert.equal(fs.existsSync(path.join(wt, ".ai", "runtime", "forge-cache")), false);
    assert.equal(fs.readFileSync(cachePath, "utf8"), line);
  },
);

test("a task linked to a spec names the issue its items share, null without the line, the spec, or a whole issue", async (t) => {
  const dir = taskProject(t, "git.base_branch: main\ntask.issue_pattern: '[A-Z]+-[0-9]+'\n");
  const link = "# t\n\nSpec: .ai/specs/rel/ — Phase 1\n";
  const roadmap = (head: string): string => `# Roadmap\n\nDestination: x\n${head}\n## Phase 1 — One\n\n- [ ] fog: later\n`;
  const specs: Array<[string, string]> = [
    ["rel", roadmap("Issue: PROJ-12\n")],
    ["plain", roadmap("")],
    ["two", roadmap("Issue: PROJ-12\nIssue: PROJ-13\n")],
    ["odd", roadmap("Issue: nothing\n")],
  ];
  for (const [id, text] of specs) {
    fs.mkdirSync(path.join(dir, ".ai", "specs", id), { recursive: true });
    fs.writeFileSync(path.join(dir, ".ai", "specs", id, "spec.md"), `# ${id}\n`);
    fs.writeFileSync(path.join(dir, ".ai", "specs", id, "roadmap.md"), text);
    fixtureTask(dir, `t-${id}`, "", "active");
    fs.writeFileSync(path.join(dir, ".ai", "workspace", "tasks", `t-${id}`, "task.md"), link.replace("/rel/", `/${id}/`));
  }
  fixtureTask(dir, "t-gone", "", "active");
  fs.writeFileSync(path.join(dir, ".ai", "workspace", "tasks", "t-gone", "task.md"), link.replace("/rel/", "/gone/"));
  fixtureTask(dir, "t-none", "", "active");
  const r = await text(dir, "list", "--json");
  const tasks = (JSON.parse(r.out) as { data: { tasks: Array<{ id: string; spec: { id: string; epic: string | null; issue: string | null } | null }> } }).data.tasks;
  const spec = (id: string): { id: string; epic: string | null; issue: string | null } | null => tasks.find((x) => x.id === id)?.spec ?? null;
  assert.equal(spec("t-rel")?.issue, "PROJ-12");
  assert.equal(spec("t-plain")?.issue, null);
  assert.equal(spec("t-two")?.issue, null);
  assert.equal(spec("t-odd")?.issue, null);
  assert.equal(spec("t-gone")?.issue, null);
  assert.equal(spec("t-none"), null);
  // The order of the object: id, title, phase, epic, issue.
  assert.ok(r.out.includes('"spec":{"id":"rel","title":"rel","phase":1,"epic":null,"issue":"PROJ-12"}'), r.out);
});
