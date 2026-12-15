// `jig spec plan` of a phase run's waves: which tasks may start, what is filed first, what holds a wave up, and where
// "merged" comes from. Moved from v0.51.2 tests/spec.t.sh (task bash-tests-to-ts-4); the stages themselves are pinned in
// spec-plan.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, before, test } from "node:test";
import { suiteCtx } from "./fixture-helpers.ts";
import { planRoadmap, planSpec } from "./spec-plan-helpers.ts";
import { git, jig, ok, readFile, taskProject, writeFile } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";

const TAB = "\t";
const tsv = (dir: string, id: string, phase: number): Promise<string> => ok(dir, ["spec", "plan", id, "--phase", String(phase), "--format", "tsv"]);
const text = (dir: string, id: string, phase: number): Promise<string> => ok(dir, ["spec", "plan", id, "--phase", String(phase)]);
const row = (...cols: string[]): string => cols.join(TAB);

/** `task_route_class` and `task_route_done`: a class for the route evidence, then verify's sign-off. */
async function routeDone(dir: string, id: string): Promise<void> {
  await jig(dir, ["task", "set", id, "class", "T0"]);
  await jig(dir, ["task", "set", id, "status", "ready"]);
}

const TWO_ITEMS = ["## Phase 1 — First", "", "- [ ] `T-a` — Alpha — goal", "- [ ] `T-b` — Bravo — goal", "", "## Waves", "", "1. Alpha; Bravo", ""].join("\n");

describe("spec plan of the first phase of plan_roadmap, which nothing has started", () => {
  let dir = "";
  const ctx: TestCtx = suiteCtx();
  before(async () => {
    dir = taskProject(ctx);
    planSpec(dir, "alpha", planRoadmap());
    await ok(dir, ["task", "new", "T-a"]);
  });

  test("the first wave is open and a later phase waits on it; an item in no wave is listed and never starts", async () => {
    // Wave 1: the checked item is done, the filed task never started may start, the unfiled item has to be filed first.
    // Fog sits in wave 2, which waits on wave 1.
    assert.equal(
      await tsv(dir, "alpha", 1),
      [
        row("parallel", "2", "0"),
        row("wave", "1", "open"),
        row("item", "1", "T-done", "done", "roadmap", "false", "-", "done", "Shipped thing"),
        row("item", "1", "T-a", "not-started", "no", "false", "-", "start", "Alpha work"),
        row("item", "1", "-", "not-filed", "no", "false", "-", "file", "Beta work"),
        row("wave", "2", "waiting"),
        row("item", "2", "-", "fog", "no", "false", "-", "wait", "Gamma area"),
        row("blocker", "1", "T-a", "not-started", "Alpha work"),
        row("blocker", "1", "-", "not-filed", "Beta work"),
        "",
      ].join("\n"),
    );
    // Phase 2 is spread over waves 2 and 3, and one of its items is in no wave.
    assert.equal(
      await tsv(dir, "alpha", 2),
      [
        row("parallel", "2", "0"),
        row("wave", "2", "waiting"),
        row("item", "2", "T-c", "no-workspace", "no", "false", "-", "wait", "Charlie"),
        row("wave", "3", "waiting"),
        row("item", "3", "-", "not-filed", "no", "false", "-", "wait", "Delta"),
        row("item", "-", "-", "not-filed", "no", "false", "-", "unscheduled", "Echo"),
        row("blocker", "1", "T-a", "not-started", "Alpha work"),
        row("blocker", "1", "-", "not-filed", "Beta work"),
        "",
      ].join("\n"),
    );
  });

  test("the text form names what may start now and what to file first", async () => {
    assert.equal(
      await text(dir, "alpha", 1),
      [
        "Phase 1 — First",
        "roadmap: .ai/specs/alpha/roadmap.md",
        "wave 1 — open",
        "  T-done  done         done   Shipped thing",
        "  T-a     not started  start  Alpha work",
        "  -       not filed    file   Beta work",
        "wave 2 — waiting",
        "  -       fog          wait   Gamma area",
        "waiting on earlier waves:",
        "  wave 1  T-a  not started  Alpha work",
        "  wave 1  -    not filed    Beta work",
        "may start now: T-a (2 of 2 slots free)",
        "to file first: Beta work",
        "",
      ].join("\n"),
    );
  });
});

describe("spec plan: the slots of a phase run", () => {
  test("parallel counts only the agents still building: a recorded knowledge decision gives its slot back", async (t) => {
    const dir = taskProject(t);
    planSpec(dir, "alpha", TWO_ITEMS);
    await ok(dir, ["task", "new", "T-a"]);
    await ok(dir, ["task", "new", "T-b"]);

    // Nobody started a run yet: every slot is free.
    assert.ok((await tsv(dir, "alpha", 1)).includes(row("parallel", "2", "0")));

    await ok(dir, ["task", "autopilot", "T-a", "start", "--phase", "alpha/1"]);
    assert.ok((await tsv(dir, "alpha", 1)).includes(row("parallel", "2", "1")));
    assert.ok((await text(dir, "alpha", 1)).includes("may start now: T-a, T-b (1 of 2 slots free)"));

    // T-a's agent finished: the work waits to ship, the slot is free again.
    await routeDone(dir, "T-a");
    await ok(dir, ["task", "set", "T-a", "knowledge_consolidated", "true"]);
    assert.ok((await tsv(dir, "alpha", 1)).includes(row("parallel", "2", "0")));

    // Both building at the limit: no slot left, and the text says so.
    await ok(dir, ["task", "autopilot", "T-b", "start", "--phase", "alpha/1"]);
    await ok(dir, ["config", "set", "autopilot.parallel", "1", "--local"]);
    assert.ok((await text(dir, "alpha", 1)).includes("(0 of 1 slots free)"));
  });
});

describe("spec plan: where a task is known to have merged", () => {
  test("a checked item, a closed task and the newest housekeeping run open the next wave; an older run is not read", async (t) => {
    const dir = taskProject(t);
    planSpec(
      dir,
      "alpha",
      ["## Phase 1 — First", "", "- [ ] `T-a` — Alpha — goal", "- [ ] `T-b` — Bravo — goal", "- [ ] `T-c` — Charlie — goal", "- [ ] `T-d` — Delta — goal", "", "## Waves", "", "1. Alpha; Bravo; Charlie", "2. Delta", ""].join("\n"),
    );
    for (const id of ["T-a", "T-b", "T-c", "T-d"]) await ok(dir, ["task", "new", id]);
    await jig(dir, ["task", "set", "T-a", "class", "T0"]);
    await jig(dir, ["task", "set", "T-a", "status", "ready"]);
    await ok(dir, ["task", "set", "T-a", "knowledge_consolidated", "true"]);
    await ok(dir, ["task", "set", "T-a", "status", "consolidated"]);
    await jig(dir, ["task", "set", "T-b", "class", "T0"]);
    await jig(dir, ["task", "set", "T-b", "status", "ready"]);
    writeFile(
      dir,
      ".ai/runtime/housekeeping.log",
      [
        "--- run 2026-09-20T10:00:00Z forge=none",
        "2026-09-20T10:00:01Z task=T-c status=active remote=merged via=ancestry action=preserve",
        "--- run 2026-09-21T10:00:00Z forge=none",
        "2026-09-21T10:00:01Z task=T-b status=ready remote=merged via=ancestry action=preserve flags=needs-consolidation",
        "2026-09-21T10:00:01Z task=T-c status=active remote=unknown via=ancestry action=preserve",
        "",
      ].join("\n"),
    );

    let out = await tsv(dir, "alpha", 1);
    assert.ok(out.includes(row("item", "1", "T-a", "consolidated", "closed", "false", "-", "done", "Alpha")), out);
    assert.ok(out.includes(row("item", "1", "T-b", "ready", "housekeeping", "false", "-", "done", "Bravo")), out);
    // T-c merged only in an older run: not merged, so wave 2 waits on it.
    assert.ok(out.includes(row("item", "1", "T-c", "not-started", "no", "false", "-", "start", "Charlie")), out);
    assert.ok(out.includes(row("wave", "2", "waiting")), out);
    assert.ok(out.includes(row("blocker", "1", "T-c", "not-started", "Charlie")), out);

    // Once T-c's item is checked, wave 2 opens.
    const file = ".ai/specs/alpha/roadmap.md";
    fs.writeFileSync(path.join(dir, file), readFile(dir, file).replace("- [ ] `T-c`", "- [x] `T-c`"));
    out = await tsv(dir, "alpha", 1);
    assert.ok(out.includes(row("wave", "1", "merged")), out);
    assert.ok(out.includes(row("wave", "2", "open")), out);
    assert.ok(out.includes(row("item", "2", "T-d", "not-started", "no", "false", "-", "start", "Delta")), out);
    assert.ok(!out.includes("blocker"), out);
  });

  test("a task that was archived is told to be unarchived", async (t) => {
    const dir = taskProject(t);
    planSpec(dir, "alpha", ["## Phase 1 — First", "", "- [ ] `T-a` — Alpha — goal", "", "## Waves", "", "1. Alpha", ""].join("\n"));
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "spec");
    await ok(dir, ["task", "new", "T-a"]);
    await ok(dir, ["task", "archive", "T-a"]);
    assert.ok((await tsv(dir, "alpha", 1)).includes(row("item", "1", "T-a", "archived", "no", "false", "-", "unarchive", "Alpha")));
  });

  test("a running, a paused autopilot and an abandoned task are each reported as they stand", async (t) => {
    const dir = taskProject(t);
    planSpec(
      dir,
      "alpha",
      ["## Phase 1 — First", "", "- [ ] `T-a` — Alpha — goal", "- [ ] `T-b` — Bravo — goal", "- [ ] `T-c` — Charlie — goal", "", "## Waves", "", "1. Alpha; Bravo; Charlie", ""].join("\n"),
    );
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "spec");
    await ok(dir, ["task", "new", "T-a"]);
    await ok(dir, ["task", "start", "T-a"]);
    git(dir, "checkout", "-q", "main");
    await ok(dir, ["task", "new", "T-b"]);
    await ok(dir, ["task", "start", "T-b"]);
    git(dir, "checkout", "-q", "main");
    await ok(dir, ["task", "pause", "T-b"]);
    await ok(dir, ["task", "autopilot", "T-b", "start"]);
    await ok(dir, ["task", "new", "T-c"]);
    await ok(dir, ["task", "abandon", "T-c"]);

    const out = await tsv(dir, "alpha", 1);
    assert.ok(out.includes(row("item", "1", "T-a", "active", "no", "false", "-", "running", "Alpha")), out);
    assert.ok(out.includes(row("item", "1", "T-b", "active", "no", "true", "on", "running", "Bravo")), out);
    assert.ok(out.includes(row("item", "1", "T-c", "abandoned", "no", "false", "-", "abandoned", "Charlie")), out);
    assert.ok((await text(dir, "alpha", 1)).includes("active, paused, autopilot on"));
  });
});

describe("spec plan: a wave entry that names no item, several, or one another entry names too", () => {
  test("it is reported, never guessed, and holds every wave after it", async (t) => {
    const dir = taskProject(t);
    planSpec(
      dir,
      "alpha",
      [
        "## Phase 1 — First",
        "",
        "- [x] Twin — one",
        "- [x] Twin — two",
        "- [x] `T-r` — Repeated — goal",
        "- [ ] `T-z` — Zulu — wrapped",
        "  onto a second line",
        "",
        "## Phase 2 — Second",
        "",
        "- [ ] `T-l` — Later — goal",
        "",
        "## Waves",
        "",
        "1. twin; Nothing like it; Repeated",
        "2. `T-r`; T-z",
        "3. Later",
        "",
      ].join("\n"),
    );
    assert.equal(
      await tsv(dir, "alpha", 2),
      [
        row("parallel", "2", "0"),
        row("wave", "3", "waiting"),
        row("item", "3", "T-l", "no-workspace", "no", "false", "-", "wait", "Later"),
        row("blocker", "2", "T-z", "no-workspace", "Zulu"),
        row("problem", "1", "ambiguous", "twin"),
        row("problem", "1", "unmatched", "Nothing like it"),
        row("problem", "1", "repeated", "Repeated"),
        row("problem", "2", "repeated", "`T-r`"),
        "",
      ].join("\n"),
    );
    const out = await text(dir, "alpha", 1);
    assert.ok(out.includes("not in any wave:"), out);
    assert.ok(out.includes('problem: wave 1 entry "twin" names more than one roadmap item'), out);
    assert.ok(out.includes('problem: wave 1 entry "Nothing like it" names no roadmap item'), out);
    assert.ok(out.includes('problem: wave 2 entry "`T-r`" names an item another wave entry names too'), out);
  });
});

describe("spec plan of a spec built on an epic", () => {
  test("off the epic its roadmap is read from the epic's ref, and on the epic its own copy is read", async (t) => {
    const dir = taskProject(t);
    await ok(dir, ["spec", "new", "idea-x"]);
    git(dir, "checkout", "-q", "main");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "add spec idea-x");
    await ok(dir, ["spec", "epic", "idea-x"]);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "declare epic");
    await ok(dir, ["spec", "epic", "idea-x"]);
    git(dir, "checkout", "-q", "epic/idea-x");
    fs.appendFileSync(
      path.join(dir, ".ai", "specs", "idea-x", "roadmap.md"),
      ["## Phase 1 — On the epic", "", "- [ ] `T-e` — Epic item — goal", "", "## Waves", "", "1. Epic item", ""].join("\n"),
    );
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "progress on the epic");
    git(dir, "checkout", "-q", "main");

    let out = await text(dir, "idea-x", 1);
    assert.ok(out.includes("roadmap: epic/idea-x"), out);
    assert.ok(out.includes("Epic item"), out);

    git(dir, "checkout", "-q", "epic/idea-x");
    out = await text(dir, "idea-x", 1);
    assert.ok(out.includes("roadmap: .ai/specs/idea-x/roadmap.md"), out);
  });
});
