// `.ai/knowledge`: which documents there are, and whether the file a stub links is one an agent may read.
//
// The walk is bash's `jig_knowledge_docs`: `find .ai/knowledge -type f -name '*.md' | sort` in the C
// locale, less the three global documents. The source check is `jig_knowledge_read_path_v`'s.

import type { Ctx } from "../context.ts";
import { exists, isDir, isFile, isSymlink, linkCount, makeDirs, physicalDir, readBytes, readDirEntries, readText, realPath, removeForce, rename, writeFile, writeViaTemp } from "../os/files.ts";
import { paths, slashed } from "../os/paths.ts";
import { sortBytes } from "./bytes.ts";
import { FrontmatterError, loadYaml, parseFrontmatter, readFrontmatter, startsWithFence } from "./frontmatter.ts";
import { bashFields, getScalar, scanBlock } from "./frontmatter-bash.ts";
import type { Fault, ParsedFrontmatter } from "./frontmatter.ts";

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
 * any file 0.51.2 reads, exactly as 0.51.2 does. `documentFaults` says what was wrong, and
 * `jig context` and `jig knowledge` print it (`warnMalformed`, `knowledge check`), so a lost field is not lost in silence.
 */
export function documentFrontmatter(ctx: Pick<Ctx, "root">, rel: string): ParsedFrontmatter | undefined {
  const file = paths.join(ctx.root, rel);
  try {
    return readFrontmatter(file);
  } catch (e) {
    if (!(e instanceof FrontmatterError)) throw e;
    const text = readText(file);
    if (text === undefined) return undefined;
    const scanned = scanBlock(text);
    return scanned === undefined || !scanned.closed ? undefined : { data: bashFields(scanned.block), bodyLine: 0, unquoted: [] };
  }
}

export interface DocumentFaults {
  /** Why the YAML reader refuses the document, which is then read line by line; none when it reads it. */
  readonly refused: readonly Fault[];
  /** Values read whole that want quotes for any other YAML reader. */
  readonly unquoted: readonly Fault[];
}

/** What YAML finds wrong with the frontmatter of a document (relative to the root). Await `prepareDocuments` first. */
export function documentFaults(ctx: Pick<Ctx, "root">, rel: string): DocumentFaults {
  const text = readText(paths.join(ctx.root, rel));
  return text === undefined ? { refused: [], unquoted: [] } : textFaults(text);
}

/** `documentFaults` of a document's text. */
export function textFaults(text: string): DocumentFaults {
  if (scanBlock(text)?.closed === false) return { refused: [{ line: 1, reason: "the frontmatter is never closed" }], unquoted: [] };
  try {
    return { refused: [], unquoted: parseFrontmatter(text)?.unquoted ?? [] };
  } catch (e) {
    if (e instanceof FrontmatterError) return { refused: e.faults, unquoted: [] };
    throw e;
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

// --- writes that keep every byte ------------------------------------------------------
//
// bash's writers (awk in the C locale) carry bytes that are not UTF-8 through unchanged. The writes below take and give
// a "binary string": one character per byte (latin1), so a document keeps them too.

/** A file's bytes as a binary string (one character per byte); undefined when it cannot be read. `p` is absolute. */
export function readBinary(p: string): string | undefined {
  return readBytes(p)?.toString("latin1");
}

/** A knowledge file (relative to the root) as a binary string. */
export function readDocBinary(ctx: Pick<Ctx, "root">, rel: string): string | undefined {
  return readBinary(paths.join(ctx.root, rel));
}

/** `_fm_replace` of a binary string: through `<file>.tmp.<pid>` and a rename; false when it cannot. */
export function writeDocBinary(ctx: Pick<Ctx, "root">, rel: string, text: string): boolean {
  return writeViaTemp(paths.join(ctx.root, rel), Buffer.from(text, "latin1"));
}

/** A binary string as text: what bash prints of it, read back as UTF-8. */
export function binaryText(text: string): string {
  return Buffer.from(text, "latin1").toString("utf8");
}

/** Text (an argument) as the binary string of its UTF-8 bytes. */
export function textBinary(text: string): string {
  return Buffer.from(text, "utf8").toString("latin1");
}

export type PlaceResult = "placed" | "unwritable" | "unmovable";

/**
 * `km_new`'s last steps: the finished document written to `<file>.new.<pid>` beside its path (the directory made first)
 * and moved into place in one step; the build is removed when either step fails. `rel` is relative to the root.
 */
export function placeNewDoc(ctx: Pick<Ctx, "root">, rel: string, text: string): PlaceResult {
  const file = paths.join(ctx.root, rel);
  const build = `${file}.new.${process.pid}`;
  try {
    makeDirs(paths.dirname(file));
    writeFile(build, Buffer.from(text, "latin1"));
  } catch {
    removeQuietly(build);
    return "unwritable";
  }
  try {
    rename(build, file);
  } catch {
    removeQuietly(build);
    return "unmovable";
  }
  return "placed";
}

function removeQuietly(p: string): void {
  try {
    removeForce(p);
  } catch {
    // nothing to do
  }
}

/** `[ -e path ]` for a path relative to the root (a link is followed). */
export function existsAt(ctx: Pick<Ctx, "root">, rel: string): boolean {
  return exists(paths.join(ctx.root, rel));
}

/** `[ -L path ]` for a path relative to the root. */
export function isLinkAt(ctx: Pick<Ctx, "root">, rel: string): boolean {
  return isLink(paths.join(ctx.root, rel));
}

/** `stat -c %h` of a path relative to the root; undefined when it cannot be asked. */
export function linkCountAt(ctx: Pick<Ctx, "root">, rel: string): number | undefined {
  return linkCount(paths.join(ctx.root, rel));
}

/** `cd -P <dir> && pwd -P` of the root, and of the directory holding a path relative to it; undefined when it cannot be entered. */
export function physicalRoot(ctx: Pick<Ctx, "root">): string | undefined {
  return physicalDir(ctx.root);
}

export function physicalDirOf(ctx: Pick<Ctx, "root">, rel: string): string | undefined {
  return physicalDir(paths.dirname(paths.join(ctx.root, rel)));
}
