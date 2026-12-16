// A task's findings ledger, `findings` in its workspace: the parser the derivation, the journal copy and `jig context` share. `deriveTask` counts it, `recordTask` copies it
// into the extract journal, and `jig context` names what it holds to the next task that touches the same files.

import type { JigCtx } from "../context.ts";
import { paths } from "../os/paths.ts";
import { readText } from "../storage/taskfiles.ts";
import { workspaceDir } from "../task/read.ts";

export interface LedgerLine {
  readonly id: string;
  readonly severity: string;
  readonly status: string;
  readonly where: string;
  readonly summary: string;
  readonly date: string;
  readonly reason: string;
}

/** The findings ledger: `F<n>`, severity, status, where, summary, date, reason per line. A short row has empty fields. */
export function readLedger(ctx: Pick<JigCtx, "root">, id: string): LedgerLine[] {
  const text = readText(paths.join(workspaceDir(ctx, id), "findings"));
  if (text === undefined) return [];
  return text
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => {
      const f = l.split("\t");
      return { id: f[0] ?? "", severity: f[1] ?? "", status: f[2] ?? "", where: f[3] ?? "", summary: f[4] ?? "", date: f[5] ?? "", reason: f[6] ?? "" };
    });
}
