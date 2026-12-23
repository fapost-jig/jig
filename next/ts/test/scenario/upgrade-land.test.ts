// `jig upgrade --land` through the whole CLI (convention-test-layers, layer 3): the envelope of `--json` with `land` in it, the contract
// Jig 0.51.2 reads when it hands an upgrade over (`JIG_UPGRADE_JSON_DATA` and `_JIG_JSON_CODES`: the data object alone on stdout, and a
// refusal's code on the line before its message, behind a unit separator, stdout empty), and the dispatcher's own words (the usage of
// `--land` with another argument and of `--branches` with `--land`). What a landing decides is test/upgrade-landing*.test.ts. Moved
// from upgrade-land.test.ts and upgrade-handoff.test.ts.

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { forge } from "../kit.ts";
import { has } from "../promote-kit.ts";
import { PATH_NO_JIG } from "../status-head-helpers.ts";
import { BRANCH, LAND_PR, landTiny, programsEnv } from "../upgrade-kit.ts";
import { jig } from "../task-helpers.ts";
import { tmpDir } from "../helpers.ts";

/** `jig upgrade --land <args>`: the fake forge, `gh` and `glab` found on a PATH that holds no global jig (a `--land` is handed to a newer one). */
const land = (l: ReturnType<typeof landTiny>, args: readonly string[], env: Record<string, string> = {}): ReturnType<typeof jig> =>
  jig(l.dir, ["upgrade", "--land", ...args], {
    forge: forge(l.rules),
    env: { PATH: `${(programsEnv()["PATH"] ?? "").split(path.delimiter)[0]}${path.delimiter}${PATH_NO_JIG}`, ...env },
  });

test("jig upgrade --land --json brings a merged upgrade here and reports it in the envelope, one line on stdout", async (t) => {
  const l = landTiny(t, "merged");
  const r = await land(l, ["--json"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.split("\n").filter((x) => x !== "").length, 1, `stdout held more than one line: ${r.out}`);
  const env = JSON.parse(r.out) as { schema: number; data: { outcome: string; land: { base: string } } };
  assert.equal(env.schema, 1);
  assert.equal(env.data.outcome, "landed");
  assert.equal(env.data.land.base, "main");
  has(r.err, `upgrade: landed ${BRANCH} (${LAND_PR})`);
});

test("under the contract of Jig 0.51.2 the data object is alone on stdout, and a refusal's code stands on the line before its message", async (t) => {
  const contract = { JIG_UPGRADE_JSON_DATA: "1", _JIG_JSON_CODES: "1" };
  const merged = landTiny(t, "merged");
  const r = await land(merged, ["--json"], contract);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^\{"mode":"copy","dry_run":false,.*"outcome":"landed".*\}\n$/);
  assert.doesNotMatch(r.out, /"schema"/, "an envelope inside an envelope");

  const open = landTiny(t, "open");
  const refused = await land(open, ["--json"], contract);
  assert.equal(refused.code, 1);
  assert.equal(refused.out, "", "a refusal put something on stdout");
  assert.match(refused.err, new RegExp(`\\x1fjig: code: not-merged\\njig: error: upgrade --land: the pull request of ${BRANCH.replace(/[./]/g, "\\$&")} is not merged yet`));
});

test("--land takes no other argument, and --branches cannot be combined with it", async (t) => {
  const dir = tmpDir(t);
  const extra = await jig(dir, ["upgrade", "--land", "--bogus"]);
  assert.equal(extra.code, 1);
  has(extra.err, "upgrade: --land takes no other argument: --bogus");
  const both = await jig(dir, ["upgrade", "--branches", "--land"]);
  assert.equal(both.code, 1);
  has(both.err, "upgrade: --branches cannot be combined with --land");
});
