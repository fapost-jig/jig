// The promotion of the finishing task into main names the decisions that differ from the request (`sendPromotion`,
// core/spec/differs.ts; convention-test-layers, layer 2), and that of any other task none. The pull request into staging
// is epic-differs-staging.test.ts.

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { FIRST, HEADING, BLOCK, SPEC, specPath } from "./epic-differs-kit.ts";
import { cutEpics, roadmapPath } from "./epic-kit.ts";
import { writeFile } from "./kit.ts";
import { has, lacks, PromoForge, promoteRun, promoteScene, rev, send, sendInput } from "./promote-kit.ts";

/** task/FIN cut from epic/x with the spec removed, and T-9 cut from main after x was once removed there too. */
const scene = promoteScene("differs-promote", () =>
  cutEpics()
    .commit("epic/x", "Spec of x", { [specPath()]: SPEC })
    .commit("task/FIN", "Finish epic x", { [specPath()]: null, [roadmapPath()]: null }, { from: "epic/x" })
    .commit("main", "An earlier spec, marked", { ".ai/specs/old/spec.md": SPEC, ".ai/specs/old/roadmap.md": "# Roadmap: old\n" })
    .commit("main", "Finish it", { ".ai/specs/old/spec.md": null, ".ai/specs/old/roadmap.md": null })
    .task("T-9", "nine.txt", "work of T-9", "main"),
);

test("a promotion of a task that finishes no epic takes no block", async (t) => {
  const dir = await scene(t);
  const forge = new PromoForge();
  await send(promoteRun(dir, { forge }), sendInput(dir, { id: "T-9" }));
  lacks(forge.createBody ?? "", HEADING);
});

test("the promotion of the finishing task names them, in a given body too, and warns where the spec is nowhere", async (t) => {
  const dir = await scene(t);
  const tip = rev(dir, "origin/task/FIN");
  const finishes = [{ name: "epic/x", tip: rev(dir, "origin/epic/x"), how: "finishes" as const }];
  const forge = new PromoForge();
  const p = promoteRun(dir, { forge });
  await send(p, sendInput(dir, { id: "FIN", tip, osha: tip, sh: "abc1234", epics: finishes }));
  has(p.out(), "task promote: decisions that differ from the request named: 2\n");
  has(forge.createBody ?? "", `\n\n${BLOCK}`);
  lacks(p.out(), "may keep its old text");

  const open = new PromoForge();
  open.openMain = "https://github.com/example/example/pull/7\n";
  const again = promoteRun(dir, { forge: open });
  await send(again, sendInput(dir, { id: "FIN", tip, osha: tip, sh: "abc1234", epics: finishes }));
  has(again.out(), "(already open)\n");
  has(again.out(), "task promote: a pull request already open may keep its old text: check that it names them");

  writeFile(dir, "body.md", `Mine.\n${FIRST}\n`);
  const given = new PromoForge();
  await send(promoteRun(dir, { forge: given }), sendInput(dir, { id: "FIN", tip, osha: tip, sh: "abc1234", epics: finishes, bodyFile: path.join(dir, "body.md") }));
  assert.equal((given.createBody ?? "").split(FIRST).length, 2, given.createBody);
  has(given.createBody ?? "", "- jobs run in the sandbox too");

  const lost = promoteRun(dir);
  await send(lost, sendInput(dir, { id: "FIN", tip, osha: tip, sh: "abc1234", epics: [{ name: "epic/gone", tip, how: "finishes" }] }));
  has(lost.err(), "warning: task promote: cannot find the removed .ai/specs/gone/ in git history");
  lacks(lost.forge.createBody ?? "", HEADING);
});
