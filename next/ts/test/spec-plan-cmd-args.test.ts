// `jig spec plan` and `jig spec stop`: the refusals of their command lines, the roadmaps `plan` cannot read, and that
// plan changes nothing. Moved from v0.51.2 tests/spec.t.sh (task bash-tests-to-ts-4); what `spec stop` sends is
// notify's, not this file's.

import assert from "node:assert/strict";
import { describe, before, test } from "node:test";
import { both, suiteCtx } from "./fixture-helpers.ts";
import { planRoadmap, planSpec } from "./spec-plan-helpers.ts";
import { git, jig, ok, readFile, taskProject } from "./task-helpers.ts";
import type { Result } from "./task-helpers.ts";

/** `jig spec <argv>` in `dir`: the exit status and the words, as bash's `run` kept them. */
async function spec(dir: string, ...argv: string[]): Promise<{ r: Result; text: string }> {
  const r = await jig(dir, ["spec", ...argv]);
  return { r, text: both(r) };
}

describe("spec plan and spec stop: the refusals of their command lines", () => {
  let dir = "";
  const ctx = suiteCtx();
  before(() => {
    dir = taskProject(ctx);
    planSpec(dir, "alpha", planRoadmap());
  });

  test("spec plan names the argument it refuses, exit 1", async () => {
    const rows: Array<[string[], string | undefined]> = [
      [[], "spec plan: missing spec id"],
      [["alpha"], "spec plan: missing --phase <n>"],
      [["alpha", "--phase"], "spec plan: --phase requires a value"],
      [["alpha", "--phase", "one"], "spec plan: --phase takes a phase number: one"],
      [["alpha", "--phase", "1", "--format", "json"], "spec plan: --format is text or tsv: json"],
      [["alpha", "--phase", "1", "--bogus"], "spec plan: unknown argument: --bogus"],
      [["alpha", "beta", "--phase", "1"], "spec plan: unexpected argument: beta"],
      [["--", "--phase", "1"], undefined],
      [[".bad", "--phase", "1"], "spec plan: invalid spec id: .bad"],
      [["nope", "--phase", "1"], "spec plan: no such spec, or it has no roadmap: .ai/specs/nope/roadmap.md"],
      [["alpha", "--phase", "7"], "spec plan: .ai/specs/alpha/roadmap.md has no Phase 7"],
    ];
    for (const [argv, want] of rows) {
      const { r, text } = await spec(dir, "plan", ...argv);
      assert.equal(r.code, 1, `plan ${argv.join(" ")}: ${text}`);
      if (want !== undefined) assert.ok(text.includes(want), `plan ${argv.join(" ")}: ${text}`);
    }
  });

  test("spec stop names the argument it refuses, exit 1", async () => {
    const rows: Array<[string[], string]> = [
      [[], "spec stop: missing spec id"],
      [["alpha", "--reason", "x"], "spec stop: missing --phase <n>"],
      [["alpha", "--phase"], "spec stop: --phase requires a value"],
      [["alpha", "--phase", "one", "--reason", "x"], "spec stop: --phase takes a phase number: one"],
      [["alpha", "--phase", "1"], "spec stop: --reason is required"],
      [["alpha", "--phase", "1", "--reason"], "spec stop: --reason requires a value"],
      [["alpha", "--phase", "1", "--reason", ""], "spec stop: --reason must not be empty"],
      [["alpha", "--phase", "1", "--reason", "a\tb"], "spec stop: --reason must be a single line with no tab"],
      [["alpha", "--phase", "1", "--bogus"], "spec stop: unknown argument: --bogus"],
      [["alpha", "beta", "--phase", "1", "--reason", "x"], "spec stop: unexpected argument: beta"],
      [[".bad", "--phase", "1", "--reason", "x"], "spec stop: invalid spec id: .bad"],
      [["nope", "--phase", "1", "--reason", "x"], "spec stop: no such spec in this checkout: .ai/specs/nope"],
      [["alpha", "--phase", "7", "--reason", "x"], "spec stop: .ai/specs/alpha/roadmap.md has no Phase 7"],
    ];
    for (const [argv, want] of rows) {
      const { r, text } = await spec(dir, "stop", ...argv);
      assert.equal(r.code, 1, `stop ${argv.join(" ")}: ${text}`);
      assert.ok(text.includes(want), `stop ${argv.join(" ")}: ${text}`);
    }
  });

  test("without Telegram set up a stop is still taken, and says so", async () => {
    const { r, text } = await spec(dir, "stop", "alpha", "--phase", "01", "--reason", "Wave 1 waits for you");
    assert.equal(r.code, 0, text);
    assert.equal(text.replace(/\n+$/, ""), "spec stop: alpha phase 1");
  });
});

describe("spec plan: a roadmap it cannot plan from", () => {
  test("a roadmap without a Waves list is refused", async (t) => {
    const dir = taskProject(t);
    planSpec(dir, "alpha", ["## Phase 1 — Only", "", "- [ ] `T-a` — Alpha — goal", ""].join("\n"));
    const { r, text } = await spec(dir, "plan", "alpha", "--phase", "1");
    assert.equal(r.code, 1, text);
    assert.ok(text.includes("spec plan: .ai/specs/alpha/roadmap.md has no `## Waves` list"), text);
  });

  test("an epic whose branch this checkout lacks, or whose name git rejects, fails naming it", async (t) => {
    const dir = taskProject(t);
    planSpec(dir, "alpha", ["Destination: x.", "", "Epic: epic/gone", "", "## Phase 1 — A", "", "## Waves", ""].join("\n"));
    let { r, text } = await spec(dir, "plan", "alpha", "--phase", "1");
    assert.equal(r.code, 1, text);
    assert.ok(text.includes("spec plan: alpha is built on epic/gone, which this checkout has no branch of; fetch it first"), text);

    planSpec(dir, "alpha", ["Destination: x.", "", "Epic: bad..branch", "", "## Phase 1 — A", "", "## Waves", ""].join("\n"));
    ({ r, text } = await spec(dir, "plan", "alpha", "--phase", "1"));
    assert.equal(r.code, 1, text);
    assert.ok(text.includes("spec plan: git rejects the epic branch name bad..branch in .ai/specs/alpha/roadmap.md"), text);
  });

  test("plan reads, never writes: the roadmap and the task's state are as they were, in either format", async (t) => {
    const dir = taskProject(t);
    planSpec(dir, "alpha", planRoadmap());
    await ok(dir, ["task", "new", "T-a"]);
    const files = [".ai/specs/alpha/roadmap.md", ".ai/workspace/tasks/T-a/state"];
    const snapshot = (): string => files.map((f) => readFile(dir, f)).join("\n--\n");
    const before = snapshot();
    await ok(dir, ["spec", "plan", "alpha", "--phase", "1"]);
    await ok(dir, ["spec", "plan", "alpha", "--phase", "1", "--format", "tsv"]);
    assert.equal(snapshot(), before);
    assert.equal(git(dir, "status", "--porcelain", "--untracked-files=no").trim(), "");
  });
});
