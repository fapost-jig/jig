// `jig spec item add` (moved from v0.51.2 tests/spec.t.sh, task bash-tests-to-ts-4): a roadmap item written in Jig's own
// tree on `spec/<id>`, never in anybody's checkout (adr-20261104-a-write-goes-in-jigs-own-tree). Where it goes, what the
// answer says, every refusal with its code, and a CRLF roadmap that stays CRLF.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { commitAll } from "./fixture-helpers.ts";
import { treeGone } from "./owntree-fixture-helpers.ts";
import { aheadOfMain, handleOf, itemLines, ownTree, writtenRoadmap } from "./spec-json-helpers.ts";
import { git, jig, writeFile } from "./task-helpers.ts";

const add = (dir: string, ...args: string[]): ReturnType<typeof jig> => jig(dir, ["spec", "item", "add", "idea-x", ...args]);

test("an item goes where it was asked: bottom by default, on top, or after another", async (t) => {
  const dir = ownTree(t, "commit");
  const alpha = await handleOf(dir, "Alpha item continued here");
  let r = await add(dir, "--phase", "1", "--text", "Bottom by default");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("branch: spec/idea-x (into main)"), r.out);
  assert.ok(r.out.includes(`commit: ${git(dir, "rev-parse", "spec/idea-x").trim()}`), r.out);
  assert.ok(r.out.includes("pushed: no"), r.out);
  assert.ok(r.out.includes("pull request: none"), r.out);
  assert.ok(r.out.includes("merged: no"), r.out);
  r = await add(dir, "--phase", "1", "--text", "On top", "--top");
  assert.equal(r.code, 0, r.err);
  r = await add(dir, "--phase", "1", "--text", "After alpha", "--after", alpha);
  assert.equal(r.code, 0, r.err);
  assert.equal(
    itemLines(writtenRoadmap(dir)),
    "- [ ] On top\n- [ ] Alpha item\n  continued here\n- [ ] After alpha\n- [x] Beta item\n- [ ] fog: gamma area — why\n- [ ] Bottom by default",
  );
  assert.ok(writtenRoadmap(dir).includes("Why this phase.\n\n- [ ] On top"));
});

test("an item added to a phase with no items keeps the section readable", async (t) => {
  const dir = ownTree(t, "commit");
  let r = await add(dir, "--phase", "2", "--text", "First of two", "--json");
  assert.equal(r.code, 0, r.err);
  assert.ok(writtenRoadmap(dir).includes("## Phase 2 — Two\n\n- [ ] First of two\n\n## Waves"), writtenRoadmap(dir));
  r = await add(dir, "--phase", "2", "--text", "Second of two", "--json");
  assert.equal(r.code, 0, r.err);
  assert.ok(writtenRoadmap(dir).includes("- [ ] First of two\n- [ ] Second of two\n\n## Waves"), writtenRoadmap(dir));
});

test("the answer in JSON gives the item and where it went, its text on one line", async (t) => {
  const dir = ownTree(t, "commit");
  const r = await add(dir, "--phase", "2", "--text", 'Says "quoted"\tand tabbed', "--json");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes('"data":{"spec":"idea-x","item":{"id":"i-'), r.out);
  assert.ok(
    r.out.includes('"text":"Says \\"quoted\\" and tabbed","checked":false,"task":null,"fog":false,"phase":2},"write":{"target":"spec:idea-x","branch":"spec/idea-x","base":"main"'),
    r.out,
  );
});

test("every refusal says its code and writes nothing", async (t) => {
  const dir = ownTree(t, "commit");
  const code = async (args: readonly string[], want: string, also?: string): Promise<void> => {
    const r = await jig(dir, ["spec", "item", ...args, "--json"]);
    assert.ok(r.out.includes(`"code":"${want}"`), `${args.join(" ")}: ${r.out}`);
    if (also !== undefined) assert.ok(r.out.includes(also), r.out);
  };
  await code(["add", "idea-x", "--text", "x"], "usage");
  await code(["add", "idea-x", "--phase", "x", "--text", "x"], "usage");
  await code(["add", "idea-x", "--phase", "1", "--text", "  "], "usage");
  await code(["add", "../up", "--phase", "1", "--text", "x"], "usage");
  await code(["add", "idea-x", "--phase", "1", "--text", "x", "--revision", "abc"], "usage");
  await code(["add", "idea-x", "--phase", "1", "--text", "x", "--bogus"], "usage");
  await code(["bogus", "idea-x"], "usage");
  await code(["add", "idea-x", "--phase", "9", "--text", "x"], "not-found", "no phase 9");
  await code(["add", "nope", "--phase", "1", "--text", "x"], "not-found");
  await code(["add", "idea-x", "--phase", "1", "--text", "Beta item"], "already-exists");
  await code(["add", "idea-x", "--phase", "1", "--text", "x", "--after", "i-000000000000"], "not-found");
  assert.equal(aheadOfMain(dir), 0);
  assert.deepEqual(treeGone(dir), { tree: false, lock: false, worktrees: 1 });
});

test("a spec that is only in a working tree is not found until it is committed", async (t) => {
  const dir = ownTree(t, "commit");
  writeFile(dir, ".ai/specs/loose/spec.md", "# Loose\n");
  writeFile(dir, ".ai/specs/loose/roadmap.md", "## Phase 1 — One\n");
  const r = await jig(dir, ["spec", "item", "add", "loose", "--phase", "1", "--text", "x", "--json"]);
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('"code":"not-found"'), r.out);
  assert.ok(r.out.includes("until it is committed"), r.out);
});

test("a CRLF roadmap stays CRLF", async (t) => {
  const dir = ownTree(t, "commit");
  writeFile(dir, ".ai/specs/idea-x/roadmap.md", "# R\r\n\r\n## Phase 1 — One\r\n\r\n- [ ] One\r\n");
  commitAll(dir, "crlf");
  git(dir, "push", "-q", "origin", "main");
  const r = await add(dir, "--phase", "1", "--text", "Two", "--json");
  assert.equal(r.code, 0, r.err);
  const text = writtenRoadmap(dir);
  const lines = text.split("\n").length - 1;
  assert.equal(lines, 6);
  assert.equal((text.match(/\r/g) ?? []).length, lines);
  // The checkout's own file was never touched.
  assert.equal(fs.readFileSync(path.join(dir, ".ai/specs/idea-x/roadmap.md"), "utf8"), "# R\r\n\r\n## Phase 1 — One\r\n\r\n- [ ] One\r\n");
});
