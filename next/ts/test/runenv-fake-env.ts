// A stand-in for an environment's command prefix (`docker compose exec ...`), for tests that must see which commands a profile module
// starts through it: the verbatim mode of the one fake of profile-fake-tools.ts. The prefix is a node program, so it runs on every
// platform with no program on PATH: it appends the words it was handed to a log, then answers as the environment would — a tool it was
// told the environment has answers its version flag and exits 0, `sh -c 'command -v <tool>'` (the module asking the environment,
// `jp_have`) says whether the environment has the tool, and anything else exits 127. Nothing is run on this machine. Used by
// runenv-profiles.test.ts and runenv-verify.test.ts.

import { FakeTools } from "./profile-fake-tools.ts";
import type { FakeTool } from "./profile-fake-tools.ts";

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

/** A fake environment in `dir`: its program, its state and its log. */
export function fakeEnv(dir: string, spec: FakeEnvSpec): FakeEnv {
  const tools: Record<string, FakeTool> = {};
  for (const name of spec.tools) tools[name] = { version: `${name.slice(name.lastIndexOf("/") + 1)} 1.2.3` };
  const env = new FakeTools(dir, { tools, onPath: null, verbatim: true, answers: spec.answers ?? [], unrunnable: spec.unrunnable ?? [] });
  return { prefix: env.prefix, calls: () => env.calls(), rawCalls: () => env.rawCalls() };
}
