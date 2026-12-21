// `jig spec done <task-id>` (spec_done and its helpers in scripts/lib/spec.sh): check the roadmap items that name a
// linked task, in the checkout, before the commit.

import type { JigCtx } from "../context.ts";
import { die } from "../errors.ts";
import { git, text as decode } from "../exec.ts";
import { paths } from "../os/paths.ts";
import { isDir, isFile, isReadableFile, readByteString, replaceByteString } from "../storage/spec.ts";
import { EM, SP } from "./awk.ts";
import { headBranch } from "./git.ts";
import type { SpecOut } from "./out.ts";
import { textOf } from "./out.ts";
import { AI_DIR, epicBranch, specIds, specsDir } from "./project.ts";
import { awkLines, epicLine, itemHandles, phaseCounts } from "./roadmap.ts";
import { raise } from "./start.ts";
import { taskDirOf, taskLink, taskState } from "./task.ts";
import { withEpicHint } from "./onepic.ts";

/** `_spec_done_phase_refusal`: why `spec done` must not run here, or "". */
async function phaseRefusal(ctx: JigCtx, tid: string, tdir: string): Promise<string> {
  const phase = taskState(tdir, "autopilot_phase");
  if (phase === "") return "";
  const branch = taskState(tdir, "branch");
  if (branch === "") return "";
  if ((await headBranch(ctx)) !== textOf(branch)) return "";
  return `spec done: ${tid} runs in phase ${textOf(phase)}; in a phase run the coordinator checks items after the merge, in the epic checkout. Leave the roadmap alone and finish consolidation.`;
}

/**
 * `_spec_done_no_workspace`: a task whose workspace is gone may still be named by an unchecked roadmap item here; the
 * way to check it is then a pull request. Returns when no item of any spec names it.
 */
function noWorkspace(ctx: JigCtx, tid: string): void {
  let found = "";
  for (const sid of specIds(ctx.root)) {
    const roadmap = paths.join(specsDir(ctx.root), sid, "roadmap.md");
    if (!isFile(roadmap)) continue;
    const rows = phaseCounts(readByteString(roadmap) ?? "", new Set(), true);
    const handles = itemHandles(rows);
    let n = 0;
    let handle = "";
    for (const r of rows) {
      if (r.kind !== "item") continue;
      const h = handles[n++] as string;
      if (!r.checked && r.task === tid) {
        handle = h;
        break;
      }
    }
    if (handle !== "") found += `${found === "" ? "" : "; "}jig spec item check ${sid} ${handle}`;
  }
  if (found === "") return;
  throw die(
    `spec done: ${tid} has no workspace here (housekeeping removes a closed task's after its merge); if its work merged, check its item through a pull request: ${found}`,
  );
}

const RE_ITEM = new RegExp(`^${SP}*[-*]${SP}+\\[[ xX]\\]`);
const RE_ITEM_LEAD = new RegExp(`^${SP}*[-*]${SP}+\\[[ xX]\\]${SP}*`);
const RE_OPEN = new RegExp(`^${SP}*[-*]${SP}+\\[ \\]`);
const RE_REST = new RegExp(`^${SP}+(${EM}|-|--)${SP}`);
const RE_PLANNED = new RegExp(`^${SP}*[-*]${SP}+\\[ \\]${SP}+`);
const RE_FOG = new RegExp(`\\[ \\]${SP}+fog:`);

/** The roadmap with every unchecked item that names the task checked: the new text and the lines changed; undefined/"matched"/"checked" tell the exit. */
export function checkItems(text: string, tid: string): { readonly status: "none" | "done" | "changed"; readonly text: string; readonly lines: string[] } {
  const head = `\`${tid}\``;
  let matched = 0;
  const changed: string[] = [];
  const all: string[] = [];
  for (const raw of awkLines(text)) {
    let line = raw;
    if (RE_ITEM.test(line)) {
      const t = line.replace(RE_ITEM_LEAD, "");
      if (t.startsWith(head) && RE_REST.test(t.slice(head.length))) {
        matched++;
        if (RE_OPEN.test(line)) {
          line = line.replace("[ ]", "[x]");
          changed.push(line);
        }
      }
    }
    all.push(line);
  }
  if (matched === 0) return { status: "none", text, lines: [] };
  if (changed.length === 0) return { status: "done", text, lines: [] };
  return { status: "changed", text: `${all.join("\n")}\n`, lines: changed };
}

/** `spec_done_complete_hint`: say so when no planned item is left unchecked. */
export function completeHint(sid: string, roadmapText: string, out: SpecOut): void {
  for (const line of awkLines(roadmapText)) {
    if (RE_PLANNED.test(line) && !RE_FOG.test(line)) return;
  }
  const epic = epicLine(roadmapText) ?? "";
  if (epic !== "") out.out(`spec done: ${sid} roadmap complete; close it with \`jig spec epic ${sid} --finish\` on ${epicBranch(epic)}\n`);
  else out.out(`spec done: ${sid} roadmap complete; close it with \`jig spec close ${sid}\`\n`);
}

/** Whether this branch removed the file: HEAD has it still, or a commit of its history deleted it. */
async function removedHere(ctx: JigCtx, file: string): Promise<boolean> {
  if ((await git(ctx, ctx.root, ["cat-file", "-e", `HEAD:${file}`])).code === 0) return true;
  const r = await git(ctx, ctx.root, ["log", "-1", "--diff-filter=D", "--format=%H", "--", file]);
  return r.code === 0 && decode(r.stdout).trim() !== "";
}

/** `spec_done <task-id>`. */
export async function specDone(init: () => Promise<JigCtx>, args: readonly string[], out: SpecOut): Promise<void> {
  if (args.length < 1) throw die("spec done: missing task id (usage: jig spec done <task-id>)");
  if (args.length !== 1) throw die(`spec done: unexpected argument: ${args[1] as string}`);
  const tid = args[0] as string;
  const ctx = await init();
  const tdir = taskDirOf(ctx.root, tid);
  if (tdir === undefined) throw die(`spec done: invalid task id: ${tid}`);
  const taskMd = paths.join(tdir, "task.md");
  if (!isFile(taskMd)) {
    noWorkspace(ctx, tid);
    throw die(`spec done: unknown task: ${tid} (no ${AI_DIR}/workspace/tasks/${tid}/task.md)`);
  }
  const refusal = await phaseRefusal(ctx, tid, tdir);
  if (refusal !== "") throw die(refusal);
  const link = taskLink(isReadableFile(taskMd) ? readByteString(taskMd) : undefined);
  if (link.kind === "conflict") throw die(`spec done: ${tid} links to more than one spec in its task.md`);
  const sid = link.id;
  if (sid === "") {
    out.out(`spec done: ${tid} is not linked to a spec\n`);
    return;
  }
  const dir = paths.join(specsDir(ctx.root), sid);
  if (!isDir(dir) && (await removedHere(ctx, `${AI_DIR}/specs/${sid}/roadmap.md`))) {
    // The task that finishes an epic consolidates after it removed the spec.
    out.out(`spec done: ${AI_DIR}/specs/${sid}/ is removed here; nothing to check for ${tid}\n`);
    return;
  }
  if (!isDir(dir)) throw die(await withEpicHint(ctx, sid, `spec done: ${tid} links to ${AI_DIR}/specs/${sid}/, which does not exist`));
  const roadmap = paths.join(dir, "roadmap.md");
  if (!isFile(roadmap)) throw die(`spec done: no roadmap.md in ${AI_DIR}/specs/${sid}/`);
  const rel = `${AI_DIR}/specs/${sid}/roadmap.md`;
  const text = readByteString(roadmap);
  if (text === undefined) throw die(`spec done: could not read ${rel}`);
  const r = checkItems(text, tid);
  if (r.status === "none") throw die(`spec done: no item in ${rel} names ${tid}; the roadmap and the task disagree`);
  if (r.status === "done") {
    out.out(`spec done: ${tid} already done in ${AI_DIR}/specs/${sid}/roadmap.md\n`);
    return;
  }
  if (!replaceByteString(roadmap, r.text, `${roadmap}.tmp.${process.pid}`)) throw die(`spec done: could not write ${rel}`);
  raise(ctx, out);
  out.out(`spec done: ${tid} checked in ${AI_DIR}/specs/${sid}/roadmap.md\n`);
  // The lines the awk printed, captured by `$(...)`: the trailing newlines go, and sed puts two spaces before each line.
  out.out(`${r.lines.map((l) => `  ${l}`).join("\n")}\n`);
  completeHint(sid, r.text, out);
}
