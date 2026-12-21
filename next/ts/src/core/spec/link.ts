// `jig spec link <spec-id> <task-id>` (spec_link, _spec_link_check, spec_link_task in scripts/lib/spec.sh): write a filed
// task's `Spec:` line under the heading of its task.md, in the phase whose roadmap items name it.

import type { JigCtx } from "../context.ts";
import { JigError, die } from "../errors.ts";
import { paths } from "../os/paths.ts";
import { isDir, isFile, isReadableFile, isSymlink, physicalDir, readByteString, replaceByteString } from "../storage/spec.ts";
import { EM, SP } from "./awk.ts";
import type { SpecOut } from "./out.ts";
import { textOf } from "./out.ts";
import { sharedIdRefusal, sharedIssueChecked } from "./issue.ts";
import type { IssueOf } from "./issue.ts";
import { AI_DIR, specsDir, validId } from "./project.ts";
import { awkLines } from "./roadmap.ts";
import { raise } from "./start.ts";
import { taskDirOf, taskLink, taskState } from "./task.ts";
import { withEpicHint } from "./onepic.ts";

const RE_HEADING = new RegExp(`^##${SP}`);
const RE_HEADING_LEAD = new RegExp(`^##${SP}+`);
const RE_PHASE = new RegExp(`^Phase${SP}+[0-9]+`);
const RE_PHASE_LEAD = new RegExp(`^Phase${SP}+`);
const RE_ITEM = new RegExp(`^${SP}*[-*]${SP}+\\[[ xX]\\]`);
const RE_ITEM_LEAD = new RegExp(`^${SP}*[-*]${SP}+\\[[ xX]\\]${SP}*`);
const RE_REST = new RegExp(`^${SP}+(${EM}|-|--)${SP}`);

/** Every phase whose items name the task, once each in order of appearance; `-` for an item above the first `## Phase` heading. */
export function phasesNaming(roadmap: string, tid: string): string[] {
  const head = `\`${tid}\``;
  const seen: string[] = [];
  let phase = "";
  for (const line of awkLines(roadmap)) {
    if (RE_HEADING.test(line)) {
      phase = "-";
      let h = line.replace(RE_HEADING_LEAD, "");
      if (RE_PHASE.test(h)) {
        h = h.replace(RE_PHASE_LEAD, "");
        phase = h.replace(/[^0-9][\s\S]*$/, "");
      }
      continue;
    }
    if (!RE_ITEM.test(line)) continue;
    const text = line.replace(RE_ITEM_LEAD, "");
    if (text.startsWith(head) && RE_REST.test(text.slice(head.length))) {
      const p = phase === "" ? "-" : phase;
      if (!seen.includes(p)) seen.push(p);
    }
  }
  return seen;
}

/** `spec_link_task`'s awk: <line> under the first `# ` heading after a blank line, or at the top when there is none. */
export function insertLink(text: string, line: string): string {
  const lines = awkLines(text);
  const at = lines.findIndex((l) => l.startsWith("# "));
  const out: string[] = [];
  if (at < 0) out.push(line, "");
  lines.forEach((l, i) => {
    out.push(l);
    if (i === at) out.push("", line);
  });
  return `${out.join("\n")}\n`;
}

export interface Checked {
  readonly tdir: string;
  readonly current: string;
}

/**
 * `_spec_link_check`: may this task be linked to this spec; the refusals of `spec link` and `spec item file`. `shared` is
 * the issue the roadmap's `Issue:` line declares ("" for none) and `issueOf` how the project reads an id's issue: a task
 * is never renamed, so one that does not carry the shared issue is refused.
 */
export function check(ctx: JigCtx, sid: string, tid: string, shared = "", issueOf?: IssueOf): Checked {
  const tasksRoot = paths.join(ctx.root, AI_DIR, "workspace", "tasks");
  if (isSymlink(tasksRoot)) {
    throw new JigError("not-linkable", "spec link: this checkout borrows its task workspaces; run it in the checkout that owns them");
  }
  const tdir = taskDirOf(ctx.root, tid);
  if (tdir === undefined) throw new JigError("usage", `spec link: invalid task id: ${tid}`);
  if (isSymlink(tdir)) throw new JigError("not-linkable", `spec link: the workspace of ${tid} is a link; run it in the checkout that owns it`);
  const taskMd = paths.join(tdir, "task.md");
  if (!isFile(taskMd)) {
    throw new JigError("not-found", `spec link: unknown task: ${tid} (no ${AI_DIR}/workspace/tasks/${tid}/task.md)`);
  }
  if (shared !== "" && issueOf !== undefined) {
    const refusal = sharedIdRefusal(sid, shared, tid, issueOf);
    if (refusal !== undefined) throw new JigError("not-linkable", `spec link: ${refusal}`);
  }
  // A link anywhere above the workspace would carry the write out of this checkout.
  const real = physicalDir(ctx.root) ?? "";
  const phys = real === "" ? "" : (physicalDir(tdir) ?? "");
  if (real === "" || phys !== paths.join(real, AI_DIR, "workspace", "tasks", tid)) {
    throw new JigError("not-linkable", `spec link: the workspace of ${tid} is not inside this checkout; run it in the checkout that owns it`);
  }
  const st = taskState(tdir, "status");
  if (st === "consolidated" || st === "abandoned" || st === "archived") {
    throw new JigError("not-linkable", `spec link: ${tid} is ${st}; only a live task is linked`);
  }
  const link = taskLink(isReadableFile(taskMd) ? readByteString(taskMd) : undefined);
  if (link.kind === "conflict") throw new JigError("not-linkable", `spec link: ${tid} links to more than one spec in its task.md`);
  if (link.id === sid) return { tdir, current: link.id };
  if (link.id !== "") throw new JigError("not-linkable", `spec link: ${tid} is linked to spec ${link.id}; unlink it there first`);
  const branch = taskState(tdir, "branch");
  if (branch !== "") {
    throw new JigError(
      "not-linkable",
      `spec link: ${tid} is started on ${textOf(branch)}; a started task is not moved — ship it where it was cut from, and an epic gets it when the default branch is merged into it`,
    );
  }
  return { tdir, current: "" };
}

/** `spec_link <spec-id> <task-id>`. */
export async function specLink(init: () => Promise<JigCtx>, args: readonly string[], out: SpecOut, issueOf: (ctx: JigCtx, id: string) => string | undefined): Promise<void> {
  if (args.length < 2) throw die("spec link: missing argument (usage: jig spec link <spec-id> <task-id>)");
  if (args.length !== 2) throw die(`spec link: unexpected argument: ${args[2] as string}`);
  const [sid, tid] = args as [string, string];
  if (!validId(sid)) throw die(`spec link: invalid spec id: ${sid}`);
  if (!validId(tid)) throw die(`spec link: invalid task id: ${tid}`);
  const ctx = await init();
  const dir = paths.join(specsDir(ctx.root), sid);
  const roadmap = paths.join(dir, "roadmap.md");
  if (!isDir(dir)) throw die(await withEpicHint(ctx, sid, `spec link: no such spec in this checkout: ${AI_DIR}/specs/${sid}`));
  if (!isFile(roadmap)) throw die(`spec link: ${AI_DIR}/specs/${sid} has no roadmap.md`);
  const of: IssueOf = (id) => issueOf(ctx, id);
  const shared = sharedIssueChecked("spec link", sid, readByteString(roadmap) ?? "", of, (t) => out.err(t));
  const { tdir, current } = check(ctx, sid, tid, shared, of);
  if (current === sid) {
    out.out(`spec link: ${tid} already linked to ${sid}\n`);
    return;
  }
  const phases = phasesNaming(readByteString(roadmap) ?? "", tid);
  if (phases.length === 0) {
    throw die(`spec link: no item in ${AI_DIR}/specs/${sid}/roadmap.md names ${tid}; add \`- [ ] \`${tid}\` — <goal>\` to its phase first`);
  }
  if (phases.length !== 1) {
    throw die(`spec link: items naming ${tid} sit in more than one phase of ${AI_DIR}/specs/${sid}/roadmap.md; keep them in one`);
  }
  const phase = phases[0] as string;
  const line = phase === "-" ? `Spec: .ai/specs/${sid}/` : `Spec: .ai/specs/${sid}/ ${EM} Phase ${phase}`;
  const taskMd = paths.join(tdir, "task.md");
  const text = readByteString(taskMd);
  const fail = (): JigError => die(`spec link: could not write ${AI_DIR}/workspace/tasks/${tid}/task.md`);
  if (text === undefined) throw fail();
  if (!replaceByteString(taskMd, insertLink(text, line), `${taskMd}.tmp.${process.pid}`)) throw fail();
  raise(ctx, out);
  out.out(`spec link: ${tid} linked: ${line}\n`);
}


