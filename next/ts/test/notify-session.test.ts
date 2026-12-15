// The Telegram message of a session waiting for the person (core/notify/session.ts): the payload's `cwd`, the text, and
// the detached half's choice of task, its silence during an autopilot run, its send and its record. The hook is not a
// `jig` call and its send outlives it, so no replay of the bash recordings holds it: these tests and
// tests/notify-hook-ts.t.sh do. curl and git are stand-ins answering like the stub of tests/notify.t.sh.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixedClock } from "../src/core/clock.ts";
import type { LooseProject } from "../src/core/context.ts";
import type { ExecFn } from "../src/core/exec.ts";
import { hookString } from "../src/core/hooks.ts";
import { sendSession, sessionMessage } from "../src/core/notify/session.ts";

const hookCwd = (payload: string): string | undefined => hookString(payload, "cwd");
import { tmpDir } from "./helpers.ts";

const TOKEN = "123456:AAbbCC_dd-EEff";
const KEYS = {
  local: new Set(["notify.telegram.token", "notify.telegram.chat_id", "notify.autopilot", "notify.interactive"]),
  localOnly: new Set(["notify.telegram.token", "notify.telegram.chat_id", "notify.interactive"]),
};

test("the payload's cwd: a plain top-level value only, never one that needs decoding", () => {
  assert.equal(hookCwd('{"session_id":"abc","cwd":"/work/shop","message":"m"}'), "/work/shop");
  assert.equal(hookCwd('{"session_id":"x", "cwd" : "/work/shop", "message":"m"}'), "/work/shop");
  assert.equal(hookCwd('{"cwd":\n  "/a b/c"}'), "/a b/c");
  assert.equal(hookCwd('{"cwd":"C:\\\\Users\\\\me\\\\shop"}'), undefined);
  assert.equal(hookCwd('{"cwd":""}'), undefined);
  assert.equal(hookCwd('{"cwd":"/never/closed'), undefined);
  assert.equal(hookCwd('{"cwd":42}'), undefined);
  assert.equal(hookCwd('{"cwd" "x"}'), undefined);
  assert.equal(hookCwd("{}"), undefined);
  assert.equal(hookCwd(""), undefined);
});

test("the text: the task and its description, else the branch, and the kind of wait", () => {
  assert.equal(sessionMessage("permission", "shop", "T-1", "task/T-1", "Login redirect loses the return URL"), "⏸ shop · T-1\nLogin redirect loses the return URL\nWaiting for your permission");
  assert.equal(sessionMessage("input", "shop", "", "scratch", ""), "⏸ shop · scratch\nWaiting for your answer");
  assert.equal(sessionMessage("input", "shop", "", "", ""), "⏸ shop\nWaiting for your answer");
  assert.equal(sessionMessage("input", "shop", "T-1", "task/T-1", ""), "⏸ shop · T-1\nWaiting for your answer");
  // The branch and the description are cut at 80 characters, by characters.
  assert.equal(sessionMessage("input", "shop", "", "é".repeat(81), ""), `⏸ shop · ${"é".repeat(80)}…\nWaiting for your answer`);
  assert.equal(sessionMessage("permission", "shop", "T-1", "b", "d".repeat(81)), `⏸ shop · T-1\n${"d".repeat(80)}…\nWaiting for your permission`);
});

interface World {
  readonly root: string;
  readonly task: string;
  readonly sent: string[];
  readonly project: LooseProject;
  branch: string;
  answer: { code: string; body: string };
}

function world(t: Parameters<typeof tmpDir>[0]): World {
  const dir = tmpDir(t, "jig-notify-session-");
  const root = path.join(dir, "shop");
  const task = path.join(root, ".ai", "workspace", "tasks", "T-1");
  fs.mkdirSync(task, { recursive: true });
  fs.writeFileSync(path.join(root, ".ai", "config.yaml"), "");
  fs.writeFileSync(path.join(root, ".ai", "config.local.yaml"), `notify.telegram.token: ${TOKEN}\nnotify.telegram.chat_id: -100123\nnotify.interactive: true\n`);
  fs.writeFileSync(path.join(task, "state"), "task_id: T-1\nstatus: active\nbranch: task/T-1\n");
  fs.writeFileSync(path.join(task, "task.md"), "# Login redirect loses the return URL\n");
  const sent: string[] = [];
  const w: World = { root, task, sent, project: undefined as unknown as LooseProject, branch: "task/T-1", answer: { code: "200", body: '{"ok":true,"result":{}}' } };
  const exec: ExecFn = (cmd, args) => {
    const done = (code: number, stdout = "") => Promise.resolve({ code, stdout: Buffer.from(stdout), stderr: Buffer.from("") });
    if (cmd === "git") {
      const words = args.slice(4).join(" ");
      if (words === "remote get-url origin") return done(0, "git@github.com:example/shop.git\n");
      if (words === "symbolic-ref --quiet --short HEAD") return w.branch === "" ? done(1) : done(0, `${w.branch}\n`);
      return done(1);
    }
    if (cmd !== "curl") return done(127);
    sent.push(fs.readFileSync((args.find((a) => a.startsWith("text@")) as string).slice(5), "utf8"));
    fs.writeFileSync(args[args.indexOf("-o") + 1] as string, w.answer.body);
    return done(0, w.answer.code);
  };
  (w as { project: LooseProject }).project = { base: { root, exec, clock: fixedClock(1767225600), env: {} }, root, keys: KEYS, lib: undefined, initialised: true };
  return w;
}

test("the detached send: the branch's one task, the record beside its journal, nothing left behind", async (t) => {
  const w = world(t);
  await sendSession(w.project, ["permission"]);
  assert.deepEqual(w.sent, ["⏸ shop · T-1\nLogin redirect loses the return URL\nWaiting for your permission"]);
  assert.equal(fs.readFileSync(path.join(w.task, "notify"), "utf8"), "2026-01-01T00:00:00Z\twait\tok\n");
  assert.deepEqual(fs.readdirSync(w.task).sort(), ["notify", "state", "task.md"]);
});

test("no task on the branch: the branch is named and the record is the checkout's own", async (t) => {
  const w = world(t);
  w.branch = "scratch";
  w.answer = { code: "400", body: '{"ok":false,"description":"Bad Request: chat not found"}' };
  await sendSession(w.project, ["input"]);
  assert.deepEqual(w.sent, ["⏸ shop · scratch\nWaiting for your answer"]);
  const runtime = path.join(w.root, ".ai", "runtime");
  assert.match(fs.readFileSync(path.join(runtime, "notify"), "utf8"), /^2026-01-01T00:00:00Z\twait\tfailed: HTTP 400: Bad Request: chat not found\n$/);
  assert.deepEqual(fs.readdirSync(runtime), ["notify"]);
  assert.equal(fs.existsSync(path.join(w.task, "notify")), false);
});

test("two tasks on the branch name none; a paused or finished task is no candidate", async (t) => {
  const w = world(t);
  const other = path.join(w.root, ".ai", "workspace", "tasks", "T-2");
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, "state"), "task_id: T-2\nstatus: active\nbranch: task/T-1\n");
  await sendSession(w.project, ["input"]);
  assert.equal(w.sent[0], "⏸ shop · task/T-1\nWaiting for your answer");
  fs.writeFileSync(path.join(other, "state"), "task_id: T-2\nstatus: active\nbranch: task/T-1\npaused: true\n");
  await sendSession(w.project, ["input"]);
  assert.equal(w.sent[1], "⏸ shop · T-1\nLogin redirect loses the return URL\nWaiting for your answer");
});

test("a wait for an answer is silent while the task's autopilot run is on or stopped; a permission prompt is not", async (t) => {
  const w = world(t);
  for (const run of ["on", "stopped"]) {
    fs.writeFileSync(path.join(w.task, "state"), `task_id: T-1\nstatus: active\nbranch: task/T-1\nautopilot: ${run}\n`);
    await sendSession(w.project, ["input"]);
  }
  assert.deepEqual(w.sent, []);
  await sendSession(w.project, ["permission"]);
  assert.equal(w.sent.length, 1);
  fs.writeFileSync(path.join(w.task, "state"), "task_id: T-1\nstatus: active\nbranch: task/T-1\nautopilot: ended\n");
  await sendSession(w.project, ["input"]);
  assert.equal(w.sent.length, 2);
});

test("nothing is sent for a kind that is not a wait, without the keys, or outside a repository", async (t) => {
  const w = world(t);
  await sendSession(w.project, ["bogus"]);
  await sendSession(w.project, []);
  await sendSession(w.project, ["input", "extra"]);
  await sendSession({ ...w.project, root: undefined }, ["input"]);
  fs.writeFileSync(path.join(w.root, ".ai", "config.local.yaml"), "notify.interactive: true\n");
  await sendSession(w.project, ["input"]);
  assert.deepEqual(w.sent, []);
});
