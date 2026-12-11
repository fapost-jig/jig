// A malformed or pinned JIG_NOW seen through whole commands (src/cli/run.ts): refused before a write, refused inside a `--json`
// envelope, and printed as the envelope's own `generated_at`.
//
// Moved from tests/clock.t.sh (task bash-tests-to-ts-7). The commands run in-process on a project in a real git repository.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { jig, taskDir, taskProject } from "./task-helpers.ts";

const MESSAGE = (v: string): string => `JIG_NOW must be seconds since the epoch, got '${v}'`;

test("a command refuses a malformed JIG_NOW before it writes anything", async (t) => {
  const dir = taskProject(t);
  const r = await jig(dir, ["task", "new", "clock-probe"], { env: { JIG_NOW: "abc" } });
  assert.equal(r.code, 1, r.out);
  assert.equal(r.err, `jig: error: ${MESSAGE("abc")}\n`);
  assert.equal(r.out, "");
  assert.equal(fs.existsSync(taskDir(dir, "clock-probe")), false, "task new wrote its workspace");
});

test("a --json read refuses a malformed JIG_NOW inside its envelope", async (t) => {
  const dir = taskProject(t);
  const r = await jig(dir, ["queue", "list", "--json"], { env: { JIG_NOW: "abc" } });
  assert.equal(r.code, 1, r.err);
  assert.match(r.err, new RegExp(`^jig: error: ${MESSAGE("abc")}\\n`));
  const env = JSON.parse(r.out) as { schema: number; error: { code: string; message: string } };
  assert.equal(env.schema, 1);
  // bash answers code "failed" here (jig_die inside json_run); the port answers "usage" — see the report of task bash-tests-to-ts-7.
  assert.deepEqual(env.error, { code: "usage", message: MESSAGE("abc") });
});

test("a --json read prints the pinned time as its generated_at", async (t) => {
  const dir = taskProject(t);
  const r = await jig(dir, ["queue", "list", "--json"], { env: { JIG_NOW: "1700000000" } });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /"generated_at":"2023-11-14T22:13:20Z"/);
});
