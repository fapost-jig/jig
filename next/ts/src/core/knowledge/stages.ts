// `jig knowledge stages add|remove <id> <stage>`: the optional relevance metadata of a document (km_stages), and the
// list writer it goes through (fm_list_add, fm_list_remove, fm_list_set, _fm_quote_item).

import type { JigCtx, Output } from "../context.ts";
import { die } from "../errors.ts";
import { validStage } from "../context/selectors.ts";
import { revisionBump } from "../storage/revision.ts";
import { writeDocText } from "../storage/knowledge.ts";
import { fmList, nonEmpty } from "./doc.ts";
import type { Doc } from "./doc.ts";
import { docById, isFence, lineTail } from "./summary.ts";
import { pageDirty } from "../status/dirty.ts";

/** `_fm_quote_item`: an item holding a character YAML reads as syntax, or starting with one it reserves, goes in double quotes. */
function quoteItem(item: string): string {
  return /[\][*?{},: ]|^[@&!%`|>']/.test(item) ? `"${item}"` : item;
}

/**
 * `fm_list_set`: the document with `key` written as a block list of `items` (`key: []` when none), replacing the key and
 * its `  - ` items, or appended before the closing `---`. Undefined when the document has no frontmatter or an item holds
 * a `#`; `message` is what bash says on standard error then.
 */
export function setList(d: Doc, key: string, items: readonly string[]): { text?: string; message: string } {
  if (!d.has) return { message: "" };
  const kept = items.filter((i) => i !== "");
  const bad = kept.find((i) => i.includes("#"));
  if (bad !== undefined) return { message: `jig: error: frontmatter: ${key} item may not contain "#": ${bad}\n` };
  const records = d.text.split("\n");
  const rendered = (kept.length === 0 ? [`${key}: []`] : [`${key}:`, ...kept.map((i) => `  - ${quoteItem(i)}`)]).map((l) => l + lineTail(records));
  if (records[records.length - 1] === "") records.pop();
  const out: string[] = [];
  let inBlock = false;
  let done = false;
  let skipping = false;
  records.forEach((line, i) => {
    if (i === 0) {
      out.push(line);
      inBlock = true;
      return;
    }
    if (inBlock && isFence(line)) {
      if (!done) out.push(...rendered);
      out.push(line);
      inBlock = false;
      done = true;
      return;
    }
    if (inBlock && skipping) {
      if (line.startsWith("  - ")) return;
      skipping = false;
    }
    if (inBlock && line.startsWith(`${key}:`)) {
      out.push(...rendered);
      done = true;
      skipping = true;
      return;
    }
    out.push(line);
  });
  return { text: out.map((l) => `${l}\n`).join(""), message: "" };
}

/** `knowledge stages add|remove <id> <stage>`. */
export function knowledgeStages(ctx: JigCtx, args: readonly string[], out: Output): number {
  if (args.length !== 3) throw die("usage: jig knowledge stages add|remove <id> <stage>");
  const [op, id, stage] = args as [string, string, string];
  if (op !== "add" && op !== "remove") throw die(`knowledge stages: invalid operation: ${op}`);
  if (!validStage(stage)) throw die(`knowledge stages: invalid stage: ${stage}`);
  const doc = docById(ctx, id);
  const current = nonEmpty(fmList(doc, "stages"));
  const holds = current.includes(stage);
  let next: string[] | undefined;
  if (holds && op === "remove") next = current.filter((s) => s !== stage);
  else if (!holds && op === "add") next = [...current, stage];
  if (next !== undefined) {
    const set = setList(doc, "stages", next);
    if (set.text === undefined) {
      if (set.message !== "") out.err(set.message);
      return 1;
    }
    if (!writeDocText(ctx, doc.rel, set.text)) return 1;
    revisionBump(ctx.root, ctx.clock);
    pageDirty();
  }
  out.out(`stages     ${doc.rel}\n`);
  return 0;
}
