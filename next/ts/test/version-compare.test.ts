// `versionLt` (core/install/upgrade.ts), the dotted-integer comparison `jig upgrade` uses to decide which of 0.16.0's manual
// steps still apply (upgrade-carries-its-own-checklist).
//
// Moved from tests/version.t.sh (task bash-tests-to-ts-7): `jig_version_lt`. Rests on ADR-0017: a value that is no version
// reads as older than anything, never newer.

import assert from "node:assert/strict";
import { test } from "node:test";
import { versionLt } from "../src/core/install/upgrade.ts";

test("a lower minor is older, an equal or a higher version is not", () => {
  assert.equal(versionLt("0.15.1", "0.16.0"), true);
  assert.equal(versionLt("0.16.0", "0.16.0"), false, "not older than itself");
  assert.equal(versionLt("0.16.1", "0.16.0"), false);
});

test("a missing component reads as zero", () => {
  assert.equal(versionLt("0.16", "0.16.0"), false, "0.16 equals 0.16.0");
  assert.equal(versionLt("0.15", "0.16.0"), true);
  assert.equal(versionLt("0.16.0", "0.16"), false);
});

test("the higher component decides first, by number and not as text", () => {
  assert.equal(versionLt("0.9.9", "0.16.0"), true, "minor 9 is lower than 16, though '9' sorts after '16'");
  assert.equal(versionLt("9.0.0", "0.16.0"), false);
  assert.equal(versionLt("0.16.0", "0.9.9"), false);
});

test("a value that is no version reads as older than anything", () => {
  assert.equal(versionLt("unknown", "0.16.0"), true, "an unrecognised value reads as older, not newer (ADR-0017)");
  assert.equal(versionLt("", "0.16.0"), true, "an empty value reads as older");
});
