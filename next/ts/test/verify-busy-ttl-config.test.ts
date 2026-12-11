// `jig config set verify.busy_ttl`: a per-clone setting that takes a duration and refuses anything else.
// Moved from tests/verify-bash.t.sh (task bash-tests-to-ts-6): test_verify_busy_ttl_config_set_accepts_duration_and_rejects_garbage.
// Rests on adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass (the run record and its ttl).

import assert from "node:assert/strict";
import { test } from "node:test";
import { jig } from "./task-helpers.ts";
import { makeProject, tmpDir } from "./helpers.ts";

test("verify.busy_ttl: set --local takes a duration and shows it local, and a value that is no duration is refused", async (t) => {
  const dir = makeProject(tmpDir(t), "profiles: [generic]\n");
  let r = await jig(dir, ["config", "set", "verify.busy_ttl", "5m", "--local"]);
  assert.equal(r.code, 0, r.out + r.err);
  r = await jig(dir, ["config", "show", "--local"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(r.out.includes("verify.busy_ttl: 5m"), r.out);
  assert.ok(!r.out.includes("ignored: verify.busy_ttl"), r.out);
  r = await jig(dir, ["config", "set", "verify.busy_ttl", "nonsense", "--local"]);
  assert.equal(r.code, 1, r.out + r.err);
  assert.ok((r.out + r.err).includes("not a duration"), r.out + r.err);
});
