// What an installer that fails leaves of `jig self-update`, through the whole CLI (convention-test-layers, layer 3): the launcher of
// this checkout and its own install.sh (self-update-cli-kit.ts). An update that succeeds is self-update.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { link, machineAt, selfUpdate, skip, versions } from "../self-update-cli-kit.ts";

test("an installer that fails leaves the link on the old version, no folder of the new one, and a non-zero status", { skip }, (t) => {
  const w = machineAt(t, "0.1.0", { broken: true });
  const before = link(w);
  const r = selfUpdate(w);
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /^jig: error: self-update: the installer of v0\.2\.0 failed; it put back what it had changed$/m);
  assert.doesNotMatch(r.stdout, /self-update: (updated|already|moved)/);
  assert.equal(link(w), before);
  assert.deepEqual(versions(w), ["0.1.0"], "the version that failed to verify never sits under its name");
  assert.deepEqual(fs.readdirSync(w.scratch), []);
});
