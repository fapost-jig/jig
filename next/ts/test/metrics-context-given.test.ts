// What `jig context resolve` of a named task and stage named to be read is recorded for the task's metrics
// (core/metrics/context-given.ts), with a run on or off, and never changes what the resolve answers (convention-test-layers, layer 2).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixedClock } from "../src/core/clock.ts";
import { resolveContext } from "../src/core/context/resolve.ts";
import { resolveSelectors } from "../src/core/context/selectors.ts";
import { documentsGiven, givenLine } from "../src/core/metrics/context-given.ts";
import { metricsData, toJson } from "../src/core/metrics/report.ts";
import { readEvents, recordLines, storePath, withStore } from "../src/core/metrics/store.ts";
import { GLOBAL_DOCS } from "../src/core/storage/knowledge.ts";
import { taskAutopilot } from "../src/core/task/autopilot.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import type { CoreCtx, TestCtx } from "./kit.ts";
import { T0 } from "./metrics-helpers.ts";

const doc = (id: string, extra: string, body: string): string => `---\nid: ${id}\ntype: convention\nstatus: active\n${extra}---\n${body}`;
const A = doc("conv-a", 'paths:\n  - "a.ts"\n', "A rule about a.\n");
const B = doc("conv-b", 'paths:\n  - "b.ts"\n', "Another, longer rule about b.\n");
const SOURCE = "The rule itself, in the project's own file, much longer than the stub that links it.\n".repeat(5);

const base = repoOnce("metrics-context-given", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "forge: none\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  for (const g of GLOBAL_DOCS) writeFile(dir, `.ai/knowledge/${g}`, `# ${g}\n`);
  writeFile(dir, ".ai/knowledge/conventions/a.md", A);
  writeFile(dir, ".ai/knowledge/conventions/b.md", B);
  writeFile(dir, ".ai/knowledge/sources/rules.md", doc("source-rules", 'paths:\n  - "c.ts"\nsource: RULES-OF-C.md\n', ""));
  writeFile(dir, "RULES-OF-C.md", SOURCE);
  commitAll(dir, "init");
  return dir;
});

function addTask(dir: string, id: string, extra = ""): void {
  writeFile(dir, `.ai/workspace/tasks/${id}/state`, `task_id: ${id}\nclass: T1\nstatus: active\nbranch: main\ncreated_at: 2026-11-27\nupdated_at: 2026-11-27\n${extra}`);
  writeFile(dir, `.ai/workspace/tasks/${id}/task.md`, `# ${id}\n`);
}

function project(t: TestCtx): string {
  const dir = base(t);
  addTask(dir, "T-1");
  return dir;
}

const ctxAt = (dir: string, offset: number): CoreCtx => ({ ...coreCtx(dir), clock: fixedClock(T0 + offset) });

async function resolve(dir: string, offset: number, files: string, stage = "implement", task: string | null = "T-1") {
  const got = { out: "", err: "" };
  const io = { out: (s: string) => void (got.out += s), err: (s: string) => void (got.err += s) };
  const ctx = ctxAt(dir, offset);
  const s = await resolveSelectors(ctx, { task: task ?? "", noTask: task === null, stage, filesArg: files, filesStdin: false, domainsArg: "", topics: "", ids: "", catalog: false, all: false }, () => Promise.resolve(""), io);
  const code = await resolveContext(ctx, s, io);
  return { code, ...got };
}

const recorded = (dir: string) => readEvents(coreCtx(dir), "context_given");
const size = (dir: string, rel: string): number => fs.statSync(path.join(dir, rel)).size;
const global = (dir: string) => GLOBAL_DOCS.map((g) => ({ path: `.ai/knowledge/${g}`, bytes: size(dir, `.ai/knowledge/${g}`) }));

async function given(dir: string): Promise<{ value: unknown; missing: Record<string, string> }> {
  const data = JSON.parse(toJson(await metricsData(coreCtx(dir), { task: "T-1", since: undefined }))) as { tasks: Array<Record<string, unknown>> };
  return { value: data.tasks[0]?.["context_given"], missing: data.tasks[0]?.["missing"] as Record<string, string> };
}

const sorted = (docs: Array<{ path: string; bytes: number }>) => [...docs].sort((x, y) => (x.path < y.path ? -1 : 1));

test("a resolve records the documents it named with their sizes, a stub by its source; the same again adds nothing, other files add theirs", async (t) => {
  const dir = project(t);
  const first = await resolve(dir, 0, "a.ts");
  assert.equal(first.code, 0, first.err);
  const a = [...global(dir), { path: ".ai/knowledge/conventions/a.md", bytes: size(dir, ".ai/knowledge/conventions/a.md") }];
  assert.deepEqual(recorded(dir).map((e) => [e.task, e.data["stage"], sorted(e.data["documents"] as never)]), [["T-1", "implement", sorted(a)]]);
  const again = await resolve(dir, 10, "a.ts");
  assert.deepEqual([again.code, again.out, again.err, recorded(dir).length], [0, first.out, "", 1]);
  await resolve(dir, 20, "c.ts");
  const stub = (recorded(dir)[1]?.data["documents"] as Array<{ path: string; bytes: number }>).find((d) => d.path === "RULES-OF-C.md");
  assert.equal(stub?.bytes, SOURCE.length);
  const total = [...a, { path: "RULES-OF-C.md", bytes: SOURCE.length }].reduce((n, d) => n + d.bytes, 0);
  assert.deepEqual((await given(dir)).value, [{ stage: "implement", documents: 5, bytes: total }]);
  // A document that grew: the later size counts.
  fs.appendFileSync(path.join(dir, ".ai/knowledge/conventions/a.md"), "more\n");
  await resolve(dir, 30, "a.ts");
  assert.deepEqual((await given(dir)).value, [{ stage: "implement", documents: 5, bytes: total + 5 }]);
});

// A stub whose source is gone stops the resolve itself, so a document without a size is one removed between the two reads.
test("a document that cannot be read is no size of zero: the stage's bytes are null, and the reason names it", async (t) => {
  const dir = project(t);
  const documents = documentsGiven(coreCtx(dir), ["gone.md", ".ai/knowledge/conventions/a.md", "gone.md"]);
  assert.deepEqual(documents, [{ path: ".ai/knowledge/conventions/a.md", bytes: size(dir, ".ai/knowledge/conventions/a.md") }, { path: "gone.md", bytes: null }]);
  recordLines(coreCtx(dir), [givenLine("T-1", "implement", documents)]);
  const got = await given(dir);
  assert.deepEqual(got.value, [{ stage: "implement", documents: 2, bytes: null }]);
  assert.match(got.missing["context_given.bytes"] ?? "", /gone\.md/);
});

test("recorded with a run on, stopped or taken over; not after the run's own end, without a task or a stage, or when paused", async (t) => {
  const dir = project(t);
  const autopilot = async (d: string, offset: number, ...args: string[]): Promise<void> => {
    assert.equal(await taskAutopilot(() => Promise.resolve(ctxAt(d, offset)), ["T-1", ...args], { out: () => {}, err: () => {} }), 0);
  };
  await autopilot(dir, 0, "start");
  await resolve(dir, 10, "a.ts");
  await autopilot(dir, 20, "stop", "--reason", "a person is needed");
  await resolve(dir, 30, "a.ts", "review");
  await autopilot(dir, 40, "handover", "--by", "human", "--answer", "mine now");
  await resolve(dir, 50, "a.ts", "verify");
  assert.deepEqual(recorded(dir).map((e) => e.data["stage"]), ["implement", "review", "verify"]);

  const ended = project(t);
  await autopilot(ended, 0, "start");
  await autopilot(ended, 10, "end", "--reason", "done");
  await resolve(ended, 20, "a.ts", "consolidate");
  await resolve(ended, 30, "a.ts", "");
  await resolve(ended, 40, "a.ts", "implement", null);
  assert.deepEqual(recorded(ended), []);

  const paused = project(t);
  writeFile(paused, ".ai/runtime/queue", "# jig queue 1 — x\nitem\ttask:T-1\t-\t100\t-\nrequest\ttask:T-1\tpause\t2026-11-27T14:00:00Z\twhy\n");
  assert.equal((await resolve(paused, 0, "a.ts")).code, 4);
  assert.deepEqual(recorded(paused), []);
});

test("a store that cannot be written costs one line on stderr and changes neither the answer nor the status, with a run or without", async (t) => {
  const dir = project(t);
  const clean = await resolve(project(t), 0, "a.ts");
  fs.mkdirSync(path.dirname(storePath({ root: dir })), { recursive: true });
  fs.writeFileSync(storePath({ root: dir }), "this is not a database, and it is longer than a header would need to be to be one".repeat(20));
  const broken = await resolve(dir, 0, "a.ts");
  assert.deepEqual([broken.code, broken.out], [0, clean.out]);
  assert.match(broken.err, /^jig: metrics: could not write \.ai\/runtime\/jig\.db: [^\n]*\n$/);
  // The second stage of a task with no run closes a stretch: the mark and what was given are one write, one line.
  const next = await resolve(dir, 100, "a.ts", "review");
  assert.equal(next.code, 0);
  assert.equal(next.err.split("\n").length, 2, next.err);

  const newer = project(t);
  await resolve(newer, 0, "a.ts");
  withStore(coreCtx(newer), (db) => db.exec("PRAGMA user_version = 2"));
  const refused = await resolve(newer, 10, "b.ts");
  assert.deepEqual([refused.code, refused.err], [0, "jig: metrics: could not write .ai/runtime/jig.db: it has schema 2; this Jig writes up to 1\n"]);
});

test("two resolves side by side both answer and both are recorded", async (t) => {
  const dir = project(t);
  addTask(dir, "T-2");
  const [one, two] = await Promise.all([resolve(dir, 0, "a.ts"), resolve(dir, 0, "b.ts", "implement", "T-2")]);
  assert.deepEqual([one.code, two.code, one.err, two.err], [0, 0, "", ""]);
  assert.deepEqual(recorded(dir).map((e) => e.task).sort(), ["T-1", "T-2"]);
});
