// `jig notify` (cli/notify.ts, core/notify/*) and the detached half of a phase run's send: what reaches curl (the token
// only on stdin), what is printed and recorded, and `setup` answered through a stand-in terminal. curl and git are
// stand-ins answering as the stub of the bash notify tests did.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { runNotify } from "../src/cli/notify.ts";
import { fixedClock } from "../src/core/clock.ts";
import type { LooseProject } from "../src/core/context.ts";
import { JigError } from "../src/core/errors.ts";
import type { ExecFn } from "../src/core/exec.ts";
import { latestFailure, sendPhase } from "../src/core/notify/send.ts";
import { cut, outcomeLine, phaseMessage, tokenOk, trim } from "../src/core/notify/text.ts";
import type { Answer, Terminal } from "../src/core/os/terminal.ts";
import { tmpDir } from "./helpers.ts";

const TOKEN = "123456:AAbbCC_dd-EEff";
const LOCAL = ["notify.telegram.token", "notify.telegram.chat_id", "notify.autopilot", "autopilot.unattended"];
const KEYS = { local: new Set(LOCAL), localOnly: new Set(["notify.telegram.token", "notify.telegram.chat_id"]) };

interface Curl {
  argv: string[];
  stdin: string;
  text: string;
}

interface Opts {
  config?: string;
  origin?: string;
  code?: string;
  response?: string;
  stderr?: string;
  curlOnPath?: boolean;
  ignored?: boolean;
}

function world(t: { after(fn: () => void): void }, o: Opts = {}) {
  const dir = tmpDir(t, "jig-notify-");
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  // On Windows a program on PATH has an extension (an extensionless script runs only when its `#!` interpreter is on PATH
  // too, and this PATH holds nothing else): the stub is curl.cmd there. The exec double answers either way.
  if (o.curlOnPath !== false) {
    if (process.platform === "win32") fs.writeFileSync(path.join(bin, "curl.cmd"), "@exit /b 0\r\n");
    else fs.writeFileSync(path.join(bin, "curl"), "#!/bin/sh\n", { mode: 0o755 });
  }
  const root = path.join(dir, "shop");
  fs.mkdirSync(path.join(root, ".ai", "workspace", "tasks"), { recursive: true });
  fs.mkdirSync(path.join(dir, "tmp"));
  if (o.config !== undefined) fs.writeFileSync(path.join(root, ".ai", "config.local.yaml"), o.config);
  const curls: Curl[] = [];
  const exec: ExecFn = (cmd, args, opts) => {
    const done = (code: number, stdout = "", stderr = "") => Promise.resolve({ code, stdout: Buffer.from(stdout), stderr: Buffer.from(stderr) });
    if (cmd === "git") {
      const tail = args.slice(4).join(" ");
      if (tail === "remote get-url origin") return o.origin === undefined ? done(2) : done(0, `${o.origin}\n`);
      if (tail.startsWith("check-ignore")) return done(o.ignored === false ? 1 : 0);
      return done(1);
    }
    if (cmd !== "curl") return done(127);
    const out = args[args.indexOf("-o") + 1] as string;
    const textArg = args.find((a) => a.startsWith("text@")) as string;
    curls.push({ argv: [...args], stdin: String(opts?.input ?? ""), text: fs.readFileSync(textArg.slice(5), "utf8") });
    fs.writeFileSync(out, o.response ?? '{"ok":true,"result":{}}');
    return done(0, o.code ?? "200", o.stderr ?? "");
  };
  const env = { PATH: bin, TMPDIR: path.join(dir, "tmp") };
  // The root in the port's own form, forward slashes on Windows too, as the command line finds it.
  const own = root.replaceAll("\\", "/");
  const project: LooseProject = {
    base: { root: own, exec, clock: fixedClock(1767225600), env },
    root: own,
    keys: KEYS,
    lib: undefined,
    initialised: true,
  };
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (s: string) => void out.push(s), err: (s: string) => void err.push(s) };
  return { dir, root, curls, project, out, err, io };
}

function terminal(lines: (string | "timeout")[]): Terminal {
  const queue = [...lines];
  return {
    readLine: (): Promise<Answer> => {
      const next = queue.shift();
      if (next === undefined) return Promise.resolve({ kind: "end", text: "" });
      if (next === "timeout") return Promise.resolve({ kind: "timeout" });
      return Promise.resolve({ kind: "line", text: next });
    },
  };
}

const KEYED = `notify.telegram.token: ${TOKEN}\nnotify.telegram.chat_id: -100123\n`;

test("the text: a token's shape, a cut by characters, a masked one-line outcome", () => {
  assert.equal(tokenOk(TOKEN), true);
  for (const bad of ["abc", ":x", "1:", "1:2:3", 'abc"def', "x1:abc", "1:a b"]) assert.equal(tokenOk(bad), false, bad);
  assert.equal(cut("Привет мир", 6), "Привет…");
  assert.equal(cut("short", 80), "short");
  assert.equal(outcomeLine(`failed: a\tb\nc ${TOKEN}`, TOKEN), "failed: a b c ********");
  assert.equal(trim("  a b\r\n"), "a b");
  assert.equal(phaseMessage(false, "shop", "rel", "1", "Release", "Wave 1"), "⏸ shop · rel · phase 1\nRelease\nWave 1");
  assert.equal(phaseMessage(true, "shop", "rel", "2", "", "x"), "⛔ shop · rel · phase 2\nx");
});

test("notify test sends one message, the token only on curl's stdin", async (t) => {
  const w = world(t, { config: KEYED, origin: "https://github.com/example/shop.git" });
  assert.equal(await runNotify(["test"], w.project, w.io, undefined), 0);
  assert.equal(w.out.join(""), "notify: test message sent to chat -100123\n");
  assert.equal(w.curls.length, 1);
  const c = w.curls[0] as Curl;
  assert.equal(c.text, "🔔 shop · notifications work");
  assert.equal(c.stdin, `url = "https://api.telegram.org/bot${TOKEN}/sendMessage"\n`);
  assert.ok(!c.argv.join(" ").includes(TOKEN));
  assert.ok(c.argv.includes("chat_id=-100123"));
  // The temporary directory is gone.
  assert.deepEqual(fs.readdirSync(path.join(w.dir, "tmp")), []);
});

test("notify test fails with Telegram's answer, and masks the token in curl's complaint", async (t) => {
  const w = world(t, { config: KEYED, code: "400", response: '{"ok":false,"error_code":400,"description":"Bad Request: chat not found"}' });
  await assert.rejects(runNotify(["test"], w.project, w.io, undefined), (e: unknown) => e instanceof JigError && e.message === "notify test: Telegram did not take the message: HTTP 400: Bad Request: chat not found");
  const v = world(t, { config: KEYED, code: "", response: "", stderr: `curl: (6) Could not resolve host: api.telegram.org/bot${TOKEN}/sendMessage\n` });
  await assert.rejects(runNotify(["test"], v.project, v.io, undefined), (e: unknown) => e instanceof JigError && e.message === "notify test: Telegram did not take the message: curl: (6) Could not resolve host: api.telegram.org/bot********/sendMessage");
});

test("notify test names the missing key, a malformed token or a missing curl, and sends nothing", async (t) => {
  const cases: [Opts, RegExp][] = [
    [{ config: "notify.telegram.chat_id: 1\n" }, /notify test: notify.telegram.token is not set; run .ai\/scripts\/jig notify setup/],
    [{ config: `notify.telegram.token: ${TOKEN}\n` }, /notify test: notify.telegram.chat_id is not set/],
    [{ config: 'notify.telegram.token: abc"def\nnotify.telegram.chat_id: 1\n' }, /notify.telegram.token is not a bot token/],
    [{ config: KEYED, curlOnPath: false }, /notify test: curl is not installed or not on PATH/],
  ];
  for (const [o, re] of cases) {
    const w = world(t, o);
    await assert.rejects(runNotify(["test"], w.project, w.io, undefined), (e: unknown) => e instanceof JigError && re.test(e.message));
    assert.equal(w.curls.length, 0);
  }
});

test("notify test says what still holds messages back", async (t) => {
  const w = world(t, { config: `${KEYED}notify.autopilot: false\n` });
  fs.mkdirSync(path.join(w.root, ".ai", "workspace", "tasks", "T-1"));
  fs.writeFileSync(path.join(w.root, ".ai", "workspace", "tasks", "T-1", "notify"), "2026-01-01T00:00:00Z\tstop\tfailed: old\n");
  assert.equal(await runNotify(["test"], w.project, w.io, undefined), 0);
  const out = w.out.join("");
  assert.match(out, /notify: notify.autopilot is false, so autopilot runs send nothing/);
  assert.match(out, /notify: jig status still reports the failure of task T-1/);
});

test("the usage and its refusals", async (t) => {
  const w = world(t);
  await assert.rejects(runNotify([], w.project, w.io, undefined), /notify: missing subcommand/);
  await assert.rejects(runNotify(["send"], w.project, w.io, undefined), /notify: unknown subcommand: send/);
  await assert.rejects(runNotify(["test", "extra"], w.project, w.io, undefined), /notify test: unknown argument: extra/);
  assert.equal(await runNotify(["help"], w.project, w.io, undefined), 0);
  assert.match(w.out.join(""), /jig notify setup/);
  await assert.rejects(runNotify(["setup", TOKEN], w.project, w.io, terminal([])), (e: unknown) => e instanceof Error && !e.message.includes(TOKEN) && /takes no arguments/.test(e.message));
  await assert.rejects(runNotify(["setup"], w.project, w.io, undefined), /needs your terminal/);
  assert.equal(w.curls.length, 0, "a refused setup sends nothing");
});

test("setup writes both keys, mode 600, and sends the test", async (t) => {
  const w = world(t);
  assert.equal(await runNotify(["setup"], w.project, w.io, terminal([`  ${TOKEN}\r`, "987654321"])), 0);
  const out = w.out.join("");
  assert.match(out, /config: notify.telegram.token: \*{8} \(.ai\/config.local.yaml\)/);
  assert.match(out, /config: notify.telegram.chat_id: 987654321 \(.ai\/config.local.yaml\)/);
  assert.match(out, /notify: test message sent to chat 987654321/);
  assert.ok(!out.includes(TOKEN) && !w.err.join("").includes(TOKEN));
  const file = path.join(w.root, ".ai", "config.local.yaml");
  const text = fs.readFileSync(file, "utf8");
  assert.match(text, /^# Your own Jig settings/);
  assert.match(text, new RegExp(`notify.telegram.token: ${TOKEN}`));
  assert.match(text, /notify.telegram.chat_id: 987654321/);
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.join(w.root, ".ai")).filter((n) => n.includes(".tmp")), []);
});

test("setup keeps what is set on Enter, and keeps the settings when the test fails", async (t) => {
  const w = world(t, { config: KEYED });
  assert.equal(await runNotify(["setup"], w.project, w.io, terminal(["", ""])), 0);
  assert.match(w.out.join(""), /chat_id: -100123/);
  assert.equal(fs.readFileSync(path.join(w.root, ".ai", "config.local.yaml"), "utf8").split(`notify.telegram.token: ${TOKEN}`).length, 2);
  const v = world(t, { config: KEYED, code: "401", response: '{"ok":false,"error_code":401,"description":"Unauthorized"}' });
  await assert.rejects(runNotify(["setup"], v.project, v.io, terminal(["", "555"])), /notify setup: Telegram did not take the message: HTTP 401: Unauthorized/);
  assert.match(fs.readFileSync(path.join(v.root, ".ai", "config.local.yaml"), "utf8"), /notify.telegram.chat_id: 555/);
});

test("setup writes nothing for a wrong token, chat id or no answer, refuses an unignored file, gives up on silence", async (t) => {
  const cases: [string[], RegExp][] = [
    [["not-a-token", "123"], /that is not a bot token .*nothing written/],
    [[TOKEN, "12x"], /notify setup: not a chat id/],
    [[""], /no token entered; nothing written/],
    [[TOKEN, ""], /no chat id entered; nothing written/],
    [["timeout"], /nothing typed for 300 s/],
  ];
  for (const [answers, re] of cases) {
    const w = world(t);
    await assert.rejects(runNotify(["setup"], w.project, w.io, terminal(answers)), re);
    assert.equal(fs.existsSync(path.join(w.root, ".ai", "config.local.yaml")), false);
    assert.equal(w.curls.length, 0);
  }
  const w = world(t, { ignored: false });
  await assert.rejects(runNotify(["setup"], w.project, w.io, terminal([TOKEN, "1"])), /\.ai\/config.local.yaml is not ignored by git.*fix: jig init/);
});

test("a phase run's send: the message, the record beside the spec, nothing left behind", async (t) => {
  const w = world(t, { config: `${KEYED}autopilot.unattended: true\n`, origin: "git@github.com:example/shop.git" });
  await sendPhase(w.project, ["rel", "1", "Release 1.2.0", "Wave 1 waits"]);
  assert.equal((w.curls[0] as Curl).text, "⛔ shop · rel · phase 1\nRelease 1.2.0\nWave 1 waits");
  const dir = path.join(w.root, ".ai", "workspace", "specs", "rel");
  assert.equal(fs.readFileSync(path.join(dir, "notify"), "utf8"), "2026-01-01T00:00:00Z\tstop\tok\n");
  assert.deepEqual(fs.readdirSync(dir), ["notify"]);
  const v = world(t, { config: KEYED, code: "400", response: '{"ok":false,"description":"Bad Request: chat not found"}' });
  await sendPhase(v.project, ["rel", "1", "", "x"]);
  assert.deepEqual(latestFailure(v.root), { time: "2026-01-01T00:00:00Z", who: "spec rel", why: "HTTP 400: Bad Request: chat not found" });
  // A spec id that is not one is never a path.
  await sendPhase(v.project, ["../x", "1", "", "x"]);
  assert.equal(v.curls.length, 1);
});
