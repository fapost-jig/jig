// What a reader sees of the writes in Jig's own tree: `jig writes` in JSON and in text, the line `jig status` adds, no ghost for
// a half-made record or a name that is not a write, a spec whose id has `.tmp.` in it, and that reads ask no network. Moved
// from tests/writes.t.sh as of v0.51.2 (task bash-tests-to-ts-7); rests on adr-20261104-a-write-goes-in-jigs-own-tree.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { ExecFn } from "../src/core/exec.ts";
import { forge } from "./task-helpers.ts";
import { git } from "./task-helpers.ts";
import { ownTree } from "./spec-json-helpers.ts";
import { add, bare, rev, run, withGh } from "./writes-tree-helpers.ts";

test("writes --json pins the shape: an empty list, then the write that waits with its commit", async (t) => {
  const rig = bare(ownTree(t, "push"));
  const { dir } = rig;
  let r = await run(rig, ["writes", "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes('"data":{"writes":[]}'), r.out);
  await add(rig, "New");
  const tip = rev(dir, "spec/idea-x");
  r = await run(rig, ["writes", "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(
    r.out.includes(`"data":{"writes":[{"target":"spec:idea-x","branch":"spec/idea-x","base":"main","commit":"${tip}","commits":1,"pushed":true,"pr":null,"merged":false}]}}`),
    r.out,
  );
});

test("writes and status say where an edit waits", async (t) => {
  const rig = bare(ownTree(t, "commit"));
  let r = await run(rig, ["status"]);
  assert.ok(!r.out.includes("writes:"), r.out);
  await add(rig, "New");
  r = await run(rig, ["writes"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "spec:idea-x  spec/idea-x -> main  1 commit(s)  not pushed\n");
  r = await run(rig, ["status"]);
  assert.ok(r.out.includes("writes: 1 waiting (jig writes)"), r.out);
});

test("writes lists no ghost for the record a killed write left half made, nor for a name that is no spec's", async (t) => {
  const rig = bare(ownTree(t, "commit"));
  const { dir } = rig;
  await add(rig, "New");
  const rec = path.join(dir, ".ai/runtime/writes/spec-idea-x");
  // A killed write leaves its temporary as a dotfile, outside the glob of records.
  fs.copyFileSync(rec, path.join(dir, ".ai/runtime/writes/.tmp.spec-idea-x.999"));
  fs.copyFileSync(rec, path.join(dir, ".ai/runtime/writes/spec-not valid"));
  const r = await run(rig, ["writes", "--json"]);
  assert.ok(r.out.includes('"target":"spec:idea-x"'), r.out);
  assert.ok(!r.out.includes("tmp"), r.out);
  assert.ok(!r.out.includes("not valid"), r.out);
  assert.ok(!(await run(rig, ["writes"])).out.includes("tmp"));
  assert.ok((await run(rig, ["status"])).out.includes("writes: 1"));
});

test("writes lists a spec whose id has tmp in it: a dot is legal, so it is a name, not a leftover", async (t) => {
  const rig = bare(ownTree(t, "commit"));
  const { dir } = rig;
  await add(rig, "New");
  fs.copyFileSync(path.join(dir, ".ai/runtime/writes/spec-idea-x"), path.join(dir, ".ai/runtime/writes/spec-v1.tmp.2"));
  const r = await run(rig, ["writes", "--json"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(r.out.includes('"target":"spec:idea-x"'), r.out);
  assert.ok(r.out.includes('"target":"spec:v1.tmp.2"'), r.out);
});

test("reads of the writes ask no network, not origin and not the forge", async (t) => {
  const rig = withGh(ownTree(t, "pr"));
  const { dir } = rig;
  await add(rig, "New");
  git(dir, "remote", "set-url", "origin", "/nonexistent/origin.git");
  // A forge that answers nothing but failure, and every program the reads start recorded.
  const dead = forge([{ cmd: "gh", match: /^/, answer: { code: 9 } }]);
  const calls: string[] = [];
  const wrapExec = (inner: ExecFn): ExecFn => (cmd, args, opts) => {
    calls.push(`${cmd} ${args.join(" ")}`);
    return inner(cmd, args, opts);
  };
  let r = await run({ ...rig, f: dead }, ["writes", "--json"], { wrapExec });
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes('"pr":"https://github.com/example/example/pull/42"'), r.out);
  r = await run({ ...rig, f: dead }, ["spec", "list", "--json"], { wrapExec });
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes('"pr":"https://github.com/example/example/pull/42"'), r.out);
  assert.deepEqual(dead.calls, []);
  assert.deepEqual(
    calls.filter((c) => /^(gh|glab) |^git .*\b(fetch|ls-remote|push|pull)\b/.test(c)),
    [],
  );
});
