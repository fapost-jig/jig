// `.ai/knowledge`: which documents there are, and whether the file a stub links is one an agent may read.
//
// The walk is bash's `jig_knowledge_docs`: `find .ai/knowledge -type f -name '*.md' | sort` in the C
// locale, less the three global documents. The source check is `jig_knowledge_read_path_v`'s.

import type { Ctx } from "../context.ts";
import { exists, isDir, isFile, isSymlink, readBytes, readDirEntries, readText, realPath, writeViaTemp } from "../os/files.ts";
import { paths, slashed } from "../os/paths.ts";
import { sortBytes } from "./bytes.ts";
import { JigError } from "../errors.ts";
import { loadYaml, readFrontmatter, startsWithFence } from "./frontmatter.ts";
import { bashFields, getScalar, scanBlock } from "./frontmatter-bash.ts";
import type { ParsedFrontmatter } from "./frontmatter.ts";

export const GLOBAL_DOCS: readonly string[] = ["GLOSSARY.md", "ARCHITECTURE.md", "RULES.md"];

export function knowledgeDir(ctx: Pick<Ctx, "root">): string {
  return paths.join(ctx.root, ".ai", "knowledge");
}

function walk(dir: string, out: string[]): void {
  const entries = readDirEntries(dir);
  if (entries === undefined) return;
  for (const e of entries) {
    const p = `${dir}/${e.name}`;
    if (e.kind === "dir") walk(p, out);
    else if (e.kind === "file" && e.name.endsWith(".md")) out.push(p);
  }
}

/** Every `*.md` regular file under `.ai/knowledge` (a link is not followed), as paths relative to the root, sorted by bytes. */
export function knowledgeFiles(ctx: Pick<Ctx, "root">): string[] {
  const root = slashed(ctx.root).replace(/\/$/, "");
  const found: string[] = [];
  walk(`${root}/.ai/knowledge`, found);
  return sortBytes(found).map((p) => p.slice(root.length + 1));
}

/** `[ -f path ]`: a regular file, a link to one included. `path` is relative to the root. */
export function isFileAt(ctx: Pick<Ctx, "root">, rel: string): boolean {
  return isFile(paths.join(ctx.root, rel));
}

const isLink = isSymlink;

/**
 * Make the frontmatter reader ready for the documents of this project: the YAML library is loaded only when some
 * document starts with a fence, so a call over a project without any never pays for it. Await before `documentFrontmatter`.
 */
export async function prepareDocuments(ctx: Pick<Ctx, "root">): Promise<void> {
  for (const rel of knowledgeFiles(ctx)) {
    if (startsWithFence(paths.join(ctx.root, rel))) {
      await loadYaml();
      return;
    }
  }
}

/**
 * The frontmatter of a document (relative to the root); undefined when it has none or cannot be read. A document the YAML
 * reader refuses (bad YAML, a duplicate key, a value that is no map) is read as bash reads it, never refused: a port reads
 * any file 0.51.2 reads, exactly as 0.51.2 does.
 */
export function documentFrontmatter(ctx: Pick<Ctx, "root">, rel: string): ParsedFrontmatter | undefined {
  const file = paths.join(ctx.root, rel);
  try {
    return readFrontmatter(file);
  } catch (e) {
    if (!(e instanceof JigError)) throw e;
    const text = readText(file);
    if (text === undefined) return undefined;
    const scanned = scanBlock(text);
    return scanned === undefined || !scanned.closed ? undefined : { data: bashFields(scanned.block), bodyLine: 0 };
  }
}

/**
 * The tail of `jig_knowledge_read_path_v`: whether `src`, the `source:` of a stub, is a regular file
 * inside the repository. A path that could leave it, a link, or a file reached through a linked
 * directory that leads out is not.
 */
export function sourceReadable(ctx: Pick<Ctx, "root">, src: string): boolean {
  if (src.startsWith("/") || src.startsWith("../") || src.includes("/../") || src.endsWith("..")) return false;
  const full = paths.join(ctx.root, src);
  if (!isFileAt(ctx, src) || isLink(paths.join(ctx.root, src))) return false;
  const parts = src.split("/");
  let dir = "";
  let linked = false;
  for (let i = 0; i < parts.length - 1; i++) {
    dir = dir === "" ? (parts[i] as string) : `${dir}/${parts[i] as string}`;
    if (isLink(paths.join(ctx.root, dir))) {
      linked = true;
      break;
    }
  }
  if (!linked) return true;
  try {
    const physRoot = realPath(ctx.root);
    const phys = realPath(paths.dirname(full));
    return paths.inside(physRoot, phys);
  } catch {
    return false;
  }
}

/** The text of a knowledge file (relative to the root); undefined when it cannot be read. */
export function readDocText(ctx: Pick<Ctx, "root">, rel: string): string | undefined {
  return readText(paths.join(ctx.root, rel));
}

/**
 * Replace a knowledge file with `text` through `<file>.tmp.<pid>` and a rename (`_fm_replace`); false when it cannot.
 * The caller raises the clone's revision.
 */
export function writeDocText(ctx: Pick<Ctx, "root">, rel: string, text: string): boolean {
  return writeViaTemp(paths.join(ctx.root, rel), text);
}

/** `[ -d abs ]` and `[ -e abs ]` for an absolute path, the two questions a relative link in a document asks. */
export function isDirPath(abs: string): boolean {
  return isDir(abs);
}

export function existsPath(abs: string): boolean {
  return exists(abs);
}

/**
 * The `source:` of a document as the bytes the file holds, one character per byte: a name with bytes that are not
 * UTF-8 keeps them here, where the text read of the document has U+FFFD in their place. Empty when there is none.
 */
export function rawSource(ctx: Pick<Ctx, "root">, rel: string): Buffer {
  const bytes = readBytes(paths.join(ctx.root, rel));
  if (bytes === undefined) return Buffer.alloc(0);
  const block = scanBlock(bytes.toString("latin1"))?.block ?? "";
  return Buffer.from(getScalar(block, "source"), "latin1");
}
