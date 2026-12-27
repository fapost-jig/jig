// An epic from staging to the pull request into main (convention-test-layers, layer 2;
// adr-20261214-an-epic-reaches-the-base-branch-through-staging-as-one-finishing-task): `taskPromote` whole on a CI runner with no
// workspace takes the finishing task as one, leaves the epic's own task out, and warns when main outran the epic's release notes.
// The way into staging is epic-staging-whole.test.ts, the warning alone epic-staging-carries.test.ts. Moved from
// epic-through-staging.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { builtEpic, finish } from "./epic-kit.ts";
import { has, Hist, PromoForge, promoteBase, promoteCall, rev } from "./promote-kit.ts";

const base = promoteBase("git");

test("on CI the finishing task brings the epic to main, and a task of the epic is left out; main outran its release notes", async (t) => {
  const dir = await base(t);
  builtEpic().apply(dir);
  const raise = `Raise the version\n\nRelease-Notes-Through: ${rev(dir, "origin/main")}`;
  finish(new Hist().exists("epic/x"))
    .commit("task/FIN", raise, { VERSION: "1.1.0\n" })
    .land("FIN")
    .colleague("main", "other.txt", "another promotion")
    .apply(dir);
  const forge = new PromoForge();
  forge.prHead = rev(dir, "origin/task/FIN");
  const r = await promoteCall(dir, ["--commit", rev(dir, "origin/staging"), "--all"], { forge, env: { CI: "true" } });
  assert.equal(r.answer?.rc, 0, r.out + r.err);
  has(r.out, "task promote: skipped T-3: ");
  has(r.out, "task promote: FIN: promoted");
  has(r.out, "1 promoted, 0 refused, 0 need a person");
  has(r.out, "warning: the release notes do not describe all of main: 1 commit(s) reached the base after");
  has(forge.createBody ?? "", "The release notes do not describe all of main");
  assert.equal(forge.creates(), 1);
  assert.ok(forge.created("task/FIN"));
});
