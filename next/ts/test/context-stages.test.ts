// The stage a `jig context resolve --stage <s>` enters: what a stage promotes from the catalog, what its `requires`
// closure brings in at any stage, what a stage never hides, the hash ledger of `pending` and `guard` per stage, the
// calls that fail with no task, the proposed and rejected documents, the taskless form, the argument checks; and the
// documents that are `load: stage` (required at their stage and nowhere else).
//
// Moved from tests/context.t.sh (task bash-tests-to-ts-7): sdd_* and stage_only_*. Rests on ADR-0014 (the context
// command), ADR-0016 (a proposed document is invisible) and ADR-0004 (frontmatter). The process runner is the fake
// git of context-helpers.ts; the files of the project are real.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { doc, jigContext, knowledgeProject, task } from "./context-helpers.ts";
import { stageProject } from "./context-stub-helpers.ts";
import { labelled } from "./context-project-helpers.ts";

const resolve = (dir: string, args: string[]): ReturnType<typeof jigContext> => jigContext(dir, ["resolve", ...args], {}, "");
const files = ["--files", "-"];

test("a stage promotes only the catalog it enters, and a document it requires comes in with its requirer", async (t) => {
  const dir = stageProject(t);
  const entered = await resolve(dir, ["--task", "stage-task", "--stage", "implement", ...files]);
  assert.equal(entered.code, 0, entered.err);
  assert.ok(labelled(entered.out, "required").some((l) => l.includes("features/staged.md  (stage: implement; domain: payments)")), entered.out);
  assert.ok(labelled(entered.out, "required").some((l) => l.includes("features/dependency.md  (requires: feature-staged)")), entered.out);
  for (const args of [
    ["--task", "stage-task", "--stage", "design", ...files],
    ["--no-task", "--stage", "implement", "--domains", "other", ...files],
    ["--no-task", "--stage", "implement", ...files],
  ]) {
    const r = await resolve(dir, args);
    assert.equal(r.code, 0, r.err);
    assert.doesNotMatch(r.out, /features\/staged\.md/, args.join(" "));
  }
});

test("a requires closure brings a stage-only document at any stage", async (t) => {
  const dir = stageProject(t);
  doc(dir, "features/consolidation-only.md", {
    id: "feature-consolidation-only",
    type: "feature",
    status: "active",
    domains: "[]",
    paths: "[]",
    load: "stage",
    stages: "[consolidate]",
    summary: "Consolidation-only guidance.",
  });
  doc(dir, "features/staged.md", {
    id: "feature-staged",
    type: "feature",
    status: "active",
    domains: "[payments]",
    load: "matched",
    stages: "[implement]",
    requires: "[feature-dependency, feature-consolidation-only]",
  });
  const r = await resolve(dir, ["--task", "stage-task", "--stage", "implement", ...files]);
  assert.equal(r.code, 0, r.err);
  assert.ok(labelled(r.out, "required").includes("required:  .ai/knowledge/features/consolidation-only.md  (requires: feature-staged)"), r.out);
});

test("a stage never hides a document selected by path, topic, load always, load domain or an explicit id", async (t) => {
  const dir = stageProject(t);
  doc(dir, "features/binding.md", { id: "feature-binding", type: "feature", status: "active", paths: "[bound.txt]", topics: "[money]", stages: "[verify]" });
  const byPath = await resolve(dir, ["--task", "stage-task", "--stage", "design", "--files", "bound.txt"]);
  assert.match(byPath.out, /binding\.md {2}\(paths: bound\.txt\)/);
  const byTopic = await resolve(dir, ["--task", "stage-task", "--stage", "design", "--topics", "money", ...files]);
  assert.match(byTopic.out, /binding\.md {2}\(topics: money\)/);
  const byId = await resolve(dir, ["--task", "stage-task", "--stage", "design", "--ids", "feature-staged", ...files]);
  assert.match(byId.out, /staged\.md {2}\(id: feature-staged\)/);
  doc(dir, "features/always.md", { id: "feature-always", type: "feature", status: "active", load: "always", stages: "[verify]" });
  doc(dir, "features/domain.md", { id: "feature-domain", type: "feature", status: "active", load: "domain", domains: "[payments]", stages: "[verify]" });
  const both = await resolve(dir, ["--task", "stage-task", "--stage", "design", ...files]);
  assert.match(both.out, /always\.md {2}\(load: always\)/);
  assert.match(both.out, /features\/domain\.md/);
});

test("the guard and pending follow the stage: a stage's own documents are owed there, and a changed one alone is pending", async (t) => {
  const dir = stageProject(t);
  const run = (sub: string, stage: string): ReturnType<typeof jigContext> => jigContext(dir, [sub, "--task", "stage-task", "--stage", stage, ...files], {}, "");
  const g = [".ai/knowledge/GLOSSARY.md", ".ai/knowledge/ARCHITECTURE.md", ".ai/knowledge/RULES.md"];
  for (const f of g) assert.equal((await jigContext(dir, ["acknowledge", "--task", "stage-task", "--files", f])).code, 0);
  assert.equal((await run("guard", "design")).code, 0);
  const owed = await run("guard", "implement");
  assert.equal(owed.code, 1);
  assert.match(owed.err, /features\/staged\.md/);
  const ack = await jigContext(dir, ["acknowledge", "--task", "stage-task", "--files", ".ai/knowledge/features/staged.md,.ai/knowledge/features/dependency.md"]);
  assert.equal(ack.code, 0, ack.err);
  assert.equal((await run("guard", "implement")).code, 0);
  fs.appendFileSync(path.join(dir, ".ai/knowledge/features/staged.md"), "changed\n");
  assert.equal((await run("pending", "implement")).out, ".ai/knowledge/features/staged.md\n");
});

test("a missing dependency, an unknown id or a missing global fails resolve, pending and guard, with no task too", async (t) => {
  const dir = stageProject(t);
  fs.rmSync(path.join(dir, ".ai/knowledge/features/dependency.md"));
  for (const sub of ["resolve", "pending", "guard"]) {
    const dep = await jigContext(dir, [sub, "--no-task", "--stage", "implement", "--domains", "payments", ...files]);
    assert.equal(dep.code, 1, sub);
    assert.match(dep.err, /requires unknown or inactive document: feature-dependency/, sub);
    const id = await jigContext(dir, [sub, "--no-task", "--ids", "no-such-id", ...files]);
    assert.equal(id.code, 1, sub);
    assert.equal(id.err, "jig: error: context: no active document with id: no-such-id\n", sub);
  }
  fs.rmSync(path.join(dir, ".ai/knowledge/RULES.md"));
  for (const sub of ["resolve", "pending", "guard"]) {
    const r = await jigContext(dir, [sub, "--no-task", ...files]);
    assert.deepEqual([r.code, r.err], [1, "jig: error: context: missing or unreadable mandatory global: .ai/knowledge/RULES.md; restore project knowledge\n"], sub);
  }
});

test("a proposed or rejected document is neither selected nor in the catalog", async (t) => {
  const dir = stageProject(t);
  for (const status of ["proposed", "rejected"]) {
    doc(dir, "features/staged.md", { id: "feature-staged", type: "feature", status, domains: "[payments]", load: "matched", stages: "[implement]" });
    const r = await resolve(dir, ["--task", "stage-task", "--stage", "implement", "--catalog", ...files]);
    assert.equal(r.code, 0, r.err);
    assert.doesNotMatch(r.out, /features\/staged\.md/, status);
  }
});

test("a taskless call ignores every task, however many are filed, and changes none", async (t) => {
  const dir = stageProject(t);
  const stateFile = path.join(dir, ".ai/workspace/tasks/stage-task/state");
  const before = fs.readFileSync(stateFile, "utf8");
  const stage = await resolve(dir, ["--no-task", "--stage", "implement", ...files]);
  assert.equal(stage.code, 0, stage.err);
  assert.doesNotMatch(stage.out, /workspace:|features\/staged\.md/);
  task(dir, "another", { status: "active", branch: "main" });
  const second = await resolve(dir, ["--no-task", ...files]);
  assert.equal(second.code, 0, second.err);
  assert.doesNotMatch(second.out + second.err, /multiple|stage-task/);
  const plain = await jigContext(dir, ["--no-task", ...files]);
  assert.equal(plain.code, 0);
  assert.doesNotMatch(plain.out, /workspace:/);
  const guard = await jigContext(dir, ["guard", "--no-task", ...files]);
  assert.equal(guard.out, "context guard: no task workspace; nothing tracked\n");
  assert.equal(fs.readFileSync(stateFile, "utf8"), before);
});

test("the stage and the task selectors are checked, in either order", async (t) => {
  const dir = stageProject(t);
  const fails = async (args: string[], message: string): Promise<void> => {
    const r = await jigContext(dir, args);
    assert.deepEqual([r.code, r.out, r.err], [1, "", `jig: error: ${message}\n`], args.join(" "));
  };
  await fails(["resolve", "--stage", "nonsense"], "context: invalid stage: nonsense");
  await fails(["resolve", "--stage"], "context: --stage requires a value");
  await fails(["--stage", "implement"], "context: --stage requires the progressive form; use jig context resolve");
  await fails(["resolve", "--no-task", "--task", "stage-task"], "context: --task conflicts with --no-task");
  await fails(["--task", "stage-task", "--no-task"], "context: --task conflicts with --no-task");
});

// --- load: stage — required at its stage and nowhere else ------------------------

function stageOnly(t: { after(fn: () => void): void }): string {
  const dir = knowledgeProject(t);
  task(dir, "so-task", { status: "active", branch: "elsewhere", class: "T3", domains: "payments" });
  doc(dir, "conventions/published-docs.md", {
    id: "convention-published-docs-updates",
    type: "convention",
    status: "active",
    domains: "[]",
    paths: "[]",
    load: "stage",
    stages: "[consolidate]",
    summary: "Published docs follow the release.",
  });
  return dir;
}

test("a stage-only document is required at its stage, with a task or without, and absent at any other stage, the catalog included", async (t) => {
  const dir = stageOnly(t);
  const at = await resolve(dir, ["--task", "so-task", "--stage", "consolidate", ...files]);
  assert.equal(at.code, 0, at.err);
  assert.deepEqual(labelled(at.out, "required"), ["required:  .ai/knowledge/conventions/published-docs.md  (load: stage; stage: consolidate)"]);
  const taskless = await resolve(dir, ["--no-task", "--stage", "consolidate", ...files]);
  assert.match(taskless.out, /published-docs\.md/);
  assert.doesNotMatch((await resolve(dir, ["--task", "so-task", "--stage", "implement", "--catalog", ...files])).out, /published-docs\.md/);
  assert.doesNotMatch((await resolve(dir, ["--task", "so-task", "--catalog", ...files])).out, /published-docs\.md/);
});

test("a stage-only document ignores its paths, domains and topics, is selected by id, and the stateless form never lists it", async (t) => {
  const dir = stageOnly(t);
  doc(dir, "conventions/bound.md", {
    id: "convention-bound",
    type: "convention",
    status: "active",
    domains: "[payments]",
    paths: "[bound.txt]",
    topics: "[money]",
    load: "stage",
    stages: "[verify]",
  });
  const early = await resolve(dir, ["--task", "so-task", "--stage", "design", "--files", "bound.txt", "--topics", "money"]);
  assert.doesNotMatch(early.out, /conventions\/bound\.md/);
  assert.match((await resolve(dir, ["--task", "so-task", "--stage", "verify", ...files])).out, /conventions\/bound\.md/);
  const byId = await resolve(dir, ["--task", "so-task", "--stage", "implement", "--ids", "convention-published-docs-updates", ...files]);
  assert.ok(labelled(byId.out, "required").includes("required:  .ai/knowledge/conventions/published-docs.md  (id: convention-published-docs-updates)"), byId.out);
  const stateless = await jigContext(dir, ["--files", "bound.txt", "--domains", "payments"]);
  assert.equal(stateless.code, 0, stateless.err);
  assert.doesNotMatch(stateless.out, /conventions\/bound\.md/);
});

test("the guard fails on a stage-only document until it is acknowledged, and the second resolve is served from the cache", async (t) => {
  const dir = stageOnly(t);
  for (const g of ["GLOSSARY", "ARCHITECTURE", "RULES"]) await jigContext(dir, ["acknowledge", "--task", "so-task", "--files", `.ai/knowledge/${g}.md`]);
  const guard = (): ReturnType<typeof jigContext> => jigContext(dir, ["guard", "--task", "so-task", "--stage", "consolidate", ...files], {}, "");
  const owed = await guard();
  assert.equal(owed.code, 1);
  assert.match(owed.err, /published-docs\.md/);
  await jigContext(dir, ["acknowledge", "--task", "so-task", "--files", ".ai/knowledge/conventions/published-docs.md"]);
  assert.equal((await guard()).code, 0);
  const first = await resolve(dir, ["--task", "so-task", "--stage", "consolidate", ...files]);
  const cache = path.join(dir, ".ai/workspace/tasks/so-task/context-cache");
  assert.ok(fs.existsSync(cache));
  // a cache that still matches is served: poison its rows and see them come back
  const text = fs.readFileSync(cache, "utf8");
  assert.match(text, /published-docs\.md\tload: stage; stage: consolidate\n/);
  fs.writeFileSync(cache, text.replace("stage: consolidate\n", "stage: cached\n"));
  const second = await resolve(dir, ["--task", "so-task", "--stage", "consolidate", ...files]);
  assert.equal(second.code, 0, second.err);
  assert.deepEqual(labelled(first.out, "required"), ["required:  .ai/knowledge/conventions/published-docs.md  (load: stage; stage: consolidate)"]);
  assert.deepEqual(labelled(second.out, "required"), ["required:  .ai/knowledge/conventions/published-docs.md  (load: stage; stage: cached)"]);
  assert.match(second.out, /published-docs\.md/);
});
