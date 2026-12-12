// upgrade.merge in `jig upgrade`: unset it says the agent merges the upgrade's own pull request, and a value that is neither
// agent nor human reads as human, so the upgrade ships at agent.git's level. Moved from v0.51.2 tests/config.t.sh (task
// bash-tests-to-ts-5, block CF2): test_config_upgrade_merge_reads_agent_by_default_and_human_when_invalid; the live twin in
// tests/config-readers.t.sh calls the bash function jig_upgrade_merge and stays with the bash.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { copyProject, prototype } from "./fixture-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";
import { git, jig } from "./task-helpers.ts";
import { repoRoot, tmpDir } from "./helpers.ts";
import { bundledCheckout } from "./status-head-helpers.ts";

/**
 * An installed project with an origin (a bare `origin.git` inside it), one framework file removed and committed, so an
 * upgrade has a change to ship: built once per process, and copied for each test.
 */
const installed = (): Promise<string> =>
  prototype("config-keys-upgrade-install", (c): Promise<string> => {
    const dir = tmpDir(c);
    git(dir, "init", "-q", "-b", "main", ".");
    git(dir, "commit", "-q", "--allow-empty", "-m", "init");
    return jig(dir, ["init", "--from", bundledCheckout(), "--unreleased", "--adapters", "claude"]).then((r) => {
      assert.equal(r.code, 0, r.err);
      git(dir, "add", "-A");
      git(dir, "commit", "-q", "-m", "jig");
      fs.appendFileSync(path.join(dir, ".git", "info", "exclude"), "origin.git/\n");
      const remote = path.join(dir, "origin.git");
      fs.mkdirSync(remote);
      git(remote, "init", "-q", "--bare", ".");
      git(dir, "remote", "add", "origin", remote);
      fs.rmSync(path.join(dir, ".ai/templates/scheduler/cron.txt"));
      git(dir, "commit", "-q", "-am", "gone");
      git(dir, "push", "-q", "origin", "main");
      fs.appendFileSync(path.join(dir, ".ai/config.local.yaml"), "agent.git: push\n");
      return dir;
    });
  });

async function project(t: TestCtx): Promise<string> {
  return copyProject(t, await installed());
}

async function shipped(dir: string): Promise<{ err: string; mergeBy: unknown; levelKey: unknown }> {
  const r = await jig(dir, ["upgrade", "--unreleased", "--from", bundledCheckout(), "--json"], { env: { JIG_NOW: "1764633600" } });
  const data = (JSON.parse(r.out) as { data: { git: { merge_by: unknown; level_key: unknown } } }).data;
  return { err: r.err, mergeBy: data.git.merge_by, levelKey: data.git.level_key };
}

test("upgrade.merge unset is agent: the upgrade ships at merge, whatever agent.git says", async (t) => {
  const dir = await project(t);
  const r = await shipped(dir);
  assert.equal(r.mergeBy, "agent");
  assert.equal(r.levelKey, "upgrade.merge");
  assert.match(r.err, /^upgrade: shipping at merge \(upgrade\.merge\)$/m);
});

test("upgrade.merge that is neither agent nor human reads as human: the upgrade ships at agent.git's level", async (t) => {
  const dir = await project(t);
  fs.appendFileSync(path.join(dir, ".ai/config.local.yaml"), "upgrade.merge: sometimes\n");
  const r = await shipped(dir);
  assert.equal(r.mergeBy, "human");
  assert.equal(r.levelKey, "agent.git");
  assert.match(r.err, /^upgrade: shipping at push \(agent\.git\)$/m);
});
