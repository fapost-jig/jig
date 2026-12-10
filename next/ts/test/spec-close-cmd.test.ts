// `jig spec close <id> [--leftovers-handled]` (core/spec/close.ts) end to end, in-process: the arguments, the refusal of
// a spec built on an epic, the leftover gate it shares with `spec epic --finish`, and the removal to trash. Moved from
// v0.51.2 tests/spec.t.sh (the "spec close" section; task bash-tests-to-ts-4).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { before, describe, test } from "node:test";
import { PINNED_DAY, both, plainRepo, suiteCtx } from "./fixture-helpers.ts";
import { writeSpec } from "./spec-epic-helpers.ts";
import { jig, ok, taskProject } from "./task-helpers.ts";

const EPIC_REFUSAL = "spec close: alpha is built on an epic; close it with `jig spec epic alpha --finish` on the epic";

const LEFTOVER_ROADMAP = [
  "# Roadmap",
  "",
  "Destination: ship it.",
  "",
  "## Phase 1",
  "",
  "- [ ] `T-1` — do the thing",
  "- [ ] plain item not filed",
  "- [ ] fog: something uncertain",
  "- [x] `T-0` — already done",
  "- [ ] <placeholder item>",
  "",
].join("\n");

const LEFTOVER_SPEC = [
  "# Alpha",
  "",
  "## Decisions",
  "",
  "- Not a leftover — decided already.",
  "",
  "## Open questions",
  "",
  "- Real open question — what depends on it.",
  "- <placeholder question> — what depends on it.",
  "",
  "## Set aside",
  "",
  "- Real parked idea — set aside because later.",
  "- unexplored: a direction nobody opened.",
  "- <placeholder aside> — set aside because <reason>.",
  "- <unexplored: placeholder direction.>",
  "",
  "## Assumptions left untested",
  "",
  "- Real assumption — untested.",
  "- <placeholder assumption>",
  "",
].join("\n");

describe("jig spec close: what it refuses", () => {
  let dir = "";
  const sc = suiteCtx();
  before(() => {
    dir = taskProject(sc);
    writeSpec(dir, "alpha", "Destination: ship it.\n\nEpic: epic/alpha\n");
    writeSpec(dir, "left", LEFTOVER_ROADMAP, LEFTOVER_SPEC);
  });

  test("a missing id, an invalid id and an unexpected argument are refused; the spec stays", async () => {
    const missing = await jig(dir, ["spec", "close"]);
    assert.equal(missing.code, 1);
    assert.ok(both(missing).includes("spec close: missing spec id"));
    const bad = await jig(dir, ["spec", "close", ".bad"]);
    assert.equal(bad.code, 1);
    assert.ok(both(bad).includes("spec close: invalid spec id: .bad"));
    const extra = await jig(dir, ["spec", "close", "alpha", "extra"]);
    assert.equal(extra.code, 1);
    assert.ok(both(extra).includes("spec close: unexpected argument: extra"));
    assert.ok(fs.statSync(path.join(dir, ".ai/specs/alpha")).isDirectory());
    const ghost = await jig(dir, ["spec", "close", "ghost"]);
    assert.equal(ghost.code, 1);
    assert.ok(both(ghost).includes("spec close: no such spec: .ai/specs/ghost"));
  });

  test("a spec built on an epic is refused, whether one Epic: line says so or two disagree", async () => {
    const one = await jig(dir, ["spec", "close", "alpha"]);
    assert.equal(one.code, 1);
    assert.ok(both(one).includes(EPIC_REFUSAL));
    assert.ok(fs.statSync(path.join(dir, ".ai/specs/alpha")).isDirectory());
    // Two conflicting Epic: lines are still refused as "built on an epic": spec close only needs to know whether an epic
    // is involved, not which one.
    writeSpec(dir, "alpha2", "Epic: epic/a\nEpic: epic/b\n");
    const two = await jig(dir, ["spec", "close", "alpha2"]);
    assert.equal(two.code, 1);
    assert.ok(both(two).includes("spec close: alpha2 is built on an epic; close it with `jig spec epic alpha2 --finish` on the epic"));
    assert.ok(fs.statSync(path.join(dir, ".ai/specs/alpha2")).isDirectory());
  });

  // The leftovers: unchecked roadmap items, fog included, and the spec's own Open questions / Set aside / Assumptions
  // left untested bullets; the template's `<placeholder>` bullets are never leftovers, nor bullets under any other heading.
  test("the leftovers are listed, fog included, placeholders and other headings left out, and the spec stays", async () => {
    const r = await jig(dir, ["spec", "close", "left"]);
    assert.equal(r.code, 1);
    const text = both(r);
    for (const line of [
      "  aside: Real parked idea — set aside because later.",
      "  aside: unexplored: a direction nobody opened.",
      "  item: `T-1` — do the thing",
      "  item: plain item not filed",
      "  item: fog: something uncertain",
      "  question: Real open question — what depends on it.",
      "  assumption: Real assumption — untested.",
      "spec close: .ai/specs/left still holds what knowledge does not (above); move each one to another spec or task, or drop it, then run again with --leftovers-handled",
    ]) {
      assert.ok(text.includes(line), line);
    }
    for (const gone of ["placeholder aside", "placeholder direction", "placeholder item", "placeholder question", "placeholder assumption", "Not a leftover", "T-0"]) {
      assert.ok(!text.includes(gone), gone);
    }
    assert.ok(fs.statSync(path.join(dir, ".ai/specs/left")).isDirectory());
  });
});

test("an uninitialised project is refused, after the id is checked", async (t) => {
  const dir = plainRepo(t);
  const plain = await jig(dir, ["spec", "close", "alpha"]);
  assert.equal(plain.code, 1);
  assert.ok(both(plain).includes("not initialised"));
  const bad = await jig(dir, ["spec", "close", "-bad"]);
  assert.equal(bad.code, 1);
  assert.ok(both(bad).includes("invalid spec id"));
  assert.ok(!both(bad).includes("not initialised"));
});

test("--leftovers-handled removes the spec to trash and leaves the tasks' Spec: lines alone; a spec with nothing to lose needs no flag", async (t) => {
  const dir = taskProject(t);
  writeSpec(dir, "alpha", "- [ ] `T-1` — item\n");
  await ok(dir, ["task", "new", "T-1"]);
  fs.appendFileSync(path.join(dir, ".ai/workspace/tasks/T-1/task.md"), "Spec: .ai/specs/alpha/ — Phase 1\n");
  const before = fs.readFileSync(path.join(dir, ".ai/workspace/tasks/T-1/task.md"), "utf8");
  const dest = `.ai/runtime/trash/${PINNED_DAY}/spec-alpha`;

  const r = await jig(dir, ["spec", "close", "alpha", "--leftovers-handled"]);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes(`removed: .ai/specs/alpha -> ${dest}`));
  assert.ok(both(r).includes("commit the removal together with the change that finished the spec"));
  assert.equal(fs.existsSync(path.join(dir, ".ai/specs/alpha")), false);
  assert.ok(fs.statSync(path.join(dir, `${dest}/roadmap.md`)).isFile());
  assert.equal(fs.readFileSync(path.join(dir, ".ai/workspace/tasks/T-1/task.md"), "utf8"), before);

  writeSpec(dir, "done", "- [x] `T-1` — done already\n");
  assert.equal((await jig(dir, ["spec", "close", "done"])).code, 0);
  assert.equal(fs.existsSync(path.join(dir, ".ai/specs/done")), false);

  // An empty spec directory has nothing to lose either: neither file is there to read an Epic: line or leftovers from.
  fs.mkdirSync(path.join(dir, ".ai/specs/empty"), { recursive: true });
  assert.equal((await jig(dir, ["spec", "close", "empty"])).code, 0);
  assert.equal(fs.existsSync(path.join(dir, ".ai/specs/empty")), false);
});
