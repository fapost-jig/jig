// The decisions that differ from the request on the staging flow (core/spec/differs.ts; convention-test-layers, layer 2):
// the finishing task's pull request into staging names them (`jig task ship`), also when its state does not say it
// finishes, and no other task takes them. The promotion into main is epic-differs-promote.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BLOCK, HEADING, SPEC, specPath } from "./epic-differs-kit.ts";
import { cutEpics, message, readyFin, roadmapPath, taskShipRun, workspace } from "./epic-kit.ts";
import { Stub } from "./forge-stub.ts";
import { git } from "./kit.ts";
import { has, lacks, promoteScene, rev, rewriteState } from "./promote-kit.ts";

/** task/FIN cut from epic/x with the spec removed, and T-9 cut from main after x was once removed there too. */
const scene = promoteScene("differs-staging", () =>
  cutEpics()
    .commit("epic/x", "Spec of x", { [specPath()]: SPEC })
    .commit("task/FIN", "Finish epic x", { [specPath()]: null, [roadmapPath()]: null }, { from: "epic/x" })
    .commit("main", "An earlier spec, marked", { ".ai/specs/old/spec.md": SPEC, ".ai/specs/old/roadmap.md": "# Roadmap: old\n" })
    .commit("main", "Finish it", { ".ai/specs/old/spec.md": null, ".ai/specs/old/roadmap.md": null })
    .task("T-9", "nine.txt", "work of T-9", "main"),
);

test("the finishing task's ship names the decisions, also without finishes_epic in its state", async (t) => {
  const dir = await scene(t);
  readyFin(dir, "T1");
  rewriteState(dir, "FIN", (x) => x.replace(/^finishes_epic: .*\n/m, ""));
  const stub = new Stub(dir);
  const r = await taskShipRun(dir, stub);
  assert.equal(r.rc, 0, r.all);
  has(r.out, "task ship: decisions that differ from the request named: 2\n");
  has(stub.createBody ?? "", BLOCK);
  lacks(r.out, "may keep its old text");
});

test("the ship says the pull request already open may keep its old text, after it has said it is open", async (t) => {
  const dir = await scene(t);
  readyFin(dir, "T1");
  const stub = new Stub(dir);
  stub.existing = "https://github.com/example/example/pull/99";
  stub.base = "staging";
  const r = await taskShipRun(dir, stub);
  const kept = "task ship: a pull request already open may keep its old text: check that it names them, and add by hand what is missing\n";
  has(r.out, kept);
  assert.ok(r.out.indexOf("(already open)") < r.out.indexOf(kept), r.out);
});

test("a task that finishes no epic takes no block", async (t) => {
  const dir = await scene(t);
  git(dir, "checkout", "-q", "task/T-9");
  workspace(dir, "T-9", { class: "T1", status: "ready", base_branch: "main", base_commit: rev(dir, "origin/main"), knowledge_consolidated: "true" });
  message(dir);
  const stub = new Stub(dir);
  const r = await taskShipRun(dir, stub, "T-9");
  assert.equal(r.rc, 0, r.all);
  lacks(r.all, "differ");
  lacks(stub.createBody ?? "", HEADING);
});
