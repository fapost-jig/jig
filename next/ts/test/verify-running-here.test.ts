// Who verifies in a folder (src/core/checkout/verifying.ts), asked by every command that moves HEAD or changes Jig's files: the
// holder of the clone's record, or a marked run that went beside it. adr-20261227-a-pause-frees-the-checkout.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { verifyHere } from "../src/core/checkout/leave.ts";
import { verifyRunningIn } from "../src/core/checkout/verifying.ts";
import { paths } from "../src/core/os/paths.ts";
import { tmpDir } from "./helpers.ts";
import { coreCtx, deadPid, writeFile } from "./kit.ts";

/** A live process that is not this one. */
const LIVE = process.ppid;

test("a marked run in the folder is a running verify, whatever it waits for; an unmarked step, a dead one and one elsewhere are not", (t) => {
  const root = paths.fromOs(tmpDir(t));
  const here = (): boolean => verifyRunningIn(coreCtx(root), root) !== undefined;
  const put = (pid: number, o: { checkout?: string; mark?: boolean; waits?: string; ago?: number } = {}): void => {
    fs.rmSync(path.join(root, ".ai/runtime"), { recursive: true, force: true });
    const now = Math.floor(Date.now() / 1000);
    writeFile(root, `.ai/runtime/steps/${pid}`, `command: jig verify\ntask: \ncheckout: ${o.checkout ?? root}\npid: ${pid}\nbegan: ${now - 100}\n${o.mark === false ? "" : "skips: clone\n"}step: \nwaits: ${o.waits ?? ""}\n`);
    const at = now - (o.ago ?? 0);
    fs.utimesSync(path.join(root, ".ai/runtime/steps", String(pid)), at, at);
  };
  assert.equal(here(), false);
  put(LIVE);
  const got = verifyRunningIn(coreCtx(root), root);
  assert.equal(got?.checkout, root);
  assert.ok((got?.age ?? 0) >= 100, `${got?.age}`);
  assert.equal(verifyHere(coreCtx(root)), true);
  put(LIVE, { waits: "/other/clone" });
  assert.equal(here(), true, "one that waits for a shared container");
  put(LIVE, { mark: false });
  assert.equal(here(), false, "a step alone, as with the key off");
  put(deadPid());
  assert.equal(here(), false);
  put(process.pid);
  assert.equal(here(), false, "this command");
  put(LIVE, { checkout: `${root}-other` });
  assert.equal(here(), false);
  put(LIVE);
  writeFile(root, ".ai/config.local.yaml", "verify.busy_ttl: 0\n");
  assert.equal(here(), false);
  writeFile(root, ".ai/config.local.yaml", "");
  // The holder of the record counts as it did, and for the folder it names alone.
  writeFile(root, ".ai/runtime/verify/busy/run", `checkout: ${root}\npid: ${LIVE}\n`);
  assert.equal(verifyRunningIn(coreCtx(root), root)?.checkout, root);
  assert.equal(verifyRunningIn(coreCtx(root), `${root}-other`), undefined);
});
