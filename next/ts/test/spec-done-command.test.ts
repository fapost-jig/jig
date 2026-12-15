// `jig spec done <task-id>`: check the roadmap items that name a task linked to a spec, in the checkout, before the commit.
// Moved from v0.51.2 tests/spec.t.sh (task bash-tests-to-ts-4).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { both, head, plainRepo } from "./fixture-helpers.ts";
import { fileTask, spec, specProject } from "./spec-cmd-helpers.ts";
import { git, ok, readFile, writeFile } from "./task-helpers.ts";

const ROADMAP = ".ai/specs/alpha/roadmap.md";
const lines = (...l: string[]): string => `${l.join("\n")}\n`;
const noTmp = (dir: string): boolean => !fs.readdirSync(path.join(dir, ".ai/specs/alpha")).some((f) => f.startsWith("roadmap.md.tmp."));

/** A project with T-1 filed, linked to spec alpha with `specLine`, and alpha's roadmap as given. */
async function linked(t: { after(fn: () => void): void }, roadmap: string, specLine = "Spec: .ai/specs/alpha/", id = "T-1"): Promise<string> {
  const dir = specProject(t);
  await fileTask(dir, id, specLine);
  writeFile(dir, ROADMAP, roadmap);
  return dir;
}

describe("spec done: arguments and preconditions", () => {
  test("a project that is not initialised is refused", async (t) => {
    const dir = plainRepo(t);
    const r = await spec(dir, ["done", "T-1"]);
    assert.equal(r.code, 1);
    assert.ok(r.err.includes("not initialised"), r.err);
  });

  test("the task id is required, nothing else is accepted, and the id must be valid and known", async (t) => {
    const dir = specProject(t);
    const missing = await spec(dir, ["done"]);
    assert.equal(missing.code, 1);
    assert.ok(missing.err.includes("spec done: missing task id"), missing.err);
    const extra = await spec(dir, ["done", "T-1", "extra"]);
    assert.equal(extra.code, 1);
    assert.ok(extra.err.includes("spec done: unexpected argument: extra"), extra.err);
    const invalid = await spec(dir, ["done", "-bad"]);
    assert.equal(invalid.code, 1);
    assert.ok(invalid.err.includes("spec done: invalid task id: -bad"), invalid.err);
    const unknown = await spec(dir, ["done", "ghost"]);
    assert.equal(unknown.code, 1);
    assert.ok(unknown.err.includes("spec done: unknown task: ghost (no .ai/workspace/tasks/ghost/task.md)"), unknown.err);
  });
});

describe("spec done: the Spec: line of the task", () => {
  test("a task with no Spec: line, or with one that names no valid spec, is not linked", async (t) => {
    const cases: Array<[string, string | undefined]> = [
      ["no line", undefined],
      ["a dot-leading id", "Spec: .ai/specs/.bad/"],
      ["a dash-leading id", "Spec: .ai/specs/-bad/"],
      ["a malformed line", "Spec: .ai/specs/alpha/ something else"],
    ];
    const dir = specProject(t);
    for (const [name, line] of cases) {
      const id = `T-${cases.findIndex((c) => c[0] === name) + 1}`;
      await fileTask(dir, id, line);
      const r = await spec(dir, ["done", id]);
      assert.equal(r.code, 0, `${name}: ${r.err}`);
      assert.equal(both(r), `spec done: ${id} is not linked to a spec\n`, name);
    }
  });

  test("em dash, hyphen and double hyphen all end the spec path before the phase", async (t) => {
    const dir = specProject(t);
    writeFile(dir, ROADMAP, lines("- [ ] `T-em` — item", "- [ ] `T-hyphen` — item", "- [ ] `T-dbl` — item"));
    await fileTask(dir, "T-em", "Spec: .ai/specs/alpha/ — Phase 1");
    await fileTask(dir, "T-hyphen", "Spec: .ai/specs/alpha/ - Phase 1");
    await fileTask(dir, "T-dbl", "Spec: .ai/specs/alpha/ -- Phase 1");
    for (const id of ["T-em", "T-hyphen", "T-dbl"]) {
      const r = await spec(dir, ["done", id]);
      assert.equal(r.code, 0, `${id}: ${r.err}`);
      assert.ok(r.out.includes(`spec done: ${id} checked in .ai/specs/alpha/roadmap.md`), `${id}: ${r.out}`);
    }
  });

  test("two Spec: lines naming different specs fail", async (t) => {
    const dir = specProject(t);
    await fileTask(dir, "T-1", "Spec: .ai/specs/alpha/\nSpec: .ai/specs/beta/");
    fs.mkdirSync(path.join(dir, ".ai/specs/alpha"), { recursive: true });
    fs.mkdirSync(path.join(dir, ".ai/specs/beta"), { recursive: true });
    const r = await spec(dir, ["done", "T-1"]);
    assert.equal(r.code, 1);
    assert.ok(r.err.includes("spec done: T-1 links to more than one spec in its task.md"), r.err);
  });
});

describe("spec done: the linked spec must exist and have a roadmap", () => {
  test("a missing spec directory fails", async (t) => {
    const dir = specProject(t);
    await fileTask(dir, "T-1", "Spec: .ai/specs/ghost-spec/");
    const r = await spec(dir, ["done", "T-1"]);
    assert.equal(r.code, 1);
    assert.ok(r.err.includes("spec done: T-1 links to .ai/specs/ghost-spec/, which does not exist"), r.err);
  });

  test("a spec directory without a roadmap fails", async (t) => {
    const dir = specProject(t);
    await fileTask(dir, "T-1", "Spec: .ai/specs/alpha/");
    fs.mkdirSync(path.join(dir, ".ai/specs/alpha"), { recursive: true });
    const r = await spec(dir, ["done", "T-1"]);
    assert.equal(r.code, 1);
    assert.ok(r.err.includes("spec done: no roadmap.md in .ai/specs/alpha/"), r.err);
  });
});

describe("spec done: marking roadmap items", () => {
  test("it checks the matching item and prints it indented by two spaces, leaving no temp file", async (t) => {
    const dir = await linked(t, lines("1. Wave one", "- [ ] `T-1` — implement thing", "- [ ] `T-2` — other thing"), "Spec: .ai/specs/alpha/ — Phase 1");
    const r = await spec(dir, ["done", "T-1"]);
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes("spec done: T-1 checked in .ai/specs/alpha/roadmap.md"), r.out);
    assert.ok(r.out.includes("  - [x] `T-1` — implement thing"), r.out);
    assert.ok(!r.out.includes("[x] `T-2`"), r.out);
    assert.equal(readFile(dir, ROADMAP), lines("1. Wave one", "- [x] `T-1` — implement thing", "- [ ] `T-2` — other thing"));
    assert.ok(noTmp(dir), "leftover tmp file after a successful spec done");
  });

  test("the id is compared as text: a dot in it is no wildcard", async (t) => {
    const dir = await linked(
      t,
      lines('- [ ] `tXone` — decoy that would match if "." were a wildcard', "- [ ] `t.one` — the real item"),
      "Spec: .ai/specs/alpha/",
      "t.one",
    );
    const r = await spec(dir, ["done", "t.one"]);
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes("spec done: t.one checked in .ai/specs/alpha/roadmap.md"), r.out);
    assert.equal(readFile(dir, ROADMAP), lines('- [ ] `tXone` — decoy that would match if "." were a wildcard', "- [x] `t.one` — the real item"));
  });

  test("every item that names the task is checked in one call, and only those lines change", async (t) => {
    const dir = await linked(t, lines("# Roadmap", "", "1. Wave one", "", "- [ ] `T-1` — first item", "- [ ] `T-1` — second item", "- [ ] `T-2` — other", "- [x] `T-3` — already done"));
    const r = await spec(dir, ["done", "T-1"]);
    assert.equal(r.code, 0, r.err);
    assert.equal(
      readFile(dir, ROADMAP),
      lines("# Roadmap", "", "1. Wave one", "", "- [x] `T-1` — first item", "- [x] `T-1` — second item", "- [ ] `T-2` — other", "- [x] `T-3` — already done"),
    );
    assert.ok(noTmp(dir), "leftover tmp file after a successful spec done");
  });

  test("an item already checked is a no-op that says so and changes nothing", async (t) => {
    const before = lines("- [x] `T-1` — done already");
    const dir = await linked(t, before);
    const r = await spec(dir, ["done", "T-1"]);
    assert.equal(r.code, 0, r.err);
    assert.equal(both(r), "spec done: T-1 already done in .ai/specs/alpha/roadmap.md\n");
    assert.equal(readFile(dir, ROADMAP), before);
    assert.ok(noTmp(dir));
  });

  test("a roadmap with no item naming the task fails and is left as it was", async (t) => {
    const before = lines("- [ ] `T-2` — unrelated item");
    const dir = await linked(t, before);
    const r = await spec(dir, ["done", "T-1"]);
    assert.equal(r.code, 1);
    assert.ok(r.err.includes("no item in .ai/specs/alpha/roadmap.md names T-1"), r.err);
    assert.ok(r.err.includes("the roadmap and the task disagree"), r.err);
    assert.equal(readFile(dir, ROADMAP), before);
    assert.ok(noTmp(dir));
  });
});

describe("spec done in a task branch", () => {
  const item = lines("1. Wave one", "- [ ] `T-1` — implement thing");

  test("a phase run's task branch refuses, the coordinator's own checkout does not", async (t) => {
    const dir = await linked(t, item, "Spec: .ai/specs/alpha/ — Phase 1");
    await ok(dir, ["task", "start", "T-1"]);
    await ok(dir, ["task", "autopilot", "T-1", "start", "--phase", "alpha/1"]);
    const r = await spec(dir, ["done", "T-1"]);
    assert.equal(r.code, 1);
    assert.ok(r.err.includes("T-1 runs in phase alpha/1"), r.err);
    assert.ok(r.err.includes("the coordinator checks items after the merge"), r.err);
    assert.equal(readFile(dir, ROADMAP), item, "the roadmap was changed although spec done refused");
    // The coordinator's own checkout is not the task's branch: it works there.
    git(dir, "checkout", "-q", "main");
    const again = await spec(dir, ["done", "T-1"]);
    assert.equal(again.code, 0, again.err);
    assert.ok(again.out.includes("spec done: T-1 checked in .ai/specs/alpha/roadmap.md"), again.out);
  });

  test("a run that is not part of a phase run still checks the item from its own branch", async (t) => {
    const dir = await linked(t, item, "Spec: .ai/specs/alpha/ — Phase 1");
    await ok(dir, ["task", "start", "T-1"]);
    await ok(dir, ["task", "autopilot", "T-1", "start"]);
    assert.notEqual(head(dir), "main");
    const r = await spec(dir, ["done", "T-1"]);
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes("spec done: T-1 checked in .ai/specs/alpha/roadmap.md"), r.out);
  });
});

describe("spec done: the roadmap-complete hint", () => {
  test("with no epic, when only fog is left, it names spec close", async (t) => {
    const dir = await linked(t, lines("- [ ] `T-1` — last item", "- [ ] fog: leftover direction"));
    const r = await spec(dir, ["done", "T-1"]);
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes("spec done: alpha roadmap complete; close it with `jig spec close alpha`"), r.out);
  });

  test("with an epic declared, it names spec epic --finish on the epic branch", async (t) => {
    const dir = await linked(t, lines("Destination: ship it.", "", "Epic: epic/alpha", "", "- [ ] `T-1` — last item"));
    const r = await spec(dir, ["done", "T-1"]);
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes("spec done: alpha roadmap complete; close it with `jig spec epic alpha --finish` on epic/alpha"), r.out);
  });

  test("it is absent while a planned item is unchecked, and when the item was done already", async (t) => {
    const open = await linked(t, lines("- [ ] `T-1` — first item", "- [ ] `T-2` — still open item"));
    const r = await spec(open, ["done", "T-1"]);
    assert.equal(r.code, 0, r.err);
    assert.ok(!r.out.includes("roadmap complete"), r.out);

    const dir = await linked(t, lines("- [ ] `T-1` — only item"));
    await ok(dir, ["spec", "done", "T-1"]);
    const again = await spec(dir, ["done", "T-1"]);
    assert.equal(again.code, 0, again.err);
    assert.equal(both(again), "spec done: T-1 already done in .ai/specs/alpha/roadmap.md\n");
  });
});
