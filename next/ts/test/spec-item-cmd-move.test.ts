// `jig spec item move`, and edits that follow one another (moved from v0.51.2 tests/spec.t.sh, task bash-tests-to-ts-4): an
// item carries its continuation lines within a phase and to another; a move that changes nothing commits nothing; a
// reworded item is refused, not guessed; and an edit that waits on `spec/<id>` shows in `jig spec list --json`.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { commitAll } from "./fixture-helpers.ts";
import { aheadOfMain, handleOf, ownTree, writtenRoadmap } from "./spec-json-helpers.ts";
import { git, jig } from "./task-helpers.ts";

const move = (dir: string, ...args: string[]): ReturnType<typeof jig> => jig(dir, ["spec", "item", "move", "idea-x", ...args, "--json"]);

test("an item moves within a phase and to another, carrying its lines", async (t) => {
  const dir = ownTree(t, "commit");
  const alpha = await handleOf(dir, "Alpha item continued here");
  const beta = await handleOf(dir, "Beta item");
  let r = await move(dir, beta, "--top");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes(`"id":"${beta}"`), r.out);
  assert.ok(r.out.includes('"checked":true'), r.out);
  assert.ok(r.out.includes('"phase":1'), r.out);
  assert.ok(writtenRoadmap(dir).includes("Why this phase.\n\n- [x] Beta item\n- [ ] Alpha item"), writtenRoadmap(dir));
  r = await move(dir, alpha, "--phase", "2");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes(`"id":"${alpha}"`), r.out);
  assert.ok(r.out.includes('"phase":2'), r.out);
  assert.ok(writtenRoadmap(dir).includes("## Phase 2 — Two\n\n- [ ] Alpha item\n  continued here\n\n## Waves"), writtenRoadmap(dir));
  r = await move(dir, alpha, "--after", beta);
  assert.equal(r.code, 0, r.err);
  assert.ok(writtenRoadmap(dir).includes("- [x] Beta item\n- [ ] Alpha item\n  continued here\n- [ ] fog: gamma"), writtenRoadmap(dir));
});

test("every refusal of a move says its code", async (t) => {
  const dir = ownTree(t, "commit");
  const alpha = await handleOf(dir, "Alpha item continued here");
  const beta = await handleOf(dir, "Beta item");
  const code = async (args: readonly string[], want: string): Promise<void> => {
    const r = await move(dir, ...args);
    assert.ok(r.out.includes(`"code":"${want}"`), `${args.join(" ")}: ${r.out}`);
  };
  await code([alpha], "usage");
  await code([alpha, "--after", beta, "--phase", "2"], "usage");
  await code([alpha, "--after", beta, "--top"], "usage");
  await code([alpha, "--after", alpha], "usage");
  await code(["i-000000000000", "--top"], "not-found");
  await code([alpha, "--phase", "9"], "not-found");
  assert.equal(aheadOfMain(dir), 0);
});

test("a reworded item is refused and not guessed", async (t) => {
  const dir = ownTree(t, "commit");
  const beta = await handleOf(dir, "Beta item");
  const file = path.join(dir, ".ai/specs/idea-x/roadmap.md");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("Beta item", "Beta reworded"));
  commitAll(dir, "reword");
  git(dir, "push", "-q", "origin", "main");
  const r = await move(dir, beta, "--top");
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('"code":"not-found"'), r.out);
});

test("a move that changes nothing commits nothing, whether the item is first or the only one of its section", async (t) => {
  const dir = ownTree(t, "commit");
  const alpha = await handleOf(dir, "Alpha item continued here");
  let r = await move(dir, alpha, "--top");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes('"committed":false'), r.out);
  assert.ok(r.out.includes('"commits":0'), r.out);
  const writes = await jig(dir, ["writes", "--json"]);
  assert.ok(writes.out.includes('"writes":[]'), writes.out);

  // The one item of a section: moved to the top, the bottom, or its own phase, it stays where it stands.
  r = await jig(dir, ["spec", "item", "add", "idea-x", "--phase", "2", "--text", "Only one", "--json"]);
  assert.equal(r.code, 0, r.err);
  const only = await handleOf(dir, "Only one");
  const before = git(dir, "rev-parse", "spec/idea-x");
  for (const where of [["--top"], ["--bottom"], ["--phase", "2"]]) {
    r = await move(dir, only, ...where);
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes('"committed":false'), `${where.join(" ")}: ${r.out}`);
  }
  assert.equal(git(dir, "rev-parse", "spec/idea-x"), before);
  assert.ok(writtenRoadmap(dir).includes("## Phase 2 — Two\n\n- [ ] Only one\n\n## Waves"), writtenRoadmap(dir));
});

test("edits in a row reach what the last one added", async (t) => {
  const dir = ownTree(t, "commit");
  let r = await jig(dir, ["spec", "item", "add", "idea-x", "--phase", "2", "--text", "Made a moment ago", "--json"]);
  assert.equal(r.code, 0, r.err);
  const made = await handleOf(dir, "Made a moment ago");
  r = await move(dir, made, "--phase", "1");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes('"commits":2'), r.out);
  assert.ok(r.out.includes('"phase":1'), r.out);
});

test("an edit that waits on its branch shows in the list beside the roadmap on main", async (t) => {
  const dir = ownTree(t, "push");
  const w = await jig(dir, ["spec", "item", "add", "idea-x", "--phase", "2", "--text", "Waiting one", "--json"]);
  assert.equal(w.code, 0, w.err + w.out);
  const r = await jig(dir, ["spec", "list", "--json"]);
  assert.equal(r.code, 0, r.err);
  const tip = git(dir, "rev-parse", "spec/idea-x").trim();
  assert.ok(
    r.out.includes(
      `"waiting":{"target":"spec:idea-x","branch":"spec/idea-x","base":"main","commit":"${tip}","commits":1,"pushed":true,"pr":null,"merged":false,"progress":{"done":1,"total":4,"filed":0,"fog":1},"phases":[{"phase":1`,
    ),
    r.out,
  );
  assert.ok(r.out.includes('"text":"Waiting one"'), r.out);
  // The roadmap beside it is what it was.
  assert.ok(r.out.includes('"progress":{"done":1,"total":3,"filed":0,"fog":1},"phases":'), r.out);
});
