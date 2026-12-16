// What `proc` reports for a child that exits and for one that a signal kills.
import assert from "node:assert/strict";
import test from "node:test";
import { proc } from "./helpers.ts";

test("proc names the signal that killed the child", { skip: process.platform === "win32" ? "Windows has no POSIX signals" : false }, () => {
  const r = proc(process.execPath, ["-e", "process.kill(process.pid, 'SIGKILL')"]);
  assert.equal(r.code, 128);
  assert.equal(r.signal, "SIGKILL");
  assert.match(r.stderr, /killed by SIGKILL/);
});

test("proc reports a plain exit without a signal", () => {
  const r = proc(process.execPath, ["-e", "process.exit(3)"]);
  assert.equal(r.code, 3);
  assert.equal(r.signal, null);
  assert.doesNotMatch(r.stderr, /killed by/);
});
