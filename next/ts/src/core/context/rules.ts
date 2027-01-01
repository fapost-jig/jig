// The rule documents a reviewer is told to read (task receipt-needs-review-guard): RULES.md and the documents of type `rule`
// or `convention` that the task's whole change binds, at architecture-review ARCHITECTURE.md too, with no current
// acknowledgement made at a review stage. `jig context guard` lists them at both review stages and `jig task receipt --stage`
// warns with the same list. Nothing is refused on it: an acknowledgement is the reader's own claim (ADR-0015).

import type { JigCtx, Output } from "../context.ts";
import { scalar } from "../knowledge/docs.ts";
import { paths } from "../os/paths.ts";
import { byteCompare } from "../storage/bytes.ts";
import { documentFrontmatter } from "../storage/knowledge.ts";
import { diffSelectors } from "./diff.ts";
import { acknowledgements, guard } from "./ledger.ts";
import type { Acknowledged } from "./ledger.ts";
import { requiredRows } from "./required.ts";
import type { Row } from "./required.ts";
import { globalPaths, readRows } from "./resolve.ts";
import { reviewStage } from "./selectors.ts";
import type { Selectors } from "./selectors.ts";

const RULES = ".ai/knowledge/RULES.md";
const ARCHITECTURE = ".ai/knowledge/ARCHITECTURE.md";

/** Whether the document is one a reader at review stage `stage` is told to read. */
export function isRule(path: string, type: string, stage: string): boolean {
  return path === RULES || type === "rule" || type === "convention" || (path === ARCHITECTURE && stage === "architecture-review");
}

/** The rows no reviewer has read: no acknowledgement of the content as it is made at either review stage. */
export function unreadRules(rows: readonly Acknowledged[]): Acknowledged[] {
  return rows.filter((r) => r.ack !== "current" || !reviewStage(r.ackStage));
}

function why(r: Acknowledged): string {
  if (r.ack === "stale") return "changed since it was acknowledged";
  if (r.ack === "none") return "not acknowledged";
  return `acknowledged at ${r.ackStage === "-" ? "no stage" : r.ackStage}`;
}

/** The list as one argument a shell takes whole: quoted when a path holds a blank or a character it reads. */
function shellArg(list: string): string {
  return /[\s'"\\$`&|;<>()*?[\]{}!#~]/.test(list) ? `'${list.replaceAll("'", "'\\''")}'` : list;
}

/** The list as it is said, "" when nothing is unread. `where` is the checkout to run the command in, "" for this one. */
export function rulesText(total: number, unread: readonly Acknowledged[], id: string, stage: string, where: string): string {
  if (unread.length === 0) return "";
  const list = unread.map((r) => `  ${r.path}  (${r.reason}; ${why(r)})\n`).join("");
  return (
    `${unread.length} of ${total} rule document(s) the task's change binds have no acknowledgement at a review stage:\n${list}` +
    `read them, then${where === "" ? "" : `, in ${where}`}: jig context acknowledge --task ${id} --stage ${stage} --files ${shellArg(unread.map((r) => r.path).join(","))}\n`
  );
}

/** A required row is a rule by its own document's type: asked before a stub's row is replaced by its source's. */
function ruleRows(ctx: JigCtx, required: readonly Row[], stage: string): Row[] {
  const globals = globalPaths(ctx)
    .filter((p) => isRule(p, "", stage))
    .map((path) => ({ path, reason: "global" }));
  const bound = required.filter((r) => {
    const fm = documentFrontmatter(ctx, r.path);
    return isRule(r.path, fm === undefined ? "" : scalar(fm.data, "type"), stage);
  });
  const seen = new Set<string>();
  return [...globals, ...readRows(ctx, bound)].filter((r) => !seen.has(r.path) && seen.add(r.path));
}

/**
 * The list for task `id`'s whole change, whatever files a call was narrowed to, in the checkout <dir> that holds it. What
 * resolving warns about (a document that cannot be read is not in the list) goes to `warn`; that the round's branch was
 * rewritten goes to `floor`, which a caller that has said it already gives as silent.
 */
export async function unreadRulesText(caller: JigCtx, id: string, stage: string, dir: string, warn: (text: string) => void, floor: (text: string) => void = warn): Promise<string> {
  const ctx = { ...caller, root: dir };
  const where = paths.same(dir, caller.root) ? "" : dir;
  const out: Output = { out: () => undefined, err: warn };
  const s = await diffSelectors(ctx, id, stage, { out: out.out, err: floor });
  const tracked = ruleRows(ctx, await requiredRows(ctx, s, out), stage);
  const rows = (await acknowledgements(ctx, s, tracked)).sort((a, b) => byteCompare(a.path, b.path));
  return rulesText(rows.length, unreadRules(rows), id, stage, where);
}

/**
 * `jig context guard`: at a review stage the list follows the guard's own answer; the exit code is the guard's. `checkout`
 * answers which checkout holds a task's change (core/task/receipt.ts, `reviewDir`), undefined when none does: then no list,
 * since this checkout's change is another's.
 */
export async function guardWithRules(ctx: JigCtx, s: Selectors, out: Output, checkout: (ctx: JigCtx, id: string) => Promise<string | undefined>): Promise<number> {
  const code = await guard(ctx, s, out);
  if (s.task === "" || !reviewStage(s.stage)) return code;
  try {
    const dir = await checkout(ctx, s.task);
    // The guard has given the warnings of its own checkout; another's are news.
    if (dir !== undefined) out.out(await unreadRulesText(ctx, s.task, s.stage, dir, paths.same(dir, ctx.root) ? () => undefined : out.err));
  } catch (e) {
    out.err(`context guard: the rule documents with no review acknowledgement could not be listed: ${e instanceof Error ? e.message : String(e)}\n`);
  }
  return code;
}
