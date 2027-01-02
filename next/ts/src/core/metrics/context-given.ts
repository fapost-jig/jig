// What `jig context resolve` of a named task and stage named to be read, kept for the task's metrics as one `event` row of
// kind `context_given`: `{stage, documents: [{path, bytes}]}`. The row's source is its content, so the same call again adds
// nothing and another set of files, or a changed document, adds its own; `jig metrics` takes the union by path.

import { createHash } from "node:crypto";
import type { JigCtx } from "../context.ts";
import { paths } from "../os/paths.ts";
import { fileSize } from "../storage/files.ts";
import { hasState } from "../storage/tasks.ts";
import { stateGet } from "../task/read.ts";
import { readEvents } from "./store.ts";

const KIND = "context_given";

export interface GivenDocument {
  readonly path: string;
  /** null: the file could not be read. */
  readonly bytes: number | null;
}

/** Whether a resolve of the task counts: not after a run's own `end`, when it is the coordinator closing the task. */
export function recordsGiven(ctx: Pick<JigCtx, "root">, id: string): boolean {
  return hasState(ctx, id) && !(stateGet(ctx, id, "autopilot") === "done" && stateGet(ctx, id, "autopilot_handover") === "");
}

const byPath = (a: GivenDocument, b: GivenDocument): number => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/** The documents of the paths with their sizes, each once, in path order. */
export function documentsGiven(ctx: Pick<JigCtx, "root">, named: readonly string[]): GivenDocument[] {
  return [...new Set(named)].map((path) => ({ path, bytes: fileSize(paths.join(ctx.root, path)) ?? null })).sort(byPath);
}

/** The store line of one call. */
export function givenLine(task: string, stage: string, documents: readonly GivenDocument[]) {
  const digest = createHash("sha1").update(JSON.stringify(documents)).digest("hex");
  return { kind: KIND, fields: { task, stage, documents }, source: `${KIND}:${task}:${stage}:${digest}` };
}

export interface GivenStage {
  readonly stage: string;
  readonly documents: number;
  /** null: a document of the stage has no size. */
  readonly bytes: number | null;
}

export interface TaskGiven {
  readonly stages: GivenStage[];
  /** Why a stage's `bytes` is null; null when all are known. */
  readonly bytesWhy: string | null;
}

/** What was given to every task that has a record, the stages in the order first resolved; of two sizes of a document the later counts. */
export function givenByTask(ctx: Pick<JigCtx, "root" | "clock">): Map<string, TaskGiven> {
  const by = new Map<string, Map<string, Map<string, number | null>>>();
  for (const e of readEvents(ctx, KIND)) {
    const stage = e.data["stage"];
    const documents = e.data["documents"];
    if (e.task === null || typeof stage !== "string" || !Array.isArray(documents)) continue;
    const stages = by.get(e.task) ?? new Map<string, Map<string, number | null>>();
    const mine = stages.get(stage) ?? new Map<string, number | null>();
    for (const d of documents as GivenDocument[]) mine.set(d.path, d.bytes);
    stages.set(stage, mine);
    by.set(e.task, stages);
  }
  return new Map(
    [...by].map(([task, stages]) => {
      const unread: string[] = [];
      const out = [...stages].map(([stage, documents]): GivenStage => {
        let bytes: number | null = 0;
        for (const [path, size] of documents) {
          if (size === null) unread.push(`${path} at ${stage}`);
          bytes = bytes === null || size === null ? null : bytes + size;
        }
        return { stage, documents: documents.size, bytes };
      });
      return [task, { stages: out, bytesWhy: unread.length === 0 ? null : `a document could not be read: ${unread.join(", ")}` }];
    }),
  );
}
