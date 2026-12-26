// An autopilot run's events and a phase run's stop reaching Telegram through the command line, end to end and in-process:
// `jig task autopilot` / `jig spec stop` journal the event and start the detached sender (a recorder stands in for the
// second Node of the port, see notify-helpers.ts); the sender then runs as the port runs it (`__notify-autopilot-send`,
// `__notify-phase-send`) with a fake curl behind the process runner. What the person reads, what curl is given (the token
// only on stdin), the record beside the journal, what `jig status` says of a failed send, and every case where nothing is
// started at all.
//
// Moved from tests/notify.t.sh (task bash-tests-to-ts-7). The behaviour rests on adr-20261009-autopilot-stops-reach-telegram,
// adr-20261108-a-person-takes-over-a-stopped-run (the handover message) and adr-20261207-review-findings-are-decided-in-the-task
// (an `end` counts open findings and names no triage task of its own; those words are notify-autopilot.test.ts's).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { latestFailure } from "../src/core/notify/send.ts";
import { journal, taskDir, writeFile } from "./task-helpers.ts";
import { KEYS, PINNED_PLUS, TOKEN, writeLocal, world } from "./notify-helpers.ts";
import type { World } from "./notify-helpers.ts";
import { tmpDir } from "./helpers.ts";

const T = "\t";
const notifyFile = (w: World): string => fs.readFileSync(path.join(taskDir(w.dir, "T-1"), "notify"), "utf8");
const lines = (s: string): string[] => s.split("\n");

/** Runs one event and its sender; the message that reached curl. */
async function say(w: World, ...args: string[]): Promise<string> {
  const r = await w.ap(...args);
  assert.ok(r.code === 0 || r.code === 3, `${args.join(" ")}: ${r.err}`);
  await w.drain(await w.rec.next());
  return w.lastText();
}

/** Takes a stopped run up again, so that the next stop is a new event. */
async function resume(w: World): Promise<void> {
  const r = await w.ap("resume", "--answer", "go on");
  assert.equal(r.code, 0, r.err);
}

test("a stop is launched with the journal's words and reaches Telegram as three lines, the token only on curl's stdin", async (t) => {
  const w = await world(t, { origin: true });
  writeFile(w.dir, ".ai/workspace/tasks/T-1/task.md", "# Login redirect loses the return URL\n");
  const reason = "Needs you: Google or GitHub as the OAuth provider?";
  const r = await w.ap("stop", "--reason", reason);
  assert.deepEqual([r.code, r.out], [0, "autopilot: stopped\n"]);
  const [launch] = await w.rec.next();
  assert.deepEqual(launch?.argv, ["__notify-autopilot-send", "T-1", "stop", reason]);
  assert.equal(launch?.cwd, w.dir);
  await w.drain([launch as NonNullable<typeof launch>]);
  assert.equal(w.lastText(), `⏸ shop · T-1\nLogin redirect loses the return URL\n${reason}`);
  const c = w.fc.curls[0];
  assert.equal(c?.stdin, `url = "https://api.telegram.org/bot${TOKEN}/sendMessage"\n`);
  assert.ok(!c?.argv.join(" ").includes(TOKEN));
  assert.ok(c?.argv.includes("chat_id=-100123"));
  assert.match(notifyFile(w), /^2026-\d\d-\d\dT[\d:]+Z\tstop\tok\n$/);
  // The sender's outcome is beside the journal, never in it, and nothing of the sender's is left behind.
  assert.equal(lines(journal(w.dir)).filter((l) => l !== "").length, 2);
  assert.deepEqual(fs.readdirSync(taskDir(w.dir, "T-1")).filter((n) => n.startsWith("notify.")), []);
});

test("an unattended run says what it decided and approved; its repair limit is a stop marked as nothing to answer", async (t) => {
  const w = await world(t, { unattended: true });
  assert.match(await say(w, "decide", "--reason", "Kept the old endpoint: easier to undo"), /^🤖 .*\nKept the old endpoint: easier to undo$/);
  assert.match(await say(w, "approve", "--reason", "Design approved on its merits"), /^🤖 .*\nDesign approved on its merits$/);
  // A repair within the limit sends nothing; the third stops the run.
  await w.ap("repair", "--reason", "one");
  await w.ap("repair", "--reason", "two");
  assert.deepEqual(await w.rec.quiet(), []);
  const r = await w.ap("repair", "--reason", "tests still red");
  assert.equal(r.code, 3);
  const launches = await w.rec.next();
  assert.equal(launches.length, 1);
  await w.drain(launches);
  assert.equal(w.fc.curls.length, 3);
  assert.match(w.lastText(), /^⛔ /);
  assert.ok(w.lastText().includes("repair limit reached (2): tests still red"));
});

test("a person taking a stopped run over is said in their own words, and recorded as a handover", async (t) => {
  const w = await world(t, { unattended: true });
  assert.match(await say(w, "stop", "--reason", "Needs you: which provider?"), /^⛔ /);
  const text = await say(w, "handover", "--by", "human", "--answer", "GitHub; I finish it myself");
  assert.match(text, /^👤 /);
  assert.ok(text.endsWith("taken over by a person: GitHub; I finish it myself"), text);
  assert.ok(notifyFile(w).includes(`${T}handover${T}ok`));
});

test("start, a stage and a first repair send nothing; neither does a run without a token, a chat id, with autopilot messages off or without curl", async (t) => {
  const w = await world(t);
  await w.ap("stage", "implement");
  await w.ap("repair", "--reason", "a red test");
  assert.deepEqual(await w.rec.quiet(), []);
  const variants: Array<[string, () => void, Record<string, string>?]> = [
    ["no token", () => writeLocal(w.dir, "notify.telegram.chat_id: -100123\n")],
    ["no chat id", () => writeLocal(w.dir, `notify.telegram.token: ${TOKEN}\n`)],
    ["autopilot messages off", () => writeLocal(w.dir, `${KEYS}notify.autopilot: false\n`)],
    ["no curl on PATH", () => writeLocal(w.dir, KEYS), { PATH: tmpDir(t, "jig-notify-nocurl-") }],
    [
      "a token only in the project's committed file",
      () => {
        writeLocal(w.dir, "notify.telegram.chat_id: -100123\n");
        fs.appendFileSync(path.join(w.dir, ".ai", "config.yaml"), `notify.telegram.token: ${TOKEN}\n`);
      },
    ],
  ];
  for (const [name, set, env] of variants) {
    set();
    const stop = await w.j(["task", "autopilot", "T-1", "stop", "--reason", "r"], env === undefined ? {} : { env });
    assert.deepEqual([stop.code, stop.out], [0, "autopilot: stopped\n"], name);
    assert.deepEqual(await w.rec.quiet(), [], name);
    await resume(w);
  }
  assert.equal(w.fc.curls.length, 0);
  assert.equal(fs.existsSync(path.join(taskDir(w.dir, "T-1"), "notify")), false);
  // The project file's token is no one's: status says so, and says what to do about the leak, without the token.
  const status = await w.j(["status"]);
  assert.ok(status.out.includes("config.local: notify.telegram.token in .ai/config.yaml is ignored"), status.out);
  assert.ok(status.out.includes("revoke it with @BotFather"), status.out);
  assert.ok(!status.out.includes(TOKEN));
  // The control: with everything in place the same stop is launched.
  writeLocal(w.dir, KEYS);
  fs.writeFileSync(path.join(w.dir, ".ai", "config.yaml"), "git.base_branch: main\n");
  await w.ap("stop", "--reason", "r");
  assert.equal((await w.rec.next()).length, 1);
});

test("the sender is started in a process group of its own and the command returns without waiting for it", async (t) => {
  const w = await world(t);
  const done = w.rec.slow(5);
  const r = await w.ap("stop", "--reason", "r");
  assert.equal(r.code, 0);
  const [launch] = await w.rec.next();
  assert.equal(fs.existsSync(done), false, "the command returned while the sender was still running");
  // Nothing of the sender's is left running when the test ends.
  for (let i = 0; i < 400 && !fs.existsSync(done); i++) await new Promise((r) => setTimeout(r, 25));
  assert.equal(fs.existsSync(done), true);
  if (w.rec.ownPgid === "" || launch?.pgid === "") return t.skip("ps cannot report a process group here");
  assert.notEqual(launch?.pgid, w.rec.ownPgid, "the sender shares the command's process group");
});

test("an end sends its text and the pull request; without a reason it never claims a merge; a reason with a line break is refused", async (t) => {
  const w = await world(t);
  assert.equal((await say(w, "end")).split("\n").pop(), "Run ended");
  await w.ap("start");
  fs.appendFileSync(path.join(taskDir(w.dir, "T-1"), "state"), "pr_url: https://github.com/example/shop/pull/7\n");
  const text = await say(w, "end", "--reason", "not merged: CI failed");
  assert.match(text, /^✅ /);
  assert.ok(text.includes("not merged: CI failed"));
  assert.equal(text.split("\n").pop(), "https://github.com/example/shop/pull/7");
  assert.ok(journal(w.dir).includes(`${T}end${T}not merged: CI failed`));
  await w.ap("start");
  const bad = await w.ap("end", "--reason", "a\nb");
  assert.equal(bad.code, 1);
  assert.ok(bad.err.includes("task autopilot end: --reason must be a single line with no tab"), bad.err);
  const none = await w.ap("end", "--reason");
  assert.equal(none.code, 1);
  assert.ok(none.err.includes("task autopilot end: --reason requires a value"), none.err);
  assert.deepEqual(await w.rec.quiet(), []);
});

test("a failed send is recorded with the token cut out, shown by status until a later send succeeds, and never enters the journal", async (t) => {
  const w = await world(t);
  w.fc.answer.response = '{"ok":false,"error_code":401,"description":"Unauthorized"}';
  w.fc.answer.code = "401";
  await say(w, "stop", "--reason", "r");
  assert.ok(notifyFile(w).includes("failed: HTTP 401: Unauthorized"));
  const failing = await w.j(["status"]);
  assert.match(failing.out, /^notify: Telegram messages are failing: HTTP 401: Unauthorized \(task T-1, /m);
  assert.ok(!journal(w.dir).includes("Unauthorized"), "the journal holds the run's events only");
  // The next send succeeds, a second later so that its line is the latest.
  delete w.fc.answer.response;
  delete w.fc.answer.code;
  await resume(w);
  await w.ap("stop", "--reason", "again");
  await w.drain(await w.rec.next(), { env: { JIG_NOW: PINNED_PLUS(1) } });
  assert.ok(notifyFile(w).includes(`${T}stop${T}ok`));
  assert.ok(!(await w.j(["status"])).out.includes("notify:"));
  // curl itself failing, its complaint naming the token: the record and status say it, masked.
  Object.assign(w.fc.answer, { exit: 7, code: "", response: "", stderr: `curl: (7) Failed to connect to api.telegram.org/bot${TOKEN}/sendMessage\n` });
  await resume(w);
  await w.ap("stop", "--reason", "r");
  await w.drain(await w.rec.next(), { env: { JIG_NOW: PINNED_PLUS(2) } });
  const record = notifyFile(w);
  assert.ok(!record.includes(TOKEN));
  assert.ok(record.includes("failed: curl: (7) Failed to connect to api.telegram.org/bot********/sendMessage"), record);
  const status = await w.j(["status"]);
  assert.ok(status.out.includes("notify: Telegram messages are failing: curl: (7)"), status.out);
  assert.ok(!status.out.includes(TOKEN));
});

test("a token of the wrong shape is never given to curl, and the record says so", async (t) => {
  const w = await world(t, { keys: false });
  writeLocal(w.dir, 'notify.telegram.token: abc"def\nnotify.telegram.chat_id: -100123\n');
  await say(w, "stop", "--reason", "r");
  assert.equal(w.fc.curls.length, 0);
  assert.ok(notifyFile(w).includes("failed: notify.telegram.token is not a bot token"), notifyFile(w));
});

test("status follows the latest send across tasks, and a failure beats a success of the same second", async (t) => {
  const w = await world(t);
  const tasks = path.join(w.dir, ".ai", "workspace", "tasks");
  fs.mkdirSync(path.join(tasks, "T-2"));
  const put = (id: string, line: string): void => fs.writeFileSync(path.join(tasks, id, "notify"), `${line}\n`);
  put("T-1", "2026-01-01T00:00:00Z\tstop\tfailed: old");
  put("T-2", "2026-01-01T00:00:05Z\tend\tok");
  assert.ok(!(await w.j(["status"])).out.includes("notify:"));
  put("T-1", "2026-01-01T00:00:09Z\tstop\tfailed: new");
  assert.ok((await w.j(["status"])).out.includes("notify: Telegram messages are failing: new (task T-1, 2026-01-01T00:00:09Z)"));
  // The success is in T-1, which the walk reads first, so only the tie-break can put the failure in front of it.
  put("T-1", "2026-01-01T00:00:20Z\tend\tok");
  put("T-2", "2026-01-01T00:00:20Z\tstop\tfailed: tied");
  assert.ok((await w.j(["status"])).out.includes("notify: Telegram messages are failing: tied (task T-2, 2026-01-01T00:00:20Z)"));
  assert.deepEqual(latestFailure(w.dir), { time: "2026-01-01T00:00:20Z", who: "task T-2", why: "tied" });
});

test("the token is masked wherever the settings are printed, and `notify test` records no token in the checkout", async (t) => {
  const w = await world(t);
  const masked = (out: string): void => assert.ok(!out.includes(TOKEN), out);
  const show = await w.j(["config", "show", "--local"]);
  assert.ok(show.out.includes("notify.telegram.token: ********"), show.out);
  masked(show.out);
  const status = await w.j(["status"]);
  assert.ok(status.out.includes("config.local: notify.telegram.token=********"), status.out);
  masked(status.out);
  const set = await w.j(["config", "set", "notify.autopilot", "true", "--local", "--dry-run"]);
  assert.equal(set.code, 0);
  masked(set.out + set.err);
  const unset = await w.j(["config", "unset", "notify.autopilot", "--local", "--dry-run"]);
  assert.equal(unset.code, 0);
  assert.ok(unset.out.includes("notify.telegram.token: ********"), unset.out);
  masked(unset.out + unset.err);
  // A line `cfg` reads as the token though it is spelt differently.
  writeLocal(w.dir, `notify_telegram_token: ${TOKEN}\n`);
  masked((await w.j(["config", "show", "--local"])).out);
  // `jig notify test` is synchronous and no task's event: no record beside a journal, no token in the checkout record.
  writeLocal(w.dir, KEYS);
  const r = await w.j(["notify", "test"]);
  assert.deepEqual([r.code, r.out], [0, "notify: test message sent to chat -100123\n"]);
  assert.equal(w.fc.curls.length, 1);
  assert.equal(w.fc.curls[0]?.text, `🔔 ${path.basename(w.dir)} · notifications work`);
  assert.equal(fs.existsSync(path.join(taskDir(w.dir, "T-1"), "notify")), false);
  const checkout = fs.readFileSync(path.join(w.dir, ".ai", "runtime", "checkout"), "utf8");
  assert.ok(checkout.includes("command: notify test"), checkout);
  masked(checkout);
});

test("a phase run's stop is launched with the spec's title, sent as its own message and recorded beside the spec, not the task", async (t) => {
  const w = await world(t, { origin: true });
  writeFile(w.dir, ".ai/specs/rel/spec.md", "# Release 1.2.0\n");
  writeFile(w.dir, ".ai/specs/rel/roadmap.md", "# Roadmap\n\n## Phase 1 — Release\n\n- [ ] T-1 — a thing\n");
  const reason = "Wave 1 waits for you: OAuth provider for T-1?";
  const r = await w.j(["spec", "stop", "rel", "--phase", "1", "--reason", reason]);
  assert.deepEqual([r.code, r.out], [0, "spec stop: rel phase 1\n"]);
  const launches = await w.rec.next();
  assert.deepEqual(launches[0]?.argv, ["__notify-phase-send", "rel", "1", "Release 1.2.0", reason]);
  await w.drain(launches);
  assert.equal(w.lastText(), `⏸ shop · rel · phase 1\nRelease 1.2.0\n${reason}`);
  assert.equal(w.fc.curls[0]?.stdin, `url = "https://api.telegram.org/bot${TOKEN}/sendMessage"\n`);
  assert.ok(!w.fc.curls[0]?.argv.join(" ").includes(TOKEN));
  const dir = path.join(w.dir, ".ai", "workspace", "specs", "rel");
  assert.match(fs.readFileSync(path.join(dir, "notify"), "utf8"), /\tstop\tok\n$/);
  assert.deepEqual(fs.readdirSync(dir), ["notify"]);
  // Nothing of the task's is touched: a phase's stop is not a task's.
  assert.equal(fs.existsSync(path.join(taskDir(w.dir, "T-1"), "notify")), false);
  assert.equal(lines(journal(w.dir)).filter((l) => l !== "").length, 1);
  // Unattended, a phase's stop asks for nothing.
  localConfigAppend(w.dir, "autopilot.unattended: true");
  await w.j(["spec", "stop", "rel", "--phase", "1", "--reason", "Wave 1 ended with a draft"]);
  await w.drain(await w.rec.next());
  assert.match(w.lastText(), /^⛔ /);
  // A failed send shows in status by spec.
  Object.assign(w.fc.answer, { response: '{"ok":false,"error_code":400,"description":"Bad Request: chat not found"}', code: "400" });
  await w.j(["spec", "stop", "rel", "--phase", "1", "--reason", "Wave 1 waits for you"]);
  await w.drain(await w.rec.next());
  assert.match((await w.j(["status"])).out, /^notify: Telegram messages are failing: HTTP 400: Bad Request: chat not found \(spec rel, /m);
});

test("a phase run's stop sends nothing when messages are off or the token is missing, and says it was taken all the same", async (t) => {
  const w = await world(t, { start: false });
  writeFile(w.dir, ".ai/specs/rel/spec.md", "# Release 1.2.0\n");
  writeFile(w.dir, ".ai/specs/rel/roadmap.md", "# Roadmap\n\n## Phase 1 — Release\n\n- [ ] T-1 — a thing\n");
  for (const local of [`${KEYS}notify.autopilot: false\n`, "notify.telegram.chat_id: -100123\n"]) {
    writeLocal(w.dir, local);
    const r = await w.j(["spec", "stop", "rel", "--phase", "1", "--reason", "Wave 1 waits for you"]);
    assert.deepEqual([r.code, r.out], [0, "spec stop: rel phase 1\n"]);
  }
  assert.deepEqual(await w.rec.quiet(), []);
  assert.equal(fs.existsSync(path.join(w.dir, ".ai", "workspace", "specs", "rel", "notify")), false);
});

function localConfigAppend(dir: string, line: string): void {
  fs.appendFileSync(path.join(dir, ".ai", "config.local.yaml"), `${line}\n`);
}
