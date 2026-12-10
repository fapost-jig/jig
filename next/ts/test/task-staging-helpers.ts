// Shared by task-staging-flow, task-staging-level, task-land-human and task-land-staging (.test.ts) (task bash-tests-to-ts-2):
// small forms of the bash fixtures of the staging flow's sections of tests/task.t.sh (shuman_setup, shuman_land,
// triage_findings, the `sed -i`-by-hand edits of a task's state and of the config) on the Ship of task-prdo-helpers.ts.

import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import type { ExecCmd, ExecFn } from "../src/core/exec.ts";
import { jig as runJig, taskDir } from "./task-helpers.ts";
import type { Result, TestCtx } from "./task-helpers.ts";
import { shipSetup } from "./task-prdo-helpers.ts";
import type { Ship } from "./task-prdo-helpers.ts";

export const SHIP = ["task", "ship", "T-1", "--message-file", "msg.txt"];
export const PR = "https://github.com/example/example/pull/99";
export const STAGING = "git.flow: staging\ngit.staging_branch: staging";

export const stateFile = (s: Ship): string => path.join(taskDir(s.dir, "T-1"), "state");

/** Rewrite the task's state file (the bash tests' `sed ... state > state.tmp; mv`). */
export function rewriteState(s: Ship, fn: (text: string) => string): void {
  fs.writeFileSync(stateFile(s), fn(fs.readFileSync(stateFile(s), "utf8")));
}

/** Rewrite the project's config.yaml and stage it (`sed ... > config.yaml.tmp; mv; git add`). */
export function rewriteConfig(s: Ship, fn: (text: string) => string): void {
  const f = path.join(s.dir, ".ai", "config.yaml");
  fs.writeFileSync(f, fn(fs.readFileSync(f, "utf8")));
  s.git("add", ".ai/config.yaml");
}

/** `printf 'key: value\n' >> .ai/config.yaml; git add .ai/config.yaml`. */
export const configLine = (s: Ship, line: string): void => rewriteConfig(s, (x) => `${x}${line}\n`);

/** The commit the clone is at. */
export const head = (s: Ship): string => s.git("rev-parse", "HEAD").trim();

/** The branch `epic/x`, cut from main and pushed, and T-1 recorded as cut from it. */
export function cutFromEpic(s: Ship, pushed = true): void {
  s.git("branch", "-q", "epic/x", "main");
  if (pushed) {
    s.git("push", "-q", "origin", "epic/x");
    s.git("fetch", "-q", "origin");
  }
  rewriteState(s, (x) => x.replace(/^base_branch:.*$/m, "base_branch: epic/x"));
}

/** `triage_findings`: on T-1, two findings left for later (a P2 and a P3, open) and two that are not (a P2 and a P1, closed). */
export async function triageFindings(s: Ship): Promise<void> {
  await s.ok("task", "finding", "add", "T-1", "--severity", "P2", "--where", "src/scrub.sh:12", "--summary", "the message scrub path has no test");
  let f = (await s.ok("task", "finding", "add", "T-1", "--severity", "P2", "--where", "src/a.sh", "--summary", "closed P2 summary")).trim();
  await s.ok("task", "finding", "set", "T-1", f, "closed");
  await s.ok("task", "finding", "add", "T-1", "--severity", "P3", "--where", "-", "--summary", "events without a hint are not scrubbed");
  f = (await s.ok("task", "finding", "add", "T-1", "--severity", "P1", "--where", "src/b.sh:1", "--summary", "closed P1 summary")).trim();
  await s.ok("task", "finding", "set", "T-1", f, "closed");
}

/**
 * `shuman_setup`: a task whose pull request into staging is open (shipped at `pr`), and the clone left at agent.git none: a
 * person's landing needs no level of the agent's.
 */
export async function humanSetup(t: TestCtx, flow = STAGING): Promise<Ship> {
  const s = await shipSetup(t, "pr", flow);
  const r = await s.run(...SHIP);
  if (r.code !== 0) throw new Error(r.all);
  s.local("agent.git", "none");
  return s;
}

/** The envelope of a `--json` run, parsed, with the process's own words (stderr). */
export interface Envelope extends Result {
  env: Record<string, any>;
  data: Record<string, any> | undefined;
  code_: string | undefined;
  message: string;
}

export function envelope(r: Result): Envelope {
  const env = JSON.parse(r.out) as Record<string, any>;
  return { ...r, env, data: env["data"], code_: env["error"]?.code, message: env["error"]?.message ?? "" };
}

/** `shuman_land`: `jig task land T-1 --by human --json <args>`. */
export async function humanLand(s: Ship, ...args: string[]): Promise<Envelope> {
  return envelope(await s.jig("task", "land", "T-1", "--by", "human", "--json", ...args));
}

/** The error code of a refused `--json` run. */
export async function codeOf(s: Ship, ...argv: string[]): Promise<string | undefined> {
  const r = await s.jig(...argv, "--json");
  return envelope(r).code_;
}

/** A process id that is gone: a process that ran and ended. */
export async function deadPid(): Promise<number> {
  const { spawnSync } = await import("node:child_process");
  const r = spawnSync(process.execPath, ["-e", ""]);
  return r.pid;
}

/** A line of the shipping record of T-1: the ship of pid `pid` has been waiting for CI since 2026-11-13T10:00:00Z. */
export function shippingRecord(s: Ship, pid: number): void {
  const dir = path.join(s.dir, ".ai", "runtime", "shipping");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "T-1"), `pid: ${pid}\nsince: 2026-11-13T10:00:00Z\ndeadline: ${Math.floor(Date.now() / 1000) + 3600}\n`);
}

/**
 * `sland_as_bob`: the project reads as GitHub's example/example to Jig while git still reaches the bare origin, and its `gh`
 * holds two accounts, alice (active) and bob, the one this clone names. Returns `jig <argv>` run so, and the token each
 * `gh` call of the forge's was made with, `<arguments> GH_TOKEN=<value>`.
 */
export function asBob(s: Ship): { jig(...argv: string[]): Promise<Result & { all: string }>; tokenLog: string[] } {
  s.git("remote", "set-url", "origin", "https://github.com/example/example.git");
  s.local("github.account", "bob");
  const tokenLog: string[] = [];
  const wrapExec = (inner: ExecFn): ExecFn => (cmd: ExecCmd, args, opts = {}) => {
    if (cmd === "gh" && args[0] === "auth" && args[1] === "status") {
      return Promise.resolve({
        code: 0,
        stdout: Buffer.from(
          "github.com\n  Logged in to github.com account alice (keyring)\n  - Active account: true\n  Logged in to github.com account bob (keyring)\n  - Active account: false\n",
        ),
        stderr: Buffer.from(""),
      });
    }
    if (cmd === "gh" && args[0] === "auth" && args[1] === "token") {
      const at = args.indexOf("--user");
      return Promise.resolve({ code: at >= 0 ? 0 : 1, stdout: Buffer.from(at >= 0 ? `tok-${args[at + 1]}\n` : ""), stderr: Buffer.from("") });
    }
    if (cmd === "gh") tokenLog.push(`${args.join(" ")} GH_TOKEN=${opts.env?.["GH_TOKEN"] ?? ""}`);
    let env = opts.env;
    // git reaches GitHub's URL at the bare repository; `remote get-url` and `config` alone still show the URL.
    if (cmd === "git" && !args.includes("get-url") && !args.includes("config")) {
      env = {
        ...env,
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: `url.${s.origin}.insteadOf`,
        GIT_CONFIG_VALUE_0: "https://github.com/example/example.git",
      };
    }
    return inner(cmd, args, { ...opts, env });
  };
  const jig = async (...argv: string[]): Promise<Result & { all: string }> => {
    const r = await runJig(s.dir, argv, { env: s.env, forge: s.forge, wrapExec });
    return { ...r, all: r.out + r.err };
  };
  return { jig, tokenLog };
}

/** The pull request was opened into `branch`. */
export const assertPrBase = (s: Ship, branch: string): void =>
  assert.ok((s.stub.createArgv ?? "").includes(`--base\n${branch}\n`), `the pull request must go into ${branch}: ${s.stub.createArgv}`);
