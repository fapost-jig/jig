// A task's findings ledger, `findings` in its workspace: the parser the derivation, the store copy and `jig context` share. `deriveTask` counts it, `recordTask` copies it
// into the metrics store, and `jig context` names what it holds to the next task that touches the same files.

import type { JigCtx } from "../context.ts";
import { paths } from "../os/paths.ts";
import { readTextIfThere } from "../storage/taskfiles.ts";
import { workspaceDir } from "../task/read.ts";

/** Who can find a finding: the words `jig task finding add --found-by` takes, and the keys of `jig metrics --json`'s `findings.by_finder` besides `unknown`. */
export const FINDERS: readonly string[] = ["review", "verify", "ci", "pull-request", "after-merge"];

export interface LedgerLine {
  readonly id: string;
  readonly severity: string;
  readonly status: string;
  readonly where: string;
  readonly summary: string;
  readonly date: string;
  readonly reason: string;
  /** Who found it (`review`, `verify`, `ci`, `pull-request`, `after-merge`), "" when nobody said. */
  readonly finder: string;
  /** The review round it was found in, as written, "" when the task had neither an autopilot run nor stage marks. */
  readonly round: string;
  /** Whether the line has the finder and round fields at all: a line of seven fields was written before Jig kept them. */
  readonly kept: boolean;
}

/** The findings ledger: `F<n>`, severity, status, where, summary, date, reason, finder, round per line. A short row has empty fields. */
export function readLedger(ctx: Pick<JigCtx, "root">, id: string): LedgerLine[] {
  try {
    return mustReadLedger(ctx, id);
  } catch {
    return [];
  }
}

/** What a refusal over an unreadable ledger tells the person to do. */
export const LEDGER_WAY_OUT = "make the file readable, then run the command again";

/** The ledger's file and why it could not be read. Node ends its message with the call and the absolute path: both are dropped. */
export function unreadLedger(id: string, e: unknown): string {
  const why = (e instanceof Error ? e.message : String(e)).replace(/, \w+( '.*')?$/, "");
  return `.ai/workspace/tasks/${id}/findings: ${why}`;
}

/** `readLedger` that throws for a ledger it cannot read, instead of giving it as one with no findings. */
export function mustReadLedger(ctx: Pick<JigCtx, "root">, id: string): LedgerLine[] {
  const text = readTextIfThere(paths.join(workspaceDir(ctx, id), "findings"));
  if (text === undefined) return [];
  return text
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => {
      const f = l.split("\t");
      return { id: f[0] ?? "", severity: f[1] ?? "", status: f[2] ?? "", where: f[3] ?? "", summary: f[4] ?? "", date: f[5] ?? "", reason: f[6] ?? "", finder: f[7] ?? "", round: f[8] ?? "", kept: f.length >= 9 };
    });
}
