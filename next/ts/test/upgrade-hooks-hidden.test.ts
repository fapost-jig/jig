// What `jig upgrade` does about a hook in a file git hides (core/install/upgrade.ts `hiddenHooks` and `doHooks`,
// adr-20261221-jig-connects-its-hooks-into-the-runtime-config): it writes nothing, records nothing and asks the person nothing in the
// commit; it says how to connect the hook in the copy the command was run in. The phases, on the tiny project of upgrade-kit.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it as test } from "node:test";
import { repoRoot } from "./helpers.ts";
import { HOOK_ENTRIES } from "../src/core/install/hook-entries.ts";
import { writeFile } from "./kit.ts";
import { exists, read, tiny, upgradeRun } from "./upgrade-kit.ts";

const project = tiny("github");
const CLAUDE = ".claude/settings.json";
const CODEX = ".codex/hooks.json";
const CHECK = HOOK_ENTRIES.find((e) => e.runtime === "claude" && e.hook === "check-on-edit");
const SAID = "git ignores this file, so an upgrade does not write it; to connect the hook in this copy of the project, run `.ai/scripts/jig init --hooks` here";

const RUNNING = fs.readFileSync(path.join(repoRoot, "scripts", "VERSION"), "utf8").trim();

function hide(dir: string): void {
  // The code the named command would run: this jig's own version.
  writeFile(dir, ".ai/scripts/VERSION", `${RUNNING}\n`);
  fs.appendFileSync(path.join(dir, ".gitignore"), `${CLAUDE}\n${CODEX}\n`);
}

describe("upgrade: hooks in ignored files", () => {
  test("a hidden file is not written: keep-ignored, no record, nothing of it for the commit", async (t) => {
    const dir = project(t);
    hide(dir);
    const manifest = read(dir, ".ai/manifest");
    for (const dry of [true, false]) {
      const r = upgradeRun(dir);
      r.u.doHooks(dry, await r.u.hiddenHooks(), true);
      assert.ok(r.out().includes(`keep-ignored ${CLAUDE} (check-on-edit hook)\n  ${SAID} once this version is merged\n`), r.out());
      assert.deepEqual(r.u.d.hooks.map((h) => [h.file, h.action]), [[CLAUDE, "keep-ignored"], [CODEX, "keep-ignored"]]);
      assert.deepEqual([r.u.hooks.files, r.u.hooks.connected, [...r.u.hooks.records]], [[], [], []]);
      assert.equal(exists(dir, CLAUDE) || exists(dir, CODEX), false);
    }
    // A run that changes nothing leaves nothing to merge.
    const same = upgradeRun(dir);
    same.u.doHooks(false, await same.u.hiddenHooks());
    assert.ok(same.out().includes(`  ${SAID}\n`), same.out());
    // A dry run over an older copy speaks of the code the run would place.
    writeFile(dir, ".ai/scripts/VERSION", "0.50.0\n");
    const dry = upgradeRun(dir);
    dry.u.doHooks(true, await dry.u.hiddenHooks(), true, RUNNING);
    assert.ok(dry.out().includes(`  ${SAID} once this version is merged\n`), dry.out());
    writeFile(dir, ".ai/scripts/VERSION", `${RUNNING}\n`);
    // A linked project's run never commits, whatever else it connected.
    const linked = upgradeRun(dir);
    linked.u.doHooks(false, await linked.u.hiddenHooks(), null);
    assert.ok(linked.out().includes(`  ${SAID}\n`), linked.out());
    assert.equal(read(dir, ".ai/manifest"), manifest);
  });

  test("a hidden file Jig cannot edit names the next step and stays out of the manual steps", async (t) => {
    const dir = project(t);
    hide(dir);
    writeFile(dir, CLAUDE, "// mine\n{}\n");
    const r = upgradeRun(dir);
    // The command may not be in the project until this run's change is merged: the line says so, in full.
    const moved = upgradeRun(dir);
    moved.u.doHooks(false, await moved.u.hiddenHooks(), true);
    assert.ok(moved.out().includes("keep-malformed .claude/settings.json\n  not plain JSON (comments, a trailing comma or other text); Jig edits only plain JSON; once this version is merged, run `.ai/scripts/jig init --hooks`, which prints the lines to add\n"), moved.out());
    r.u.doHooks(false, await r.u.hiddenHooks());
    assert.match(r.out(), /^keep-malformed \.claude\/settings\.json\n {2}not plain JSON.*; run `\.ai\/scripts\/jig init --hooks`, which prints the lines to add$/m);
    assert.deepEqual(r.u.hooks.malformed, []);
    assert.ok(!(await r.u.manualSteps("1.0.0")).join("\n").includes("settings"));
  });

  test("a run in Jig's own tree judges the copy it was started in", async (t) => {
    const copy = project(t);
    const tree = project(t);
    hide(tree);
    writeFile(copy, CLAUDE, `${JSON.stringify({ hooks: { PostToolUse: [CHECK?.group] } })}\n`);
    const r = upgradeRun(tree);
    r.u.main = copy;
    r.u.tree = tree;
    r.u.doHooks(false, await r.u.hiddenHooks());
    assert.deepEqual(r.u.d.hooks.map((h) => [h.file, h.action]), [[CODEX, "keep-ignored"]]);
    assert.equal(exists(tree, CLAUDE), false);
  });
});
