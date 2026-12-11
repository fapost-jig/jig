// `jig config keys`, `set` and `unset` with --json, in-process on a real repository: the envelope Jig UI reads and writes
// through (schemas/json.md), literally. Moved from v0.51.2 tests/config.t.sh (task bash-tests-to-ts-5, block CF2): the
// test_config_keys_json_* and test_config_json_* scenarios and test_config_text_set_and_unset_take_a_revision_too. What
// next/ts/test/config-command.test.ts pins on its own (a not-local refusal, one stale revision, the keys read of a project
// with no .ai) is not repeated.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { KEY_LISTS, KEY_ROWS } from "../src/core/config/registry.ts";
import { cfg } from "../src/core/storage/config.ts";
import { configProject, jigConfig, jigCtx, local, tmpLeftovers } from "./config-helpers.ts";
import type { Result } from "./config-helpers.ts";

const cj = (dir: string, args: readonly string[]): Promise<Result> => jigConfig(dir, [...args, "--json"]);

/** The object of `key` in the envelope, as the bytes it was printed in. */
function entry(out: string, key: string): string {
  const m = new RegExp(`\\{"key":"${key.replace(/\./g, "\\.")}",.*?"secret":(?:true|false)\\}`).exec(out);
  assert.ok(m !== null, `no object for ${key} in ${out}`);
  return m[0];
}

const code = (r: Result): string | undefined => (JSON.parse(r.out) as { error?: { code: string } }).error?.code;
const keysOf = (r: Result): string[] => [...r.out.matchAll(/\{"key":"([^"]*)"/g)].map((m) => m[1] as string);
const revisionOf = async (dir: string): Promise<number> => ((JSON.parse((await cj(dir, ["keys"])).out) as { revision: number }).revision);
const project = (dir: string, key: string, value: string): void => {
  const file = path.join(dir, ".ai/config.yaml");
  const kept = fs.readFileSync(file, "utf8").split("\n").filter((l) => l !== "" && !l.startsWith(`${key}:`));
  fs.writeFileSync(file, `${[...kept, `${key}: ${value}`].join("\n")}\n`);
};
const setLocal = (dir: string, text: string): void => fs.writeFileSync(path.join(dir, ".ai/config.local.yaml"), text);

test("keys --json lists every key of the registry in its order, on one line, with nothing on stderr", async (t) => {
  const dir = configProject(t);
  const r = await cj(dir, ["keys"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.err, "");
  assert.ok(r.out.includes('{"schema":1,"revision":'), r.out);
  assert.ok(r.out.includes('"data":{"keys":[{"key":"profiles",'), r.out);
  assert.deepEqual(keysOf(r), KEY_ROWS.map((row) => row.key), "the keys of the JSON read are not the registry's");
  assert.equal(r.out.split("\n").length, 2, "one line, whatever it holds");
});

test("keys --json pins the shape of one key, and a key with no default and no answer has no value, not an empty one", async (t) => {
  const dir = configProject(t);
  const r = await cj(dir, ["keys"]);
  assert.equal(
    entry(r.out, "agent.git"),
    '{"key":"agent.git","value":"none","set":false,"source":"default","scope":"local only","kind":"choice","allowed":["none","commit","push","pr","merge"],"default":"none","description":"How far your agent takes a finished task with git.","secret":false}',
  );
  assert.equal(
    entry(r.out, "autopilot.git"),
    '{"key":"autopilot.git","value":null,"set":false,"source":"default","scope":"local only","kind":"choice","allowed":["none","commit","push","pr","merge"],"default":null,"description":"The git level of an autopilot run; when unset, agent.git answers.","secret":false}',
  );
  assert.equal(
    entry(r.out, "agent.git_staging"),
    '{"key":"agent.git_staging","value":null,"set":false,"source":"default","scope":"local only","kind":"choice","allowed":["none","commit","push","pr","merge"],"default":null,"description":"The git level for a task whose pull request goes into the staging branch; when unset, agent.git answers.","secret":false}',
  );
  assert.ok(entry(r.out, "git.delete_merged_branches").includes('"kind":"boolean","allowed":["true","false"]'));
  assert.ok(entry(r.out, "housekeeping.trash_ttl").includes('"kind":"duration","allowed":null'));
  assert.ok(entry(r.out, "autopilot.parallel").includes('"kind":"number","allowed":null'));
  assert.ok(entry(r.out, "worktree.carry").includes('"kind":"list","allowed":null'));
  assert.ok(entry(r.out, "run.exec").includes('"kind":"text","allowed":null'));
});

test("keys --json reports the layer that answered, and it is the answer a reader gets", async (t) => {
  const dir = configProject(t);
  project(dir, "git.base_branch", "develop");
  project(dir, "agent.git", "merge");
  project(dir, "housekeeping.cadence", "5d");
  setLocal(dir, "housekeeping.cadence: 2d\nagent.ci_timeout: 12\ngit.base_branch: hacked\nroute.depth:\n");
  const r = await cj(dir, ["keys"]);
  assert.equal(r.code, 0, r.err);
  // The project answers for a key it owns.
  assert.ok(entry(r.out, "git.base_branch").includes('"value":"develop","set":true,"source":"project","scope":"project"'));
  // The local file wins for a key it may answer, over the project's.
  assert.ok(entry(r.out, "housekeeping.cadence").includes('"value":"2d","set":true,"source":"local","scope":"local"'));
  // A local-only key is read from the local file alone.
  assert.ok(entry(r.out, "agent.ci_timeout").includes('"value":"12","set":true,"source":"local","scope":"local only"'));
  // The project's value for a local-only key is not read, so it is not the source.
  assert.ok(entry(r.out, "agent.git").includes('"value":"none","set":false,"source":"default","scope":"local only"'));
  // An empty local value falls through, and a local value for a project-only key is never what the reader gets.
  assert.ok(entry(r.out, "route.depth").includes('"value":"full","set":false,"source":"default"'));
  assert.ok(!r.out.includes("hacked"));
  const ctx = jigCtx(dir);
  const read = [cfg(ctx, KEY_LISTS, "git.base_branch", "main"), cfg(ctx, KEY_LISTS, "housekeeping.cadence", "1d"), cfg(ctx, KEY_LISTS, "agent.ci_timeout", "30"), cfg(ctx, KEY_LISTS, "agent.git", "none"), cfg(ctx, KEY_LISTS, "route.depth", "full")];
  assert.equal(read.join(" "), "develop 2d 12 none full");
});

test("keys --json is valid for quotes, backslashes and unicode, and a description with a brace is whole", async (t) => {
  const dir = configProject(t);
  project(dir, "git.branch_template", 'a"b\\c {id} é');
  setLocal(dir, 'claude.implement_model: x"y\\z\n');
  const r = await cj(dir, ["keys"]);
  assert.equal(r.code, 0, r.err);
  JSON.parse(r.out);
  assert.ok(entry(r.out, "git.branch_template").includes('"value":"a\\"b\\\\c {id} é","set":true,"source":"project"'));
  assert.ok(entry(r.out, "claude.implement_model").includes('"value":"x\\"y\\\\z","set":true,"source":"local"'));
  assert.ok(r.out.includes('"description":"The name of a task\'s branch; {id} is the task id."'));
});

test("keys --json never prints the Telegram token, whatever its spelling, and a secret unset reads as not set", async (t) => {
  const dir = configProject(t);
  const token = '1234:AB"cd\\ef';
  setLocal(dir, `notify.telegram.token: ${token}\nnotify.telegram.chat_id: 42\n`);
  let r = await cj(dir, ["keys"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(
    entry(r.out, "notify.telegram.token"),
    '{"key":"notify.telegram.token","value":null,"set":true,"source":"local","scope":"local only","kind":"text","allowed":null,"default":null,"description":"The Telegram bot token messages are sent with; never shown.","secret":true}',
  );
  for (const part of ["1234:AB", "cd\\\\ef", "cd\\ef"]) assert.ok(!(r.out + r.err).includes(part), part);
  setLocal(dir, "");
  r = await cj(dir, ["keys"]);
  assert.ok(entry(r.out, "notify.telegram.token").includes('"value":null,"set":false,"source":"default"'));
});

test("no JSON answer prints a token written under another name, in the project's file, or by a write", async (t) => {
  const dir = configProject(t);
  const token = '9:ZZ"top\\secret';
  setLocal(dir, `notify_telegram_token: ${token}\nhousekeeping.cadence: 2d\n`);
  fs.appendFileSync(path.join(dir, ".ai/config.yaml"), `notify.telegram.token: ${token}\n`);
  const clean = (r: Result): void => {
    for (const part of ["9:ZZ", "top\\secret", "top\\\\secret"]) assert.ok(!(r.out + r.err).includes(part), `${part} in ${r.out}${r.err}`);
  };
  let r = await cj(dir, ["keys"]);
  assert.equal(r.code, 0, r.err);
  clean(r);
  r = await cj(dir, ["set", "housekeeping.cadence", "3d", "--local"]);
  assert.equal(r.code, 0, r.err);
  clean(r);
  r = await cj(dir, ["set", "notify.telegram.token", token, "--local"]);
  assert.equal(r.code, 1);
  assert.equal(code(r), "secret-key");
  clean(r);
  r = await cj(dir, ["set", "notify.telegram.chat_id", "77", "housekeeping.cadence", "4d", "--local"]);
  assert.equal(r.code, 0, r.err);
  clean(r);
  r = await cj(dir, ["unset", "notify.telegram.token", "notify_telegram_token", "housekeeping.cadence", "--local"]);
  assert.equal(r.code, 0, r.err);
  clean(r);
  assert.ok(entry(r.out, "notify.telegram.token").includes('"value":null,"set":false'));
});

test("set --json answers with the state of each key, in the order given, and the text form reads what it wrote", async (t) => {
  const dir = configProject(t);
  const projectBefore = fs.readFileSync(path.join(dir, ".ai/config.yaml"), "utf8");
  let r = await cj(dir, ["set", "agent.git", "pr", "--local"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.err, "");
  assert.ok(r.out.includes('"data":{"keys":[{"key":"agent.git","value":"pr","set":true,"source":"local","scope":"local only"'), r.out);
  assert.ok(!r.out.includes("config: agent.git"));
  assert.equal(r.out.split("\n").length, 2);
  assert.match(local(dir) ?? "", /^agent\.git: pr$/m);
  // Several pairs: one object each, in the order given, written together.
  r = await cj(dir, ["set", "route.depth", "lean", "agent.ci_timeout", "5", "--local"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(keysOf(r), ["route.depth", "agent.ci_timeout"]);
  assert.ok(entry(r.out, "route.depth").includes('"value":"lean","set":true,"source":"local"'));
  assert.ok(entry(r.out, "agent.ci_timeout").includes('"value":"5"'));
  assert.equal(fs.readFileSync(path.join(dir, ".ai/config.yaml"), "utf8"), projectBefore, "project config was touched");
  assert.deepEqual(tmpLeftovers(dir), []);
  assert.ok((await jigConfig(dir, ["show", "--local"])).out.includes("route.depth: lean"));
});

test("set --json keeps a value with quotes and backslashes as written", async (t) => {
  const dir = configProject(t);
  const r = await cj(dir, ["set", "claude.review_model", 'a"b\\c', "--local"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(entry(r.out, "claude.review_model").includes('"value":"a\\"b\\\\c","set":true,"source":"local"'));
  assert.match(local(dir) ?? "", /^claude\.review_model: a"b\\c$/m);
});

test("set --json refusals carry a code and write nothing, and the text form says the same in its own words", async (t) => {
  const dir = configProject(t);
  setLocal(dir, "agent.git: commit\n");
  const before = local(dir);
  const refused = async (args: string[], want: string): Promise<Result> => {
    const r = await cj(dir, args);
    assert.equal(r.code, 1, args.join(" "));
    assert.equal(code(r), want, `${args.join(" ")}: ${r.out}`);
    return r;
  };
  await refused(["set", "no.such.key", "x", "--local"], "unknown-key");
  await refused(["set", "git.base_branch", "develop", "--local"], "not-local");
  const invalid = await refused(["set", "agent.git", "yes", "--local"], "invalid-value");
  assert.ok(invalid.out.includes("invalid value 'yes'"), invalid.out);
  await refused(["set", "notify.telegram.token", "abc", "--local"], "secret-key");
  await refused(["set", "agent.git", "pr"], "usage");
  await refused(["set", "agent.git", "--local"], "usage");
  await refused(["set", "agent.git", "pr", "--local", "--dry-run"], "usage");
  await refused(["set", "agent.git", "pr", "--local", "--bogus"], "usage");
  // One bad pair spoils the call: the good one is not written either.
  await refused(["set", "route.depth", "lean", "agent.git", "nope", "--local"], "invalid-value");
  assert.equal(local(dir), before);
  assert.deepEqual(tmpLeftovers(dir), []);
  const text = await jigConfig(dir, ["set", "no.such.key", "x", "--local"]);
  assert.equal(text.code, 1);
  assert.ok(text.err.includes("no.such.key is not a local key"), text.err);
});

test("set takes an optional revision: a stale one is refused, a malformed one is a usage error, and the text form takes it too", async (t) => {
  const dir = configProject(t);
  const rev = await revisionOf(dir);
  let r = await cj(dir, ["set", "route.depth", "lean", "--local", "--revision", String(rev)]);
  assert.equal(r.code, 0, r.err);
  assert.ok(entry(r.out, "route.depth").includes('"value":"lean"'));
  // The write raised the revision past the one it was sent: that one is stale.
  r = await cj(dir, ["set", "route.depth", "full", "--local", "--revision", String(rev)]);
  assert.equal(r.code, 1);
  assert.equal(code(r), "stale-revision");
  assert.match(local(dir) ?? "", /^route\.depth: lean$/m);
  assert.deepEqual(tmpLeftovers(dir), []);
  const now = await revisionOf(dir);
  assert.ok(now > rev, "the write did not raise the revision");
  r = await cj(dir, ["set", "route.depth", "full", "--local", "--revision", String(now)]);
  assert.equal(r.code, 0, r.err);
  // A malformed revision is a usage error, and so is one without a value.
  for (const args of [["--revision", "08"], ["--revision"], ["--revision", ""]]) {
    assert.equal(code(await cj(dir, ["set", "route.depth", "lean", "--local", ...args])), "usage", args.join(" "));
  }
  // The text form takes a revision, for set and for unset.
  const stale = await revisionOf(dir);
  assert.equal((await jigConfig(dir, ["set", "route.depth", "lean", "--local", "--revision", String(stale)])).code, 0);
  for (const args of [["set", "route.depth", "full"], ["unset", "route.depth"]]) {
    const t2 = await jigConfig(dir, [...args, "--local", "--revision", String(stale)]);
    assert.equal(t2.code, 1, args.join(" "));
    assert.ok(t2.err.includes(`the clone changed since revision ${stale}`), t2.err);
  }
  assert.match(local(dir) ?? "", /^route\.depth: lean$/m);
});

test("unset --json answers with the state of the registry keys it was given and what was removed", async (t) => {
  const dir = configProject(t);
  setLocal(dir, "agent.git: pr\nroute.depth: lean\nother.key: v\n");
  const r = await cj(dir, ["unset", "agent.git", "other.key", "never.set", "--local"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.err, "");
  assert.ok(r.out.includes('"data":{"keys":[{"key":"agent.git","value":"none","set":false,"source":"default"'), r.out);
  // A key no reader answers from has no object, and is removed all the same.
  assert.ok(!r.out.includes('"key":"other.key"'));
  assert.ok(r.out.includes('"removed":["agent.git","other.key"]}}'), r.out);
  assert.equal(local(dir), "route.depth: lean\n");
  assert.ok(!r.out.includes("config: unset"));
  assert.deepEqual(tmpLeftovers(dir), []);
});

test("an unset that changes nothing leaves the file and the revision alone, and with no local file it answers with data", async (t) => {
  const dir = configProject(t);
  const file = path.join(dir, ".ai/config.local.yaml");
  // no local file at all
  let r = await cj(dir, ["unset", "agent.git", "--local"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes('"data":{"keys":[{"key":"agent.git","value":"none","set":false'), r.out);
  assert.ok(r.out.includes('"removed":[]}}'));
  assert.ok(!fs.existsSync(file), "an unset of nothing made the file");
  // a file the key is not in
  fs.writeFileSync(file, "route.depth: lean\n");
  const old = new Date(2020, 0, 1);
  fs.utimesSync(file, old, old);
  const rev = await revisionOf(dir);
  r = await cj(dir, ["unset", "agent.git", "--local"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes('"removed":[]}}'));
  assert.equal(await revisionOf(dir), rev, "a no-op unset raised the revision");
  assert.equal(fs.statSync(file).mtimeMs, old.getTime(), "a no-op unset rewrote the file");
  assert.equal(local(dir), "route.depth: lean\n");
});

test("unset --json refusals carry a code", async (t) => {
  const dir = configProject(t);
  setLocal(dir, "agent.git: pr\n");
  for (const args of [["unset", "--local"], ["unset", "agent.git"], ["unset", "bad key", "--local"], ["unset", "agent.git", "--local", "--dry-run"]]) {
    assert.equal(code(await cj(dir, args)), "usage", args.join(" "));
  }
  await revisionOf(dir);
  assert.equal(code(await cj(dir, ["unset", "agent.git", "--local", "--revision", "1"])), "stale-revision");
  assert.equal(local(dir), "agent.git: pr\n");
});

test("keys --json refuses an argument with a usage code, and a project without Jig as not initialised", async (t) => {
  const dir = configProject(t);
  const extra = await cj(dir, ["keys", "extra"]);
  assert.equal(extra.code, 1);
  assert.equal(code(extra), "usage");
  fs.rmSync(path.join(dir, ".ai/config.yaml"));
  const none = await cj(dir, ["keys"]);
  assert.equal(none.code, 1);
  assert.equal(code(none), "not-initialised");
});

test("the help names keys --json and --revision", async (t) => {
  const r = await jigConfig(configProject(t), ["help"]);
  assert.ok(r.out.includes("jig config keys [--json]"), r.out);
  assert.ok(r.out.includes("--revision <n>"), r.out);
});
