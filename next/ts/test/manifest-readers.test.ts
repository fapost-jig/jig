// The readers of `.ai/manifest` (core/install/manifest.ts, core/storage/adapters.ts `manifestHeader`), as the eight
// scenarios of v0.51.2's tests/manifest.t.sh held them for bash's manifest.sh: an LF and a CRLF manifest read the same
// (a clone made by Git for Windows with core.autocrlf=true produces the CRLF one), a missing file reads as empty, a path
// the manifest does not list has no hash, and a header read stops at `---`.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { manifestEntries, manifestHashOf, manifestPaths } from "../src/core/install/manifest.ts";
import { manifestHeader } from "../src/core/storage/adapters.ts";
import { tmpDir } from "./helpers.ts";

/** A well-formed manifest with one line ending for every line, header and body alike, as a checkout converts the whole file. */
function fixture(t: { after(fn: () => void): void }, eol: "lf" | "crlf"): string {
  const root = tmpDir(t);
  const nl = eol === "crlf" ? "\r\n" : "\n";
  fs.mkdirSync(path.join(root, ".ai"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".ai", "manifest"),
    [
      "# jig manifest. Do not edit by hand.",
      "jig.version: 1.2.3",
      "jig.source: /src",
      "jig.mode: copy",
      "adapters: [claude]",
      "instructions.section: sha1 AGENTS.md",
      "---",
      "hash1 .ai/scripts/jig",
      "hash2 .ai/profiles/generic/profile.yaml",
    ]
      .map((l) => l + nl)
      .join(""),
  );
  return root;
}

const PATHS = [".ai/scripts/jig", ".ai/profiles/generic/profile.yaml"];
const ENTRIES = ["hash1 .ai/scripts/jig", "hash2 .ai/profiles/generic/profile.yaml"];

for (const eol of ["lf", "crlf"] as const) {
  test(`manifestPaths and manifestEntries read a ${eol === "lf" ? "LF" : "CRLF"} manifest`, (t) => {
    const root = fixture(t, eol);
    assert.deepEqual(manifestPaths(root), PATHS);
    assert.deepEqual(manifestEntries(root), ENTRIES);
  });
}

test("manifestPaths and manifestEntries are empty when the file is missing", (t) => {
  const root = tmpDir(t);
  assert.deepEqual(manifestPaths(root), []);
  assert.deepEqual(manifestEntries(root), []);
});

test("manifestHashOf reads a CRLF manifest, and prints nothing for a path it does not list", (t) => {
  const root = fixture(t, "crlf");
  assert.equal(manifestHashOf(root, ".ai/profiles/generic/profile.yaml"), "hash2");
  assert.equal(manifestHashOf(root, ".ai/does/not/exist"), "");
  // A path is matched whole: a suffix of a listed one is not that file.
  assert.equal(manifestHashOf(root, "profile.yaml"), "");
  assert.equal(manifestHashOf(tmpDir(t), ".ai/scripts/jig"), "");
});

test("manifestHeader reads a CRLF manifest", (t) => {
  const root = fixture(t, "crlf");
  assert.equal(manifestHeader({ root }, "jig.version"), "1.2.3");
  assert.equal(manifestHeader({ root }, "instructions.section"), "sha1 AGENTS.md");
  assert.equal(manifestHeader({ root }, "jig.mode"), "copy");
});

test("manifestHeader stops at the separator, on an LF and a CRLF manifest alike", (t) => {
  for (const eol of ["lf", "crlf"] as const) {
    const root = fixture(t, eol);
    // A key that only appears in the body, never above `---`, must not match.
    assert.equal(manifestHeader({ root }, "hash1"), undefined);
    assert.equal(manifestHeader({ root }, "jig.nothing"), undefined);
  }
  assert.equal(manifestHeader({ root: tmpDir(t) }, "jig.version"), undefined);
});
