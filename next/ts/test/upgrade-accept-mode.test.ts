// The modes `--accept-commits` does not apply to (core/install/upgrade.ts `run`; convention-test-layers, layer 2): under
// `upgrade.merge: human`, in the checkout and in link mode it is refused before anything changes, never dropped.
// adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself, amendment of 2026-12-31.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { configSet, localSet } from "./promote-kit.ts";
import { RUNNING, listed, merging, newerJig, refusal, upgradeRun, wholeRun } from "./upgrade-kit.ts";
import { git } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

const SHA = "a".repeat(40);

test("under upgrade.merge human, in the checkout and in link mode the flag is refused before anything changes", async (t) => {
  const source = newerJig(tmpDir(t), RUNNING);
  const whole = async (setup: (dir: string) => void): Promise<{ code: string; message: string }> => {
    const { dir, gh } = merging(t, "pr");
    setup(dir);
    const before = git(dir, "status", "--porcelain");
    const r = upgradeRun(dir, { gh, accept: SHA });
    const said = await refusal(r.u.run({ from: source, dryRun: false, unreleased: true, quiet: false }, dir, undefined));
    await r.u.closeTree();
    assert.equal(git(dir, "status", "--porcelain"), before);
    assert.equal(listed(dir, "jig/*"), "");
    return said;
  };
  assert.match((await whole(() => undefined)).message, /no upgrade branch/);
  const refused = async (setup: (dir: string) => void, words: RegExp): Promise<void> => {
    const r = await whole(setup);
    assert.match(r.message, words);
    assert.equal(r.code, "usage");
  };
  await refused((dir) => localSet(dir, "upgrade.merge", "human"), /upgrade\.merge: human/);
  await refused((dir) => configSet(dir, "git.branch_per_task", "false"), /works in this checkout/);
  const linked = (dir: string): void => {
    const manifest = path.join(dir, ".ai/manifest");
    fs.writeFileSync(manifest, fs.readFileSync(manifest, "utf8").replace("jig.mode: copy", "jig.mode: link"));
  };
  await refused(linked, /link mode/);
});

test("the flag given to the command reaches the run", async (t) => {
  const { dir, gh } = merging(t, "pr");
  localSet(dir, "upgrade.merge", "human");
  const r = await wholeRun(dir, ["--from", newerJig(tmpDir(t), RUNNING), "--unreleased", "--accept-commits", SHA], { gh });
  assert.equal(r.refused?.code, "usage");
  assert.match(r.refused?.message ?? "", /upgrade\.merge: human/);
});
