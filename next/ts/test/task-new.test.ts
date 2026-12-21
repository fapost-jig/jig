// `jig task new`: the state it files, the brief (`task.md`) from the template, `--from` and `--goal`, the refusals of a
// bad id, class, domains or file, and the `--json` envelope. Moved from tests/task.t.sh (task bash-tests-to-ts-3).
// The behaviour rests on adr-20260915-state-is-a-line-file ... (schemas/state.md), ADR-0005 (task workspace) and the
// JSON contract of schemas/json.md (spec contract-queue).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { claimFile } from "../src/core/storage/taskwrite.ts";
import { cleanEnv, proc, tmpDir } from "./helpers.ts";
import { jig, jigTask, ok, readFile, state, stateValue, taskDir, taskProject, writeFile } from "./task-helpers.ts";
import type { Result } from "./task-helpers.ts";

// The clock the helpers pin (JIG_NOW=1795788180).
const DAY = "2026-11-27";

/** The keys of a state file, in file order. */
const keys = (s: string): string =>
  s
    .split("\n")
    .map((l) => /^([a-z_]+):/.exec(l)?.[1])
    .filter((k) => k !== undefined)
    .join(" ");

const brief = (dir: string, id: string): string => readFile(dir, `.ai/workspace/tasks/${id}/task.md`);
// `--from` is read against the process's directory, which in-process is not the project: the tests give it whole.
const at = (dir: string, rel: string): string => path.join(dir, rel);
const exists = (dir: string, rel: string): boolean => fs.existsSync(path.join(dir, rel));

interface Envelope {
  schema: number;
  revision: number;
  generated_at: string;
  data?: { task: Record<string, unknown> };
  error?: { code: string; message: string };
}
const env = (r: Result): Envelope => JSON.parse(r.out) as Envelope;

test("task new prints the workspace on stdout and reminds of the priority on stderr only, unless --json", async (t) => {
  const dir = taskProject(t);
  const r = await jigTask(dir, ["new", "T-1"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.trim(), ".ai/workspace/tasks/T-1");
  assert.match(r.err, /not queued: T-1/);
  assert.match(r.err, /jig queue set T-1 --priority <0-5>/);

  const j = await jigTask(dir, ["new", "T-2", "--json"]);
  assert.equal(j.code, 0, j.err);
  assert.doesNotMatch(j.out + j.err, /not queued/);
});

test("task new files the state with only what it knows, in order, with and without a class and domains", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  const s = state(dir, "T-1");
  // No branch and no fork point: those come with `task start`.
  assert.equal(keys(s), "task_id status knowledge_consolidated route_evidence red_first context_guard created_at updated_at");
  assert.match(s, /^task_id: T-1$/m);
  assert.match(s, /^status: active$/m);
  assert.match(s, /^knowledge_consolidated: false$/m);
  assert.match(s, new RegExp(`^created_at: ${DAY}$`, "m"));
  assert.match(s, new RegExp(`^updated_at: ${DAY}$`, "m"));
  assert.deepEqual(fs.readdirSync(taskDir(dir, "T-1")).filter((n) => n.startsWith("state.tmp")), []);

  await ok(dir, ["task", "new", "T-2", "--class", "T2", "--domains", "flow,triggers"]);
  assert.equal(keys(state(dir, "T-2")), "task_id class status knowledge_consolidated route_evidence red_first context_guard domains created_at updated_at");
  assert.equal(stateValue(dir, "T-2", "class"), "T2");
  assert.equal(stateValue(dir, "T-2", "domains"), "flow,triggers");
});

test("task new writes task.md from the built-in template with the id in place of the placeholder", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  const md = brief(dir, "T-1");
  assert.match(md, /^# T-1$/m);
  assert.doesNotMatch(md, /\{\{TASK_ID\}\}/);
  assert.match(md, /^## Goal$/m);
  assert.match(md, /^## Notes$/m);
});

test("task new --from writes the file as task.md, byte for byte, with {{TASK_ID}} replaced", async (t) => {
  const dir = taskProject(t);
  writeFile(dir, "from.md", "# Existing doc\n\nAlready written by the user.\n");
  await ok(dir, ["task", "new", "T-1", "--from", at(dir, "from.md")]);
  assert.equal(brief(dir, "T-1"), "# Existing doc\n\nAlready written by the user.\n");
  assert.doesNotMatch(brief(dir, "T-1"), /## Goal/);

  writeFile(dir, "ids.md", "# {{TASK_ID}}\n\nTask {{TASK_ID}} details.\n");
  await ok(dir, ["task", "new", "T-9", "--from", at(dir, "ids.md")]);
  assert.equal(brief(dir, "T-9"), "# T-9\n\nTask T-9 details.\n");

  // A backslash, &, $var, backticks, a tab and non-ASCII text come through untouched.
  const odd = "first line with a\\b in it\nan & ampersand\na $var literal\nbackticks `echo hi` inline\na\ttab\tcharacter\nUTF-8: Привіт 世界 café\n";
  writeFile(dir, "odd.md", odd);
  await ok(dir, ["task", "new", "T-2", "--from", at(dir, "odd.md")]);
  assert.equal(fs.readFileSync(path.join(taskDir(dir, "T-2"), "task.md"), "utf8"), odd);
});

test("task new --from - reads the brief from stdin", async (t) => {
  const dir = taskProject(t);
  const r = await jigTask(dir, ["new", "T-1", "--from", "-"], { stdin: "# From stdin\n\nBody text.\n" });
  assert.equal(r.code, 0, r.err);
  assert.equal(brief(dir, "T-1"), "# From stdin\n\nBody text.\n");
});

test("task new --from with --class and --domains files all three", async (t) => {
  const dir = taskProject(t);
  writeFile(dir, "from.md", "Doc body.\n");
  await ok(dir, ["task", "new", "T-1", "--class", "T2", "--domains", "flow,triggers", "--from", at(dir, "from.md")]);
  assert.equal(brief(dir, "T-1"), "Doc body.\n");
  assert.equal(keys(state(dir, "T-1")), "task_id class status knowledge_consolidated route_evidence red_first context_guard domains created_at updated_at");
});

test("task new --from refuses a missing file, a directory and a missing value, and files nothing", async (t) => {
  const dir = taskProject(t);
  let r = await jigTask(dir, ["new", "T-1", "--from", at(dir, "does-not-exist.md")]);
  assert.equal(r.code, 1);
  assert.match(r.err, /no such file/);
  assert.equal(exists(dir, ".ai/workspace/tasks/T-1"), false);

  fs.mkdirSync(path.join(dir, "somedir"));
  r = await jigTask(dir, ["new", "T-1", "--from", at(dir, "somedir")]);
  assert.equal(r.code, 1);
  assert.match(r.err, /not a regular file/);
  assert.equal(exists(dir, ".ai/workspace/tasks/T-1"), false);

  r = await jigTask(dir, ["new", "T-1", "--from"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /--from requires a value/);
  assert.equal(exists(dir, ".ai/workspace/tasks/T-1"), false);
});

test("task new refuses a taken id, an invalid id, class and domains, and files nothing for them", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  let r = await jigTask(dir, ["new", "T-1"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /already exists/);

  r = await jigTask(dir, ["new", "bad id!"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /invalid task id/);
  assert.equal(exists(dir, ".ai/workspace/tasks/bad id!"), false);

  r = await jigTask(dir, ["new", "T-2", "--class", "T9"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /invalid class/);
  assert.equal(exists(dir, ".ai/workspace/tasks/T-2"), false);

  r = await jigTask(dir, ["new", "T-2", "--domains", "Not_Valid"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /invalid domains/);
});

test("an id with a leading dash is a flag in the wrong place: task new, show and set refuse it and file no workspace", async (t) => {
  const dir = taskProject(t);
  for (const id of ["-x", "--bogus", "-"]) {
    const r = await jigTask(dir, ["new", id]);
    assert.equal(r.code, 1, `task new ${id}`);
    assert.match(r.err, new RegExp(`task new: invalid task id: ${id}`));
    assert.equal(exists(dir, `.ai/workspace/tasks/${id}`), false);
  }
  let r = await jigTask(dir, ["show", "-x"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /invalid task id: -x/);
  r = await jigTask(dir, ["set", "-x", "class", "T1"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /invalid task id: -x/);
  assert.equal(exists(dir, ".ai/workspace/tasks/-x"), false);
});

test("a workspace filed under an invalid id before the rule existed is skipped by task list and task current", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  await ok(dir, ["task", "start", "T-1"]);
  const odd = path.join(dir, ".ai", "workspace", "tasks", "--help");
  fs.mkdirSync(odd);
  fs.writeFileSync(path.join(odd, "state"), state(dir, "T-1").replace(/^task_id: .*/m, "task_id: --help"));

  const list = await ok(dir, ["task", "list"]);
  assert.match(list, /T-1/);
  assert.doesNotMatch(list, /--help/);
  const cur = await jigTask(dir, ["current"]);
  assert.equal(cur.code, 0, cur.err);
  assert.equal(cur.out.trim(), "T-1");
});

test("task subcommands refuse an id that would leave the tasks directory and never touch a file outside it", async (t) => {
  const dir = taskProject(t);
  const outside = path.join(path.dirname(dir), "state");
  fs.writeFileSync(outside, "status: active\n");
  t.after(() => fs.rmSync(outside, { force: true }));
  for (const bad of ["..", "../../x", ".hidden", ".", "a b", ""]) {
    for (const sub of [["set", bad, "status", "ready"], ["abandon", bad], ["show", bad], ["new", bad], ["pause", bad, "--stash"], ["resume", bad]]) {
      const r = await jigTask(dir, sub);
      assert.equal(r.code, 1, `task ${sub.join(" ")} accepted id [${bad}]`);
      if (sub[0] === "set") assert.match(r.err, /invalid task id/);
    }
  }
  assert.equal(fs.readFileSync(outside, "utf8"), "status: active\n");
  assert.equal(exists(dir, ".ai/workspace/tasks/.hidden"), false);
});

// --- --goal ----------------------------------------------------------------------------------------------------------

test("task new --goal writes the trimmed goal as the paragraph under ## Goal and task list --goals shows it", async (t) => {
  const dir = taskProject(t);
  const r = await jigTask(dir, ["new", "T-1", "--goal", "  File the task  from the page "]);
  assert.equal(r.code, 0, r.err);
  // The text form says what it always said: the workspace, nothing else.
  assert.equal(r.out.trim(), ".ai/workspace/tasks/T-1");
  const md = brief(dir, "T-1");
  assert.equal(md.split("\n").slice(0, 7).join("\n"), "# T-1\n\n## Goal\n\nFile the task  from the page\n\n## Scope");
  assert.doesNotMatch(md, /One paragraph/);
  assert.match(md, /^## Notes$/m);
  assert.match(await ok(dir, ["task", "list", "--goals"]), /goal: File the task  from the page/);

  await ok(dir, ["task", "new", "T-2", "--goal", "Ship it & say so"]);
  assert.equal(brief(dir, "T-2").split("\n").slice(0, 7).join("\n"), "# T-2\n\n## Goal\n\nShip it & say so\n\n## Scope");
});

test("task new --goal refuses what is not one paragraph, and a goal together with --from", async (t) => {
  const dir = taskProject(t);
  writeFile(dir, "from.md", "x\n");
  const refuse = async (args: string[], message: RegExp): Promise<void> => {
    const r = await jigTask(dir, ["new", "T-1", ...args]);
    assert.equal(r.code, 1, args.join(" "));
    assert.match(r.err, message);
  };
  await refuse(["--goal", "one\ntwo"], /task new: --goal is one line/);
  await refuse(["--goal", "   "], /task new: --goal is empty/);
  await refuse(["--goal", " # Heading"], /task new: --goal cannot start with #/);
  await refuse(["--goal", "x", "--from", at(dir, "from.md")], /task new: --goal and --from both write task.md/);
  await refuse(["--goal"], /task new: --goal requires a value/);
  assert.equal(exists(dir, ".ai/workspace/tasks/T-1"), false);
});

test("a brief without --goal holds only the template's comment: no goal in the text listing or in JSON", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  const list = await ok(dir, ["task", "list", "--goals"]);
  assert.match(list, /goal: \(none\)/);
  assert.doesNotMatch(list, /<!--/);
  const rows = (JSON.parse(await ok(dir, ["task", "list", "--json"])) as { data: { tasks: { id: string; goal: unknown }[] } }).data.tasks;
  assert.equal(rows.find((x) => x.id === "T-1")?.goal, null);
});

test("a goal in a brief of the person's own: a comment dropped wherever it stands, text kept around it", async (t) => {
  const dir = taskProject(t);
  const goalOf = async (id: string, text: string): Promise<string> => {
    await ok(dir, ["task", "new", id, "--from", "-"], { stdin: text });
    const l = await ok(dir, ["task", "list", "--goals"]);
    return new RegExp(`^${id} .*\\n\\s*goal: (.*)$`, "m").exec(l)?.[1] ?? l;
  };
  assert.equal(await goalOf("G-1", "# x\n\n## Goal\n\n<!-- One paragraph:\n## not a heading -->\nKeep <!-- why -->the\nreturn URL.\n\nLater.\n"), "Keep the return URL.");
  assert.equal(await goalOf("G-2", "# x\n\n## Goal\n\n<!-- one -->\n\n<!-- two\nlines -->\n\n## Scope\n\nx\n"), "(none)");
  assert.equal(await goalOf("G-3", "# x\n\n## Goal\n\nText <!-- open\nstill comment\n--> after.\n"), "Text after.");
});

// --- --json -----------------------------------------------------------------------------------------------------------

test("task new --json answers with the filed task as task list --json lists it, wherever --json stands", async (t) => {
  const dir = taskProject(t);
  const r = await jigTask(dir, ["new", "--json", "T-1", "--class", "T1", "--goal", 'File "it" from the page']);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.err, "");
  const e = env(r);
  assert.equal(e.schema, 1);
  assert.equal(typeof e.revision, "number");
  const task = e.data?.task as Record<string, unknown>;
  assert.equal(task["id"], "T-1");
  assert.equal(task["class"], "T1");
  assert.equal(task["status"], "active");
  assert.equal(task["goal"], 'File "it" from the page');
  assert.equal(task["knowledge_consolidated"], false);
  assert.equal(task["created_at"], DAY);
  assert.equal(task["base_branch"], "main");
  assert.equal(task["branch"], null);

  const listed = (JSON.parse(await ok(dir, ["task", "list", "--json"])) as { data: { tasks: Record<string, unknown>[] } }).data.tasks;
  const row = listed.find((x) => x["id"] === "T-1") as Record<string, unknown>;
  for (const k of Object.keys(task)) assert.deepEqual(row[k], task[k], k);
  assert.ok(fs.existsSync(path.join(taskDir(dir, "T-1"), "state")));

  // Without --goal the brief is the template's, and it has no goal yet.
  assert.equal(env(await jigTask(dir, ["new", "--json", "T-2"])).data?.task["goal"], null);
  // --json may stand anywhere; the id stays the first of the others.
  const last = await jigTask(dir, ["new", "T-3", "--lean", "--json"]);
  assert.equal(last.code, 0, last.err);
  assert.equal(env(last).data?.task["id"], "T-3");
  assert.equal(stateValue(dir, "T-3", "route_depth"), "lean");
});

test("task new --json names why it refused: already-exists, or usage before the id is judged taken", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  const json = (...args: string[]): Promise<Result> => jigTask(dir, ["new", "--json", ...args]);
  const err = (r: Result): { code: string; message: string } => env(r).error as { code: string; message: string };

  let r = await json("T-1", "--goal", "again");
  assert.equal(r.code, 1);
  assert.deepEqual(err(r), { code: "already-exists", message: "task new: task already exists: T-1" });
  assert.equal(r.err.trim(), "jig: error: task new: task already exists: T-1");
  assert.equal(env(r).schema, 1);

  // A directory left without a state file still holds the id.
  fs.mkdirSync(path.join(dir, ".ai", "workspace", "tasks", "T-2"));
  r = await json("T-2");
  assert.equal(r.code, 1);
  assert.deepEqual(err(r), { code: "already-exists", message: "task new: task already exists: T-2" });

  // Every usage refusal comes before the id is judged taken: a program told `already-exists` asks for another id, and
  // must not then learn of a bad class.
  const usage = async (args: string[], message: string): Promise<void> => {
    const x = await json(...args);
    assert.equal(x.code, 1, args.join(" "));
    assert.deepEqual(err(x), { code: "usage", message }, args.join(" "));
  };
  await usage(["T-1", "--class", "T9"], "task new: invalid class: T9");
  await usage(["T-1", "--goal", ""], "task new: --goal is empty");
  await usage(["bad id!"], "task new: invalid task id: bad id!");
  await usage(["T-4", "--nope"], "task new: unknown argument: --nope");
  await usage(["T-4", "--domains", "Not_Valid"], "task new: invalid domains: Not_Valid");
  await usage(["T-4", "--class"], "task new: --class requires a value");
  await usage(["T-4", "--goal", "a\nb"], "task new: --goal is one line: the goal paragraph of task.md");
  r = await json();
  assert.equal(r.code, 1);
  assert.match(err(r).message, /^usage: jig task new <id> /);
  assert.equal(err(r).code, "usage");
  assert.equal(exists(dir, ".ai/workspace/tasks/bad id!"), false);
  assert.equal(exists(dir, ".ai/workspace/tasks/T-4"), false);
});

test("two task new racing for one id: one files it, the other is refused as taken and writes nothing over it", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-0"]);
  const [a, b] = await Promise.all([
    jigTask(dir, ["new", "T-race", "--class", "T1", "--json"]),
    jigTask(dir, ["new", "T-race", "--class", "T2", "--json"]),
  ]);
  const won = [a, b].filter((r) => r.code === 0);
  const lost = [a, b].filter((r) => r.code !== 0);
  assert.equal(won.length, 1);
  assert.equal(lost.length, 1);
  assert.equal(env(lost[0] as Result).error?.code, "already-exists");
  assert.equal(stateValue(dir, "T-race", "class"), a.code === 0 ? "T1" : "T2");
});

test("the state file is the claim on the id: claiming a state that is there fails and leaves it as it was", (t) => {
  // The part of a lost race `mkdir` cannot settle (a mkdir that succeeds for a second maker): the exclusive create.
  const dir = tmpDir(t);
  const file = path.join(dir, "state");
  assert.equal(claimFile(file), true);
  fs.writeFileSync(file, "task_id: T-1\nclass: T2\n");
  assert.equal(claimFile(file), false);
  assert.equal(fs.readFileSync(file, "utf8"), "task_id: T-1\nclass: T2\n");
});

test("task new --json in a project without jig is an envelope, and the text form says it is not initialised", async (t) => {
  const dir = tmpDir(t);
  const r0 = proc("git", ["init", "-q", "."], { cwd: dir, env: cleanEnv({ HOME: dir }) });
  assert.equal(r0.code, 0, r0.stderr);
  const r = await jigTask(dir, ["new", "--json", "T-1"]);
  assert.equal(r.code, 1);
  assert.deepEqual(env(r).error, { code: "not-initialised", message: "project is not initialised; run: jig init" });
  assert.equal(exists(dir, ".ai/workspace/tasks/T-1"), false);

  const text = await jig(dir, ["task", "new", "T-1"]);
  assert.equal(text.code, 1);
  assert.match(text.err, /not initialised/);
});

test("task new --hotfix records the depth; with --lean or a T3 or T4 class it is refused", async (t) => {
  const dir = taskProject(t);
  const r = await jigTask(dir, ["new", "T-1", "--hotfix", "--class", "T2"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(stateValue(dir, "T-1", "route_depth"), "hotfix");
  assert.equal((await jigTask(dir, ["new", "T-2", "--hotfix"])).code, 0);
  assert.equal(stateValue(dir, "T-2", "route_depth"), "hotfix");

  for (const args of [["--hotfix", "--lean"], ["--lean", "--hotfix"]]) {
    const both = await jigTask(dir, ["new", "T-3", ...args]);
    assert.equal(both.code, 1, both.err);
    assert.match(both.err, /task new: --hotfix and --lean both choose the route depth/);
  }
  for (const cls of ["T3", "T4"]) {
    const hi = await jigTask(dir, ["new", "T-3", "--hotfix", "--class", cls]);
    assert.equal(hi.code, 1, hi.err);
    assert.match(hi.err, new RegExp(`task new: --hotfix stops at T2: a ${cls} fix runs its full route`));
  }
  assert.ok(!fs.existsSync(path.join(taskDir(dir, "T-3"), "state")));
});
