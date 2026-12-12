// Which launcher an upgrade is handed to (core/install/handoff.ts `portLauncher`): the source's own `scripts/jig`, when
// the source has the TypeScript port, that is its bundle `scripts/jig.mjs` or its sources `next/ts/src/cli/main.ts`.
// A source of Jig 0.51.2 is bash only and has none; `scripts/lib/version.sh` is no sign of a port, a source of today
// keeps that file for 0.51.2.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { portLauncher } from "../src/core/install/handoff.ts";
import { tmpDir } from "./helpers.ts";

function source(t: { after(fn: () => void): void }, files: readonly string[]): string {
  const root = tmpDir(t);
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), "");
  }
  return root;
}

test("a source with the bundle scripts/jig.mjs hands the upgrade to its scripts/jig", (t) => {
  const root = source(t, ["scripts/jig", "scripts/jig.mjs", "scripts/lib/version.sh"]);
  assert.equal(portLauncher(root), `${root}/scripts/jig`);
});

test("a source with the port's sources hands the upgrade to its scripts/jig", (t) => {
  const root = source(t, ["scripts/jig", "next/ts/src/cli/main.ts", "scripts/lib/version.sh"]);
  assert.equal(portLauncher(root), `${root}/scripts/jig`);
  assert.equal(portLauncher(`${root}/`), `${root}/scripts/jig`, "a trailing slash on the root changes nothing");
});

test("a source with only scripts/jig and scripts/lib/version.sh (a 0.51.2) has no port to hand to", (t) => {
  const root = source(t, ["scripts/jig", "scripts/jig-bash", "scripts/lib/version.sh"]);
  assert.equal(portLauncher(root), undefined);
  // The old name of the port's launcher is no sign of a port either.
  const legacy = source(t, ["scripts/jig", "scripts/jig-next-ts", "scripts/lib/version.sh"]);
  assert.equal(portLauncher(legacy), undefined);
});
