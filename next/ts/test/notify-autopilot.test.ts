// The Telegram message of an autopilot run's event (core/notify/autopilot.ts): its marks, cuts and lines, the task's
// short description, and the detached half's send and record. A run's send outlives the call that journaled it, so the
// replay of the bash recordings never held it: these tests do. curl and git are
// stand-ins answering as the stub of the bash notify tests did.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixedClock } from "../src/core/clock.ts";
import type { LooseProject } from "../src/core/context.ts";
import type { ExecFn } from "../src/core/exec.ts";
import { autopilotMessage, description, openMinorCount, sendAutopilot } from "../src/core/notify/autopilot.ts";
import type { MessageFacts } from "../src/core/notify/autopilot.ts";
import { tmpDir } from "./helpers.ts";

const TOKEN = "123456:AAbbCC_dd-EEff";
const KEYS = { local: new Set(["notify.telegram.token", "notify.telegram.chat_id", "notify.autopilot"]), localOnly: new Set(["notify.telegram.token", "notify.telegram.chat_id"]) };
const FACTS: MessageFacts = { project: "shop", unattended: false, description: "Fix the login", openMinor: 0, triage: "", prUrl: "" };

test("the marks: a stop asks only in an attended run; end, handover, approve and decide", () => {
  assert.equal(autopilotMessage("t1", "stop", "need a decision", FACTS), "⏸ shop · t1\nFix the login\nneed a decision");
  assert.equal(autopilotMessage("t1", "stop", "x", { ...FACTS, unattended: true }), "⛔ shop · t1\nFix the login\nx");
  assert.equal(autopilotMessage("t1", "handover", "taken over by a person: mine", FACTS), "👤 shop · t1\nFix the login\ntaken over by a person: mine");
  assert.equal(autopilotMessage("t1", "approve", "design ok", FACTS), "🤖 shop · t1\nFix the login\ndesign ok");
  assert.equal(autopilotMessage("t1", "decide", "chose A", { ...FACTS, description: "" }), "🤖 shop · t1\nchose A");
});

test("an end says the run ended, its open findings and where they went, and the pull request", () => {
  assert.equal(autopilotMessage("t1", "end", "", FACTS), "✅ shop · t1\nFix the login\nRun ended");
  const pr = "https://github.com/example/shop/pull/7";
  assert.equal(autopilotMessage("t1", "end", "merged", { ...FACTS, openMinor: 1, triage: "t1-triage", prUrl: pr }), `✅ shop · t1\nFix the login\nmerged\n1 open finding → task t1-triage\n${pr}`);
  assert.equal(autopilotMessage("t1", "end", "merged", { ...FACTS, openMinor: 2 }), "✅ shop · t1\nFix the login\nmerged\n2 open findings");
  // A stop never carries them.
  assert.equal(autopilotMessage("t1", "stop", "x", { ...FACTS, openMinor: 2, prUrl: pr }), "⏸ shop · t1\nFix the login\nx");
});

test("the description is cut at 80 characters and the text at 300, by characters", () => {
  const m = autopilotMessage("t1", "stop", "é".repeat(301), { ...FACTS, description: "я".repeat(81) });
  assert.equal(m, `⏸ shop · t1\n${"я".repeat(80)}…\n${"é".repeat(300)}…`);
});

test("the description: task.md's heading when it says more than the id, else the goal's first sentence", () => {
  assert.equal(description("t1", "# Fix the login  \n\n## Goal\n\nOther.\n"), "Fix the login");
  assert.equal(description("t1", "# t1\n\n## Goal\n\nMake it work. Then more.\n"), "Make it work.");
  assert.equal(description("t1", "# t1\n\n## Goal\n\n<!-- template -->\n"), "");
  assert.equal(description("t1", "# t1\n\n## Goal\n\n<!-- One paragraph:\nwhat must be true. -->\nKeep the return URL. More.\n\n## Scope\n"), "Keep the return URL.");
  assert.equal(description("t1", "# t1\n\n## Goal\n\n<!-- One paragraph:\nwhat must be true. -->\n\n## Scope\n"), "");
  assert.equal(description("t1", "# t1\n\n## Goal\n\nMake the login keep\nthe return URL. Then more.\n\n## Boundary\n\nx\n"), "Make the login keep the return URL.");
  assert.equal(description("t1", undefined), "");
});

test("open minor findings: P2 and P3 that are open", () => {
  assert.equal(openMinorCount("F1\tP2\topen\t-\ta\t2026-01-01\t\nF2\tP3\tfixed\t-\tb\t2026-01-01\t\nF3\tP1\topen\t-\tc\t2026-01-01\t\nF4\tP3\topen\t-\td\t2026-01-01\t\nF5\tP2\tdismissed\t-\te\t2026-01-01\t\nF6\tP2\tclosed\t-\tf\t2026-01-01\t\n"), 2);
  assert.equal(openMinorCount(undefined), 0);
});

test("the detached send: the message from the task, the record beside its journal, nothing left behind", async (t) => {
  const dir = tmpDir(t, "jig-notify-ap-");
  const root = path.join(dir, "shop");
  const task = path.join(root, ".ai", "workspace", "tasks", "t1");
  fs.mkdirSync(task, { recursive: true });
  fs.writeFileSync(path.join(root, ".ai", "config.local.yaml"), `notify.telegram.token: ${TOKEN}\nnotify.telegram.chat_id: -100123\n`);
  fs.writeFileSync(path.join(task, "state"), "task_id: t1\nautopilot_mode: unattended\npr_url: https://example.test/pull/1\n");
  fs.writeFileSync(path.join(task, "task.md"), "# Fix the login\n");
  fs.writeFileSync(path.join(task, "findings"), "F1\tP3\topen\t-\ta\t2026-01-01\t\n");
  const sent: string[] = [];
  const exec: ExecFn = (cmd, args) => {
    const done = (code: number, stdout = "") => Promise.resolve({ code, stdout: Buffer.from(stdout), stderr: Buffer.from("") });
    if (cmd === "git") return args.slice(4).join(" ") === "remote get-url origin" ? done(0, "git@github.com:example/shop.git\n") : done(1);
    if (cmd !== "curl") return done(127);
    sent.push(fs.readFileSync((args.find((a) => a.startsWith("text@")) as string).slice(5), "utf8"));
    fs.writeFileSync(args[args.indexOf("-o") + 1] as string, '{"ok":true,"result":{}}');
    return done(0, "200");
  };
  const project: LooseProject = { base: { root, exec, clock: fixedClock(1767225600), env: {} }, root, keys: KEYS, lib: undefined, initialised: true };
  const said = 'He said "yes" & a\\b=c; 100% done';
  await sendAutopilot(project, ["t1", "stop", said]);
  assert.deepEqual(sent, [`⛔ shop · t1\nFix the login\n${said}`]);
  // A triage task a task of an earlier Jig filed is still named; nothing files one now.
  fs.appendFileSync(path.join(task, "state"), "triage_task: t1-findings\n");
  await sendAutopilot(project, ["t1", "end", ""]);
  assert.equal(sent[1], "✅ shop · t1\nFix the login\nRun ended\n1 open finding → task t1-findings\nhttps://example.test/pull/1");
  assert.equal(fs.readFileSync(path.join(task, "notify"), "utf8"), "2026-01-01T00:00:00Z\tend\tok\n");
  assert.deepEqual(fs.readdirSync(task).sort(), ["findings", "notify", "state", "task.md"]);
  // A task id that is not one is never a path, and a task with no workspace sends nothing.
  await sendAutopilot(project, ["../x", "stop", "x"]);
  await sendAutopilot(project, ["t2", "stop", "x"]);
  assert.equal(sent.length, 2);
});
