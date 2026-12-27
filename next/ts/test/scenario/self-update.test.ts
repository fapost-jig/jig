// `jig self-update` through the whole CLI (convention-test-layers, layer 3): the launcher of this checkout and its own install.sh
// (self-update-cli-kit.ts). It shows that the layout and the words the fakes of self-update-helpers.ts stand for are the real
// installer's: a version beside the others and the link switched. The version asked for is not the newest, so a run that
// loses its arguments shows. What a failed installer leaves is self-update-failed.test.ts; which
// installer runs, and with what, is test/self-update-installs.test.ts.

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { proc } from "../helpers.ts";
import { link, machineAt, runEnv, selfUpdate, skip, versions } from "../self-update-cli-kit.ts";
import { bin } from "../self-update-helpers.ts";

test("the version asked for is installed beside the one there is and the link switched; the installer's words pass through", { skip }, (t) => {
  const w = machineAt(t, "0.2.0");
  const before = link(w);
  const r = selfUpdate(w, "--version", "v0.1.0");
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^self-update: moved back 0\.2\.0 -> 0\.1\.0$/m);
  assert.match(r.stdout, /^jig installed: .*\/\.local\/bin\/jig -> .*\/versions\/0\.1\.0 \(v0\.1\.0\)$/m);
  assert.deepEqual(versions(w), ["0.1.0", "0.2.0"], "the previous version is kept");
  assert.equal(link(w), before.replace("0.2.0", "0.1.0"), "the link has the form the fakes give it");
  assert.equal(proc(path.join(bin(w), "jig"), ["version"], { env: runEnv(w) }).stdout, "jig 0.1.0\n");
});
