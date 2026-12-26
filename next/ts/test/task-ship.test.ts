// The pure pieces of `jig task ship` (core/task/shipsteps.ts, release.ts): what the bash case statements and awk they
// port answer. The command itself was held to bash by the parity replay until adr-20261210-parity-is-retired-after-its-last-run.

import assert from "node:assert/strict";
import { test } from "node:test";
import { versionIn } from "../src/core/task/release.ts";
import { issueRef, issueSubject } from "../src/core/task/shipsteps.ts";

test("issueRef writes an issue of digits as #N and any other as it is", () => {
  assert.equal(issueRef("123"), "#123");
  assert.equal(issueRef("SRD-2455"), "SRD-2455");
});

test("issueSubject names the issue once, after a line for digits and before it otherwise", () => {
  assert.equal(issueSubject("Fix the thing", "SRD-2455"), "SRD-2455 Fix the thing");
  assert.equal(issueSubject("Fix the thing", "123"), "Fix the thing (#123)");
  assert.equal(issueSubject("SRD-2455: fix", "SRD-2455"), "SRD-2455: fix");
  assert.equal(issueSubject("Fix #123", "123"), "Fix #123");
  assert.equal(issueSubject("Fix SRD-24550", "SRD-2455"), "SRD-2455 Fix SRD-24550");
  assert.equal(issueSubject("Fix #1234", "123"), "Fix #1234 (#123)");
  assert.equal(issueSubject("", "123"), "");
  assert.equal(issueSubject("Fix\r", "SRD-1"), "SRD-1 Fix");
});

test("versionIn reads each kind of version file the way it is written", () => {
  // scripts/lib/version.sh only mirrors scripts/VERSION for Jig 0.51.2, and is no file a release is told by.
  assert.equal(versionIn("scripts/lib/version.sh", '# x\nJIG_VERSION="0.51.2"\n'), "");
  assert.equal(versionIn("scripts/VERSION", " 0.52.0\r\n"), "0.52.0");
  assert.equal(versionIn("VERSION", "\n  1.2.3 \n"), "1.2.3");
  assert.equal(versionIn("package.json", '{\n  "name": "x",\n  "version": "2.0.0",\n}\n'), "2.0.0");
  assert.equal(versionIn("composer.json", '{\n  "version": "2.0.1"\n}\n'), "2.0.1");
  assert.equal(versionIn("pyproject.toml", "[ tool.poetry ] # note\nversion = '1.0.1' # it\n"), "1.0.1");
  assert.equal(versionIn("pyproject.toml", '[tool.x]\nversion = "9"\n[ project ] # note\nversion = "1.0.0"\n'), "1.0.0");
  assert.equal(versionIn("Cargo.toml", "[package]\nversion = '0.3.0'\n[dependencies]\nversion = \"1\"\n"), "0.3.0");
  assert.equal(versionIn("Cargo.toml", '[dependencies]\nversion = "1"\n'), "");
});
