// `jig task merge <from> --into <to> [--partial]` (task_merge of scripts/lib/task.sh): record that <to> does <from>'s
// work (adr-20261027-an-absorbed-task-is-archived-with-its-receiver). <from>'s documents are copied to
// <to>/absorbed/<from>/ and named in <to>'s task.md. Whole: <from> is archived with reason `absorbed` and
// `absorbed_into`, and its queue waits move to <to> (`queue_absorb`). Partial: <from> stays live with `partly_in`. Both
// ends record the link (`absorbs`, `absorbs_partly`). The tracker is never called.

import { today } from "../clock.ts";
import { Buffer } from "node:buffer";
import type { JigCtx } from "../context.ts";
import { JigError, die } from "../errors.ts";
import { paths } from "../os/paths.ts";
import { QUEUE_FORMAT, queueApply } from "../queue/apply.ts";
import { taskGoal } from "../queue/facts.ts";
import { commitQueueText } from "../queue/write.ts";
import { byteCompare } from "../storage/bytes.ts";
import { queueFile, readQueueText } from "../storage/queue.ts";
import { revisionRead } from "../storage/revision.ts";
import { validTaskId } from "../storage/state-read.ts";
import { copyPlain, dirEntries, isDir, isFile, isSymlink, makeDirsOk, readText } from "../storage/taskwrite.ts";
import { archiveWithReason } from "./archive.ts";
import { taskArtifact } from "./artifact.ts";
import { stateGet, usageError } from "./read.ts";
import { taskUsage } from "./usage.ts";
import { workspaceRoot } from "./workspace.ts";
import { guard, rewriteState, warn, landState, stateSet, valueIn } from "./write.ts";
import type { Say } from "./write.ts";

/** `_task_list_add <list> <id>`: the comma-separated list with `id` added once. */
function listAdd(list: string, id: string): string {
  if (`,${list},`.includes(`,${id},`)) return list;
  if (list === "") return id;
  return `${list},${id}`;
}

/** `queue_absorb <from> <into>`: the waits of the absorbed task moved onto the one that took its work, in one write. */
function queueAbsorb(ctx: JigCtx, from: string, into: string, err: Say): void {
  const file = queueFile(ctx);
  if (!isFile(file)) return;
  const expected = revisionRead(ctx.root);
  const old = readQueueText(ctx);
  if (old === undefined) throw die(`queue: cannot read ${file}`);
  const applied = queueApply(old, { op: "absorb", ref: `task:${from}`, on: `task:${into}` });
  if (applied.kind === "refused") {
    if (applied.status === 6) throw die(`queue: ${file} is in another format than this jig writes (${QUEUE_FORMAT}); upgrade jig`);
    if (applied.status === 7) {
      throw die(`task merge: moving the waits of task:${from} onto task:${into} would close a cycle in the queue; drop one with jig queue undepend first`);
    }
    throw die(`queue: cannot read ${file}`);
  }
  if (applied.text === old) return;
  const landed = commitQueueText(ctx, applied.text, expected);
  if (landed.kind === "stale") throw new JigError("stale-revision", `queue: the clone changed since revision ${expected}; read the queue again and retry`);
  if (landed.kind === "failed") throw die(landed.why);
  if (landed.warning !== undefined) warn(err, landed.warning);
}

/** `find absorbed \( -type d -o -type f \) | LC_ALL=C sort`: the directories and regular files, links never followed. */
function absorbedTree(root: string): string[] {
  const out: string[] = [];
  const walk = (rel: string): void => {
    out.push(rel);
    for (const e of dirEntries(paths.join(root, rel)) ?? []) {
      const sub = `${rel}/${e.name}`;
      if (e.kind === "dir") walk(sub);
      else if (e.kind === "file") out.push(sub);
    }
  };
  walk("absorbed");
  return out.sort(byteCompare);
}

/** <item> added to the comma list of <key>, read from the state as it is when it is written. */
async function addToState(ctx: JigCtx, id: string, key: string, item: string, err: Say): Promise<void> {
  await guard(ctx, id, "task merge");
  const day = today(ctx.clock);
  landState(ctx, id, (t) => stateSet(t, key, listAdd(valueIn(t, key), item), day), err);
}

/** Append `text` to the task.md of `id`, as `task_artifact append <id> task --from <note> >/dev/null` does. */
async function appendToBrief(ctx: JigCtx, id: string, text: string, err: Say): Promise<void> {
  await taskArtifact({ project: async () => ctx, cwd: ctx.root, stdin: async () => Buffer.from(text, "utf8"), out: () => undefined, err, goesOn: true }, ["append", id, "task"]);
}

/** `jig task merge <from> --into <to> [--partial]`; what it prints on stdout. */
export async function taskMerge(ctx: JigCtx, args: readonly string[], err: Say): Promise<string> {
  if (args.length < 1) throw usageError(taskUsage("merge") as string);
  const from = args[0] as string;
  let to = "";
  let partial = false;
  for (let i = 1; i < args.length; ) {
    const a = args[i] as string;
    if (a === "--into") {
      if (i + 1 >= args.length) throw die("task merge: --into requires a value");
      to = args[i + 1] as string;
      i += 2;
    } else if (a === "--partial") {
      partial = true;
      i++;
    } else throw die(`task merge: unknown argument: ${a}`);
  }
  if (to === "") throw usageError(taskUsage("merge") as string);
  if (from === to) throw die(`task merge: a task cannot absorb itself: ${from}`);
  if (!validTaskId(from)) throw die(`invalid task id: ${from}`);
  if (!validTaskId(to)) throw die(`invalid task id: ${to}`);
  await guard(ctx, from, "task merge");
  await guard(ctx, to, "task merge");
  const fromStatus = stateGet(ctx, from, "status");
  const toStatus = stateGet(ctx, to, "status");
  if (toStatus !== "active" && toStatus !== "ready") throw die(`task merge: task ${to} is ${toStatus}; only a live task absorbs another`);
  if (fromStatus !== "active" && fromStatus !== "ready" && fromStatus !== "abandoned") {
    throw die(`task merge: task ${from} is ${fromStatus}; only an unfinished task is absorbed`);
  }

  // Everything that can refuse is asked before anything is written. A copy already there is refreshed, not refused.
  const fromRoot = await workspaceRoot(ctx, from, "task merge");
  const toRoot = await workspaceRoot(ctx, to, "task merge");
  const dest = `${toRoot}/absorbed/${from}`;
  if (isSymlink(`${toRoot}/absorbed`) || isSymlink(dest)) throw die(`task merge: absorbed/${from} in ${to} is a link; remove it first`);

  // The queue next: a wait that would close a cycle refuses there, before anything is copied, written or archived.
  if (!partial) queueAbsorb(ctx, from, to, err);

  // The copy: every document of <from>, with whatever <from> itself absorbed, as regular files only.
  if (!makeDirsOk(dest)) throw die(`task merge: cannot create absorbed/${from} in ${to}`);
  const docs = (dirEntries(fromRoot) ?? []).filter((e) => e.name.endsWith(".md") && !e.name.startsWith(".") && e.kind === "file").map((e) => e.name);
  for (const name of docs.sort(byteCompare)) {
    if (!copyPlain(`${fromRoot}/${name}`, `${dest}/${name}`)) throw die(`task merge: cannot copy ${name} into ${to}`);
  }
  if (isDir(`${fromRoot}/absorbed`) && !isSymlink(`${fromRoot}/absorbed`)) {
    for (const rel of absorbedTree(fromRoot)) {
      if (isDir(`${fromRoot}/${rel}`)) {
        if (!makeDirsOk(`${dest}/${rel}`)) throw die(`task merge: cannot create ${rel} in ${to}`);
      } else if (!copyPlain(`${fromRoot}/${rel}`, `${dest}/${rel}`)) throw die(`task merge: cannot copy ${rel} into ${to}`);
    }
  }

  const goal = taskGoal(readText(`${fromRoot}/task.md`));
  const how = partial ? "partly" : "whole";
  await appendToBrief(ctx, to, `\n## Absorbed: ${from} (${how})\n\n${goal}\n\nIts documents: absorbed/${from}/.\n`, err);

  if (partial) {
    await addToState(ctx, to, "absorbs_partly", from, err);
    await addToState(ctx, from, "partly_in", to, err);
    await appendToBrief(ctx, from, `\n## Partly in ${to}\n\nPart of this work is done by ${to}; its task.md says which.\n`, err);
    return `task merge: ${to} takes part of ${from}; ${from} stays open\n`;
  }
  await addToState(ctx, to, "absorbs", from, err);
  await rewriteState(ctx, from, "task merge", "absorbed_into", to, err);
  await archiveWithReason(ctx, from, "absorbed", err);
  return `task merge: ${from} absorbed into ${to}; ${from} is archived\n`;
}
