// The runtime's edit hook (scripts/jig-check-hook): after the agent edits a file, the project's own fast checks of that file
// run and what they find goes back to the agent in the same turn (adr-20261216-a-check-on-every-edit-reports-to-the-agent).
// Claude Code's `PostToolUse` on `Edit|Write|MultiEdit` and Codex's on `apply_patch` hand the payload on stdin; exit status 2
// with the findings on stderr is what both show to the model.
//
// What the other hooks never do, this one does: it waits for its checks and answers 2. Everything else is theirs — it records
// no checkout, and any trouble of its own (no Node tool, no configuration, an unreadable payload, a check that cannot start) is
// silence and status 0, so that only a real finding of a project's own check ever reaches the agent.
//
// Silent for: a file outside the project, Jig's own state and documentation, a file git ignores or that is gone, a stack the
// hook does not know, a project whose checks `jig verify` would run in an environment or refuse to run (its own placement,
// core/verify/runenv.ts, kept for ten minutes: core/editcheck/placement.ts; running the host's tools by guess is ruled out by
// adr-20261001-checks-run-where-the-project-runs), and a check that was stopped at its limit within the last day.

import type { JigCtx, LooseProject } from "../context.ts";
import { git, runBoundedTool } from "../exec.ts";
import { hookProject } from "../hooks.ts";
import { paths } from "../os/paths.ts";
import type { PathRules } from "../os/paths.ts";
import { runtimeDir } from "../storage/checkout.ts";
import * as vfs from "../storage/verify-files.ts";
import { onlyFile } from "./filter.ts";
import { isSlow, rememberSlow } from "./memory.ts";
import { placementOf } from "./placement.ts";
import type { Resolver } from "./placement.ts";
import { editedFiles } from "./payload.ts";
import { isDocument, planChecks } from "./plan.ts";
import type { Check } from "./plan.ts";

/** The hidden word scripts/jig-check-hook runs the port with (through scripts/jig); never typed by a person. */
export const CHECK_HOOK = "__check-hook";

/** How long one check may run before it is stopped with its whole process tree: past it the check is silent and is remembered. */
export const CHECK_SECONDS = 15;
/** What the message keeps of one check's output, and of all of it. */
export const MAX_LINES = 40;
export const MAX_CHARS = 8000;
/** The most files of one edit that are looked at; a patch that touches more is not an edit one check run is meant for. */
const MAX_FILES = 8;

/** What the hook answers: the exit status the runtime reads (0, or 2 with the findings) and the findings for stderr. */
export interface CheckVerdict {
  readonly code: 0 | 2;
  readonly message: string;
}

const SILENT: CheckVerdict = { code: 0, message: "" };

/** How one check of one file ended. */
type Outcome = { readonly kind: "pass" | "silent" | "slow" } | { readonly kind: "fail"; readonly output: string };

/** Whether git ignores the file; false when git cannot say. */
async function ignored(ctx: JigCtx, rel: string): Promise<boolean> {
  try {
    return (await git(ctx, ctx.root, ["check-ignore", "-q", "--", rel])).code === 0;
  } catch {
    return false;
  }
}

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

/** What one check's run came to, for one file. `result` is shared by the files of one edit that ask the same project-wide check. */
function judge(check: Check, result: { readonly code: number | "timeout"; readonly output: string }, file: string, rules: PathRules): Outcome {
  if (result.code === "timeout") return { kind: "slow" };
  if (result.code === 0) return { kind: "pass" };
  // 127: the tool cannot be started; 128 and above: it was killed. Neither is a finding.
  if (result.code === 127 || result.code >= 128 || !check.fails(result.code)) return { kind: "silent" };
  if (check.filter === undefined) return { kind: "fail", output: result.output };
  // A whole-project check failed: it counts only where it has a diagnostic of this file.
  const output = onlyFile(check.filter, result.output, check.dir, file, rules);
  return output.trim() === "" ? { kind: "pass" } : { kind: "fail", output };
}

/**
 * The hook's run for `payload`: the checks of every edited file, in parallel, each stopped at CHECK_SECONDS. Status 2 with a
 * message when a check found something in an edited file; status 0 and no message otherwise, whatever went wrong. The payload
 * names the project (its `cwd`); `rules` is the host's and `seconds` the limit of one check and `resolve` the placement's resolver, which a test passes another of.
 */
export async function checkOnEdit(project: LooseProject, payload: string, rules: PathRules = paths, seconds: number = CHECK_SECONDS, resolve?: Resolver): Promise<CheckVerdict> {
  try {
    const ctx = await hookProject(project, payload);
    if (ctx === undefined) return SILENT;
    const now = ctx.clock.epoch();
    const where = await placementOf(ctx, now, resolve);
    if (where.silent) return SILENT;
    // `run.path` and Herd: the directory goes first on PATH for every tool the hook looks for or starts, as verify does.
    const hostPath = ctx.env["PATH"] ?? "";
    const toolPath = where.path === "" ? undefined : `${where.path}${paths.delimiter}${hostPath}`;
    const tools = toolPath === undefined ? ctx : { ...ctx, env: { ...ctx.env, PATH: toolPath } };
    const files = await candidates(ctx, editedFiles(payload, project.base.root, rules), rules);
    const work: Array<{ file: string; check: Check }> = [];
    for (const file of files) {
      for (const check of planChecks(tools, file, rules)) if (!isSlow(ctx, check.id, check.dir, now)) work.push({ file, check });
    }
    if (work.length === 0) return SILENT;
    vfs.makeDirs(runtimeDir(ctx));
    // A project-wide check asked for by several files of one edit runs once.
    const runs = new Map<string, Promise<{ code: number | "timeout"; output: string }>>();
    const start = (check: Check): Promise<{ code: number | "timeout"; output: string }> => {
      const key = [check.exe, check.dir, ...check.args].join("\0");
      let run = runs.get(key);
      if (run === undefined) {
        run = runBoundedTool(check.exe, check.args, { cwd: check.dir, env: { NO_COLOR: "1", FORCE_COLOR: "0", ...(toolPath === undefined ? {} : { PATH: toolPath }) }, tmpDir: runtimeDir(ctx), seconds }).then((r) => ({ code: r.code, output: r.output.toString("utf8") }));
        runs.set(key, run);
      }
      return run;
    };
    const outcomes = await Promise.all(work.map(async ({ file, check }): Promise<Outcome> => judge(check, await start(check), file, rules)));
    const blocks: string[] = [];
    const remembered = new Set<string>();
    work.forEach(({ file, check }, i) => {
      const outcome = outcomes[i] as Outcome;
      if (outcome.kind === "slow" && !remembered.has(`${check.id}\t${check.dir}`)) {
        remembered.add(`${check.id}\t${check.dir}`);
        rememberSlow(ctx, check.id, check.dir, now);
      }
      if (outcome.kind !== "fail") return;
      const rel = rules.relTo(ctx.root, file) ?? file;
      const body = capLines(outcome.output);
      blocks.push(`jig check-on-edit: ${rel}: ${check.id} failed (${check.shown})${body === "" ? "" : `\n${body}`}`);
    });
    if (blocks.length === 0) return SILENT;
    let message = blocks.join("\n");
    if (message.length > MAX_CHARS) message = `${message.slice(0, MAX_CHARS)}\n... (output cut)`;
    return { code: 2, message: `${message}\n` };
  } catch {
    // A hook that fails is a hook that can break the session it is attached to: any trouble of its own is silence.
    return SILENT;
  }
}
