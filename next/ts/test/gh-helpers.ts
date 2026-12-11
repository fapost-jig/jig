// Shared by the gh-*.test.ts files (moved from tests/gh.t.sh, task bash-tests-to-ts-7): a gh that stands in for GitHub, as
// an injected answer of the process runner (never a program on PATH), and two worlds around it — the command line run
// in-process in a real clone (`ghWorld`), and the core's own `Forge` over such a clone (`forgeWorld`).
//
// The fake answers like the stub of the bash tests did:
//   auth status           prints `<host>` and one `Logged in to` / `Active account` pair per account, and fails, as gh does
//   auth token --user U   `tok-U`, unless gh holds no U or U is listed with `token: false` (a gh older than 2.40)
//   api ... repos/o/r     `true false false` for an account that may push (the one the token stands for, the active one
//                         without a token), `false false false` for any other
//   anything else         `ran:<arguments>`, exit `rc`

import fs from "node:fs";
import path from "node:path";
import { systemClock } from "../src/core/clock.ts";
import type { JigCtx } from "../src/core/context.ts";
import type { ExecCmd, ExecFn, ExecOpts, ExecResult } from "../src/core/exec.ts";
import { Forge } from "../src/core/forge/forge.ts";
import type { NetDeadline } from "../src/core/forge/net.ts";
import { LOCAL_KEYS, LOCAL_ONLY_KEYS } from "../src/core/config/registry.ts";
import { tmpDir } from "./helpers.ts";
import { PINNED_NOW, execWith, git, jig, taskProject } from "./task-helpers.ts";
import type { Result } from "./task-helpers.ts";

export type T = { after(fn: () => void): void };

export const ORIGIN = "https://github.com/acme/widget.git";

/** What gh holds and answers. */
export interface GhState {
  /** The accounts gh holds on the host, the active one marked; `token: false` is one gh gives no token for. */
  accounts: { login: string; active?: boolean; token?: boolean }[];
  /** Logins that may push to the repository. */
  pushers: string[];
  /** The exit status of every other call. */
  rc: number;
  /** What `ssh -G <host>` prints, by host. */
  ssh: Record<string, string>;
  /** A gh that, for a call other than the account questions, does not answer before its time is up (the runner reports `timedOut`). */
  silent: boolean;
}

/** One call of the fake gh, as it was made. */
export interface GhCall {
  readonly args: readonly string[];
  readonly line: string;
  readonly env: ExecOpts["env"];
  readonly inherit: boolean;
  /** The token the call ran under: GH_TOKEN, else GH_ENTERPRISE_TOKEN, else "". */
  readonly token: string;
}

export const TOKEN_VARS = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"] as const;

const done = (code: number, stdout = "", stderr = ""): Promise<ExecResult> => Promise.resolve({ code, stdout: Buffer.from(stdout), stderr: Buffer.from(stderr) });

export const tokenOf = (env: ExecOpts["env"]): string => env?.["GH_TOKEN"] ?? env?.["GH_ENTERPRISE_TOKEN"] ?? "";

export function ghState(o: Partial<GhState> = {}): GhState {
  return { accounts: o.accounts ?? [], pushers: o.pushers ?? [], rc: o.rc ?? 0, ssh: o.ssh ?? {}, silent: o.silent ?? false };
}

/** The runner of a world: gh and ssh answered from `state`, every other program by `inner`. Every gh call is recorded. */
export function fakeGhExec(state: GhState, calls: GhCall[], inner: ExecFn): ExecFn {
  return (cmd: ExecCmd, args, opts) => {
    if (cmd === "ssh") return done(0, state.ssh[args[1] as string] ?? "");
    if (cmd !== "gh") return inner(cmd, args, opts);
    calls.push({ args, line: args.join(" "), env: opts?.env, inherit: opts?.inherit === true, token: tokenOf(opts?.env) });
    if (args[0] === "auth" && args[1] === "status") {
      const lines = [args[3] as string];
      for (const a of state.accounts) lines.push(`  ✓ Logged in to ${args[3]} account ${a.login} (keyring)`, `  - Active account: ${a.active === true}`);
      return done(1, "", `${lines.join("\n")}\n`);
    }
    if (args[0] === "auth" && args[1] === "token") {
      const user = args[args.indexOf("--user") + 1];
      const a = state.accounts.find((x) => x.login === user);
      return a === undefined || a.token === false ? done(1) : done(0, `tok-${user}\n`);
    }
    if (args[0] === "api") {
      const tok = tokenOf(opts?.env);
      const who = tok.startsWith("tok-") ? tok.slice(4) : (state.accounts.find((x) => x.active === true)?.login ?? "");
      return done(0, state.pushers.includes(who) ? "true false false\n" : "false false false\n");
    }
    if (state.silent) return Promise.resolve({ code: 143, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), timedOut: true });
    return done(state.rc, `ran:${args.join(" ")}\n`);
  };
}

/** The calls of gh whose first words are these. */
export function called(calls: readonly GhCall[], ...words: string[]): GhCall[] {
  return calls.filter((c) => words.every((w, i) => c.args[i] === w));
}

/** Where gh is looked up: a directory with a placeholder named gh, which is never started (the runner is faked). */
export function ghBin(t: T): string {
  const bin = path.join(tmpDir(t, "jig-gh-bin-"), "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, process.platform === "win32" ? "gh.exe" : "gh"), "#!/bin/sh\n", { mode: 0o755 });
  return bin;
}

export interface GhWorld {
  /** The clone: a real git repository, Jig-initialised, on main. */
  readonly dir: string;
  readonly state: GhState;
  readonly calls: GhCall[];
  /** `jig <argv>` in-process in `cwd` (the clone by default). */
  jig(argv: readonly string[], env?: Record<string, string>, cwd?: string): Promise<Result>;
  /** The memo of the account (`.ai/runtime/gh-account` of the clone), or "" when there is none. */
  memo(): string;
  /** Forget the calls so far. */
  reset(): void;
}

/** A clone with origin `origin` (none when undefined) and a gh as `state` says; the command line runs in-process. */
export function ghWorld(t: T, o: Partial<GhState> & { origin?: string | undefined } = {}): GhWorld {
  const dir = taskProject(t);
  const origin = "origin" in o ? o.origin : ORIGIN;
  if (origin !== undefined) git(dir, "remote", "add", "origin", origin);
  const state = ghState(o);
  const calls: GhCall[] = [];
  const bin = ghBin(t);
  return {
    dir,
    state,
    calls,
    jig: (argv, env = {}, cwd = dir) => jig(cwd, argv, { env: { PATH: bin, ...env }, wrapExec: (inner) => fakeGhExec(state, calls, inner) }),
    memo: () => {
      try {
        return fs.readFileSync(path.join(dir, ".ai", "runtime", "gh-account"), "utf8");
      } catch {
        return "";
      }
    },
    reset: () => void calls.splice(0),
  };
}

const keys = { local: new Set(LOCAL_KEYS), localOnly: new Set(LOCAL_ONLY_KEYS) };

export interface ForgeWorld {
  readonly dir: string;
  readonly state: GhState;
  readonly calls: GhCall[];
  /** Every call of git that reaches the network (ls-remote, push, fetch, pull): not run, answered `netRc`. */
  readonly net: { args: readonly string[]; env: ExecOpts["env"]; timeoutMs: number | undefined }[];
  /** What a Forge says through its sink: the warnings. */
  readonly said: string[];
  /** A new Forge, as every command makes one: it resolves the account once. */
  forge(deadline?: NetDeadline, env?: Record<string, string>): Forge;
  /** The context the Forge runs in (`env` as given). */
  ctx(env?: Record<string, string>): JigCtx;
  /** Writes a line to the clone's own settings. */
  local(line: string): void;
  /** `git config` in the clone. */
  gitConfig(...args: string[]): void;
}

/**
 * A real clone around a `Forge`: git is real (the origin, the configuration), gh and ssh are answered by the fake, and a
 * git call that would reach the network is recorded and answered with nothing.
 */
export function forgeWorld(t: T, o: Partial<GhState> & { origin?: string; env?: Record<string, string>; netRc?: number; netTimedOut?: boolean } = {}): ForgeWorld {
  const dir = taskProject(t);
  git(dir, "remote", "add", "origin", o.origin ?? ORIGIN);
  const state = ghState(o);
  const calls: GhCall[] = [];
  const net: ForgeWorld["net"] = [];
  const said: string[] = [];
  const bin = ghBin(t);
  const real = execWith(dir, undefined);
  const inner: ExecFn = (cmd, args, opts) => {
    if (cmd === "git" && args.some((a) => ["ls-remote", "push", "fetch", "pull"].includes(a)) && !args.includes("config")) {
      net.push({ args, env: opts?.env, timeoutMs: opts?.timeoutMs });
      return Promise.resolve({ code: o.netRc ?? 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), ...(o.netTimedOut === true ? { timedOut: true } : {}) });
    }
    return real(cmd, args, opts);
  };
  const exec = fakeGhExec(state, calls, inner);
  const ctx = (env: Record<string, string> = {}): JigCtx => ({
    root: dir,
    exec,
    clock: systemClock({ JIG_NOW: PINNED_NOW }),
    env: { PATH: bin, ...(o.env ?? {}), ...env },
    keys,
    lib: undefined,
  });
  return {
    dir,
    state,
    calls,
    net,
    said,
    forge: (deadline = { at: undefined }, env = {}) => new Forge(ctx(env), deadline, (s) => said.push(s)),
    ctx,
    local: (line) => fs.appendFileSync(path.join(dir, ".ai", "config.local.yaml"), `${line}\n`),
    gitConfig: (...args) => void git(dir, "config", ...args),
  };
}
