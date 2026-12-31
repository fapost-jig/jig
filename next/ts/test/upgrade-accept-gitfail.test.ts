// A git read that fails is never read as "nothing changed" (core/install/upgrade-accept.ts, core/housekeeping/branches.ts
// `manifestPathsAt`, `isJigsCommit`, `notJigs`; convention-test-layers, layer 2), and a manifest that lists nothing guards nothing.
// adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself, amendment of 2026-12-31.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { CoreCtxOpts } from "./kit.ts";
import { notJigs } from "../src/core/housekeeping/branches.ts";
import { BRANCH, FROM, LABEL, branchOn, carry, manifestText, merging, personCommit } from "./upgrade-kit.ts";
import { coreCtx, git } from "./kit.ts";

const BUNDLE = ".ai/scripts/jig";

const failing = (hit: (args: readonly string[]) => boolean): NonNullable<CoreCtxOpts["wrapExec"]> => (inner) => async (cmd, args, o) =>
  cmd === "git" && hit(args) ? { code: 128, stdout: Buffer.from(""), stderr: Buffer.from("fatal: broken") } : inner(cmd, args, o);

test("an unreadable manifest, or one that lists nothing, never lets a changed Jig file through", async (t) => {
  for (const manifest of ["unreadable", "empty"] as const) {
    const { dir, gh } = merging(t, "pr");
    const listed = manifestText(FROM, "copy", [`abc ${BUNDLE}`]);
    personCommit(dir, "main", { message: "jig on main", files: { ".ai/manifest": listed, [BUNDLE]: "old\n" } });
    branchOn(dir, BRANCH, { files: { ".ai/manifest": manifest === "empty" ? manifestText(LABEL) : manifestText(LABEL, "copy", [`abc ${BUNDLE}`]) } });
    const jig = git(dir, "rev-parse", BRANCH).trim();
    const tip = personCommit(dir, BRANCH, { files: { [BUNDLE]: "changed by hand\n" } });
    const { refusal } = await carry(dir, {
      gh,
      accept: tip,
      ...(manifest === "unreadable" ? { wrapExec: failing((a) => a.includes(`${jig}:.ai/manifest`)) } : {}),
    });
    assert.ok(refusal !== undefined, `${manifest}: not refused`);
    assert.equal(gh.merges.length, 0, manifest);
  }
});

test("a commit git cannot diff is not taken for Jig's: the upgrade refuses and housekeeping keeps the branch", async (t) => {
  const { dir, gh } = merging(t, "pr");
  branchOn(dir, BRANCH);
  const copy = personCommit(dir, BRANCH, { message: `Upgrade Jig ${LABEL} -> ${LABEL}`, files: { "mine.txt": "mine\n" } });
  const broken = failing((a) => a.includes("diff-tree") && a.includes(`${copy}^`));
  const { refusal } = await carry(dir, { gh, wrapExec: broken });
  assert.ok(refusal !== undefined);
  assert.equal(gh.merges.length, 0);
  assert.equal((await notJigs(coreCtx(dir, { wrapExec: broken }), "refs/heads/main", `refs/heads/${BRANCH}`, LABEL)).ok, false);
});
