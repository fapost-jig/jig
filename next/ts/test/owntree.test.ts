// The writes in Jig's own tree and the commands on them, in-process (tests/writes.t.sh, tests/refresh.t.sh): the record
// read and written whole, the clone's lock, `jig writes list|ship` and `jig refresh` against a real repository with a
// bare origin. The rest of their behaviour was held by the replay of the bash recordings until it was retired.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { run } from "../src/cli/run.ts";
import { Lock, busyHolder } from "../src/core/owntree/lock.ts";
import { readRecord, recordText, targets } from "../src/core/owntree/record.ts";
import { commitAll, gitIn, project, write } from "./knowledge-helpers.ts";

interface Result {
  code: number;
  out: string;
  err: string;
}

function jig(cwd: string, argv: readonly string[]): Promise<Result> {
  let out = "";
  let err = "";
  return run({
    argv,
    env: { HOME: cwd, JIG_NOW: "1795788180" },
    cwd,
    entryDir: path.join(import.meta.dirname, "..", "src", "cli"),
    io: { out: (x) => (out += x), err: (x) => (err += x) },
  }).then((code) => ({ code, out, err }));
}

/** A project with a bare origin holding main, at `agent.git: <level>`. */
function withOrigin(t: { after(fn: () => void): void }, level: string): string {
  const dir = project(t);
  write(dir, ".git/info/exclude", "origin.git/\n.ai/config.local.yaml\n.ai/runtime/\n");
  commitAll(dir, "base");
  gitIn(dir, ["clone", "-q", "--bare", ".", "origin.git"]);
  gitIn(dir, ["remote", "add", "origin", path.join(dir, "origin.git")]);
  gitIn(dir, ["fetch", "-q", "origin"]);
  write(dir, ".ai/config.local.yaml", `agent.git: ${level}\n`);
  return dir;
}

/** A branch spec/idea-x one commit above main, and the record a write of it left. */
function waitingWrite(dir: string, pushed = "0"): string {
  gitIn(dir, ["branch", "spec/idea-x", "main"]);
  gitIn(dir, ["switch", "-q", "spec/idea-x"]);
  write(dir, "idea.txt", "x\n");
  commitAll(dir, "edit");
  gitIn(dir, ["switch", "-q", "main"]);
  const tip = fs.readFileSync(path.join(dir, ".git/refs/heads/spec/idea-x"), "utf8").trim();
  write(dir, ".ai/runtime/writes/spec-idea-x", `branch: spec/idea-x\nbase: main\ncommit: ${tip}\npushed: ${pushed}\npr: \nmerged: 0\n`);
  return tip;
}

test("a record is read field by field and written back whole, sent and ended only when known", (t) => {
  const dir = project(t);
  write(dir, ".ai/runtime/writes/spec-a.b", "branch: spec/a.b\nbase: main\ncommit: \npushed: 1\npr: \nmerged: 0\nsent: abc\n");
  write(dir, ".ai/runtime/writes/knowledge", "branch: jig/knowledge\nbase: main\n");
  write(dir, ".ai/runtime/writes/.tmp.spec-x.1", "branch: spec/x\n");
  write(dir, ".ai/runtime/writes/spec-..bad", "branch: spec/bad\n");
  const { ok, rec } = readRecord(dir, "spec:a.b");
  assert.equal(ok, true);
  assert.deepEqual(rec, { branch: "spec/a.b", base: "main", commit: "", pushed: "1", pr: "", merged: "0", ended: "", sent: "abc" });
  assert.equal(recordText(rec), "branch: spec/a.b\nbase: main\ncommit: \npushed: 1\npr: \nmerged: 0\nsent: abc\n");
  assert.equal(recordText({ ...rec, sent: "", ended: "closed" }), "branch: spec/a.b\nbase: main\ncommit: \npushed: 1\npr: \nmerged: 0\nended: closed\n");
  assert.deepEqual(targets(dir), ["knowledge", "spec:a.b"]);
  assert.equal(readRecord(dir, "nonsense").ok, false);
});

test("the lock is refused while a live holder has it, and taken back from one that is gone", (t) => {
  // The paths in the port's own form, forward slashes on Windows too: the lock takes back only a record under the
  // directory it builds itself.
  const dir = project(t).replaceAll("\\", "/");
  const lockDir = `${dir}/.ai/runtime/writes/lock`;
  fs.mkdirSync(path.join(lockDir, "busy"), { recursive: true });
  fs.writeFileSync(path.join(lockDir, "busy/run"), `checkout: elsewhere\npid: ${process.ppid}\n`);
  assert.match(busyHolder(lockDir, 900) ?? "", /^[0-9]+ elsewhere$/);
  const lock = new Lock(dir, { at: undefined });
  assert.equal(lock.take("w", lockDir), false);
  assert.equal(lock.busy, "another write is running in this clone (elsewhere); try again in a moment");
  // A pid nothing runs as: the holder is gone, and the lock is taken back.
  fs.writeFileSync(path.join(lockDir, "busy/run"), "checkout: elsewhere\npid: 999999999\n");
  assert.equal(lock.take("w", lockDir), true);
  assert.equal(lock.mine(), true);
  lock.release();
  assert.equal(fs.existsSync(path.join(lockDir, "busy")), false);
});

test("writes list names what waits and where, in text and in JSON", async (t) => {
  const dir = withOrigin(t, "commit");
  const tip = waitingWrite(dir);
  const text = await jig(dir, ["writes"]);
  assert.equal(text.code, 0, text.err);
  assert.equal(text.out, "spec:idea-x  spec/idea-x -> main  1 commit(s)  not pushed\n");
  const json = await jig(dir, ["writes", "list", "--json"]);
  assert.equal(json.code, 0, json.err);
  assert.match(
    json.out,
    new RegExp(`"data":\\{"writes":\\[\\{"target":"spec:idea-x","branch":"spec/idea-x","base":"main","commit":"${tip}","commits":1,"pushed":false,"pr":null,"merged":false\\}\\]\\}\\}\\n$`),
  );
  const bad = await jig(dir, ["writes", "list", "extra"]);
  assert.equal(bad.code, 1);
  assert.equal(bad.err, "jig: error: writes list: unexpected argument: extra\n");
});

test("writes ship pushes a write that waits and refuses a target with nothing waiting", async (t) => {
  const dir = withOrigin(t, "push");
  const tip = waitingWrite(dir);
  const r = await jig(dir, ["writes", "ship", "spec:idea-x"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, `writes ship: spec:idea-x\nbranch: spec/idea-x (into main)\ncommit: ${tip}\npushed: yes\npull request: none\nmerged: no\nnote: agent.git is push: the pull request is yours\n`);
  assert.match(fs.readFileSync(path.join(dir, ".ai/runtime/writes/spec-idea-x"), "utf8"), new RegExp(`pushed: 1\n.*sent: ${tip}\n`, "s"));
  assert.equal(fs.existsSync(path.join(dir, ".ai/runtime/writes/lock/busy")), false);
  const none = await jig(dir, ["writes", "ship", "knowledge", "--json"]);
  assert.equal(none.code, 1);
  assert.match(none.out, /"error":\{"code":"not-found","message":"writes ship: nothing of knowledge waits"\}\}\n$/);
  const usage = await jig(dir, ["writes", "ship", "spec:..x"]);
  assert.equal(usage.err, "jig: error: writes ship: not a valid spec id: spec:..x\n");
});

test("refresh fetches origin and fast-forwards the base; with no origin it says the fetch was skipped", async (t) => {
  const dir = withOrigin(t, "commit");
  const r = await jig(dir, ["refresh"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "fetch: done\nmain: up to date with origin/main\n");
  gitIn(dir, ["remote", "remove", "origin"]);
  const s = await jig(dir, ["refresh", "--json"]);
  assert.equal(s.code, 0, s.err);
  assert.match(s.out, /"data":\{"fetch":\{"outcome":"skipped","message":"this clone has no origin","fetched_at":/);
  assert.match(s.out, /"base":\{"name":"main","outcome":"missing",.*"message":"origin\/main is not known here"\},"writes":\[\]\}\}\n$/);
  const bad = await jig(dir, ["refresh", "now"]);
  assert.equal(bad.err, "jig: error: refresh: unexpected argument: now; usage: jig refresh [--forge] [--json]\n");
});
