// The frontmatter writes of `jig knowledge` on a document at its path: `fm_set` and `fm_list_set` as
// scripts/lib/frontmatter.sh makes them, every byte of the document kept, and the clone's revision raised once per
// write (`_fm_replace` calls `jig_record_changed`).

import type { JigCtx, Output } from "../context.ts";
import { revisionBump } from "../storage/revision.ts";
import { binaryText, readDocBinary, textBinary, writeDocBinary } from "../storage/knowledge.ts";
import { isFile } from "../storage/files.ts";
import { scanBlock } from "../storage/frontmatter-bash.ts";
import { paths } from "../os/paths.ts";
import type { Doc } from "./doc.ts";
import { setList } from "./stages.ts";
import { setScalar } from "./summary.ts";
import { pageDirty } from "../status/dirty.ts";

/** A document as a binary string (one character per byte), as the writers read it. */
export function binaryDoc(ctx: JigCtx, rel: string): Doc {
  const text = readDocBinary(ctx, rel) ?? "";
  const scanned = scanBlock(text);
  return { rel, text, block: scanned?.block ?? "", has: scanned?.closed === true && isFile(paths.join(ctx.root, rel)) };
}

/** A document not yet at its path (`knowledge new`'s build), from its binary text. */
export function buildDoc(rel: string, text: string): Doc {
  const scanned = scanBlock(text);
  return { rel, text, block: scanned?.block ?? "", has: scanned?.closed === true };
}

/** `fm_set` on a build: the new binary text, or undefined (bash's message on standard error) when it refuses. */
export function setBuildScalar(d: Doc, key: string, value: string, out: Output): string | undefined {
  const set = setScalar(d, key, textBinary(value));
  if (set.ok) return set.text;
  if (set.message !== "") out.err(binaryText(set.message));
  return undefined;
}

/** `fm_list_set` on a build, with the items as text. */
export function setBuildList(d: Doc, key: string, items: readonly string[], out: Output): string | undefined {
  const set = setList(d, key, items.map(textBinary));
  if (set.text !== undefined) return set.text;
  if (set.message !== "") out.err(binaryText(set.message));
  return undefined;
}

/** `fm_set <doc> <key> <value>` on the document at `rel`: false when it refuses or cannot write. */
export function fmSetAt(ctx: JigCtx, rel: string, key: string, value: string, out: Output): boolean {
  const text = setBuildScalar(binaryDoc(ctx, rel), key, value, out);
  if (text === undefined || !writeDocBinary(ctx, rel, text)) return false;
  revisionBump(ctx.root, ctx.clock);
  pageDirty();
  return true;
}

/** `fm_list_set <doc> <key>` with `items` on the document at `rel`: false when it refuses or cannot write. */
export function fmListSetAt(ctx: JigCtx, rel: string, key: string, items: readonly string[], out: Output): boolean {
  const text = setBuildList(binaryDoc(ctx, rel), key, items, out);
  if (text === undefined || !writeDocBinary(ctx, rel, text)) return false;
  revisionBump(ctx.root, ctx.clock);
  pageDirty();
  return true;
}
