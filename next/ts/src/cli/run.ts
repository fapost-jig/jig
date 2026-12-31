// The command line: argv in, text out, an exit status back. Everything process-global (stdout, exit,
// the environment, where the program lives) is handed in, so a test drives it without a process.
// The core never imports this directory.

import { checkJigNow, nowUtc, systemClock } from "../core/clock.ts";
import type { Env } from "../core/clock.ts";
import type { Ctx, JigCtx } from "../core/context.ts";
import { checkoutNotice, recordCheckout } from "../core/checkout/record.ts";
import { JigError } from "../core/errors.ts";
import { jsonQuote } from "../core/json.ts";
import { exec as realExec, runExec } from "../core/exec.ts";
import type { ExecFn } from "../core/exec.ts";
import { jigVersion } from "../core/version.ts";
import { versionJson } from "../core/release.ts";
import { KEY_LISTS } from "../core/config/registry.ts";
import { findScriptsLib, loadedVersion } from "../core/storage/framework.ts";
import type { LocalKeyLists } from "../core/storage/framework.ts";
import { isInitialised, projectRoot, revisionAt } from "../core/storage/project.ts";
import { runConfig } from "./config.ts";
import { runContext } from "./context.ts";
import { runQueue } from "./queue.ts";
import { KNOWLEDGE_JSON_WRITES, checkKnowledgeWords, isKnowledgeJson, runKnowledge, runKnowledgeJson } from "./knowledge.ts";
import type { Output } from "../core/context.ts";
import { paths } from "../core/os/paths.ts";
import type { Screen, Terminal } from "../core/os/terminal.ts";
import { cloneRoot } from "../core/storage/revision.ts";
import { NOTIFY_AUTOPILOT_SENDER, sendAutopilot } from "../core/notify/autopilot.ts";
import { NOTIFY_SENDER } from "../core/notify/send.ts";
import { NOTIFY_HOOK, NOTIFY_SESSION_SENDER, notifyHook, sendSession } from "../core/notify/session.ts";
import { SESSION_END_HOOK, sessionEndHook } from "../core/checkout/end.ts";
import { CHECK_HOOK, checkOnEdit } from "../core/editcheck/hook.ts";
import { SESSION_HOOK, sessionHook } from "../core/housekeeping/session-hook.ts";
import { runSpec } from "./spec.ts";
import { decidesInOwnTree, knowledgeDecide, parseDecide } from "../core/knowledge/decide.ts";
import { runVerify } from "./verify.ts";
import { currentTask } from "../core/task/current.ts";
import { noteVerify } from "../core/task/redfirst.ts";
import { noteRed, recordRefusal } from "../core/task/stuck.ts";
import { readStateValue } from "../core/storage/state-read.ts";
import { taskIdsWithState } from "../core/storage/tasks.ts";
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
import { runMonitor } from "./monitor.ts";
import { runMetrics } from "./metrics.ts";
import { recordVerifyRun } from "../core/metrics/verify-runs.ts";
import type { Counts } from "../core/verify/counts.ts";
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
  /** Opens a screen of its own on the terminal (`jig monitor`); undefined, or giving undefined, where standard output is none. */
  readonly screen?: (() => Screen | undefined) | undefined;
}

// What `jig help` prints: the usage of Jig, as the bash dispatcher of 0.51.2 (`jig_usage`) printed it, headed by
// the version the framework declares (JIG_VERSION, not the checkout's `+<sha>` form `jig --version` prints).
const USAGE_BODY = `
Usage: jig <command> [args]

  init [--from <dir>] [--link] [--session-hook] [--unreleased]
                                 bootstrap .ai/ in the current repository; a copy
                                 takes a released source only, unless --unreleased
  upgrade [--from <dir>] [--dry-run] [--unreleased] [--json]
                                 update framework-owned files (manifest-aware); a copy
                                 takes a released source only, unless --unreleased; --json
                                 reports what it did as data (schemas/json.md)
  upgrade --accept-commits <sha> [--from <dir>] [--unreleased] [--json]
                                 carry an upgrade branch on with the commits you added
                                 to it; <sha> is its tip, as the refusal prints it
  upgrade --land [--json]        once an upgrade's pull request is merged: the base branch
                                 fast-forwarded (checked out from the base or the upgrade
                                 branch; on any other branch only its ref moves), the
                                 upgrade branch let go
  upgrade --branches [--by human]
                                 merge the base into each open branch left on an older
                                 Jig, skipping and naming the ones it must not touch
  status [--html | --open | --json]
                                 active tasks, housekeeping flags, drift;
                                 --html writes the status page to .ai/runtime/status.html,
                                 --open writes it and opens it in the browser; once it
                                 exists, task, spec and housekeeping commands keep it current;
                                 --json prints what needs you as data (schemas/json.md)
  task new|start|set|abandon ... task workspace and state (new files it, start begins it;
                                 abandon [--reason <text>] [--moved-to <repo>#<id>] says why)
  task changes <id> --base <ref> inventory all change layers; --files and --format paths
  task artifacts <id> [...]      fixed-route inputs; --provided names conversation outputs;
                                 --json lists every artifact kind as data (schemas/json.md)
  task artifact write|append|read <id> <kind>
                                 write a task document, or read one (read --json: as data)
  task finding add|set <id> ...  record a review finding and update its status
  task findings <id> [--blocking]  list findings; --blocking exits 1 while any block completion
  task ship <id> --message-file <f> [...]
                                 commit/push/open a pull request, up to agent.git's level
                                 (--reviewer <login|name>, repeated: request those reviews
                                 on the pull request it opens)
  task park <id>                 a task taken back from staging for a fix waits there again,
                                 its fix having landed by hand, not by task ship
  task promote <id> [--commit <sha>]
                                 prepare for prod: a task tested on the staging branch
                                 gets its pull request into the base branch
  task receipt <id> --stage review|architecture-review
                                 pin what was reviewed; --check reports drift, exit 1 if stale;
                                 --since-review prints what changed since, for a re-review
  task autopilot <id> start|stage|repair|stop|resume|end|report
                                 run a task's route without stopping between stages;
                                 repair caps out at 2 and stops the run (exit 3)
  task gate <id> approved|answered
                                 record the human's approval of a T3/T4 design, or their
                                 answer (--answer <text>) to its gate questions
  context [...]                  relevant knowledge for a task
  context resolve [...]          required documents; --stage, --no-task, --catalog
  context pending|guard [...]    knowledge required but not yet acknowledged
  context acknowledge [...]      record documents as read, or --revoke
  verify                         run active profiles' checks (or preview with --explain)
  knowledge check                validate .ai/knowledge
  knowledge new <type> <slug>    create a knowledge document (jig knowledge for types)
  knowledge paths [...]          report or maintain documents' paths coverage
  knowledge exemplars add|remove <id> <path>  maintain the files a document names as examples
  knowledge summary <id> <text>  set the one-line catalog summary
  knowledge stages add|remove <id> <stage>  maintain additive stage relevance
  knowledge proposed [--json]    list documents awaiting accept or reject; --json as data
  knowledge accept <id>... [--revision <n>] [--json]
                                 promote proposed document(s) to active; with either
                                 flag, committed in Jig's own tree, not the working tree
  knowledge reject <id>... [--revision <n>] [--json]
                                 mark proposed document(s) as rejected, likewise
  knowledge inventory [...]      deterministic facts about the repository's shape
  knowledge changed --base <ref>  knowledge documents created/modified since <ref>
  knowledge stale [--strict]     documents that drifted away from the code
  knowledge reviewed <id>... [--revision <n>] [--json]
                                 stamp document(s) as reconciled with the code, likewise
  knowledge sources [--diff <id>] [--json]
                                 linked sources and what changed since approval; --json as data
  knowledge read <id> --json     one document's text, and a stub's linked file as it is now
  spec new <id>                  create .ai/specs/<id>/ from the specification templates
  spec list                      specifications under .ai/specs/ and their roadmap progress
  spec read <id> spec|roadmap [--json]
                                 one document of a spec as written; --json as data
  spec done <task-id>            check the roadmap items that name a spec-linked task
  spec drop <task-id>            close the roadmap items of an abandoned or moved task, with why
  spec link <spec-id> <task-id>  link a filed, not-started task to the spec phase naming it
  spec item add <id> --phase <n> --text <t> [--after <item> | --top | --bottom]
  spec item move <id> <item> [--phase <n>] [--after <item> | --top | --bottom]
  spec item file <id> <item> --task <task-id> | --new <task-id> [--goal <text>]
                                 change a roadmap on a branch of its own, in Jig's own
                                 tree; each takes [--revision <n>] [--json]. <item>: its
                                 task id, its name (the text before " — ") or its handle
  spec stop <id> --phase <n> --reason <text>
                                 record a phase run's stop: the reason goes to your Telegram
  spec close <id> [--leftovers-handled]
                                 remove a spec whose roadmap is done (no epic)
  spec epic <id> [--finish [--leftovers-handled] | --reopen]
                                 cut, finish or reopen a spec's epic branch
  spec remove <id> [--dry-run] [--abandon-unstarted]
                                 unlink a spec's open tasks and move the spec to trash
  queue [list] [--json]          priority, order and dependencies of tasks and epics
  queue next [--json]            which queued task to take next, and what holds the others
  queue set|move|depend|undepend|remove <ref> [...] [--revision <n>] [--json]
                                 change one item; refused (stale-revision) when the
                                 clone changed since revision <n>
  queue request|cancel <ref> pause [--reason <text>] [--revision <n>] [--json]
                                 ask a task to pause at its next stage boundary,
                                 or take the request back
  pr reviewers [--base <branch>] [--json]
                                 who may review a pull request into <branch> (the staging
                                 branch, else the base): recent reviewers, most frequent
                                 first, else everyone the repository may ask; asks the forge
  pr fetch <url>                 a GitHub pull request or GitLab merge request into
                                 refs/jig/pr/<n>/ and a detached worktree beside the
                                 repository, for jig-pr-review
  pr draft <n|url> [--from <f>]  check and keep the review draft; print it as it is shown
  pr comments check <n|url>      place the draft on the forge's diff; print the review as it
                                 would be posted, and its hash
  pr comments post <n|url> --shown <hash>
                                 post that review, refused unless it is the version shown;
                                 read back what landed, post only what is missing
  pr list | pr cleanup <n|url>   fetched pull requests; take one's worktree, refs and draft back
  writes [list] [--json]         edits Jig committed in its own tree that have not landed
  writes ship <target> [--json]  carry one as far as agent.git allows; at merge, merge it
                                 once CI passed (<target> is spec:<id> or knowledge)
  refresh [--forge] [--json]     fetch origin and fast-forward the base branch, never
                                 moving your checkout or touching your changes;
                                 --forge: read the pull requests' state, checks and
                                 review from the forge into the forge cache; fetches
                                 nothing, moves nothing
  checkout base [--from <branch>] [--json]
                                 this checkout stands on a finished task's branch: go back
                                 to the base branch, never over changes or while work is
                                 going on here; --from refuses unless it is that branch
  checkout task <id>             put this checkout back on a started task's branch, after a
                                 pause for one; never over changed or untracked files,
                                 while another task or jig verify is going on here, or
                                 out of another task's worktree
  staging ack [--dry-run] [--expect <n>]
                                 on the staging flow, mark your own commits on the staging
                                 branch that no task holds as known, so jig status names
                                 only new ones; --dry-run lists them, --expect refuses
                                 unless they are <n>
  housekeeping [--dry-run] [--verbose]  reconcile workspaces with remote state
  config set <key> <value> [...] --local [--dry-run | --revision <n>] [--json]
                                 write your own settings to .ai/config.local.yaml;
                                 local keys only, values checked, never .ai/config.yaml;
                                 --json answers with each key's new state
  config unset <key> [...] --local [--dry-run | --revision <n>] [--json]
                                 remove keys from .ai/config.local.yaml, including
                                 ones no reader answers from
  config show --local            print .ai/config.local.yaml and the keys in it
                                 that no reader answers from
  config get <key>               the value in force for one key, and whether it is
                                 the default, the project's or your own; a secret
                                 is masked
  config keys [--json]           every key jig reads: its value in force, where that
                                 comes from, which file may answer for it, and what
                                 .ai/config.yaml omits; --json adds each key's kind
                                 and description, and never a secret's value
  gh <args>...                   run gh as this clone's GitHub account: github.account, else
                                 the one account that may push here; gh's active account is
                                 never switched
  notify setup                   in your own terminal: ask for the Telegram bot token
                                 (hidden) and chat id, write them, send a test message
  notify test                    send one Telegram test message now, as autopilot would
  monitor [<task-id>] [--steps <n>] [--view panels|track|columns]
                                 a live screen of what Jig and the agent it
                                 started are doing now; it only reads. Keys
                                 1, 2, 3 change the view, q closes it. Not at
                                 a terminal: prints it once
  measure                        knowledge quality, process weight, change size
  metrics [--task <id>] [--since <day>] [--json]
                                 what tasks cost: stage time, waiting for a person, tokens and
                                 their price estimate, review rounds, findings; from the extract
                                 journal and live workspaces, nothing written
  doctor                         check the local environment jig runs in
  self-update                    move the global framework checkout to the newest release
  version [--json]               print version (--json: with the newest release)
`;

/** The commands the dispatcher runs under `json_run`: `--json` anywhere among their words is the envelope. */
const ENVELOPE_COMMANDS: readonly string[] = ["queue", "status", "upgrade", "knowledge", "writes", "refresh", "checkout", "metrics"];

/**
 * Whether this command line is answered in the `json_run` envelope: the ONE place that decides it, and the one to edit
 * for a new `--json` command. `version` answers it only as its single argument (`version --json x` and `version x --json`
 * are plain refusals); the commands in ENVELOPE_COMMANDS answer it anywhere among their words. Every other command
 * refuses the word in plain text in its own parser, as bash does: `config`, `spec`, `task` and `pr` decide their own
 * `--json` and print their own envelope before this is asked, and `gh`, `staging`, `housekeeping`, `verify`, `doctor`,
 * `measure`, `monitor`, `context`, `init`, `notify`, `self-update`, `help` and an unknown command have none.
 */
function answersJsonEnvelope(cmd: string, rest: readonly string[]): boolean {
  if (cmd === "version" || cmd === "--version") return rest.length === 1 && rest[0] === "--json";
  return ENVELOPE_COMMANDS.includes(cmd) && rest.includes("--json");
}

/**
 * The dispatcher's `jig_now_check`: a malformed JIG_NOW is refused once, before any command. It is not looked at when
 * `--json` is among the words, unless the command answers it (then the envelope carries the refusal).
 */
function checkClock(opts: RunOpts, rest: readonly string[], envelope = false): void {
  if (envelope || !rest.includes("--json")) checkJigNow(opts.env);
}

/** The context every command starts from, rooted at the working directory. */
function startCtx(opts: RunOpts): Ctx {
  return { root: opts.cwd, exec: opts.exec ?? realExec, clock: systemClock(opts.env), env: opts.env };
}

/** The `json_run` envelope around data (a JSON text without its trailing newline). */
function dataEnvelope(revision: number, at: string, data: string): string {
  return `{"schema":1,"revision":${revision},"generated_at":"${at}","data":${data}}\n`;
}

/** The `json_run` envelope around a refusal. */
function errorEnvelopeAt(revision: number, at: string, code: string, message: string): string {
  return `{"schema":1,"revision":${revision},"generated_at":"${at}","error":{"code":"${code}","message":${jsonQuote(message)}}}\n`;
}

function usage(opts: RunOpts): string {
  const lib = findScriptsLib(opts.entryDir);
  const declared = (lib === undefined ? undefined : loadedVersion(paths.dirname(lib))) ?? opts.bakedVersion ?? "";
  return `jig ${declared} — deterministic mechanics for agent-driven SDLC\n${USAGE_BODY}`;
}

/** What `jig version` prints after `jig `: the version of the framework this process runs from. */
async function installedVersion(opts: RunOpts): Promise<string> {
  const ctx = startCtx(opts);
  const lib = findScriptsLib(opts.entryDir);
  let v: string | undefined;
  if (lib !== undefined) v = await jigVersion(ctx, lib);
  else v = opts.bakedVersion;
  if (v === undefined || v === "") throw new JigError("failed", "cannot tell the version: the framework's scripts/VERSION was not found");
  return v;
}

async function versionLine(opts: RunOpts, args: readonly string[]): Promise<string> {
  if (args.length > 0) throw new JigError("failed", `version: unknown option: ${args[0]}`);
  return `jig ${await installedVersion(opts)}\n`;
}

function envelopeError(env: Env, revision: number, err: JigError): string {
  return errorEnvelopeAt(revision, nowUtc(systemClock(env)), err.code, err.message);
}

/** The framework's key lists and the base context of a command line; `root` is the repository holding it, when there is one. */
async function baseContext(opts: RunOpts): Promise<{ base: Ctx; root: string | undefined; lib: string | undefined; keys: LocalKeyLists }> {
  const lib = findScriptsLib(opts.entryDir);
  const keys = KEY_LISTS;
  const base = startCtx(opts);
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
 * The project `jig monitor` watches: the main checkout of the clone, where the tasks and the records of every worktree are. No
 * checkout is recorded.
 */
async function watchedProject(opts: RunOpts): Promise<JigCtx> {
  const { base, root, lib, keys } = await baseContext(opts);
  if (root === undefined) throw new JigError("not-a-repository", "not inside a git repository");
  if (!isInitialised(root)) throw new JigError("not-initialised", "project is not initialised; run: jig init");
  const main = cloneRoot(root);
  return { ...base, root: isInitialised(main) ? main : root, keys, lib };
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
  if (failure === undefined) {
    const body = data.replace(/\n+$/, "");
    if (body !== "") {
      opts.io.out(dataEnvelope(revision, at, body));
      return 0;
    }
    failure = { code: "failed", message: "printed no data" };
  }
  opts.io.out(errorEnvelopeAt(revision, at, failure.code, failure.message));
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
      opts.io.out(dataEnvelope(revision, at, data));
      return 0;
    }
    failure = { code: "failed", message: "printed no data" };
  }
  opts.io.out(errorEnvelopeAt(revision, at, failure.code, failure.message));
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

/** The command line's repository, if any, for a hook's run: no checkout recorded, whatever it is. */
async function hookLoose(opts: RunOpts): Promise<LooseProject> {
  const { base, root, lib, keys } = await baseContext(opts);
  return { base, root, keys, lib, initialised: root !== undefined && isInitialised(root) };
}

/** A hook's runtime JSON: stdin when it is not a terminal, else nothing; nothing when it cannot be read. */
async function hookPayload(opts: RunOpts): Promise<string> {
  try {
    return opts.stdinTerminal === undefined && opts.stdin !== undefined ? await opts.stdin() : "";
  } catch {
    return "";
  }
}

/**
 * Runs one command line; returns the exit status. The status page's redraws the command asked for are drawn when it
 * ended (core/status/status.ts, `pageEnd`), in the repository it ran in.
 */
export async function run(given: RunOpts): Promise<number> {
  // One executor for the whole run, which remembers git's and the forge's answers to reads while nothing changed (core/exec.ts runExec).
  const opts: RunOpts = { ...given, exec: runExec(given.exec ?? realExec) };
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

/** The line a command's stderr names its refusal by: the last `jig: error:` one, else the first that is no warning. */
function refusalLine(said: string): string {
  const lines = said.split("\n").filter((l) => l !== "");
  const named = [...lines].reverse().find((l) => l.startsWith("jig: error: "));
  if (named !== undefined) return named.slice("jig: error: ".length);
  return lines.find((l) => !/^(jig: )?warning/i.test(l)) ?? "";
}

/** A red `jig verify`, recorded for the task whose branch is checked out here when its run is on. Never throws. */
async function recordRed(ctx: JigCtx, output: string): Promise<void> {
  try {
    // Cheap first: no run is on in most clones, and then nothing is asked of git.
    if (!taskIdsWithState(ctx).some((id) => readStateValue(ctx, id, "autopilot") === "on")) return;
    const t = await currentTask(ctx);
    if (t.kind === "one") await noteRed(ctx, t.id, output);
  } catch {
    // As above.
  }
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
      checkClock(opts, rest);
      const ctx = await projectContext(opts, ["verify", ...rest]);
      let said = "";
      const seen: Io = {
        ...io,
        out: (t) => {
          said += t;
          io.out(t);
        },
        err: (t) => {
          said += t;
          io.err(t);
        },
      };
      const from = ctx.clock.epoch();
      let waited: number | undefined;
      let tests: Counts | undefined;
      const rc = await runVerify(
        ctx,
        rest,
        opts.stdin ?? (() => Promise.resolve("")),
        seen,
        (s) => {
          waited = s;
        },
        (c) => {
          tests = c;
        },
      );
      const to = ctx.clock.epoch();
      if (rc !== 0) await recordRed(ctx, said);
      await noteVerify(ctx, rest, rc, said);
      // The run's clone lock was given back when `runVerify` returned, so writing the store holds nobody up.
      await recordVerifyRun(ctx, { args: rest, code: rc, from, to, waited, tests });
      return rc;
    } catch (e) {
      const err = e instanceof JigError ? e : new JigError("failed", e instanceof Error ? e.message : String(e));
      io.err(`jig: error: ${err.message}\n`);
      return 1;
    }
  }
  // `jig monitor` only reads: it leaves no record of itself in the checkout, unlike a command that works on a task.
  if (cmd === "monitor") {
    try {
      return await runMonitor({ args: rest, project: () => watchedProject(opts), io, stdoutTerminal: opts.stdoutTerminal === true, screen: opts.screen });
    } catch (e) {
      const err = e instanceof JigError ? e : new JigError("failed", e instanceof Error ? e.message : String(e));
      io.err(`jig: error: ${err.message}\n`);
      return 1;
    }
  }
  // `jig doctor` and `jig measure` take no argument at all, `--json` included: refused in plain text.
  if (cmd === "doctor" || cmd === "measure") {
    try {
      checkClock(opts, rest);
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
    let project: (() => Promise<JigCtx>) | undefined;
    try {
      project = await lateProject(opts, ["task", ...rest]);
      // `task current` and `task list` are what a session orients itself with: the moved-HEAD notice comes first.
      if (rest[0] === "current" || rest[0] === "list") {
        const ctx = await project().catch(() => undefined);
        if (ctx !== undefined) await checkoutNotice(ctx, ["task", ...rest], (t) => io.err(t));
      }
      const revision = rest.includes("--json") ? await revisionAt({ exec: opts.exec ?? realExec }, opts.cwd) : 0;
      const stdin = opts.stdin ?? (() => Promise.resolve(""));
      const stdinBytes = opts.stdinBytes ?? (async () => Buffer.from(await stdin(), "utf8"));
      // What the command prints on stderr is kept for its first line: the refusal a run's loop record names.
      let said = "";
      const seen: Io = {
        ...io,
        err: (t) => {
          said += t;
          io.err(t);
        },
      };
      const rc = await runTask(rest, opts.env, revision, project, seen, stdin, opts.cwd, stdinBytes);
      // Exit 3 and 4 are states (a stop at a level, a pause, a wait), not refusals: only 1 and 2 are kept.
      if ((rc === 1 || rc === 2) && said !== "") await recordRefusal(project, rest, "failed", refusalLine(said), (t) => io.err(t));
      return rc;
    } catch (e) {
      const err = e instanceof JigError ? e : new JigError("failed", e instanceof Error ? e.message : String(e));
      io.err(`jig: error: ${err.message}\n`);
      await recordRefusal(project, rest, err.code, err.message, (t) => io.err(t));
      return 1;
    }
  }
  // `jig pr` decides its own `--json` (only `reviewers` answers it) and prints its own envelope; `jig staging` has none.
  // Only the commands that answer `--json` give an envelope; every other command refuses the word in plain text, in its
  // own parser, as bash does. `jig version` answers it only as its one argument.
  const json = answersJsonEnvelope(cmd, rest);
  // `revision` is the clone's write counter (schemas/json.md). Like json_run, read it before the
  // command runs, never after; 0 when `cwd` is not in a repository (or git cannot say).
  const revision = json && cmd !== "version" && cmd !== "--version" ? await revisionAt({ exec: opts.exec ?? realExec }, opts.cwd) : 0;
  try {
    checkClock(opts, rest, json);
    switch (cmd) {
      case "help":
      case "-h":
      case "--help":
        io.out(usage(opts));
        return 0;
      case "version":
      case "--version":
        if (json) {
          const v = await installedVersion(opts);
          const ctx = startCtx(opts);
          io.out(dataEnvelope(0, nowUtc(ctx.clock), (await versionJson(ctx, v)).replace(/\n+$/, "")));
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
        io.out(dataEnvelope(revision, nowUtc(systemClock(opts.env)), data));
        return 0;
      }
      case "metrics": {
        const project = await lateProject(opts, ["metrics", ...rest]);
        const out = await runMetrics(rest.filter((a) => a !== "--json"), json, project);
        if (!json) {
          io.out(out);
          return 0;
        }
        io.out(dataEnvelope(revision, nowUtc(systemClock(opts.env)), out));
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
        io.out(dataEnvelope(revision, nowUtc(systemClock(opts.env)), data));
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
        await notifyHook(await hookLoose(opts), rest, await hookPayload(opts));
        return 0;
      }
      case SESSION_HOOK: {
        // scripts/jig-session-hook's run, detached by the hook: it prints nothing, always exits 0, and records no checkout
        // unless housekeeping is due and runs (core/housekeeping/session-hook.ts). No baseContext: its git call would
        // put git on the idle path, which reads files only (ADR-0038).
        const lib = findScriptsLib(opts.entryDir);
        await sessionHook(startCtx(opts), KEY_LISTS, lib);
        return 0;
      }
      case SESSION_END_HOOK: {
        // scripts/jig-session-end-hook's run, the runtime's JSON on stdin: it prints nothing, always exits 0, and records
        // no checkout, which would take its own marks off again (core/checkout/end.ts).
        await sessionEndHook(await hookLoose(opts), await hookPayload(opts));
        return 0;
      }
      case CHECK_HOOK: {
        // scripts/jig-check-hook's run, the runtime's JSON on stdin: the one hook that answers. Status 2 with the findings of
        // the project's own checks on stderr (and the knowledge of a first edit after them), which the runtime shows the agent
        // as a break; status 0 with that knowledge as the runtime's `additionalContext` JSON on stdout, which it shows as context;
        // status 0 and nothing else, whatever goes wrong. It records no checkout (core/editcheck/hook.ts).
        const verdict = await checkOnEdit(await hookLoose(opts), await hookPayload(opts));
        if (verdict.code !== 0) io.err(verdict.message);
        else if (verdict.stdout !== undefined) io.out(verdict.stdout);
        return verdict.code;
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
      case "checkout":
      case "refresh": {
        // `json_run` over the whole command: the envelope, its code and the producer's stderr are runOwnTree's.
        const project = await lateProject(opts, [cmd, ...rest]);
        return await runOwnTree(cmd, rest, revision, opts.env, project, io);
      }
      default:
        io.err(usage(opts));
        throw new JigError("failed", `unknown command: ${cmd}`);
    }
  } catch (e) {
    const err = e instanceof JigError ? e : new JigError("failed", e instanceof Error ? e.message : String(e));
    // A knowledge read that takes `--json` as a plain word refuses in plain text, as bash does.
    const envelope = json && (cmd !== "knowledge" || isKnowledgeJson(rest) || KNOWLEDGE_JSON_WRITES.includes(rest[0] ?? ""));
    if (envelope) {
      // `json_run` passes the producer's stderr through: the refusal is printed as a person reads it, besides the envelope.
      if (cmd === "queue" || cmd === "writes" || cmd === "refresh" || cmd === "checkout" || cmd === "status" || cmd === "metrics") io.err(`jig: error: ${err.message}\n`);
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
