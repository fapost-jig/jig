// `jig queue prune`: finished tasks leave the queue (`_queue_prune`, `_queue_prune_sees_workspace`, `_queue_prune_text`,
// `_queue_prune_json` of scripts/lib/queue.sh; adr-20261107-a-finished-task-leaves-the-queue). The status page is not
// redrawn after a write (`jig_status_page_flush`).

import type { JigCtx } from "../context.ts";
import { JigError } from "../errors.ts";
import { jsonQuote } from "../json.ts";
import { paths } from "../os/paths.ts";
import { physicalDir } from "../storage/files.ts";
import { queueFile, readQueueFile } from "../storage/queue.ts";
import { cloneRoot, revisionRead } from "../storage/revision.ts";
import { readStateValue, validTaskId } from "../storage/state-read.ts";
import { readHousekeepingLog } from "../storage/taskfiles.ts";
import { hasState, tasksDir } from "../storage/tasks.ts";
import { queueApply, QUEUE_FORMAT } from "./apply.ts";
import { hklogIds } from "./facts.ts";
import { queueItems } from "./items.ts";
import { depState } from "./next.ts";
import { commitQueueText } from "./write.ts";
import { pageFlushLater } from "../status/dirty.ts";

export interface PruneRequest {
  readonly dryRun: boolean;
  /** `--revision`, or undefined for the revision read here. */
  readonly revision: number | undefined;
}

/** What prune says, in order: an item taken out with its status, then a wait that is met. */
type Said = { readonly kind: "removed"; readonly ref: string; readonly status: string } | { readonly kind: "met"; readonly ref: string; readonly on: string };

/**
 * `_queue_prune_sees_workspace`: whether this checkout's task workspace is the one the queue's own checkout holds. Only
 * then is a task with no state file gone: a checkout that cannot see the workspace must not empty the queue.
 */
function seesWorkspace(ctx: JigCtx): boolean {
  const here = physicalDir(tasksDir(ctx));
  const there = physicalDir(paths.join(cloneRoot(ctx.root), ".ai", "workspace", "tasks"));
  return here !== undefined && there !== undefined && here === there;
}

function sayText(said: readonly Said[], dry: boolean): string {
  let out = "";
  for (const s of said) {
    if (s.kind === "removed") out += dry ? `queue: would remove ${s.ref} (${s.status})\n` : `queue: ${s.ref} removed (${s.status})\n`;
    else out += dry ? `queue: ${s.ref} would no longer wait for ${s.on} (finished)\n` : `queue: ${s.ref} no longer waits for ${s.on} (finished)\n`;
  }
  return out === "" ? "queue: no finished task to take out\n" : out;
}

function sayJson(said: readonly Said[], dry: boolean): string {
  const removed: string[] = [];
  const met: string[] = [];
  for (const s of said) {
    if (s.kind === "removed") removed.push(`{"ref":${jsonQuote(s.ref)},"status":${jsonQuote(s.status)}}`);
    else met.push(`{"ref":${jsonQuote(s.ref)},"on":${jsonQuote(s.on)}}`);
  }
  return `{"dry_run":${dry},"removed":[${removed.join(",")}],"met":[${met.join(",")}]}\n`;
}

/** One `jig queue prune` after its arguments were checked and the project is known to be initialised. */
export async function queuePrune(ctx: JigCtx, p: PruneRequest, asJson: boolean, warn: (text: string) => void): Promise<string> {
  const expected = p.revision ?? revisionRead(ctx.root);
  const file = readQueueFile(ctx);
  const another = new JigError("failed", `queue: ${queueFile(ctx)} is in another format than this jig writes (${QUEUE_FORMAT}); upgrade jig`);
  if (file.kind === "unreadable") throw another;
  const text = file.kind === "text" ? file.text : "";
  const items = queueItems(text);
  const goneOk = seesWorkspace(ctx);
  const log = readHousekeepingLog(ctx);
  const merged = new Set(hklogIds(log, / remote=merged /));
  const open = new Set(hklogIds(log, / remote=(open|closed) /));
  const drop: string[] = [];
  const met: string[] = [];
  const removed: Said[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (item.ref.startsWith("task:")) {
      const id = item.ref.slice(5);
      if (validTaskId(id)) {
        let status = "gone";
        let leaves = true;
        if (hasState(ctx, id)) {
          status = readStateValue(ctx, id, "status") ?? "";
          leaves = status === "consolidated" || status === "abandoned" || status === "archived";
        } else if (!goneOk) leaves = false;
        if (leaves) {
          drop.push(item.ref);
          removed.push({ kind: "removed", ref: item.ref, status });
        }
      }
    }
    for (const w of item.waits) {
      if (!w.on.startsWith("task:") || seen.has(w.on)) continue;
      seen.add(w.on);
      if ((await depState(ctx, w.on, merged, open)) === "finished") met.push(w.on);
    }
  }
  // Which waits the met ones are, as the answer names them: every wait on a met target, held by an item that does not leave anyway.
  const said: Said[] = [...removed];
  for (const item of items) {
    if (drop.includes(item.ref)) continue;
    for (const w of item.waits) if (met.includes(w.on)) said.push({ kind: "met", ref: item.ref, on: w.on });
  }
  if (!p.dryRun && (drop.length > 0 || met.length > 0)) {
    const applied = queueApply(text, { op: "prune", drop, met });
    if (applied.kind === "refused") throw another;
    if (applied.text !== text) {
      const landed = commitQueueText(ctx, applied.text, expected);
      if (landed.kind === "stale") throw new JigError("stale-revision", `queue: the clone changed since revision ${expected}; read the queue again and retry`);
      if (landed.kind === "failed") throw new JigError("failed", landed.why);
      if (landed.warning !== undefined) warn(landed.warning);
      // A landed write redraws the status page, which shows each task's place in the queue.
      pageFlushLater();
    }
  }
  return asJson ? sayJson(said, p.dryRun) : sayText(said, p.dryRun);
}
