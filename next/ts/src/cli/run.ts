// The command line: argv in, text out, an exit status back. Everything process-global (stdout, exit,
// the environment, where the program lives) is handed in, so a test drives it without a process.
// The core never imports this directory.

import { checkJigNow, nowUtc, systemClock } from "../core/clock.ts";
import type { Env } from "../core/clock.ts";
import type { Ctx, JigCtx } from "../core/context.ts";
import { checkoutNotice, recordCheckout } from "../core/checkout/record.ts";
import { JigError } from "../core/errors.ts";
import { jsonQuote } from "../core/json.ts";
import { exec as realExec } from "../core/exec.ts";
import type { ExecFn } from "../core/exec.ts";
import { jigVersion } from "../core/version.ts";
import { versionJson } from "../core/release.ts";
import { findScriptsLib, readLocalKeyLists } from "../core/storage/framework.ts";
import { isInitialised, projectRoot, revisionAt } from "../core/storage/project.ts";
import { runConfig } from "./config.ts";
import { runContext } from "./context.ts";
import { runQueue } from "./queue.ts";
import { KNOWLEDGE_JSON_WRITES, checkKnowledgeWords, isKnowledgeJson, runKnowledge, runKnowledgeJson } from "./knowledge.ts";
import type { Output } from "../core/context.ts";
import type { Terminal } from "../core/os/terminal.ts";
import { NOTIFY_AUTOPILOT_SENDER, sendAutopilot } from "../core/notify/autopilot.ts";
import { NOTIFY_SENDER } from "../core/notify/send.ts";
import { NOTIFY_HOOK, NOTIFY_SESSION_SENDER, notifyHook, sendSession } from "../core/notify/session.ts";
import { runSpec } from "./spec.ts";
import { decidesInOwnTree, knowledgeDecide, parseDecide } from "../core/knowledge/decide.ts";
import { runVerify } from "./verify.ts";
import { runGh } from "./gh.ts";
import { runPr } from "./pr.ts";
import { runNotify, runNotifySender } from "./notify.ts";
import type { LooseProject } from "../core/context.ts";
import { runOwnTree } from "./writes.ts";
import { runInit } from "./init.ts";
import { runUpgrade } from "./upgrade.ts";
import { runSelfUpdate } from "./self-update.ts";
import { runStatus, runStatusJson } from "./status.ts";
import { runDoctor } from "./doctor.ts";
import { runMeasure } from "./measure.ts";
import { runStaging } from "./staging.ts";
import { runTask } from "./task.ts";
import { runHousekeeping } from "./housekeeping.ts";
import { pageEnd, pageTouchLater } from "../core/status/status.ts";

export interface Io {
  out(text: string): void;
  err(text: string): void;
  /** Bytes for standard output as they are; text decoded as UTF-8 through `out` when absent. */
  outBytes?(bytes: Uint8Array): void;
}

export interface RunOpts {
  readonly argv: readonly string[];
  readonly env: Env;
  readonly cwd: string;
  /** The directory the program runs from; the framework is found by walking up from it. */
  readonly entryDir: string;
  /** The version to print when no framework directory is found (baked into a bundle). */
  readonly bakedVersion?: string | undefined;
  readonly io: Io;
  /** The process runner; the real one when absent. Tests hand in a fake. */
  readonly exec?: ExecFn | undefined;
  /** Everything on standard input, read when a command asks for it (`--files -`); empty when not given. */
  readonly stdin?: (() => Promise<string>) | undefined;
  /** Everything on standard input as bytes, for a command that keeps them as they are (`spec draft write`). */
  readonly stdinBytes?: (() => Promise<Buffer>) | undefined;
  /** Standard input as a terminal, for `notify setup`; absent when stdin is not one. */
  readonly stdinTerminal?: Terminal | undefined;
  /** Whether standard output is a terminal (`[ -t 1 ]`), for a report drawn in its terminal form (`jig doctor`, `jig status`). */
  readonly stdoutTerminal?: boolean | undefined;
}

const USAGE = `jig — TypeScript skeleton (not a release; the commands are in scripts/jig)

Usage: jig <command> [args]

  version            print the version, as \`jig --version\` does
  context [options]  the knowledge that matches a change (the stateless form only)
  config <command>   your own settings: show, keys, set, unset (help lists them)
  queue [list|next|set|move|depend|undepend|remove|request|cancel|prune]
                     the queue, the advice on what to take next, and the writes to the queue
  knowledge <sub>    the reads (check, paths, stale, proposed, inventory, changed, sources, read, adr-convention),
                     and the writes to the working tree (new, paths add|remove, summary, stages,
                     supersede, accept, reject, reviewed), and the decisions in Jig's own tree (decide)
  spec <command>     specifications: all but epic and ship (help lists them)
  verify [options]   run the active profiles' checks (--list, --explain, --profile, --changed, --base, --files, --full);
                     checks run on this machine only: another environment is refused
  gh <args>...       gh as the GitHub account of this clone
  pr <subcommand>    somebody else's pull request: fetch, followup, draft, comments check|post, list, cleanup, reviewers
  notify setup|test  Telegram messages: ask for the bot token and chat id, or send a test message
  writes [list|ship] the edits Jig committed in its own tree that have not landed, and carrying one on
  refresh            fetch origin, fast-forward the base branch, close the writes that are over
  init [options]     set Jig up in this repository (--from, --link, --adapters, --profiles, --quiet, --session-hook,
                     --unreleased)
  status [--html|--open|--json]
                     the report (in sections at a terminal), and the status page
  upgrade [options]  update the framework's files from a source (--from, --dry-run, --unreleased, --quiet, --json);
                     --branches [--by human] merges the base into each open branch left on an older Jig;
                     a run in Jig's own tree, the push and merge, and --land are not ported
  self-update [--version X.Y.Z]
                     move this machine's jig to the newest release, or to the release named (a way back)
  measure            knowledge quality, process weight, change size
  doctor             check the local environment jig runs in
  task list|show|current|route|changes|artifacts|findings|pr-status|new|set|abandon|archive|unarchive|pause|resume ...
                     the reads of a task (list --json is not ported), where its pull request stands on the forge, and
                     the text form of new, set (not status ready|consolidated, knowledge_consolidated true), abandon,
                     archive, unarchive, pause and resume
  staging ack [--dry-run] [--expect <n>]
                     on the staging flow, mark your own commits on the staging branch as known
  housekeeping [--dry-run] [--verbose]
                     retire finished task workspaces, their worktrees and merged branches
  help               print this text

No other command is ported yet.
`;

/** The commands the dispatcher runs under `json_run` (`--json` among their words), besides `version`, which answers it alone. */
const JSON_COMMANDS: readonly string[] = ["queue", "status", "upgrade", "knowledge", "writes", "refresh"];

function usage(): string {
  return USAGE;
}

/** What `jig version` prints after `jig `: the version of the framework this process runs from. */
async function installedVersion(opts: RunOpts): Promise<string> {
  const ctx: Ctx = { root: opts.cwd, exec: opts.exec ?? realExec, clock: systemClock(opts.env), env: opts.env };
  const lib = findScriptsLib(opts.entryDir);
  let v: string | undefined;
  if (lib !== undefined) v = await jigVersion(ctx, lib);
  else v = opts.bakedVersion;
  if (v === undefined || v === "") throw new JigError("failed", "cannot tell the version: the framework's scripts/lib/version.sh was not found");
  return v;
}

async function versionLine(opts: RunOpts, args: readonly string[]): Promise<string> {
  if (args.length > 0) throw new JigError("failed", `version: unknown option: ${args[0]}`);
  return `jig ${await installedVersion(opts)}\n`;
}

function envelopeError(env: Env, revision: number, err: JigError): string {
  const clock = systemClock(env);
  return `{"schema":1,"revision":${revision},"generated_at":"${nowUtc(clock)}","error":{"code":"${err.code}","message":${jsonQuote(err.message)}}}\n`;
}

/** The framework's key lists and the base context of a command line; `root` is the repository holding it, when there is one. */
async function baseContext(opts: RunOpts): Promise<{ base: Ctx; root: string | undefined; lib: string | undefined; keys: ReturnType<typeof readLocalKeyLists> }> {
  const lib = findScriptsLib(opts.entryDir);
  const keys = readLocalKeyLists(lib === undefined ? "" : `${lib}/config.sh`);
  const base: Ctx = { root: opts.cwd, exec: opts.exec ?? realExec, clock: systemClock(opts.env), env: opts.env };
  return { base, root: await projectRoot(base, opts.cwd), lib, keys };
}

/**
 * The project a command that works on one runs in. The dispatcher's prelude, the checkout recorder, runs first and is
 * quiet where `jig_require_init` would complain; then `jig_require_init` itself.
 */
async function projectContext(opts: RunOpts, words: readonly string[]): Promise<JigCtx> {
  const { base, root, lib, keys } = await baseContext(opts);
  if (root === undefined) throw new JigError("not-a-repository", "not inside a git repository");
  const ctx: JigCtx = { ...base, root, keys, lib };
  if (!isInitialised(root)) throw new JigError("not-initialised", "project is not initialised; run: jig init");
  await recordCheckout(ctx, words);
  return ctx;
}

/**
 * `json_run` over `jig knowledge proposed|sources|read --json`: one envelope on stdout, the producer's stderr on stderr.
 * Everything the producer refuses, the project not being initialised included, is the envelope's error.
 */
async function knowledgeJson(opts: RunOpts, revision: number, args: readonly string[]): Promise<number> {
  const at = nowUtc(systemClock(opts.env));
  let data = "";
  const out: Output = {
    out: (t) => {
      data += t;
    },
    err: (t) => opts.io.err(t),
  };
  let failure: { code: string; message: string } | undefined;
  try {
    const ctx = await projectContext(opts, ["knowledge", ...args]);
    await runKnowledgeJson(ctx, args, out);
  } catch (e) {
    const err = e instanceof JigError ? e : new JigError("failed", e instanceof Error ? e.message : String(e));
    opts.io.err(`jig: error: ${err.message}\n`);
    const message = err.message.replace(/\n+$/, "");
    failure = message === "" ? { code: "failed", message: "exited with status 1" } : { code: err.code, message };
  }
  const head = `{"schema":1,"revision":${revision},"generated_at":"${at}",`;
  if (failure === undefined) {
    const body = data.replace(/\n+$/, "");
    if (body !== "") {
      opts.io.out(`${head}"data":${body}}\n`);
      return 0;
    }
    failure = { code: "failed", message: "printed no data" };
  }
  opts.io.out(`${head}"error":{"code":"${failure.code}","message":${jsonQuote(failure.message)}}}\n`);
  return 1;
}

/** `_km_decide_main`, as text or inside `json_run` (then the status page's redraw, which waits for the status port). */
async function decideRun(opts: RunOpts, revision: number, args: readonly string[], json: boolean): Promise<number> {
  const sub = args[0] as string;
  // `jig_status_page_touch --full` follows the decision, whatever it answered.
  pageTouchLater(true);
  const project = await lateProject(opts, ["knowledge", ...args]);
  const err = (t: string): void => opts.io.err(t);
  const produce = async (): Promise<string> => {
    const p = parseDecide(sub, args.slice(1));
    const ctx = await project();
    return knowledgeDecide(ctx, sub, p, json, err);
  };
  if (!json) {
    opts.io.out(await produce());
    return 0;
  }
  const at = nowUtc(systemClock(opts.env));
  const head = `{"schema":1,"revision":${revision},"generated_at":"${at}",`;
  let failure: { code: string; message: string } | undefined;
  let data = "";
  try {
    data = (await produce()).replace(/\n+$/, "");
  } catch (e) {
    const e2 = e instanceof JigError ? e : new JigError("failed", e instanceof Error ? e.message : String(e));
    opts.io.err(`jig: error: ${e2.message}\n`);
    const message = e2.message.replace(/\n+$/, "");
    failure = message === "" ? { code: "failed", message: "exited with status 1" } : { code: e2.code, message };
  }
  if (failure === undefined) {
    if (data !== "") {
      opts.io.out(`${head}"data":${data}}\n`);
      return 0;
    }
    failure = { code: "failed", message: "printed no data" };
  }
  opts.io.out(`${head}"error":{"code":"${failure.code}","message":${jsonQuote(failure.message)}}}\n`);
  return 1;
}

/**
 * For a command whose own argument checks come before `jig_require_init`: the recorder runs now (quiet where there is
 * no initialised project), and the project is asked for later, when the command needs it.
 */
async function lateProject(opts: RunOpts, words: readonly string[]): Promise<() => Promise<JigCtx>> {
  const { base, root, lib, keys } = await baseContext(opts);
  const ctx: JigCtx | undefined = root !== undefined && isInitialised(root) ? { ...base, root, keys, lib } : undefined;
  if (ctx !== undefined) await recordCheckout(ctx, words);
  return () => {
    if (root === undefined) return Promise.reject(new JigError("not-a-repository", "not inside a git repository"));
    if (ctx === undefined) return Promise.reject(new JigError("not-initialised", "project is not initialised; run: jig init"));
    return Promise.resolve(ctx);
  };
}

/**
 * For a command that works in any repository, initialised or not (`gh`, `notify`): the recorder runs now (quiet where
 * there is no initialised project), and the command gets the repository, if any, with the framework's key lists.
 */
async function looseProject(opts: RunOpts, words: readonly string[]): Promise<LooseProject> {
  const { base, root, lib, keys } = await baseContext(opts);
  const initialised = root !== undefined && isInitialised(root);
  if (initialised) await recordCheckout({ ...base, root, keys, lib }, words);
  return { base, root, keys, lib, initialised };
}

/**
 * Runs one command line; returns the exit status. The status page's redraws the command asked for are drawn when it
 * ended (core/status/status.ts, `pageEnd`), in the repository it ran in.
 */
export async function run(opts: RunOpts): Promise<number> {
  const rc = await runCommand(opts);
  const project = async (): Promise<JigCtx | undefined> => {
    try {
      const { base, root, lib, keys } = await baseContext(opts);
      return root === undefined ? undefined : { ...base, root, keys, lib };
    } catch {
      return undefined;
    }
  };
  await pageEnd(project, rc !== 0);
  return rc;
}

async function runCommand(opts: RunOpts): Promise<number> {
  const { io } = opts;
  const [first, ...rest] = opts.argv;
  const cmd = first ?? "help";
  // `jig config` decides its own `--json` (only set, unset and keys answer it) and prints its own envelope.
  if (cmd === "config") return runConfig({ args: rest, env: opts.env, cwd: opts.cwd, exec: opts.exec ?? realExec, io });
  // `jig spec` too: `list` and `read` answer `--json` among their own words.
  if (cmd === "spec") {
    const outBytes = io.outBytes?.bind(io) ?? ((b: Uint8Array) => io.out(Buffer.from(b).toString("utf8")));
    const stdinBytes = opts.stdinBytes ?? (async () => Buffer.from(await (opts.stdin ?? (() => Promise.resolve("")))(), "utf8"));
    return runSpec({ args: rest, env: opts.env, cwd: opts.cwd, entryDir: opts.entryDir, exec: opts.exec ?? realExec, stdin: stdinBytes, io: { outBytes, err: (t) => io.err(t) } });
  }
  // `jig verify` too: `--json` is an argument it does not know, refused in plain text.
  if (cmd === "verify") {
    try {
      if (!rest.includes("--json")) checkJigNow(opts.env);
      const ctx = await projectContext(opts, ["verify", ...rest]);
      return await runVerify(ctx, rest, opts.stdin ?? (() => Promise.resolve("")), io);
    } catch (e) {
      const err = e instanceof JigError ? e : new JigError("failed", e instanceof Error ? e.message : String(e));
      io.err(`jig: error: ${err.message}\n`);
      return 1;
    }
  }
  // `jig doctor` and `jig measure` take no argument at all, `--json` included: refused in plain text.
  if (cmd === "doctor" || cmd === "measure") {
    try {
      if (!rest.includes("--json")) checkJigNow(opts.env);
      if (cmd === "doctor") return await runDoctor(rest, await looseProject(opts, ["doctor", ...rest]), opts.stdoutTerminal === true, io);
      return await runMeasure(rest, await lateProject(opts, ["measure", ...rest]), io);
    } catch (e) {
      const err = e instanceof JigError ? e : new JigError("failed", e instanceof Error ? e.message : String(e));
      io.err(`jig: error: ${err.message}\n`);
      return 1;
    }
  }
  // `jig task` decides its own `--json` (`pr-status` answers as data only, `artifacts` either way).
  if (cmd === "task") {
    try {
      const project = await lateProject(opts, ["task", ...rest]);
      // `task current` and `task list` are what a session orients itself with: the moved-HEAD notice comes first.
      if (rest[0] === "current" || rest[0] === "list") {
        const ctx = await project().catch(() => undefined);
        if (ctx !== undefined) await checkoutNotice(ctx, ["task", ...rest], (t) => io.err(t));
      }
      const revision = rest.includes("--json") ? await revisionAt({ exec: opts.exec ?? realExec }, opts.cwd) : 0;
      const stdin = opts.stdin ?? (() => Promise.resolve(""));
      const stdinBytes = opts.stdinBytes ?? (async () => Buffer.from(await stdin(), "utf8"));
      return await runTask(rest, opts.env, revision, project, io, stdin, opts.cwd, stdinBytes);
    } catch (e) {
      const err = e instanceof JigError ? e : new JigError("failed", e instanceof Error ? e.message : String(e));
      io.err(`jig: error: ${err.message}\n`);
      return 1;
    }
  }
  // `jig pr` decides its own `--json` (only `reviewers` answers it) and prints its own envelope; `jig staging` has none.
  // Only the commands that answer `--json` give an envelope; every other command refuses the word in plain text, in its
  // own parser, as bash does. `jig version` answers it only as its one argument.
  const versionCmd = cmd === "version" || cmd === "--version";
  const json = versionCmd ? rest.length === 1 && rest[0] === "--json" : JSON_COMMANDS.includes(cmd) && opts.argv.includes("--json");
  // `revision` is the clone's write counter (schemas/json.md). Like json_run, read it before the
  // command runs, never after; 0 when `cwd` is not in a repository (or git cannot say).
  const revision = json && !versionCmd ? await revisionAt({ exec: opts.exec ?? realExec }, opts.cwd) : 0;
  try {
    // A malformed JIG_NOW is refused once, before any command; a `--json` command refuses it in its envelope, and the
    // dispatcher does not look at it at all when `--json` is among the words (a command that has none refuses that word).
    if (json || !rest.includes("--json")) checkJigNow(opts.env);
    switch (cmd) {
      case "help":
      case "-h":
      case "--help":
        io.out(usage());
        return 0;
      case "version":
      case "--version":
        if (json) {
          const v = await installedVersion(opts);
          const ctx: Ctx = { root: opts.cwd, exec: opts.exec ?? realExec, clock: systemClock(opts.env), env: opts.env };
          const data = (await versionJson(ctx, v)).replace(/\n+$/, "");
          io.out(`{"schema":1,"revision":0,"generated_at":"${nowUtc(ctx.clock)}","data":${data}}\n`);
          return 0;
        }
        if (rest[0] === "--json" && rest.length > 1) throw new JigError("failed", `version: unexpected argument: ${rest[1]}`);
        io.out(await versionLine(opts, rest));
        return 0;
      case "context": {
        const ctx = await projectContext(opts, ["context", ...rest]);
        return await runContext(ctx, rest, opts.stdin ?? (() => Promise.resolve("")), io);
      }
      case "queue": {
        const project = await lateProject(opts, ["queue", ...rest]);
        const out = await runQueue(rest.filter((a) => a !== "--json"), json, { project, clock: systemClock(opts.env), warn: (text) => io.err(`jig: warning: ${text}\n`) });
        if (!json) {
          io.out(out);
          return 0;
        }
        // `json_run`: the producer's output with its trailing newlines taken off is the data.
        const data = out.replace(/\n+$/, "");
        if (out === "") throw new JigError("failed", "printed no data");
        io.out(`{"schema":1,"revision":${revision},"generated_at":"${nowUtc(systemClock(opts.env))}","data":${data}}\n`);
        return 0;
      }
      case "gh":
        return await runGh(rest, await looseProject(opts, ["gh", ...rest]), io);
      case "pr":
        return await runPr(rest, await looseProject(opts, ["pr", ...rest]), io);
      case "init":
        return await runInit(rest, await looseProject(opts, ["init", ...rest]), io);
      case "status": {
        // Works in any repository, initialised or not; `--json` answers in the envelope (json_run _status_json).
        const lp = await looseProject(opts, ["status", ...rest]);
        if (lp.initialised && lp.root !== undefined) await checkoutNotice({ ...lp.base, root: lp.root, keys: lp.keys, lib: lp.lib }, ["status", ...rest], (t) => io.err(t));
        if (!json) return await runStatus(rest, lp, io, opts.stdoutTerminal === true);
        const data = (await runStatusJson(rest, lp)).replace(/\n+$/, "");
        if (data === "") throw new JigError("failed", "printed no data");
        io.out(`{"schema":1,"revision":${revision},"generated_at":"${nowUtc(systemClock(opts.env))}","data":${data}}\n`);
        return 0;
      }
      case "upgrade": {
        // `json_run` over the whole command: the envelope, its code and the producer's stderr are runUpgrade's.
        const project = await lateProject(opts, ["upgrade", ...rest]);
        return await runUpgrade(rest, revision, opts.env, opts.cwd, project, io, opts.stdoutTerminal === true, findScriptsLib(opts.entryDir));
      }
      case "self-update": {
        // `--json` is an argument `jig self-update` does not know: refused in plain text, as bash does.
        return await runSelfUpdate(rest, opts.env, opts.cwd, opts.exec ?? realExec, findScriptsLib(opts.entryDir), io);
      }
      case "notify":
        return await runNotify(rest, await looseProject(opts, ["notify", ...rest]), io, opts.stdinTerminal);
      case NOTIFY_SENDER: {
        // The detached half of a send (`spec stop`), started by the port itself: it prints nothing and always exits 0.
        const { base, root, lib, keys } = await baseContext(opts);
        await runNotifySender(rest, { base, root, keys, lib, initialised: root !== undefined && isInitialised(root) });
        return 0;
      }
      case NOTIFY_AUTOPILOT_SENDER: {
        // The detached half of an autopilot run's send (`task autopilot`), started by the port itself: it prints nothing
        // and always exits 0.
        const { base, root, lib, keys } = await baseContext(opts);
        await sendAutopilot({ base, root, keys, lib, initialised: root !== undefined && isInitialised(root) }, rest);
        return 0;
      }
      case NOTIFY_HOOK: {
        // scripts/jig-notify-hook's run, the runtime's JSON on stdin: it prints nothing, always exits 0, and records no
        // checkout, because a notification is not work going on in it.
        const { base, root, lib, keys } = await baseContext(opts);
        let payload = "";
        try {
          payload = opts.stdinTerminal === undefined && opts.stdin !== undefined ? await opts.stdin() : "";
        } catch {
          payload = "";
        }
        await notifyHook({ base, root, keys, lib, initialised: root !== undefined && isInitialised(root) }, rest, payload);
        return 0;
      }
      case NOTIFY_SESSION_SENDER: {
        // The detached half of a waiting session's send, started by the hook's run: it prints nothing and always exits 0.
        const { base, root, lib, keys } = await baseContext(opts);
        await sendSession({ base, root, keys, lib, initialised: root !== undefined && isInitialised(root) }, rest);
        return 0;
      }
      case "knowledge": {
        // `proposed`, `sources` and `read` answer `--json` anywhere among their words, as the producer of `json_run`;
        // the other reads take `--json` as any other word; the decisions that answer it run as decideRun.
        if (json && isKnowledgeJson(rest)) return await knowledgeJson(opts, revision, rest);
        // A decision committed in Jig's own tree (_km_decide_main): `decide`, or `accept|reject|reviewed` with `--json`
        // or `--revision`. With `--json`, the whole command is the producer of `json_run`.
        if (decidesInOwnTree(rest)) return await decideRun(opts, revision, rest, json);
        // `read` has no text form: refused after the checkout recorder ran, before the project is required.
        if (rest[0] === "read") {
          await lateProject(opts, ["knowledge", ...rest]);
          throw new JigError("failed", "usage: jig knowledge read <id> --json");
        }
        checkKnowledgeWords(rest);
        const ctx = await projectContext(opts, ["knowledge", ...rest]);
        return await runKnowledge(ctx, rest, opts.stdin ?? (() => Promise.resolve("")), io);
      }
      case "staging": {
        // `--json` is an argument `jig staging` does not know, refused in plain text.
        return await runStaging(rest, await lateProject(opts, ["staging", ...rest]), io);
      }
      case "housekeeping": {
        // `--json` is an argument `jig housekeeping` does not know: its usage refusal, in plain text.
        return await runHousekeeping(rest, () => projectContext(opts, ["housekeeping", ...rest]), io);
      }
      case "writes":
      case "refresh": {
        // `json_run` over the whole command: the envelope, its code and the producer's stderr are runOwnTree's.
        const project = await lateProject(opts, [cmd, ...rest]);
        return await runOwnTree(cmd, rest, revision, opts.env, project, io);
      }
      default:
        io.err(usage());
        throw new JigError("failed", `unknown command: ${cmd}`);
    }
  } catch (e) {
    const err = e instanceof JigError ? e : new JigError("failed", e instanceof Error ? e.message : String(e));
    // A knowledge read that takes `--json` as a plain word refuses in plain text, as bash does.
    const envelope = json && (cmd !== "knowledge" || isKnowledgeJson(rest) || KNOWLEDGE_JSON_WRITES.includes(rest[0] ?? ""));
    if (envelope) {
      // `json_run` passes the producer's stderr through: the refusal is printed as a person reads it, besides the envelope.
      if (cmd === "queue" || cmd === "writes" || cmd === "refresh" || cmd === "status") io.err(`jig: error: ${err.message}\n`);
      try {
        io.out(envelopeError(opts.env, revision, err));
      } catch {
        io.out(envelopeError({}, revision, err));
      }
    } else {
      io.err(`jig: error: ${err.message}\n`);
    }
    return 1;
  }
}
