// The envelope every `--json` read prints (src/cli/run.ts: json_run of scripts/lib/json.sh; schemas/json.md): one line,
// schema 1, the clone's revision taken before the data, the time, then `data` or `error` with the code a refusal names.
// Moved from tests/json.t.sh (task bash-tests-to-ts-7). Rests on adr-20261015-a-read-is-one-json-envelope. The bash
// scenarios that drive json_run with a producer function written in the test (a set -e stop, a swallowed subshell, a
// producer that prints nothing) are mechanics of a shell; here a real command is the producer.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { revisionRead } from "../src/core/storage/revision.ts";
import { jig, taskProject } from "./task-helpers.ts";

const AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

test("a read is one envelope line on stdout: schema 1, revision, the time as UTC, then data; stderr stays the producer's", async (t) => {
  const dir = taskProject(t);
  const r = await jig(dir, ["task", "list", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.err, "");
  assert.equal(r.out.split("\n").length, 2, "one line and its newline");
  const env = JSON.parse(r.out) as Record<string, unknown>;
  assert.deepEqual(Object.keys(env), ["schema", "revision", "generated_at", "data"]);
  assert.equal(env["schema"], 1);
  assert.equal(env["revision"], 0);
  assert.match(env["generated_at"] as string, AT);
  assert.equal(env["generated_at"], "2026-11-27T14:03:00Z", "the time is the clock's, pinned by JIG_NOW");
});

test("a refusal is an error in the envelope instead of data, with the code it names, and the person reads the same text on stderr", async (t) => {
  const dir = taskProject(t);
  const r = await jig(dir, ["task", "list", "--nope", "--json"]);
  assert.equal(r.code, 1);
  const env = JSON.parse(r.out) as Record<string, unknown>;
  assert.deepEqual(Object.keys(env), ["schema", "revision", "generated_at", "error"]);
  assert.deepEqual(env["error"], { code: "usage", message: "task list: unknown argument: --nope" });
  assert.equal(r.err, "jig: error: task list: unknown argument: --nope\n");
  // The same refusal without --json: the message alone, no trace of the code, nothing on stdout.
  const text = await jig(dir, ["task", "list", "--nope"]);
  assert.equal(text.code, 1);
  assert.equal(text.out, "");
  assert.equal(text.err, "jig: error: task list: unknown argument: --nope\n");
  // And a refusal the project itself makes carries its own code.
  const missing = await jig(dir, ["task", "abandon", "x", "--json"]);
  assert.deepEqual((JSON.parse(missing.out) as { error: unknown }).error, { code: "not-found", message: "task abandon: unknown task: x" });
});

test("a message with quotes and a line break is carried whole, escaped, in one line", async (t) => {
  const dir = taskProject(t);
  const r = await jig(dir, ["task", "list", "--status", 'a"b\nc', "--json"]);
  assert.equal(r.code, 1);
  assert.equal(r.out.split("\n").length, 2, "still one line");
  assert.ok(r.out.includes('"message":"task list: invalid status: a\\"b\\nc"}}'), r.out);
  assert.deepEqual((JSON.parse(r.out) as { error: unknown }).error, { code: "usage", message: 'task list: invalid status: a"b\nc' });
});

test("the revision reported is the one taken before the command ran, so a write that lands during the read is not covered by it", async (t) => {
  const dir = taskProject(t);
  const names = path.join(dir, ".ai", "runtime", "revision");
  fs.mkdirSync(names, { recursive: true });
  fs.writeFileSync(path.join(names, "41"), "");
  const r = await jig(dir, ["config", "set", "agent.git", "pr", "--local", "--json"]);
  assert.equal(r.code, 0, r.err);
  const env = JSON.parse(r.out) as { revision: number };
  assert.equal(env.revision, 41);
  assert.ok(revisionRead(dir) > 41, "the write raised it after");
  assert.equal(((JSON.parse((await jig(dir, ["task", "list", "--json"])).out) as { revision: number }).revision), revisionRead(dir));
});
