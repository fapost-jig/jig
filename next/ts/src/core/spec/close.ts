// `jig spec close <id> [--leftovers-handled]` (spec_close, spec_close_dir, spec_leftovers in scripts/lib/spec.sh): remove
// a spec whose work is done, in the change that finished it, to trash.

import type { JigCtx } from "../context.ts";
import { die } from "../errors.ts";
import { paths } from "../os/paths.ts";
import { isDir, isFile, isReadableFile, makeDirs, move, readByteString } from "../storage/spec.ts";
import { SP } from "./awk.ts";
import { trashDest } from "./draft.ts";
import type { SpecOut } from "./out.ts";
import { textOf } from "./out.ts";
import { AI_DIR, specsDir, validId } from "./project.ts";
import { awkLines, epicLine } from "./roadmap.ts";
import { raise } from "./start.ts";
import { withEpicHint } from "./onepic.ts";

const RE_OPEN_ITEM = new RegExp(`^${SP}*[-*]${SP}+\\[ \\]`);
const RE_OPEN_LEAD = new RegExp(`^${SP}*[-*]${SP}+\\[ \\]${SP}*`);
const RE_BULLET = new RegExp(`^[-*]${SP}+`);
const RE_QUESTIONS = new RegExp(`^## Open questions${SP}*$`);
const RE_ASIDE = new RegExp(`^## Set aside${SP}*$`);
const RE_ASSUMPTIONS = new RegExp(`^## Assumptions left untested${SP}*$`);

/**
 * `spec_leftovers`: what removing the spec would lose, one line each: `item: <text>` for every unchecked roadmap item,
 * fog included, and `question:` / `aside:` / `assumption:` for every entry of the spec's "Open questions", "Set aside"
 * and "Assumptions left untested" sections. `<placeholder>` entries are not leftovers.
 */
export function leftovers(roadmap: string | undefined, spec: string | undefined): string[] {
  const out: string[] = [];
  if (roadmap !== undefined) {
    for (const line of awkLines(roadmap)) {
      if (!RE_OPEN_ITEM.test(line)) continue;
      const t = line.replace(RE_OPEN_LEAD, "");
      if (!t.startsWith("<")) out.push(`item: ${t}`);
    }
  }
  if (spec !== undefined) {
    let kind = "";
    for (const line of awkLines(spec)) {
      if (line.startsWith("## ")) {
        kind = RE_QUESTIONS.test(line) ? "question" : RE_ASIDE.test(line) ? "aside" : RE_ASSUMPTIONS.test(line) ? "assumption" : "";
        continue;
      }
      if (kind !== "" && RE_BULLET.test(line)) {
        const t = line.replace(RE_BULLET, "");
        if (!t.startsWith("<") && t !== "") out.push(`${kind}: ${t}`);
      }
    }
  }
  return out;
}

/** `spec_close_dir`: refuse while leftovers are undecided, then move the spec to trash. */
export function closeDir(ctx: JigCtx, id: string, who: string, handled: boolean, out: SpecOut): void {
  const dir = paths.join(specsDir(ctx.root), id);
  const roadmap = paths.join(dir, "roadmap.md");
  const spec = paths.join(dir, "spec.md");
  const held = leftovers(isFile(roadmap) ? readByteString(roadmap) : undefined, isFile(spec) ? readByteString(spec) : undefined);
  if (held.length > 0 && !handled) {
    out.err(`${held.map((l) => `  ${textOf(l)}`).join("\n")}\n`);
    throw die(
      `${who}: ${AI_DIR}/specs/${id} still holds what knowledge does not (above); move each one to another spec or task, or drop it, then run again with --leftovers-handled`,
    );
  }
  const dest = trashDest(ctx.root, ctx.clock, `spec-${id}`);
  const relDest = dest.startsWith(`${ctx.root}/`) ? dest.slice(ctx.root.length + 1) : dest;
  if (!makeDirs(paths.dirname(dest))) throw die(`${who}: cannot create ${relDest.slice(0, relDest.lastIndexOf("/"))}`);
  if (!move(dir, dest)) throw die(`${who}: could not move ${AI_DIR}/specs/${id} to ${relDest}`);
  raise(ctx, out);
  out.out(`removed: ${AI_DIR}/specs/${id} -> ${relDest}\n`);
}

/** `spec_close <id> [--leftovers-handled]`; `quiet` is JIG_QUIET. */
export async function specClose(init: () => Promise<JigCtx>, args: readonly string[], out: SpecOut, quiet: boolean): Promise<void> {
  if (args.length < 1) throw die("spec close: missing spec id (usage: jig spec close <id> [--leftovers-handled])");
  const id = args[0] as string;
  let handled = false;
  for (const a of args.slice(1)) {
    if (a !== "--leftovers-handled") throw die(`spec close: unexpected argument: ${a}`);
    handled = true;
  }
  if (!validId(id)) throw die(`spec close: invalid spec id: ${id}`);
  const ctx = await init();
  const dir = paths.join(specsDir(ctx.root), id);
  if (!isDir(dir)) throw die(await withEpicHint(ctx, id, `spec close: no such spec: ${AI_DIR}/specs/${id}`));
  const roadmap = paths.join(dir, "roadmap.md");
  if (isFile(roadmap)) {
    const text = isReadableFile(roadmap) ? readByteString(roadmap) : undefined;
    const line = text === undefined ? undefined : epicLine(text);
    if (line === undefined || line !== "") {
      throw die(`spec close: ${id} is built on an epic; close it with \`jig spec epic ${id} --finish\` on the epic`);
    }
  }
  closeDir(ctx, id, "spec close", handled, out);
  if (!quiet) {
    out.err(`jig: spec close: commit the removal together with the change that finished the spec, or ship it on its own with \`jig spec ship ${id}\`\n`);
  }
}
