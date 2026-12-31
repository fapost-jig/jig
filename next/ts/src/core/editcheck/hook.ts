// The runtime's edit hook (scripts/jig-check-hook): after the agent edits a file, the project's own fast checks of that file
// run and what they find goes back to the agent in the same turn (adr-20261216-a-check-on-every-edit-reports-to-the-agent).
// Claude Code's `PostToolUse` on `Edit|Write|MultiEdit` and Codex's on `apply_patch` hand the payload on stdin; exit status 2
// with the findings on stderr is what both show to the model.
//
// What the other hooks never do, this one does: it waits for its work and answers. Everything else is theirs — it records no
// checkout, and any trouble of its own (no Node tool, no configuration, an unreadable payload, a check that cannot start) is
// silence and status 0, so that only a real finding of a project's own check, or the knowledge of a file, reaches the agent.
//
// Two jobs, independent of each other (adr-20261217-the-edit-hook-hands-a-files-knowledge-once-a-session). The checks:
// silent for a file outside the project, Jig's own state and documentation, a file git ignores or that is gone, a stack the
// hook does not know, and a check that was stopped at its limit within the last day. They run where `jig verify` would run
// them (its own placement, core/verify/runenv.ts, kept for ten minutes: core/editcheck/placement.ts; running the host's
// tools by guess is ruled out by adr-20261001-checks-run-where-the-project-runs): on this machine, or behind a prefix that
// can start nothing, inside a guard script whose markers are all that is read (core/editcheck/container.ts); silent where
// verify would refuse, and behind any other prefix. What is stopped at the limit there is ended by its token, the hook's
// own alone (core/verify/runenv.ts `Sweeper`). And the
// knowledge: at the first edit of a file in a session, the rows `jig context --no-task --files <file>` gives for it, once per
// document per session (core/editcheck/context.ts); documentation is handed its rules too, and the placement and the checks
// have no say. With no finding it goes to stdout at status 0, as the runtime's `additionalContext`; with one it follows the
// findings on stderr at status 2. A failure of either job leaves the other's answer as it is.

import { createHash } from "node:crypto";
import type { JigCtx, LooseProject } from "../context.ts";
import { onStop, ownPid, runBoundedTool, runInEnvironment } from "../exec.ts";
import { hookProject } from "../hooks.ts";
import { paths } from "../os/paths.ts";
import type { PathRules } from "../os/paths.ts";
import { runtimeDir } from "../storage/checkout.ts";
import * as vfs from "../storage/verify-files.ts";
import { prefixWords, realRunEnvIo, runToken, Sweeper } from "../verify/runenv.ts";
import { guardArgs, outcomeOf, shownPrefix } from "./container.ts";
import type { Outcome as Guarded } from "./container.ts";
import { contextJson, handOut, ignored, sessionKeyOf } from "./context.ts";
import type { Handout } from "./context.ts";
import { onlyFile } from "./filter.ts";
import type { Moved } from "./filter.ts";
import { isSlow, rememberSlow } from "./memory.ts";
import { boundedIo, placementOf, silencePlacement } from "./placement.ts";
import type { Resolver } from "./placement.ts";
import { editedFiles } from "./payload.ts";
import { isDocument, planChecks } from "./plan.ts";
import type { Check } from "./plan.ts";

/** The hidden word scripts/jig-check-hook runs the port with (through scripts/jig); never typed by a person. */
export const CHECK_HOOK = "__check-hook";

/** How long one check may run before it is stopped with its whole process tree: past it the check is silent and is remembered. */
export const CHECK_SECONDS = 15;
/** How long the sweep of what a stopped check left in the environment may take. */
const SWEEP_SECONDS = 5;
/** What the message keeps of one check's output, and of all of it. */
export const MAX_LINES = 40;
export const MAX_CHARS = 8000;
/** The most files of one edit that are looked at; a patch that touches more is not an edit one check run is meant for. */
const MAX_FILES = 8;

/**
 * What the hook answers: the exit status the runtime reads (0, or 2 with the findings), the text for stderr (the findings, and at
 * the first edit of a file the knowledge handed with them), and for status 0 what the first edit of a file is handed on stdout,
 * the JSON the runtime shows the model as context (core/editcheck/context.ts). `stdout` is absent when there is none.
 */
export interface CheckVerdict {
  readonly code: 0 | 2;
  readonly message: string;
  readonly stdout?: string;
}

const SILENT: CheckVerdict = { code: 0, message: "" };

/** How one check of one file ended. */
type Outcome = { readonly kind: "pass" | "silent" | "slow" } | { readonly kind: "fail"; readonly output: string };

/** The files of the edit the hook looks at: inside the project, code, existing, not ignored. */
async function candidates(ctx: JigCtx, files: readonly string[], rules: PathRules): Promise<string[]> {
  const out: string[] = [];
  for (const file of files.slice(0, MAX_FILES)) {
    const rel = rules.relTo(ctx.root, file);
    if (rel === undefined || rel === "" || isDocument(ctx.root, file, rules) || !vfs.isFile(file)) continue;
    if (await ignored(ctx, rel)) continue;
    out.push(file);
  }
  return out;
}

/** The output of a check as the message keeps it: at most MAX_LINES lines, the rest counted. */
function capLines(output: string): string {
  const lines = output.replace(/\s+$/, "").split("\n");
  if (lines.length <= MAX_LINES) return lines.join("\n");
  return `${lines.slice(0, MAX_LINES).join("\n")}\n... (${lines.length - MAX_LINES} more lines)`;
}

/** What one run of a tool gave: its status and output, stopped at the limit, or nothing to say. `moved` for a run in an environment. */
interface Ran {
  readonly code: number | "timeout" | "silent";
  readonly output: string;
  readonly moved?: Moved;
}

/** What one check's run came to, for one file. `result` is shared by the files of one edit that ask the same project-wide check. */
function judge(check: Check, result: Ran, file: string, rules: PathRules): Outcome {
  if (result.code === "timeout") return { kind: "slow" };
  if (result.code === "silent") return { kind: "silent" };
  if (result.code === 0) return { kind: "pass" };
  // 127: the tool cannot be started; 128 and above: it was killed. Neither is a finding. In an environment 125 is a file
  // that differs there, and 126 a tool that cannot be run.
  if (result.code === 127 || result.code >= 128 || (result.moved !== undefined && (result.code === 125 || result.code === 126)) || !check.fails(result.code)) return { kind: "silent" };
  if (check.filter === undefined) return { kind: "fail", output: result.output };
  // A whole-project check failed: it counts only where it has a diagnostic of this file.
  const output = onlyFile(check.filter, result.output, check.dir, file, rules, result.moved);
  return output.trim() === "" ? { kind: "pass" } : { kind: "fail", output };
}

/** A run in the environment as `judge` reads it: only a run that began and ended has an answer. */
function ranThere(read: Guarded, root: string): Ran {
  if (read.kind === "slow") return { code: "timeout", output: "" };
  if (read.kind !== "answered") return { code: "silent", output: "" };
  return { code: read.code, output: read.text, moved: { container: read.cwd, root } };
}

/**
 * The environment of one edit: the words of its prefix, the run's token, the `[sha256, path]` of every edited file for the
 * guard to compare, and the sweep of this run's own processes there. Every program is found on the hook's own PATH.
 */
function environmentOf(ctx: JigCtx, exec: string, files: readonly string[], rules: PathRules) {
  const words = prefixWords(exec);
  const token = runToken(ctx, ownPid());
  const path = ctx.env["PATH"];
  const hashes = files.map((f) => [createHash("sha256").update(vfs.readBytes(f) ?? Buffer.alloc(0)).digest("hex"), rules.relTo(ctx.root, f) ?? f] as const);
  const sweep = async (): Promise<void> => {
    try {
      const io = boundedIo({ ...realRunEnvIo(ctx), environment: runInEnvironment }, SWEEP_SECONDS, path).io;
      await new Sweeper(io, ctx, { exec, where: exec, path: "", refusal: "" }, () => undefined).end(token);
    } catch {
      // What is left is a dead run's: the next `jig verify` ends it.
    }
  };
  return { words, token, path, hashes, sweep };
}

/**
 * The message of the checks of every edited file, in parallel, each stopped at CHECK_SECONDS: the findings of a check in an
 * edited file, or "" for silence, whatever went wrong. The placement is asked first: it says whether the checks run on this
 * machine, in an environment, or not at all.
 */
async function findingsOf(ctx: JigCtx, project: LooseProject, payload: string, rules: PathRules, seconds: number, stops: typeof onStop, resolve?: Resolver): Promise<string> {
  try {
    const now = ctx.clock.epoch();
    const where = await placementOf(ctx, now, resolve);
    if (where.silent) return "";
    // `run.path` and Herd: the directory goes first on PATH for every tool the hook looks for or starts, as verify does.
    const hostPath = ctx.env["PATH"] ?? "";
    const toolPath = where.path === "" ? undefined : `${where.path}${paths.delimiter}${hostPath}`;
    const tools = toolPath === undefined ? ctx : { ...ctx, env: { ...ctx.env, PATH: toolPath } };
    const files = await candidates(ctx, editedFiles(payload, project.base.root, rules), rules);
    const inEnvironment = where.exec !== undefined;
    // A check is remembered as slow apart from the same one on this machine.
    const memoryId = (check: Check): string => (inEnvironment ? `${check.id}@environment` : check.id);
    const work: Array<{ file: string; check: Check }> = [];
    for (const file of files) {
      for (const check of planChecks(tools, file, rules, inEnvironment)) if (!isSlow(ctx, memoryId(check), check.dir, now)) work.push({ file, check });
    }
    if (work.length === 0) return "";
    vfs.makeDirs(runtimeDir(ctx));
    const there = where.exec === undefined ? undefined : environmentOf(ctx, where.exec, files, rules);
    let stoppedThere = false;
    let unanswered = false;
    const bounded = { tmpDir: runtimeDir(ctx), seconds };
    const runHere = async (check: Check): Promise<Ran> => {
      const r = await runBoundedTool(check.exe, check.args, { ...bounded, cwd: check.dir, env: { NO_COLOR: "1", FORCE_COLOR: "0", ...(toolPath === undefined ? {} : { PATH: toolPath }) } });
      return { code: r.code, output: r.output.toString("utf8") };
    };
    // The client always starts at the project's root, whichever package the check is of: that is whose compose file it reads.
    const runThere = async (check: Check, env: NonNullable<typeof there>): Promise<Ran> => {
      const guarded = guardArgs({ token: env.token, dir: rules.relTo(ctx.root, check.dir) || ".", files: env.hashes, tools: check.candidates ?? [check.exe], args: check.args });
      const r = await runBoundedTool(env.words[0] as string, [...env.words.slice(1), ...guarded], { ...bounded, cwd: ctx.root, env: env.path === undefined ? {} : { PATH: env.path } });
      const read = outcomeOf(r.code, r.output.toString("utf8"), env.token);
      if (r.code === "timeout") stoppedThere = true;
      if (read.kind === "unanswered") unanswered = true;
      return ranThere(read, ctx.root);
    };
    // A project-wide check asked for by several files of one edit runs once.
    const runs = new Map<string, Promise<Ran>>();
    const start = (check: Check): Promise<Ran> => {
      const key = [check.exe, check.dir, ...check.args].join("\0");
      let run = runs.get(key);
      if (run === undefined) {
        run = there === undefined ? runHere(check) : runThere(check, there);
        runs.set(key, run);
      }
      return run;
    };
    // Told to stop, the hook starts the sweep at once and does not wait: each check's own supervisor ends the process then.
    const undo = there === undefined ? undefined : stops(async () => {}, () => void there.sweep());
    let outcomes: Outcome[];
    try {
      outcomes = await Promise.all(work.map(async ({ file, check }): Promise<Outcome> => judge(check, await start(check), file, rules)));
      if (stoppedThere) await there?.sweep();
    } finally {
      undo?.();
    }
    if (unanswered) silencePlacement(ctx, now);
    const blocks: string[] = [];
    const remembered = new Set<string>();
    work.forEach(({ file, check }, i) => {
      const outcome = outcomes[i] as Outcome;
      if (outcome.kind === "slow" && !remembered.has(`${check.id}\t${check.dir}`)) {
        remembered.add(`${check.id}\t${check.dir}`);
        rememberSlow(ctx, memoryId(check), check.dir, now);
      }
      if (outcome.kind !== "fail") return;
      const rel = rules.relTo(ctx.root, file) ?? file;
      const body = capLines(outcome.output);
      const shown = there === undefined ? check.shown : `${shownPrefix(there.words)} ${check.shown}`;
      blocks.push(`jig check-on-edit: ${rel}: ${check.id} failed (${shown})${body === "" ? "" : `\n${body}`}`);
    });
    if (blocks.length === 0) return "";
    let message = blocks.join("\n");
    if (message.length > MAX_CHARS) message = `${message.slice(0, MAX_CHARS)}\n... (output cut)`;
    return `${message}\n`;
  } catch {
    // A hook that fails is a hook that can break the session it is attached to: any trouble of its own is silence.
    return "";
  }
}

/** What the session of the payload is to be handed for the edited files; undefined for nothing, a payload with no usable session included. */
async function knowledgeOf(ctx: JigCtx, project: LooseProject, payload: string, rules: PathRules): Promise<Handout | undefined> {
  try {
    const session = sessionKeyOf(payload);
    if (session === undefined) return undefined;
    return await handOut(ctx, editedFiles(payload, project.base.root, rules), session, ctx.clock.epoch(), rules);
  } catch {
    return undefined;
  }
}

/**
 * The hook's run for `payload`: two jobs that do not depend on each other. The checks of every edited file: status 2 with a
 * message when one found something in an edited file. And the knowledge of the first edit of a file in the session
 * (core/editcheck/context.ts), wherever the checks run and whether or not they find anything: with a finding it follows the
 * findings in the message, without one it is the stdout of status 0. Status 0 and nothing otherwise, whatever went wrong. The
 * payload names the project (its `cwd`); `rules` is the host's, `seconds` the limit of one check and `resolve` the placement's
 * resolver, which a test passes another of, as `stops`, which registers what is done when the hook is told to stop.
 */
export async function checkOnEdit(project: LooseProject, payload: string, rules: PathRules = paths, seconds: number = CHECK_SECONDS, resolve?: Resolver, stops: typeof onStop = onStop): Promise<CheckVerdict> {
  try {
    const ctx = await hookProject(project, payload);
    if (ctx === undefined) return SILENT;
    const [findings, handout] = await Promise.all([findingsOf(ctx, project, payload, rules, seconds, stops, resolve), knowledgeOf(ctx, project, payload, rules)]);
    // The rows count as handed only once they are going to the agent, and only if that could be written down: a hook that cannot
    // remember would hand them again on every edit.
    const text = handout !== undefined && handout.record() ? handout.text : "";
    if (findings !== "") return { code: 2, message: `${findings}${text}` };
    if (text !== "") return { code: 0, message: "", stdout: contextJson(text) };
    return SILENT;
  } catch {
    return SILENT;
  }
}
