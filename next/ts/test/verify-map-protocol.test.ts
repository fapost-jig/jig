// The project map as `jig verify` hands it to a profile (`.ai/verify/<profile>.map`, JIG_VERIFY_MAPPED): parsed once by jig itself and
// given to a profile that declares `scope: [changed, map]`, never to one that declares `scope: [changed]` alone, even when a map file
// is on disk or the variable is exported; absent when there is no map; never read for a run with no changed file; and a broken map fails
// the one profile that reads it without starting it, while an unrelated profile still runs. End to end in-process on a project `jig init`
// installed, with probe profiles reporting what they receive. The map's own line and glob mechanics are in verify-map.test.ts.
// Moved from tests/verify.t.sh at v0.51.2 (task bash-tests-to-ts-6): test_verify_map_scope_*, test_verify_scope_changed_only_*,
// test_verify_map_line_with_no_decision_*, test_verify_map_dash_mixed_with_filters_*. Rests on ADR-0041 (the map protocol).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { commitAll, installedCopy, probeProfile, skipOnWindows, verify, write } from "./verify-gate-helpers.ts";

type T = { after(fn: () => void): void };

/** A committed installed project (generic) with the probe profile `probe` declaring `scope`, and a map for it when given. */
async function project(t: T, scope: string, map?: string, extra: readonly string[] = []): Promise<string> {
  const root = await installedCopy(t, "verify-map-protocol-generic", "generic");
  probeProfile(root, "probe", scope);
  for (const name of extra) probeProfile(root, name, "scope: [changed]");
  if (map !== undefined) write(root, ".ai/verify/probe.map", map);
  commitAll(root, "add probe profile");
  return root;
}

const touchReadme = (root: string): void => fs.appendFileSync(path.join(root, "README.md"), "unstaged-change\n");
const ran = (root: string, name: string): boolean => fs.existsSync(path.join(root, `${name}.ran`));

test("a profile that declares map scope is handed the decided paths, and its result names the map", skipOnWindows, async (t) => {
  const root = await project(t, "scope: [changed, map]", "README.md fixture-filter::\n");
  touchReadme(root);
  const r = await verify(root, ["--changed", "--profile", "probe"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("probe: mapped-set"), r.out);
  assert.ok(r.out.includes("README.md\tfixture-filter::"), r.out);
  assert.ok(r.out.includes("RESULT probe: pass (scope: changed, 1 files, map .ai/verify/probe.map)"), r.out);
});

test("a profile that declares changed scope alone is never handed a map, even one on disk or an exported JIG_VERIFY_MAPPED", skipOnWindows, async (t) => {
  const root = await project(t, "scope: [changed]", "README.md fixture-filter::\n");
  touchReadme(root);
  const r = await verify(root, ["--changed", "--profile", "probe"], { env: { JIG_VERIFY_MAPPED: "/tmp/should-not-leak" } });
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("probe: mapped-unset"), r.out);
  assert.ok(!r.out.includes("map .ai/verify/probe.map"), r.out);
});

test("a map profile with no map file gets no mapped list", skipOnWindows, async (t) => {
  const root = await project(t, "scope: [changed, map]");
  touchReadme(root);
  const r = await verify(root, ["--changed", "--profile", "probe"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("probe: mapped-unset"), r.out);
  assert.ok(!r.out.includes("map .ai/verify/probe.map"), r.out);
});

test("with no changed file the run skips before it reads the map, so a broken map turns no skip into a fail", skipOnWindows, async (t) => {
  // Deliberately broken (no decision for the glob), with nothing left uncommitted.
  const root = await project(t, "scope: [changed, map]", "README.md\n");
  const r = await verify(root, ["--changed", "--profile", "probe"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("RESULT probe: skip (scope: changed, no changed files)"), r.out);
  assert.ok(!r.out.includes("RESULT probe: fail"), r.out);
  assert.ok(!ran(root, "probe"));
});

test("a map line with no decision, or a `-` mixed with filters, fails the profile that reads it without starting it, and another profile still runs", skipOnWindows, async (t) => {
  let root = await project(t, "scope: [changed, map]", "README.md\n", ["other"]);
  touchReadme(root);
  let r = await verify(root, ["--changed", "--profile", "probe,other"]);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("RESULT probe: fail (map .ai/verify/probe.map:1: no decision for README.md)"), r.out);
  assert.ok(!ran(root, "probe"));
  assert.ok(ran(root, "other"));
  assert.ok(r.out.includes("RESULT other: pass"), r.out);

  root = await project(t, "scope: [changed, map]", "README.md - some::\n");
  touchReadme(root);
  r = await verify(root, ["--changed", "--profile", "probe"]);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("RESULT probe: fail (map .ai/verify/probe.map:1: '-' and 'ALL' stand alone: - some::)"), r.out);
  assert.ok(!ran(root, "probe"));
});
