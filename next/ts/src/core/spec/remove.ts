// `jig spec remove <id> [--dry-run]` (spec_remove in scripts/lib/spec.sh): take a spec out of the project — unlink its
// open tasks in this checkout and move the spec directory to trash.
//
// Tasks are found through their own `Spec:` lines, not the roadmap: the roadmap is shared and may not name a task filed
// here, while workspaces are local. Roadmap ids with no workspace here are reported, never guessed at. Workspace links
// are skipped: a workspace belongs to the checkout that filed it (ADR-0029).
//
// `--abandon-unstarted` abandons each open task here that never started (no branch or no fork point) before unlinking
// it, as `jig task abandon <id> --reason "spec <id> removed"` does; bash runs that as a nested jig, the port in this
// process, with the spec being removed named so that the abandon's `spec drop` leaves its roadmap alone.

import type { JigCtx } from "../context.ts";
import { die } from "../errors.ts";
import { taskAbandon } from "../task/abandon.ts";
import { paths } from "../os/paths.ts";
import { isDir, isFile, isReadableFile, isSymlink, makeDirs, move, physicalDir, readByteString, replaceByteString, subdirNames } from "../storage/spec.ts";
import { EM, SP } from "./awk.ts";
import { trashDest } from "./draft.ts";
import type { SpecOut } from "./out.ts";
import { AI_DIR, specsDir, validId } from "./project.ts";
import { awkLines } from "./roadmap.ts";
import { raise } from "./start.ts";
import { taskLink, taskState } from "./task.ts";
import { withEpicHint } from "./onepic.ts";

const RE_OPEN = new RegExp(`^${SP}*[-*]${SP}+\\[ \\]`);
const RE_OPEN_LEAD = new RegExp(`^${SP}*[-*]${SP}+\\[ \\]${SP}*`);
const RE_FILED = new RegExp(`^\`[A-Za-z0-9._-]+\`${SP}+(${EM}|-|--)${SP}`);
const SPEC_LINE = ".ai/specs/";

/** `jig_roadmap_open_ids`: the task ids named by the unchecked items of a roadmap, each once, in order. */
function openIds(roadmap: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of awkLines(roadmap)) {
    if (!RE_OPEN.test(line)) continue;
    const text = line.replace(RE_OPEN_LEAD, "");
    if (!RE_FILED.test(text)) continue;
    const id = text.slice(1).replace(/`[\s\S]*$/, "");
    // The same grammar as jig_valid_id: no leading dot or dash.
    if (id.startsWith(".") || id.startsWith("-")) continue;
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/** The spec id a `Spec: .ai/specs/<id>/…` line names (up to its first slash), or undefined for another line. */
function specLineId(line: string): string | undefined {
  if (!line.startsWith(`Spec: ${SPEC_LINE}`)) return undefined;
  const rest = line.slice(`Spec: ${SPEC_LINE}`.length);
  const slash = rest.indexOf("/");
  return slash < 0 ? rest : rest.slice(0, slash);
}

/** `spec_links_to <task.md> <spec-id>`: whether any `Spec:` line names exactly <spec-id>. */
function linksTo(text: string, sid: string): boolean {
  return awkLines(text).some((l) => specLineId(l) === sid);
}

/** `spec_unlink_task <task.md> <spec-id>`: drop the task's `Spec:` lines that link to <spec-id>, and nothing else. */
function unlinkTask(ctx: JigCtx, file: string, sid: string, out: SpecOut): boolean {
  const text = readByteString(file);
  if (text === undefined) return false;
  const kept = awkLines(text).filter((l) => specLineId(l) !== sid);
  if (!replaceByteString(file, kept.length === 0 ? "" : `${kept.join("\n")}\n`, `${file}.tmp.${process.pid}`)) return false;
  raise(ctx, out);
  return true;
}

function warn(out: SpecOut, msg: string): void {
  out.err(`jig: warning: ${msg}\n`);
}

/**
 * `JIG_INTERNAL_SPEC_REMOVING=<sid> jig task abandon <tid> --reason "spec <sid> removed" >/dev/null`: its standard output
 * is dropped, its standard error is the command's; a refusal stops the removal before the spec moves.
 */
async function abandonTask(ctx: JigCtx, sid: string, tid: string, out: SpecOut): Promise<void> {
  const nested: JigCtx = { ...ctx, env: { ...ctx.env, JIG_INTERNAL_SPEC_REMOVING: sid } };
  try {
    await taskAbandon(nested, [tid, "--reason", `spec ${sid} removed`], (t) => out.err(t));
  } catch (e) {
    out.err(`jig: error: ${e instanceof Error ? e.message : String(e)}\n`);
    throw die(`spec remove: could not abandon ${tid}; the spec was not moved`);
  }
}

/** `spec_remove <args>`. */
export async function specRemove(init: () => Promise<JigCtx>, args: readonly string[], out: SpecOut): Promise<void> {
  let sid = "";
  let dry = false;
  let abandon = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--dry-run") dry = true;
    else if (a === "--abandon-unstarted") abandon = true;
    else if (a.startsWith("-")) throw die(`spec remove: unknown argument: ${a}`);
    else {
      if (sid !== "") throw die(`spec remove: unexpected argument: ${a}`);
      sid = a;
    }
  }
  if (sid === "") throw die("spec remove: missing spec id (usage: jig spec remove <id> [--dry-run] [--abandon-unstarted])");
  if (!validId(sid)) throw die(`spec remove: invalid spec id: ${sid}`);
  const ctx = await init();

  const root = specsDir(ctx.root);
  const dir = paths.join(root, sid);
  if (!isDir(dir)) throw die(await withEpicHint(ctx, sid, `spec remove: no such spec: ${AI_DIR}/specs/${sid}`));
  const expect = physicalDir(root);
  if (expect === undefined) throw die(`spec remove: cannot resolve ${AI_DIR}/specs`);
  const real = physicalDir(dir);
  if (real === undefined) throw die(`spec remove: cannot resolve ${AI_DIR}/specs/${sid}`);
  if (!real.startsWith(`${expect}/`)) throw die(`spec remove: refusing to move a path outside ${AI_DIR}/specs: ${real}`);

  // Collect every decision before changing anything. A checkout whose task directory is itself a link owns none of the
  // tasks under it: the link leads into the checkout that filed them. A link above the tasks directory leads outside
  // the same way, and the directory must physically be this checkout's own.
  const tasksRoot = paths.join(ctx.root, AI_DIR, "workspace", "tasks");
  let borrowed = false;
  if (!isSymlink(tasksRoot) && isDir(tasksRoot) && (physicalDir(tasksRoot) ?? "") !== `${physicalDir(ctx.root) ?? ""}/${AI_DIR}/workspace/tasks`) {
    borrowed = true;
    warn(out, `spec remove: ${AI_DIR}/workspace/tasks is not inside this checkout, so no task is unlinked here; run it in the checkout that owns them`);
  } else if (isSymlink(tasksRoot)) {
    borrowed = true;
    warn(out, "spec remove: this checkout borrows its task workspaces, so no task is unlinked here; run it in the checkout that owns them");
  }
  const plan: Array<[string, string, string]> = [];
  const localIds = new Set<string>();
  if (!borrowed) {
    for (const tid of subdirNames(tasksRoot)) {
      const d = paths.join(tasksRoot, tid);
      if (isSymlink(d)) continue;
      if (!validId(tid)) continue;
      localIds.add(tid);
      const taskMd = paths.join(d, "task.md");
      if (!isFile(taskMd)) continue;
      const text = isReadableFile(taskMd) ? readByteString(taskMd) : undefined;
      const link = taskLink(text);
      if (link.kind === "conflict") {
        // A task that links to two specs cannot be unlinked by guessing which line is meant; it is left alone and named
        // when one of them is this spec.
        if (text !== undefined && linksTo(text, sid)) plan.push(["conflict", tid, ""]);
        continue;
      }
      if (link.id !== sid) continue;
      const st = taskState(d, "status");
      if (st === "consolidated" || st === "abandoned" || st === "archived") {
        plan.push(["keep", tid, st]);
        continue;
      }
      // Abandon comes before unlink: the `Spec:` line is what finds the task, so a failed abandon can be retried.
      if (abandon && (taskState(d, "branch") === "" || taskState(d, "base_commit") === "")) plan.push(["abandon", tid, ""]);
      plan.push(["unlink", tid, ""]);
    }
  }
  const roadmap = paths.join(dir, "roadmap.md");
  if (isFile(roadmap)) {
    for (const tid of openIds(readByteString(roadmap) ?? "")) if (!localIds.has(tid)) plan.push(["elsewhere", tid, ""]);
  }

  const dest = trashDest(ctx.root, ctx.clock, `spec-${sid}`);
  const relDest = dest.startsWith(`${ctx.root}/`) ? dest.slice(ctx.root.length + 1) : dest;

  for (const [action, tid, rest] of plan) {
    switch (action) {
      case "unlink":
        if (dry) {
          out.out(`would-unlink   ${tid}\n`);
          break;
        }
        if (!unlinkTask(ctx, paths.join(tasksRoot, tid, "task.md"), sid, out)) {
          throw die(`spec remove: could not unlink ${tid}; nothing else was changed after it`);
        }
        out.out(`unlinked       ${tid}\n`);
        break;
      case "abandon":
        if (dry) {
          out.out(`would-abandon  ${tid} (not started)\n`);
          break;
        }
        await abandonTask(ctx, sid, tid, out);
        out.out(`abandoned      ${tid} (not started)\n`);
        break;
      case "keep":
        out.out(`kept           ${tid} (${rest})\n`);
        break;
      case "conflict":
        out.out(`kept           ${tid} (links to more than one spec)\n`);
        break;
      default:
        out.out(`not-here       ${tid} (named in the roadmap, no workspace in this checkout)\n`);
    }
  }

  if (dry) {
    out.out(`would-move     ${AI_DIR}/specs/${sid} -> ${relDest}\n`);
    return;
  }
  const parent = paths.dirname(dest);
  if (!makeDirs(parent)) throw die(`spec remove: cannot create ${paths.dirname(relDest)}`);
  if (!move(dir, dest)) throw die(`spec remove: could not move ${AI_DIR}/specs/${sid} to ${relDest}`);
  raise(ctx, out);
  out.out(`moved          ${AI_DIR}/specs/${sid} -> ${relDest}\n`);
}
