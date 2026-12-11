// A stand-in for an environment's command prefix (`docker compose exec ...`), for tests that must see which commands a profile module
// starts through it. The prefix is a node program, so it runs on every platform with no program on PATH: it appends the words it
// was handed to a log, then answers as the environment would — a tool it was told the environment has answers its version flag and
// exits 0, `sh -c 'command -v <tool>'` (the module asking the environment, `jp_have`) says whether the environment has the tool, and
// anything else exits 127. Nothing is run on this machine. Used by runenv-profiles.test.ts and runenv-verify.test.ts.

import fs from "node:fs";
import path from "node:path";

/** What the fake environment holds and how it answers. */
export interface FakeEnvSpec {
  /** The programs the environment has: they answer a version flag and exit 0. */
  readonly tools: readonly string[];
  /** A tool the environment finds but cannot run (a host virtualenv's script): exit 126. */
  readonly unrunnable?: readonly string[];
  /** Answers for commands, the first whose `includes` is in the command's words joined by a blank winning. */
  readonly answers?: ReadonlyArray<{ readonly includes: string; readonly stdout: string }>;
}

export interface FakeEnv {
  /** The words of the prefix to hand a module as `host.exec.prefix`, or to write after `run.exec:`. */
  readonly prefix: readonly string[];
  /** Every command the environment was asked, the prefix and the run token (`env JIG_VERIFY_RUN=<token>`) left out, one line each. */
  calls(): string[];
  /** Every command as it arrived, the token included. */
  rawCalls(): string[];
}

const PROGRAM = `
const fs = require("node:fs");
const [stateFile, logFile, ...words] = process.argv.slice(2);
const spec = JSON.parse(fs.readFileSync(stateFile, "utf8"));
fs.appendFileSync(logFile, JSON.stringify(words) + "\\n");
let cmd = words;
if (cmd[0] === "env" && /^JIG_VERIFY_RUN=/.test(cmd[1] || "")) cmd = cmd.slice(2);
const joined = cmd.join(" ");
for (const a of spec.answers || []) {
  if (joined.includes(a.includes)) { process.stdout.write(a.stdout); process.exit(0); }
}
const base = (w) => String(w).split("/").pop();
if (cmd[0] === "sh" && cmd[1] === "-c" && /command -v/.test(cmd[2] || "")) {
  process.exit(spec.tools.includes(cmd[4]) ? 0 : 1);
}
if ((spec.unrunnable || []).includes(cmd[0])) process.exit(126);
const tool = base(cmd[0]);
if (!spec.tools.includes(tool) && !spec.tools.includes(cmd[0])) process.exit(127);
if (cmd.slice(1).some((w) => ["--version", "version", "-version"].includes(w))) process.stdout.write(tool + " 1.2.3\\n");
process.exit(0);
`;

/** A fake environment in `dir`: its program, its state and its log. */
export function fakeEnv(dir: string, spec: FakeEnvSpec): FakeEnv {
  const program = path.join(dir, "fake-env.cjs");
  const state = path.join(dir, "fake-env.json");
  const log = path.join(dir, "fake-env.log");
  fs.writeFileSync(program, PROGRAM);
  fs.writeFileSync(state, JSON.stringify(spec));
  const read = (): string[][] => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as string[]) : []);
  return {
    prefix: [process.execPath, program, state, log],
    rawCalls: () => read().map((w) => w.join(" ")),
    calls: () => read().map((w) => (w[0] === "env" && /^JIG_VERIFY_RUN=/.test(w[1] ?? "") ? w.slice(2) : w).join(" ")),
  };
}
