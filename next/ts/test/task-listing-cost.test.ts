// What a listing costs per task: the number of git (and forge) calls a read makes does not grow with the tasks, the knowledge
// documents or the links it looks at, and what the staging flow adds to a listing is one answer for the whole listing. The
// bash tests counted the processes and subshells the listing started; the port runs in-process, so a cost is the calls it
// makes through the process runner, counted by `wrapExec` (a subshell or a fork has no counterpart here). Also what the
// listing names while it is cheap: the spec of a task, the land row's refusal of the ship's gates, the close on the staging
// flow. Moved from tests/task.t.sh (task bash-tests-to-ts-3). The behaviour rests on adr-20261015-a-read-is-one-json-envelope
// and adr-20261112-a-task-waiting-at-staging-is-parked-and-resuming-it-is-its-status (parking is read once per listing).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Park, fixtureTask, offered, waitFor, withheld } from "./park-helpers.ts";
import { git, jig, ok, taskProject, writeFile } from "./task-helpers.ts";
import type { JigOpts } from "./task-helpers.ts";
import { linkScene } from "./task-worktree-helpers.ts";
import { repoRoot, tmpDir } from "./helpers.ts";
import { bundledCheckout } from "./status-head-helpers.ts";

type T = { after(fn: () => void): void };

/** How many calls `jig <argv>` makes through the process runner (the first run, which makes what later runs find, is not counted). */
async function calls(dir: string, argv: readonly string[], o: JigOpts = {}): Promise<number> {
  const once = async (): Promise<number> => {
    let n = 0;
    const r = await jig(dir, argv, {
      ...o,
      wrapExec: (inner) => (cmd, args, opts) => {
        n++;
        return inner(cmd, args, opts);
      },
    });
    assert.equal(r.code, 0, `jig ${argv.join(" ")}: ${r.err}`);
    return n;
  };
  await once();
  return once();
}

/** `n` live tasks, filed and not started, with the extra state lines given. */
function liveTasks(dir: string, prefix: string, n: number, extra: Record<string, string> = {}): void {
  for (let i = 1; i <= n; i++) fixtureTask(dir, `${prefix}-${i}`, "", "active", { class: "T2", ...extra });
}

/** Every list field and a dozen more keys in state: what such tasks cost must be what the bare ones cost. */
const RICH = {
  issue: "X-1",
  absorbs: "a,b",
  absorbs_partly: "c",
  partly_in: "d",
  gate_by: "human",
  autopilot_phase: "s/1",
  route_depth: "lean",
  domains: "task",
  paused_reason: "none",
  triage_task: "t",
  share: "vendor",
  setup: "ok",
  pr_url: "https://forge.test/pr/1",
};

/** 2, then 6, then 10 tasks (the last four rich): the calls a read makes at each, all the same. */
async function sameForEveryTask(t: T, argv: readonly string[], rich: Record<string, string> = RICH): Promise<number> {
  const dir = taskProject(t);
  liveTasks(dir, "lean", 2);
  const two = await calls(dir, argv);
  liveTasks(dir, "more", 4);
  const six = await calls(dir, argv);
  liveTasks(dir, "rich", 4, rich);
  const ten = await calls(dir, argv);
  assert.deepEqual([six, ten], [two, two], `${argv.join(" ")}: calls for 2, 6 and 10 tasks`);
  return two;
}

test("task list --json makes a fixed number of git calls: none per task, whatever fields the tasks carry", async (t) => {
  await sameForEveryTask(t, ["task", "list", "--all", "--json"]);
});

test("status --json makes a fixed number of git calls: none per task, the receipt check included", async (t) => {
  const { pr_url: _prUrl, absorbs_partly: _partly, autopilot_phase: _phase, triage_task: _triage, ...rich } = RICH;
  await sameForEveryTask(t, ["status", "--json"], rich);
});

test("a task filed from a spec names it in the listing: the id, the title, the link's phase and the epic; no link, or two, is null; the spec costs no call per task", async (t) => {
  const dir = taskProject(t);
  writeFile(dir, ".ai/specs/alpha/spec.md", "# Alpha thing\n\ntext\n");
  writeFile(dir, ".ai/specs/alpha/roadmap.md", "Epic: epic/alpha\n\n## Phase 1 — x\n- [ ] `a-1` — one\n");
  writeFile(dir, ".ai/specs/beta/spec.md", '# Beta "quoted"\n');
  writeFile(dir, ".ai/specs/beta/roadmap.md", "## Phase 1 — x\n- [ ] `b-1` — one\n");
  fs.mkdirSync(path.join(dir, ".ai", "specs", "gamma"), { recursive: true });
  for (const id of ["a-1", "b-1", "c-1", "d-1", "e-1", "f-1"]) fixtureTask(dir, id, "", "active", { class: "T1" });
  const brief = (id: string, text: string): void => writeFile(dir, `.ai/workspace/tasks/${id}/task.md`, `# ${id}\n\n${text}`);
  brief("a-1", "Spec: .ai/specs/alpha/ — Phase 2\n");
  brief("b-1", "Spec: .ai/specs/beta/\n");
  brief("c-1", "Spec: .ai/specs/gamma/ - Phase 1\n");
  brief("d-1", "No link.\n");
  brief("e-1", "Spec: .ai/specs/alpha/\nSpec: .ai/specs/beta/\n");
  const r = await jig(dir, ["task", "list", "--all", "--json"]);
  assert.equal(r.code, 0, r.err);
  const spec = (id: string): string => JSON.stringify((JSON.parse(r.out) as { data: { tasks: Array<{ id: string; spec: unknown }> } }).data.tasks.find((x) => x.id === id)?.spec);
  assert.equal(spec("a-1"), '{"id":"alpha","title":"Alpha thing","phase":2,"epic":"epic/alpha","issue":null}');
  assert.equal(spec("b-1"), '{"id":"beta","title":"Beta \\"quoted\\"","phase":null,"epic":null,"issue":null}');
  assert.equal(spec("c-1"), '{"id":"gamma","title":null,"phase":1,"epic":null,"issue":null}');
  // d-1 (no link), e-1 (two specs) and f-1 (no task.md line): null.
  for (const id of ["d-1", "e-1", "f-1"]) assert.equal(spec(id), "null", id);

  // Four tasks that name specs cost what four that name none cost.
  const cost = taskProject(t);
  writeFile(cost, ".ai/specs/alpha/spec.md", "# Alpha\n");
  writeFile(cost, ".ai/specs/alpha/roadmap.md", "Epic: epic/alpha\n");
  liveTasks(cost, "base", 2);
  liveTasks(cost, "plain", 4);
  const plain = await calls(cost, ["task", "list", "--all", "--json"]);
  for (let i = 1; i <= 4; i++) writeFile(cost, `.ai/workspace/tasks/plain-${i}/task.md`, `# l-${i}\n\nSpec: .ai/specs/alpha/ — Phase ${i}\n`);
  assert.equal(await calls(cost, ["task", "list", "--all", "--json"]), plain);
});

/** The three global documents a context needs. */
function globals(dir: string): void {
  for (const g of ["GLOSSARY.md", "ARCHITECTURE.md", "RULES.md"]) writeFile(dir, `.ai/knowledge/${g}`, `# ${g}\n`);
}

/** Documents with a front matter, `from`..`to`, in `dir`. */
function knowledgeDocs(dir: string, sub: string, from: number, to: number, front: (i: number) => string): void {
  for (let i = from; i <= to; i++) writeFile(dir, `.ai/knowledge/${sub}/d${i}.md`, front(i));
}

test("jig context makes no call per document it does not select, and none for the source a stub names", async (t) => {
  const dir = taskProject(t);
  globals(dir);
  const argv = ["context", "--no-task", "--files", "README.md", "--format", "paths"];
  const doc = (i: number): string => `---\nid: feature-d${i}\ntype: feature\nstatus: active\ndomains:\n  - nothing-asked\npaths:\n  - "elsewhere/${i}/**"\n  - "other/${i}/*.sh"\n---\n`;
  knowledgeDocs(dir, "features", 1, 2, doc);
  const two = await calls(dir, argv);
  knowledgeDocs(dir, "features", 3, 6, doc);
  const six = await calls(dir, argv);
  knowledgeDocs(dir, "features", 7, 10, doc);
  const ten = await calls(dir, argv);
  assert.deepEqual([six, ten], [two, two], "calls for 2, 6 and 10 documents");

  // A stub costs what any document selected or listed costs, the guard on its source adding nothing.
  const stubs = taskProject(t);
  globals(stubs);
  const listed = ["context", "--no-task", "--domains", "listed", "--files", "README.md", "--format", "paths"];
  const catalog = ["context", "resolve", "--no-task", "--catalog", "--domains", "listed", "--files", "README.md"];
  for (let j = 1; j <= 4; j++) writeFile(stubs, `.ai/knowledge/features/p${j}.md`, `---\nid: feature-p${j}\ntype: feature\nstatus: active\ndomains:\n  - listed\n---\n# P${j}\n`);
  const plainSel = await calls(stubs, listed);
  const plainCat = await calls(stubs, catalog);
  for (let j = 1; j <= 4; j++) {
    writeFile(stubs, `docs/l${j}.md`, `listed ${j}\n`);
    writeFile(stubs, `.ai/knowledge/sources/l${j}.md`, `---\nid: convention-l${j}\ntype: convention\nstatus: active\nsource: docs/l${j}.md\ndomains:\n  - listed\n---\n`);
    fs.rmSync(path.join(stubs, ".ai", "knowledge", "features", `p${j}.md`));
  }
  assert.equal(await calls(stubs, listed), plainSel, "four selected stubs against four documents");
  assert.equal(await calls(stubs, catalog), plainCat, "four stubs in the catalog against four documents");
  assert.ok((await ok(stubs, listed)).includes("docs/l4.md"));
  assert.ok((await ok(stubs, catalog)).includes("catalog:   docs/l4.md  [convention-l4] (no summary)"));
});

test("status makes no call per knowledge document, and the sources of stubs are hashed in one go", async (t) => {
  const dir = taskProject(t);
  const doc = (i: number): string => `---\nid: feature-s${i}\ntype: feature\nstatus: active\n---\n# S${i}\n`;
  knowledgeDocs(dir, "features", 1, 2, doc);
  const two = await calls(dir, ["status"]);
  knowledgeDocs(dir, "features", 3, 6, doc);
  const six = await calls(dir, ["status"]);
  knowledgeDocs(dir, "features", 7, 10, doc);
  const ten = await calls(dir, ["status"]);
  assert.deepEqual([six, ten], [two, two], "calls for 2, 6 and 10 documents");

  // Stubs linking a source take the other road: the recorded source_hash read, every source hashed. Each batch holds one
  // whose hash is recorded and current, one changed since and two never recorded.
  const stub = (i: number): void => {
    writeFile(dir, `docs/s${i}.md`, `source ${i}\n`);
    const hash = i % 4 === 1 ? `source_hash: ${git(dir, "hash-object", path.join(dir, "docs", `s${i}.md`)).trim()}\n` : i % 4 === 2 ? "source_hash: 0000000000000000000000000000000000000000\n" : "";
    writeFile(dir, `.ai/knowledge/sources/s${i}.md`, `---\nid: convention-s${i}\ntype: convention\nstatus: active\nsource: docs/s${i}.md\n${hash}---\n`);
  };
  for (let i = 11; i <= 14; i++) stub(i);
  const four = await calls(dir, ["status"]);
  for (let i = 15; i <= 18; i++) stub(i);
  const eight = await calls(dir, ["status"]);
  const sources = await ok(dir, ["knowledge", "sources"]);
  assert.ok(sources.includes("ok          .ai/knowledge/sources/s17.md"), sources);
  assert.ok(sources.includes("changed     .ai/knowledge/sources/s18.md"), sources);
  assert.ok(sources.includes("unrecorded  .ai/knowledge/sources/s16.md"), sources);
  assert.equal(eight, four, "four more stubs, the same calls");
});

test("task current makes no call per task, however many are closed or paused on its branch", async (t) => {
  const dir = taskProject(t);
  const branch = git(dir, "symbolic-ref", "--short", "HEAD").trim();
  fixtureTask(dir, "here", branch, "active", { class: "T1" });
  liveTasks(dir, "lean", 2);
  const two = await calls(dir, ["task", "current"]);
  liveTasks(dir, "more", 4);
  const six = await calls(dir, ["task", "current"]);
  // Tasks whose branch is this one but which are closed or paused: read further than the others, and still none of them a call.
  fixtureTask(dir, "done-1", branch, "consolidated");
  fixtureTask(dir, "done-2", branch, "abandoned");
  fixtureTask(dir, "held-1", branch, "active", { paused: "true" });
  fixtureTask(dir, "held-2", branch, "ready", { paused: "true" });
  const ten = await calls(dir, ["task", "current"]);
  assert.deepEqual([six, ten], [two, two]);
  assert.equal((await ok(dir, ["task", "current"])).trimEnd(), "here");
});

test("queue next makes no call per task outside the queue, the paused ones included, and counts them", async (t) => {
  const dir = taskProject(t);
  liveTasks(dir, "lean", 2);
  const two = await calls(dir, ["queue", "next"]);
  liveTasks(dir, "more", 4);
  const six = await calls(dir, ["queue", "next"]);
  liveTasks(dir, "rich", 4, { paused: "true", issue: "X-1", route_depth: "lean" });
  const ten = await calls(dir, ["queue", "next"]);
  assert.deepEqual([six, ten], [two, two]);
  // Counted as before: six live tasks outside the queue, the paused ones not.
  assert.ok((await ok(dir, ["queue", "next"])).includes("not queued: 6 tasks"));
});

// --- the staging flow adds one answer for the whole listing ---------------------------------------------------------------

/** The staging project with no task of its own filed: the five branches stay, as `rm -rf .ai/workspace/tasks/*` left them. */
function bareStaging(t: T): Park {
  const p = new Park(t);
  fs.rmSync(p.file(".ai/workspace/tasks"), { recursive: true, force: true });
  p.writeCache("");
  return p;
}

/** Calls of `jig <argv>` on the project, the first (uncounted) run made before. */
const pcalls = (p: Park, argv: readonly string[]): Promise<number> => calls(p.dir, argv, { env: p.env, forge: p.forge });

/**
 * What the staging flow adds to a read of `argv`, counted for the tasks `fill(1..2)` and again once `fill(3..6)` is added:
 * the calls on the staging flow less those on the direct one, which must not grow with the tasks.
 */
async function stagingAdds(p: Park, argv: readonly string[], fill: (i: number) => void): Promise<number[]> {
  for (const i of [1, 2]) fill(i);
  p.cfg("git.flow", "staging");
  const stagedTwo = await pcalls(p, argv);
  p.cfg("git.flow", "direct");
  const directTwo = await pcalls(p, argv);
  for (const i of [3, 4, 5, 6]) fill(i);
  const directSix = await pcalls(p, argv);
  p.cfg("git.flow", "staging");
  const stagedSix = await pcalls(p, argv);
  return [stagedTwo - directTwo, stagedSix - directSix];
}

test("on the staging flow the staging state of every task is one answer: more started tasks cost no more calls than on the direct flow", async (t) => {
  const p = bareStaging(t);
  const [two, six] = await stagingAdds(p, ["task", "list", "--all", "--json"], (i) => {
    // Both kinds from the start: what is not on staging is also looked for by content, a fixed cost the tasks must not grow.
    p.git("branch", "-q", `task/s-${i}`, i % 2 === 1 ? "task/on" : "task/behind");
    fixtureTask(p.dir, `s-${i}`, `task/s-${i}`, "active", { class: "T2" });
  });
  assert.equal(six, two);
  const out = (await p.jig("task", "list", "--json")).out;
  assert.ok(out.includes('"id":"s-6"'));
  assert.ok(out.includes('"staging":"behind"'));
});

test("the close of a ready task on the staging flow is judged per task from what the listing read once: merged and pushed tasks cost no more calls than on the direct flow, and the table withholds both in the command's words", async (t) => {
  const p = bareStaging(t);
  // Odd n has a staging pull request that merged and a branch the staging branch lacks; even n is pushed with no pull request.
  const [two, six] = await stagingAdds(p, ["task", "list", "--all", "--json"], (n) => {
    p.git("branch", "-q", `task/c-${n}`, "task/never");
    if (n % 2 === 1) {
      fixtureTask(p.dir, `c-${n}`, `task/c-${n}`, "ready", { class: "T2", knowledge_consolidated: "true", pr_url: `https://forge.test/pr/${n}` });
      p.cache(`task/c-${n}`, "staging", "merged", `https://forge.test/pr/${n}`);
    } else {
      p.git("push", "-q", "origin", `task/c-${n}`);
      fixtureTask(p.dir, `c-${n}`, `task/c-${n}`, "ready", { class: "T2", knowledge_consolidated: "true" });
    }
  });
  assert.equal(six, two);
  // Not vacuous: on the staging flow the table withholds both kinds of close, and the direct flow offers one.
  assert.deepEqual(await p.closeAction("c-1"), withheld("c-1", waitFor("c-1")));
  assert.deepEqual(
    await p.closeAction("c-6"),
    withheld("c-6", "task set: c-6 is pushed and not in main yet: once it lands on staging, prepare for prod, then close it once the promotion merged"),
  );
  p.cfg("git.flow", "direct");
  assert.equal((await p.closeAction("c-6")).offered, offered("c-6").offered);
});

test("the land row of a task with a pull request into staging is judged from what the listing already read: more such tasks cost no more calls than on the direct flow", async (t) => {
  const p = bareStaging(t);
  const [two, six] = await stagingAdds(p, ["task", "list", "--all", "--json"], (n) => {
    p.git("branch", "-q", `task/l-${n}`, "task/on");
    fixtureTask(p.dir, `l-${n}`, `task/l-${n}`, "ready", { class: "T2", knowledge_consolidated: "true", pr_url: `https://forge.test/pr/${n}` });
    p.cache(`task/l-${n}`, "staging", "open", `https://forge.test/pr/${n}`);
  });
  assert.equal(six, two);
  // Not vacuous: on the staging flow the row ran its gates to the end.
  const out = (await p.jig("task", "list", "--all", "--json")).out;
  assert.ok(out.includes('{"id":"land","command":"jig task land l-6 --by human","offered":true,"reason":null}'));
});

test("the land row replays the ship gates' refusal in its own words, and withholds itself when they refuse", async (t) => {
  const p = bareStaging(t);
  p.git("branch", "-q", "task/g-1", "task/on");
  fixtureTask(p.dir, "g-1", "task/g-1", "ready", { class: "T2", knowledge_consolidated: "true", pr_url: "https://forge.test/pr/1" });
  p.cache("task/g-1", "staging", "open", "https://forge.test/pr/1");
  assert.equal((await p.jig("task", "finding", "add", "g-1", "--severity", "P1", "--where", "-", "--summary", "open after consolidation")).code, 0);
  const l = await p.jig("task", "list", "--all", "--json");
  assert.equal(l.code, 0, l.err);
  assert.ok(l.out.includes('"id":"land","command":"jig task land g-1 --by human","offered":false,"reason":"task land: '));
  assert.ok(l.out.includes("1 blocking finding (F1 P1 open -)"));
  const r = await p.jig("task", "land", "g-1", "--by", "human");
  assert.equal(r.code, 1);
  assert.ok((r.out + r.err).includes("1 blocking finding (F1 P1 open -)"), r.out + r.err);
});

test("the pull-request items of status --json carry the action rows, and what those read of git is one answer for the items", async (t) => {
  const p = bareStaging(t);
  const [two, six] = await stagingAdds(p, ["status", "--json"], (n) => {
    p.git("branch", "-q", `task/i-${n}`, "task/never");
    fixtureTask(p.dir, `i-${n}`, `task/i-${n}`, "ready", { class: "T2", knowledge_consolidated: "true", pr_url: `https://forge.test/pr/${n}` });
    p.cache(`task/i-${n}`, "staging", "open", `https://forge.test/pr/${n}`, "approved");
  });
  assert.equal(six, two);
  // Not vacuous: the items are there, with the land row.
  const r = await p.jig("status", "--json");
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes('"kind":"pull-request-waiting","subject":{"type":"task","id":"i-6"}'));
  assert.ok(r.out.includes('{"id":"land","command":"jig task land i-6 --by human","offered":'));
});

test("parking is read for ready tasks only, once per listing: task list --json, task list and status cost no more calls for more ready tasks, parked or resumed, than on the direct flow", async (t) => {
  const p = bareStaging(t);
  // r-3 to r-6 come later; their pull requests are approved, so the parked ones among them are landings.
  p.writeCache(
    `task/r-2\tstaging\topen\t-\t2026-11-12T10:00:00Z\t-\thttps://forge.test/pr/2\tmergeable\t-\t-\n${[3, 4, 5, 6]
      .map((i) => `task/r-${i}\tstaging\topen\t-\t2026-11-12T10:00:00Z\t-\thttps://forge.test/pr/${i}\tmergeable\tapproved\t-\n`)
      .join("")}`,
  );
  const ready = (id: string, branch: string, extra: Record<string, string> = {}): void => fixtureTask(p.dir, id, branch, "ready", { class: "T2", ...extra });
  for (const i of [1, 2]) {
    // r-2 is not on staging by ancestry: what is not on it is also looked for by content, a fixed cost the tasks must not grow.
    p.git("branch", "-q", `task/r-${i}`, i === 1 ? "task/on" : "task/behind");
    ready(`r-${i}`, `task/r-${i}`, { pr_url: `https://forge.test/pr/${i}` });
  }
  for (const i of [3, 4, 5, 6]) p.git("branch", "-q", `task/r-${i}`, "task/behind");
  for (const argv of [["task", "list", "--all", "--json"], ["task", "list"], ["status"]]) {
    p.cfg("git.flow", "staging");
    const stagedTwo = await pcalls(p, argv);
    p.cfg("git.flow", "direct");
    const directTwo = await pcalls(p, argv);
    for (const i of [3, 4, 5, 6]) ready(`r-${i}`, `task/r-${i}`, { pr_url: `https://forge.test/pr/${i}` });
    ready("r-7", "task/on", { park_resumed_at: "2026-11-12T10:00:00Z" });
    const directSix = await pcalls(p, argv);
    p.cfg("git.flow", "staging");
    const stagedSix = await pcalls(p, argv);
    for (const id of ["r-3", "r-4", "r-5", "r-6", "r-7"]) fs.rmSync(p.file(`.ai/workspace/tasks/${id}`), { recursive: true, force: true });
    // Four more ready tasks may cost what they cost on the direct flow, and not one call more.
    assert.ok(stagedSix - stagedTwo <= directSix - directTwo, `${argv.join(" ")}: ${stagedSix - stagedTwo} more calls on the staging flow, ${directSix - directTwo} on direct`);
  }
  for (const i of [3, 4, 5, 6]) ready(`r-${i}`, `task/r-${i}`, { pr_url: `https://forge.test/pr/${i}` });
  const r = await p.jig("task", "list", "--json");
  assert.ok(r.out.includes('"id":"r-1"'));
  assert.ok(r.out.includes('"parked":{"reason":"signal","hint":null,"review":null}'));
  assert.ok(r.out.includes('"parked":{"reason":"review","hint":"landing","review":{"state":"approved","waiting_for":[]}}'));
});

// --- upgrade --dry-run in link mode ---------------------------------------------------------------------------------------


/** A link-mode install of this checkout with `adapters`, committed; the number of links in place is what the tests vary. */
async function linked(t: T, adapters: string, profiles?: string): Promise<string> {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  git(dir, "commit", "-q", "--allow-empty", "-m", "init");
  const r = await jig(dir, ["init", "--from", bundledCheckout(), "--unreleased", "--link", "--adapters", adapters]);
  assert.equal(r.code, 0, r.err);
  if (profiles !== undefined) {
    const cfg = path.join(dir, ".ai", "config.yaml");
    fs.writeFileSync(cfg, fs.readFileSync(cfg, "utf8").replace(/^profiles:.*$/m, `profiles: [${profiles}]`));
    const u = await jig(dir, ["upgrade", "--unreleased", "--from", repoRoot]);
    assert.equal(u.code, 0, u.err);
  }
  return dir;
}

const dryRun = ["upgrade", "--dry-run", "--unreleased", "--from", repoRoot];

test("upgrade --dry-run makes as many process calls with more profile links and more skill links in place as with few", linkScene, async (t) => {
  // Profiles: each is one more link in place.
  const few = await linked(t, "claude", "generic, shell");
  const many = await linked(t, "claude", "generic, shell, php, node, python, go");
  assert.ok(fs.lstatSync(path.join(many, ".ai", "profiles", "go")).isSymbolicLink(), "the added profiles were linked");
  const fewCalls = await calls(few, dryRun);
  assert.ok(fewCalls > 0, "the dry run asks git something, so the count is not zero by accident");
  assert.equal(await calls(many, dryRun), fewCalls, "four more profile links");

  // Skills: every skill is a link per adapter, so a second adapter doubles the skill links in place.
  const one = await linked(t, "claude");
  const two = await linked(t, "claude,codex");
  const skills = (d: string, a: string): number => fs.readdirSync(path.join(d, a, "skills")).length;
  assert.ok(skills(two, ".codex") > 0 && skills(two, ".claude") === skills(one, ".claude"), "the second adapter's skills are linked");
  assert.equal(await calls(two, dryRun), await calls(one, dryRun), "a second adapter's skill links");
});
