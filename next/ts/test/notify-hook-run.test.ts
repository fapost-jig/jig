// A session waiting for the person reaching Telegram through the notify hook's run (`__notify-hook <permission|input>`
// with the runtime's JSON on stdin), end to end and in-process: the hook's cheap checks and the detached start (a recorder
// stands in for the second Node of the port, see notify-helpers.ts), then the sender as the port runs it
// (`__notify-session-send`) with a fake curl behind the process runner. And the dispatcher's usage of `jig notify`.
//
// Moved from tests/notify.t.sh at v0.51.2 and live (task bash-tests-to-ts-7). The behaviour rests on
// adr-20261010-a-waiting-session-reaches-telegram: the hook exits 0 and prints nothing whatever happens, sends only while
// notify.interactive is true, and a notification is not work going on in the checkout.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git, jig, taskDir, writeFile } from "./task-helpers.ts";
import { KEYS, TOKEN, writeLocal, world } from "./notify-helpers.ts";
import type { World } from "./notify-helpers.ts";
import { tmpDir } from "./helpers.ts";

/** The hook as the runtime runs it: the kind as the argument, the JSON on stdin; what the runtime sees. */
async function hook(w: World, args: readonly string[], payload: string, cwd = w.dir): Promise<void> {
  const r = await jig(cwd, ["__notify-hook", ...args], { env: { ...w.env }, stdin: payload, wrapExec: w.fc.wrap });
  assert.deepEqual([r.code, r.out, r.err], [0, "", ""], `${args.join(" ")} ${payload}`);
}

/** A world on task T-1's branch with `notify.interactive: true`, the project at `shop`. */
async function hooked(t: Parameters<typeof world>[0]): Promise<World> {
  const w = await world(t, { origin: true, start: false });
  writeLocal(w.dir, `${KEYS}notify.interactive: true\n`);
  writeFile(w.dir, ".ai/workspace/tasks/T-1/task.md", "# Login redirect loses the return URL\n");
  return w;
}

// The cwd as a runtime on Windows writes it with forward slashes: the hook does not decode escaped backslashes (below).
const slashed = (p: string): string => p.replace(/\\/g, "/");
const payload = (cwd: string): string => `{"session_id":"abc","cwd":${JSON.stringify(slashed(cwd))},"hook_event_name":"Notification","message":"Claude needs your permission to use Bash","notification_type":"permission_prompt"}`;
const working = (dir: string): string[] => (fs.existsSync(path.join(dir, ".ai", "runtime", "working")) ? fs.readdirSync(path.join(dir, ".ai", "runtime", "working")) : []);

test("a waiting task's message is sent, nothing is printed, and no work is recorded in the checkout", async (t) => {
  const w = await hooked(t);
  const before = working(w.dir);
  await hook(w, ["permission"], payload(w.dir));
  const launches = await w.rec.next();
  assert.deepEqual(launches[0]?.argv, ["__notify-session-send", "permission"]);
  assert.equal(launches[0]?.cwd, w.dir);
  await w.drain(launches);
  assert.equal(w.lastText(), "⏸ shop · T-1\nLogin redirect loses the return URL\nWaiting for your permission");
  assert.equal(w.fc.curls[0]?.stdin, `url = "https://api.telegram.org/bot${TOKEN}/sendMessage"\n`);
  assert.ok(!w.fc.curls[0]?.argv.join(" ").includes(TOKEN));
  assert.match(fs.readFileSync(path.join(taskDir(w.dir, "T-1"), "notify"), "utf8"), /\twait\tok\n$/);
  // A notification is not work going on in the checkout, and nothing of the sender's is left.
  assert.deepEqual(working(w.dir), before);
  assert.deepEqual(fs.readdirSync(taskDir(w.dir, "T-1")).filter((n) => n.startsWith("notify.")), []);
});

test("the hook sends nothing unless notify.interactive is true, and whatever goes wrong it exits 0 and prints nothing", async (t) => {
  const w = await hooked(t);
  for (const local of [KEYS, `${KEYS}notify.interactive: false\n`]) {
    writeLocal(w.dir, local);
    await hook(w, ["permission"], "{}");
    await hook(w, ["input"], "{}");
  }
  writeLocal(w.dir, `${KEYS}notify.interactive: true\n`);
  // A word that is not a kind of wait, no word, a checkout that is not a Jig project, a directory that does not exist.
  await hook(w, ["bogus"], "{}");
  await hook(w, [], "{}");
  const plain = path.join(tmpDir(t, "jig-notify-plain-"), "plain");
  fs.mkdirSync(plain);
  git(plain, "init", "-q");
  await hook(w, ["permission"], payload(plain));
  await hook(w, ["permission"], payload(path.join(plain, "missing")));
  assert.deepEqual(await w.rec.quiet(), []);
  assert.equal(w.fc.curls.length, 0);
  assert.equal(fs.existsSync(path.join(taskDir(w.dir, "T-1"), "notify")), false);
  // curl itself failing is the sender's record, not the hook's trouble.
  Object.assign(w.fc.answer, { exit: 7, code: "000", response: "", stderr: "curl: (7) Failed to connect\n" });
  await hook(w, ["permission"], "{}");
  await w.drain(await w.rec.next());
  assert.match(fs.readFileSync(path.join(taskDir(w.dir, "T-1"), "notify"), "utf8"), /\twait\tfailed: curl: \(7\) Failed to connect\n$/);
});

test("with no task on the branch the branch is named, and status sees a failed send as a waiting session's", async (t) => {
  const w = await hooked(t);
  git(w.dir, "checkout", "-q", "-b", "scratch");
  Object.assign(w.fc.answer, { response: '{"ok":false,"description":"Bad Request: chat not found"}', code: "400" });
  await hook(w, ["input"], "{}");
  await w.drain(await w.rec.next());
  assert.equal(w.lastText(), "⏸ shop · scratch\nWaiting for your answer");
  const runtime = path.join(w.dir, ".ai", "runtime");
  assert.match(fs.readFileSync(path.join(runtime, "notify"), "utf8"), /chat not found/);
  assert.deepEqual(fs.readdirSync(runtime).filter((n) => n.startsWith("notify.")), []);
  assert.match((await w.j(["status"])).out, /^notify: Telegram messages are failing: HTTP 400: Bad Request: chat not found \(a waiting session, /m);
});

test("a wait for an answer is silent during an autopilot run, a permission prompt is not", async (t) => {
  const w = await hooked(t);
  await w.ap("start");
  await hook(w, ["input"], "{}");
  await w.drain(await w.rec.next());
  assert.equal(w.fc.curls.length, 0, "the run is on");
  writeLocal(w.dir, `${KEYS}notify.interactive: true\nnotify.autopilot: false\n`);
  await w.ap("stop", "--reason", "Which provider?");
  assert.deepEqual(await w.rec.quiet(), [], "messages of the run are off");
  await hook(w, ["input"], "{}");
  await w.drain(await w.rec.next());
  assert.equal(w.fc.curls.length, 0, "the run is stopped");
  await hook(w, ["permission"], "{}");
  await w.drain(await w.rec.next());
  assert.equal(w.fc.curls.length, 1);
  assert.ok(w.lastText().includes("Waiting for your permission"));
  assert.match(fs.readFileSync(path.join(taskDir(w.dir, "T-1"), "notify"), "utf8"), /\twait\tok\n$/);
});

test("the checkout is the one the payload's cwd names, and a cwd that cannot be read falls back to the hook's own directory", async (t) => {
  const w = await hooked(t);
  const elsewhere = path.join(tmpDir(t, "jig-notify-elsewhere-"), "elsewhere");
  fs.mkdirSync(elsewhere);
  // Run from another directory, with spaces around the colon as a runtime may write it.
  const spaced = `{"session_id":"x", "cwd" : ${JSON.stringify(slashed(w.dir))}, "message":"m"}`;
  await hook(w, ["permission"], spaced, elsewhere);
  const [named] = await w.rec.next();
  assert.equal(named?.cwd, w.dir);
  await w.drain([named as NonNullable<typeof named>]);
  assert.ok((w.lastText().split("\n")[0] as string).endsWith("· T-1"));
  // The OS's own spelling, every escape decoded: backslashes on Windows, as its runtime writes them, and each `/` written
  // `\/` so the decoding is exercised everywhere.
  const escaped = JSON.stringify(path.resolve(w.dir)).replaceAll("/", "\\/");
  await hook(w, ["permission"], `{"cwd":${escaped},"notification_type":"permission_prompt"}`, elsewhere);
  const [decoded] = await w.rec.next();
  assert.equal(decoded?.cwd, w.dir);
  await w.drain([decoded as NonNullable<typeof decoded>]);
  // A cwd that is no valid JSON string cannot be read: the directory the hook runs in is the checkout.
  await hook(w, ["permission"], '{"cwd":"C:\\\\Users\\xme","notification_type":"permission_prompt"}');
  const [fallback] = await w.rec.next();
  assert.equal(fallback?.cwd, w.dir);
});

test("`jig notify` answers a missing or unknown subcommand, `help` and `jig help`", async (t) => {
  const w = await world(t, { start: false });
  const none = await w.j(["notify"]);
  assert.equal(none.code, 1);
  assert.ok(none.err.includes("notify: missing subcommand"), none.err);
  const unknown = await w.j(["notify", "send"]);
  assert.equal(unknown.code, 1);
  assert.ok(unknown.err.includes("notify: unknown subcommand: send"), unknown.err);
  const extra = await w.j(["notify", "test", "extra"]);
  assert.equal(extra.code, 1);
  assert.ok(extra.err.includes("notify test: unknown argument: extra"), extra.err);
  const help = await w.j(["notify", "help"]);
  assert.equal(help.code, 0);
  assert.ok(help.out.includes("jig notify setup"));
  assert.ok((await w.j(["help"])).out.includes("notify test"));
  assert.equal(w.fc.curls.length, 0);
});
