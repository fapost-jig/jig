// The knowledge a task's own change binds, and what the context ledger holds for each document
// (adr-20261218-status-ready-waits-for-the-knowledge-the-change-binds): exactly what `jig context guard --task <id>
// --stage <stage>` tracks without `--files` — the globals, the documents the task's diff and domains require at that
// stage, the linked ones — each with its acknowledgement and the stage it was made at. Asked by the `status ready` check
// (core/task/contextgate.ts), which picks the checkout: call it with `ctx.root` the checkout that holds the task's branch,
// whose change, documents and hashes these are.

import { roundFloor } from "../task/adopted.ts";
import type { JigCtx, Output } from "../context.ts";
import { touchedFiles } from "../git/read.ts";
import { readStateValue } from "../storage/state-read.ts";
import { taskBase } from "../task/current.ts";
import { acknowledgements, trackedRows } from "./ledger.ts";
import type { Acknowledged } from "./ledger.ts";
import { requiredRows } from "./required.ts";
import type { Selectors } from "./selectors.ts";

/** A tracked document of the change with its acknowledgement. */
export type DiffRow = Acknowledged;

/**
 * The selectors a guard of task `id` without `--files` resolves to at `stage`: the files the task touched since its base,
 * the task's own domains.
 */
export async function diffSelectors(ctx: JigCtx, id: string, stage: string, out: Output): Promise<Selectors> {
  return {
    task: id,
    taskNamed: true,
    noTask: false,
    stage,
    files: (await touchedFiles(ctx, taskBase(ctx, id), await roundFloor(ctx, id, out.err))).join("\n"),
    domains: (readStateValue(ctx, id, "domains") ?? "").replaceAll(",", " "),
    topics: "",
    ids: "",
    catalog: false,
    all: false,
  };
}

/**
 * The tracked documents of task `id`'s change at `stage`, each with its acknowledgement. A malformed document is warned
 * about on `out.err`, as `jig context` warns.
 */
export async function diffAcknowledgements(ctx: JigCtx, id: string, stage: string, out: Output): Promise<DiffRow[]> {
  const s = await diffSelectors(ctx, id, stage, out);
  const required = await requiredRows(ctx, s, out);
  return acknowledgements(ctx, s, trackedRows(ctx, s, required));
}
