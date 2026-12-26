// `jig config get` and the text of `jig config keys`: the value a clone gets for a key and the layer it comes from, held on the
// core (convention-test-layers, layer 2; no git is started). The dispatcher's words are test/scenario/config.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { getText, keysText } from "../src/core/config/command.ts";
import { JigError } from "../src/core/errors.ts";
import { paths } from "../src/core/os/paths.ts";
import { tmpDir } from "./helpers.ts";
import { coreCtx, writeFile } from "./kit.ts";
import type { CoreCtx, TestCtx } from "./kit.ts";

/** A project with the two settings files given; a file not given does not exist. */
function clone(t: TestCtx, project: string, local?: string): CoreCtx {
  const dir = paths.fromOs(tmpDir(t));
  writeFile(dir, ".ai/config.yaml", project);
  if (local !== undefined) writeFile(dir, ".ai/config.local.yaml", local);
  return coreCtx(dir);
}

/** The line of `key` in the table. */
function line(ctx: CoreCtx, key: string): string {
  return keysText(ctx).split("\n").find((l) => l.startsWith(`${key} `)) ?? "";
}

test("get names the value and the layer that gave it, and the default when that is another value", (t) => {
  const ctx = clone(t, "git.base_branch: develop\nhousekeeping.cadence: 5d\nverify.full_run: local\n", "housekeeping.cadence: 3d\nroute.depth: lean\n");
  assert.equal(getText(ctx, "housekeeping.cadence").out, "housekeeping.cadence: 3d (local: .ai/config.local.yaml; default: 1d)\n");
  assert.equal(getText(ctx, "git.base_branch").out, "git.base_branch: develop (project: .ai/config.yaml; default: main)\n");
  assert.equal(getText(ctx, "verify.full_run").out, "verify.full_run: local (project: .ai/config.yaml)\n");
  assert.equal(getText(ctx, "agent.git").out, "agent.git: none (default)\n");
});

test("get says what answers for a key that has no default and is not set", (t) => {
  assert.equal(getText(clone(t, ""), "autopilot.git").out, "autopilot.git: not set (default)\n  The git level of an autopilot run; when unset, agent.git answers.\n");
});

test("a local-only key the team's file sets is not in force: get and the table answer the default", (t) => {
  const ctx = clone(t, "agent.git: merge\n");
  assert.equal(getText(ctx, "agent.git").out, "agent.git: none (default)\n");
  assert.match(line(ctx, "agent.git"), /^agent\.git +none +default +local only$/);
});

test("the Telegram token is never printed, by get or by the table; whether one is set is", (t) => {
  const set = clone(t, "", "notify.telegram.token: SECRET123\n");
  assert.equal(getText(set, "notify.telegram.token").out, "notify.telegram.token: ******** (local: .ai/config.local.yaml)\n");
  assert.match(line(set, "notify.telegram.token"), /^notify\.telegram\.token +\*{8} +local +local only$/);
  assert.doesNotMatch(keysText(set) + JSON.stringify(getText(set, "notify.telegram.token")), /SECRET123/);
  assert.match(getText(clone(t, ""), "notify.telegram.token").out, /^notify\.telegram\.token: not set \(default\)\n/);
});

test("get refuses a key jig does not read, and warns of a value `config set` would refuse", (t) => {
  const ctx = clone(t, "", "agent.git: yes\n");
  assert.throws(
    () => getText(ctx, "agent.gti"),
    (e: unknown) => e instanceof JigError && e.code === "unknown-key" && e.message === "config get: agent.gti is not a key jig reads (jig config keys lists every key)",
  );
  assert.deepEqual(getText(ctx, "agent.git"), {
    out: "agent.git: yes (local: .ai/config.local.yaml; default: none)\n",
    warning: "config: agent.git: jig config set would refuse this value: not a level: none, commit, push, pr or merge",
  });
  assert.equal(getText(ctx, "route.depth").warning, undefined);
});

test("the table shows the value in force, its source and scope, and the default where the value is another", (t) => {
  const ctx = clone(t, "git.base_branch: develop\nverify.full_run: local\n", "housekeeping.cadence: 3d\nrun.exec: docker compose exec -T app\n");
  assert.match(keysText(ctx), /^key +value +source +scope\n/);
  assert.equal(line(ctx, "git.base_branch"), `${"git.base_branch".padEnd(31)}${"develop".padEnd(25)}${"project".padEnd(9)}${"project".padEnd(13)}default: main`);
  assert.equal(line(ctx, "verify.full_run"), `${"verify.full_run".padEnd(31)}${"local".padEnd(25)}${"project".padEnd(9)}project`);
  assert.equal(line(ctx, "agent.git"), `${"agent.git".padEnd(31)}${"none".padEnd(25)}${"default".padEnd(9)}local only`);
  assert.equal(line(ctx, "housekeeping.cadence"), `${"housekeeping.cadence".padEnd(31)}${"3d".padEnd(25)}${"local".padEnd(9)}${"local".padEnd(13)}default: 1d; not mentioned in .ai/config.yaml`);
  assert.equal(line(ctx, "run.exec"), `${"run.exec".padEnd(31)}docker compose exec -T app ${"local".padEnd(9)}${"local only".padEnd(13)}default: auto`, "a value wider than its column keeps a blank after it");
});
