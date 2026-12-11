// Shared by the notify-*.test.ts files that drive the Telegram messages end to end through `run()`: the detached half of
// a send (the port starts itself again) is answered by a recorder script instead of a second Node of the port, and the
// send itself by a fake curl injected into the process runner. No program is put on PATH but the marker that tells
// `programOnPath("curl")` the program is there.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { ExecFn } from "../src/core/exec.ts";
import { git, jig, localConfig, started, taskProject } from "./task-helpers.ts";
import type { JigOpts, Result, TestCtx } from "./task-helpers.ts";
import { tmpDir } from "./helpers.ts";

export const TOKEN = "123456:AAbbCC_dd-EEff";
export const PINNED = 1795788180;

export interface Launch {
  readonly argv: string[];
  readonly pgid: string;
  readonly cwd: string;
}

export interface Recorder {
  /** Every detached start so far. */
  launches(): Launch[];
  /** The launches that came since the last call, once there are `n` of them. */
  next(n?: number): Promise<Launch[]>;
  /** Waits until a start that was going to happen has had its time, then answers the launches since the last call. */
  quiet(): Promise<Launch[]>;
  /** The next launch's script lingers `seconds` and then writes this file. */
  slow(seconds: number): string;
  /** The process group of this process (empty where `ps` cannot say). */
  ownPgid: string;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function pgidOf(pid: number): string {
  const r = spawnSync("ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  return r.status === 0 ? r.stdout.trim() : "";
}

/**
 * `startSelf` starts `process.argv[1]` again with the sender's words. For the test that script is a recorder: it appends
 * what it was started with to a log and, when asked, lingers. Put back when the test ends.
 */
export function launchRecorder(t: TestCtx): Recorder {
  const dir = tmpDir(t, "jig-notify-launch-");
  const script = path.join(dir, "recorder.cjs");
  fs.writeFileSync(
    script,
    `const fs = require("node:fs");
const cp = require("node:child_process");
let pgid = "";
try {
  const r = cp.spawnSync("ps", ["-o", "pgid=", "-p", String(process.pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  if (r.status === 0) pgid = r.stdout.trim();
} catch {}
fs.appendFileSync(__filename + ".log", JSON.stringify({ argv: process.argv.slice(2), pgid, cwd: process.cwd() }) + "\\n");
// Leave the project's directory: a process standing in it would keep a Windows run from removing it.
process.chdir(require("node:os").tmpdir());
const slow = __filename + ".slow";
if (fs.existsSync(slow)) setTimeout(() => fs.writeFileSync(__filename + ".done", "done"), Number(fs.readFileSync(slow, "utf8")) * 1000);
`,
  );
  const saved = process.argv[1];
  process.argv[1] = script;
  t.after(() => {
    process.argv[1] = saved as string;
  });
  const log = `${script}.log`;
  const all = (): Launch[] =>
    (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter((l) => l !== "") : [])
      .map((l) => JSON.parse(l) as Launch)
      .filter((l) => l.argv[0] !== "settle");
  let seen = 0;
  return {
    launches: all,
    async next(n = 1) {
      const end = Date.now() + 60000;
      while (all().length < seen + n) {
        if (Date.now() > end) throw new Error(`expected ${n} launch(es), have ${all().length - seen}`);
        await sleep(20);
      }
      const got = all().slice(seen);
      seen = all().length;
      return got;
    },
    async quiet() {
      // A start that is going to happen takes a Node start; one more start of the same script, waited for, is later, and
      // half a second more leaves room for a loaded machine to schedule the first one's write.
      spawnSync(process.execPath, [script, "settle"], { stdio: "ignore" });
      await sleep(500);
      const got = all().slice(seen);
      seen = all().length;
      return got;
    },
    slow(seconds) {
      fs.writeFileSync(`${script}.slow`, String(seconds));
      return `${script}.done`;
    },
    ownPgid: pgidOf(process.pid),
  };
}

export interface Curl {
  readonly argv: string[];
  readonly stdin: string;
  readonly text: string;
}

export interface CurlAnswer {
  code?: string;
  response?: string;
  stderr?: string;
  /** curl's own exit status; the HTTP code is then what `code` says (nothing by default). */
  exit?: number;
}

/** A curl answered from `answer` (change it between sends), every call recorded. */
export function fakeCurl(answer: CurlAnswer = {}): { answer: CurlAnswer; curls: Curl[]; wrap: (inner: ExecFn) => ExecFn } {
  const curls: Curl[] = [];
  const wrap = (inner: ExecFn): ExecFn => (cmd, args, opts) => {
    if (cmd !== "curl") return inner(cmd, args, opts);
    const out = args[args.indexOf("-o") + 1] as string;
    const textArg = args.find((a) => a.startsWith("text@")) as string;
    curls.push({ argv: [...args], stdin: String(opts?.input ?? ""), text: fs.readFileSync(textArg.slice(5), "utf8") });
    fs.writeFileSync(out, answer.response ?? '{"ok":true,"result":{}}');
    const done = (code: number, stdout: string, stderr: string) => Promise.resolve({ code, stdout: Buffer.from(stdout), stderr: Buffer.from(stderr) });
    return done(answer.exit ?? 0, answer.code ?? (answer.exit === undefined ? "200" : ""), answer.stderr ?? "");
  };
  return { answer, curls, wrap };
}

/** A directory holding the marker `programOnPath("curl")` looks for. */
export function curlDir(t: TestCtx): string {
  const bin = path.join(tmpDir(t, "jig-notify-bin-"), "bin");
  fs.mkdirSync(bin);
  for (const name of process.platform === "win32" ? ["curl", "curl.exe"] : ["curl"]) fs.writeFileSync(path.join(bin, name), "#!/bin/sh\n", { mode: 0o755 });
  return bin;
}

export interface World {
  readonly dir: string;
  readonly rec: Recorder;
  readonly fc: ReturnType<typeof fakeCurl>;
  readonly env: Record<string, string>;
  /** `jig <argv>` here with curl on PATH and the fake curl behind it. */
  j(argv: readonly string[], o?: JigOpts): Promise<Result>;
  /** `jig task autopilot T-1 <args>`. */
  ap(...args: string[]): Promise<Result>;
  /** Runs the detached halves the recorder caught, as the port would have run them. */
  drain(launches: readonly Launch[], o?: JigOpts): Promise<void>;
  /** The text of the latest message curl was given. */
  lastText(): string;
}

/** The project's own settings file, rewritten whole. */
export const writeLocal = (dir: string, text: string): void => fs.writeFileSync(path.join(dir, ".ai", "config.local.yaml"), text);

export const KEYS = `notify.telegram.token: ${TOKEN}\nnotify.telegram.chat_id: -100123\n`;

/** A project with task T-1 started, the Telegram keys set (the autopilot's run is not started), and a recorder for the sender. */
export async function world(t: TestCtx, o: { origin?: boolean; unattended?: boolean; keys?: boolean; start?: boolean } = {}): Promise<World> {
  const rec = launchRecorder(t);
  const dir = taskProject(t);
  await started(dir, "T-1");
  if (o.origin) {
    git(dir, "remote", "add", "origin", "git@github.com:example/shop.git");
  }
  localConfig(dir, o.keys === false ? "" : KEYS.trimEnd());
  if (o.unattended) localConfig(dir, "autopilot.unattended: true");
  const fc = fakeCurl();
  const env = { PATH: curlDir(t) };
  const j = (argv: readonly string[], opts: JigOpts = {}): Promise<Result> => jig(dir, argv, { ...opts, env: { ...env, ...opts.env }, wrapExec: fc.wrap });
  const w: World = {
    dir,
    rec,
    fc,
    env,
    j,
    ap: (...args) => j(["task", "autopilot", "T-1", ...args]),
    async drain(launches, opts) {
      for (const l of launches) {
        const r = await j(l.argv, opts);
        if (r.code !== 0 || r.out !== "" || r.err !== "") throw new Error(`sender ${l.argv[0]}: exit ${r.code} out=${r.out} err=${r.err}`);
      }
    },
    lastText: () => fc.curls[fc.curls.length - 1]?.text ?? "",
  };
  if (o.start !== false) {
    const r = await w.ap("start");
    if (r.code !== 0) throw new Error(`autopilot start: ${r.err}`);
  }
  return w;
}

export const PINNED_PLUS = (s: number): string => String(PINNED + s);
