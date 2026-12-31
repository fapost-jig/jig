// The rollback proof (stack-migration spec, "Which tests run where": "0.51.2 reads what 1.0 wrote", owner 2026-11-27;
// adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own). A person who goes back with
// `jig self-update --version 0.51.2` keeps every project as this code left it, so Jig 0.51.2 — its own dispatcher, from
// the rollback baseline tag (helpers.ts baselineJig) — must read what this code wrote: the install's manifest and config,
// tasks and their state, the queue, the clone's local settings, the knowledge. Each read is asked of both, and 0.51.2 must
// answer as this code does.
//
// Not a test file of the suite (test/**): the `rollback` job of .github/workflows/ci.yml runs it on Linux and Windows,
// and `npm run check` locally (`npm run test:rollback`).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { KEYS_AFTER_BASELINE } from "../test/baseline-keys.ts";
import { baselineJig } from "../test/helpers.ts";
import { PATH_NO_JIG, installed } from "../test/status-head-helpers.ts";
import { PINNED_NOW, git, jig, ok, writeFile } from "../test/task-helpers.ts";

/** The `data` of a `--json` envelope, as parsed JSON; fails with the text when it is none. */
function data(out: string, what: string): unknown {
  let parsed: { schema?: unknown; data?: unknown };
  try {
    parsed = JSON.parse(out) as { schema?: unknown; data?: unknown };
  } catch {
    assert.fail(`${what}: not one JSON document: ${out}`);
  }
  assert.equal(parsed.schema, 1, `${what}: ${out}`);
  return parsed.data;
}

/** Keys described otherwise since the baseline, with the words 0.51.2 has: a description is each reader's own text, not data it read. */
const REWORDED: Readonly<Record<string, string>> = { "agent.git_staging": "The git level for a task whose pull request goes into the staging branch; when unset, agent.git answers." };

/**
 * `data` without the keys 0.51.2 cannot know, and with the descriptions it has, for the `config keys` read: it lists the keys of
 * the reader that answers, so a key added since is absent from 0.51.2's answer by nature, not by misreading. Rolling back leaves
 * it in the file, unread.
 */
function knownToBaseline(args: readonly string[], value: unknown): unknown {
  if (args[0] !== "config" || args[1] !== "keys") return value;
  const keys = (value as { keys: Array<{ key: string; description: string }> }).keys;
  return { ...(value as object), keys: keys.filter((k) => !KEYS_AFTER_BASELINE.includes(k.key)).map((k) => ({ ...k, description: REWORDED[k.key] ?? k.description })) };
}

/**
 * The data without what 0.51.2 does not have: a new action id and a new field may appear without `schema` changing, and a
 * consumer ignores those it does not know (schemas/json.md). Neither is stored: each reader works them out from the files it
 * reads. The rest must still agree.
 */
const NEW_ACTIONS: ReadonlySet<string> = new Set(["switch-to-base"]);
const NEW_TASK_FIELDS: ReadonlySet<string> = new Set(["route"]);
function withoutNew(d: unknown): unknown {
  const tasks = (d as { tasks?: Array<{ actions?: Array<{ id: string }> }> } | undefined)?.tasks;
  if (!Array.isArray(tasks)) return d;
  return {
    ...(d as object),
    tasks: tasks.map((t) => {
      const known = Object.fromEntries(Object.entries(t).filter(([field]) => !NEW_TASK_FIELDS.has(field)));
      return Array.isArray(t.actions) ? { ...known, actions: t.actions.filter((a) => !NEW_ACTIONS.has(a.id)) } : known;
    }),
  };
}

test("0.51.2 reads the install, the tasks, the queue, the local settings and the knowledge this code wrote, as this code reads them", async (t) => {
  const dir = await installed(t);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "jig init");
  const opts = { env: { PATH: PATH_NO_JIG } };
  const old = (args: readonly string[]) => baselineJig(dir, args, { PATH: PATH_NO_JIG, JIG_NOW: PINNED_NOW });

  // What this code writes, through its own commands.
  await ok(dir, ["task", "new", "rb-one", "--class", "T2", "--domains", "core"], opts);
  await ok(dir, ["task", "new", "rb-two", "--class", "T1"], opts);
  await ok(dir, ["queue", "set", "rb-one", "--priority", "2"], opts);
  await ok(dir, ["queue", "set", "rb-two", "--priority", "4"], opts);
  await ok(dir, ["queue", "depend", "rb-two", "--on", "rb-one", "--reason", "needs the first"], opts);
  await ok(dir, ["task", "set", "rb-one", "class", "T3"], opts);
  writeFile(dir, ".ai/workspace/rb-plan.md", "# plan\n\nthe steps\n");
  await ok(dir, ["task", "artifact", "write", "rb-one", "plan", "--from", path.join(dir, ".ai", "workspace", "rb-plan.md")], opts);
  await ok(dir, ["config", "set", "agent.git", "pr", "route.depth", "lean", "--local"], opts);
  await ok(dir, ["knowledge", "new", "convention", "rb-convention", "--domains", "core", "--paths", "src/**"], opts);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "work");

  // Each read, of both: the same answer.
  for (const args of [
    ["task", "list", "--json"],
    ["queue", "list", "--json"],
    ["config", "keys", "--json"],
  ]) {
    const now = await jig(dir, args, opts);
    assert.equal(now.code, 0, `${args.join(" ")}: ${now.err}`);
    const then = old(args);
    assert.equal(then.code, 0, `0.51.2 ${args.join(" ")}: ${then.stderr}`);
    assert.deepEqual(data(then.stdout, `0.51.2 ${args.join(" ")}`), knownToBaseline(args, withoutNew(data(now.out, args.join(" ")))), args.join(" "));
  }

  // A task's own page, word for word.
  for (const id of ["rb-one", "rb-two"]) {
    const now = await jig(dir, ["task", "show", id], opts);
    assert.equal(now.code, 0, now.err);
    const then = old(["task", "show", id]);
    assert.equal(then.code, 0, then.stderr);
    assert.equal(then.stdout, now.out, `task show ${id}`);
  }

  // The local settings, the knowledge and the install, as 0.51.2 reports them.
  const local = old(["config", "show", "--local"]);
  assert.equal(local.code, 0, local.stderr);
  assert.match(local.stdout, /^agent\.git: pr$/m, local.stdout);
  assert.match(local.stdout, /^route\.depth: lean$/m, local.stdout);
  const check = old(["knowledge", "check"]);
  assert.equal(check.code, 0, `${check.stdout}${check.stderr}`);
  assert.ok(fs.existsSync(path.join(dir, ".ai", "knowledge", "conventions", "rb-convention.md")));
  const status = old(["status"]);
  assert.equal(status.code, 0, status.stderr);
  assert.match(status.stdout, /rb-one/, status.stdout);
});

test("0.51.2 reads a task that took an existing branch (task start --on-branch) as this code does", async (t) => {
  const dir = await installed(t);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "jig init");
  git(dir, "switch", "-q", "-c", "finish/x");
  writeFile(dir, "epic.txt", "the epic\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "epic");
  git(dir, "switch", "-q", "-");
  const opts = { env: { PATH: PATH_NO_JIG } };
  await ok(dir, ["task", "new", "rb-round", "--class", "T2"], opts);
  await ok(dir, ["task", "start", "rb-round", "--on-branch", "finish/x"], opts);
  assert.match(fs.readFileSync(path.join(dir, ".ai", "workspace", "tasks", "rb-round", "state"), "utf8"), /^branch_adopted: /m);

  const old = (args: readonly string[]) => baselineJig(dir, args, { PATH: PATH_NO_JIG, JIG_NOW: PINNED_NOW });
  const listed = await jig(dir, ["task", "list", "--json"], opts);
  assert.equal(listed.code, 0, listed.err);
  const then = old(["task", "list", "--json"]);
  assert.equal(then.code, 0, then.stderr);
  assert.deepEqual(data(then.stdout, "0.51.2 task list"), withoutNew(data(listed.out, "task list")));
  const shown = await jig(dir, ["task", "show", "rb-round"], opts);
  assert.equal(shown.code, 0, shown.err);
  const before = old(["task", "show", "rb-round"]);
  assert.equal(before.code, 0, before.stderr);
  assert.equal(before.stdout, shown.out);
});
