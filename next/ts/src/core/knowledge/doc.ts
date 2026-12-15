// A knowledge document as the `jig knowledge` reads see it: the text and the frontmatter block bash's line reader
// (scripts/lib/frontmatter.sh) gives, never the YAML library's. `knowledge check` judges the very bytes bash judges,
// a duplicate key or `Text with: a colon` included, so the bash reading is the one these commands use.

import type { Ctx } from "../context.ts";
import { git, text as gitText } from "../exec.ts";
import { die } from "../errors.ts";
import { getList, getScalar, scanBlock } from "../storage/frontmatter-bash.ts";
import { isFile } from "../storage/files.ts";
import { knowledgeDocs } from "./docs.ts";
import { readDocText } from "../storage/knowledge.ts";
import { paths } from "../os/paths.ts";

type RootCtx = Pick<Ctx, "root">;

export interface Doc {
  /** Relative to the project root. */
  readonly rel: string;
  /** The raw text; empty when it cannot be read. */
  readonly text: string;
  /** `fm_block`: the lines between the opening `---` and the first closing one (to the end when none closes it). */
  readonly block: string;
  /** `fm_has`: starts with a `---` line and has a closing one (and is a file). */
  readonly has: boolean;
}

export function loadDoc(ctx: RootCtx, rel: string): Doc {
  const text = readDocText(ctx, rel) ?? "";
  const scanned = scanBlock(text);
  return { rel, text, block: scanned?.block ?? "", has: scanned?.closed === true && isFile(paths.join(ctx.root, rel)) };
}

/** `fm_get`. */
export function fmGet(d: Doc, key: string): string {
  return getScalar(d.block, key);
}

/** `fm_list`, one entry per item (an empty item of a block list included). */
export function fmList(d: Doc, key: string): string[] {
  return getList(d.block, key);
}

/** `$(fm_list ...)`: the items joined by newlines with the trailing newlines removed; empty when no item has any text. */
export function listText(items: readonly string[]): string {
  return items.join("\n").replace(/\n+$/, "");
}

/** The non-empty lines of a list's text, as a `while read` over it with an empty-line guard sees them. */
export function nonEmpty(items: readonly string[]): string[] {
  return items.filter((i) => i !== "");
}

/** `jig_knowledge_source`: the `source:` of the block (read even from an unclosed one). */
export function docSource(d: Doc): string {
  return fmGet(d, "source");
}

/** `km_docs` as documents. */
export function allDocs(ctx: RootCtx): Doc[] {
  return knowledgeDocs(ctx).map((rel) => loadDoc(ctx, rel));
}

/**
 * `jig_repo_files`: every path git tracks and every untracked one it does not ignore, sorted by bytes and unique.
 * Nothing when git cannot say.
 */
export async function repoFiles(ctx: Pick<Ctx, "root" | "exec">): Promise<string[]> {
  const out = new Set<string>();
  for (const args of [["ls-files", "-z"], ["ls-files", "-z", "--others", "--exclude-standard"]]) {
    const r = await git(ctx, ctx.root, args);
    if (r.code !== 0) continue;
    // `tr '\0' '\n'`, then the empty lines dropped: a name with a newline in it is two lines.
    for (const f of gitText(r.stdout).replaceAll("\0", "\n").split("\n")) if (f !== "") out.add(f);
  }
  return [...out];
}

/** `km_tracked_list`: every path git tracks; throws `could not list the files git tracks` when git cannot say. */
export async function trackedFiles(ctx: Pick<Ctx, "root" | "exec">): Promise<Set<string>> {
  const r = await git(ctx, ctx.root, ["ls-files", "-z"]);
  if (r.code !== 0) throw die("knowledge check: could not list the files git tracks");
  const out = new Set<string>();
  for (const f of gitText(r.stdout).replaceAll("\0", "\n").split("\n")) if (f !== "") out.add(f);
  return out;
}

/** `jig_glob_pattern`: the glob as a shell pattern with `?`, `[`, `]` and `\` literal, which git also reads as a pathspec. */
export function globPattern(glob: string): string {
  let g = glob.replaceAll("\\", "\\\\").replaceAll("?", "\\?").replaceAll("[", "\\[").replaceAll("]", "\\]");
  g = g.replaceAll("**/", "*").replaceAll("**", "*");
  if (g.endsWith("/")) g = `${g}*`;
  return g;
}
