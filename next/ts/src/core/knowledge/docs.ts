// The knowledge documents `jig context` considers, and what it reads for each.

import type { Ctx, Output } from "../context.ts";
import { die } from "../errors.ts";
import { GLOBAL_DOCS, documentFaults, documentFrontmatter, knowledgeFiles, prepareDocuments, sourceReadable } from "../storage/knowledge.ts";
import type { Fault } from "../storage/frontmatter.ts";
import { sortBytes } from "../storage/bytes.ts";
import { printable } from "../text.ts";
import type { Frontmatter } from "../../schemas/frontmatter.ts";
import { commaWords, pathMatchesAny, statusResolvable } from "./match.ts";

type RootCtx = Pick<Ctx, "root">;

/** `jig_knowledge_docs`: every document under `.ai/knowledge` that can carry frontmatter (the three globals do not), root-relative, sorted. */
export function knowledgeDocs(ctx: RootCtx): string[] {
  const globals = new Set(GLOBAL_DOCS.map((g) => `.ai/knowledge/${g}`));
  return knowledgeFiles(ctx).filter((f) => !globals.has(f));
}

/** `line 4: Map keys must be unique`. */
export function faultText(f: Fault): string {
  return f.line === undefined ? f.reason : `line ${f.line}: ${f.reason}`;
}

/**
 * One warning on stderr for each knowledge document the YAML reader refuses, whatever its status, and how many there were.
 * `command` is the prefix (`context`, `knowledge`). The document is read all the same, line by line.
 */
export async function warnMalformed(ctx: RootCtx, out: Pick<Output, "err">, command: string): Promise<number> {
  await prepareDocuments(ctx);
  let n = 0;
  for (const rel of knowledgeDocs(ctx)) {
    const first = documentFaults(ctx, rel).refused[0];
    if (first === undefined) continue;
    n++;
    out.err(`jig: warning: ${command}: ${rel}: invalid frontmatter, ${faultText(first)}; a field may be missing or wrong; fix the document (jig knowledge check names every fault)\n`);
  }
  return n;
}

/** `fm_get`: a scalar's text; empty for an absent key or a list. */
export function scalar(data: Frontmatter, key: string): string {
  const v = data[key];
  return typeof v === "string" ? v : "";
}

/** `fm_list`: the items of a list, empty ones dropped; nothing for an absent key or a scalar. */
export function list(data: Frontmatter, key: string): string[] {
  const v = data[key];
  if (!Array.isArray(v)) return [];
  return v.filter((i): i is string => typeof i === "string" && i !== "");
}

/**
 * `_ctx_doc_reason_v`: `paths: <glob>` or `domains: <domain>` for the first entry that matches (the
 * `paths` list is asked before `domains`), or undefined when neither does.
 */
export function docReason(data: Frontmatter, files: readonly string[], haveFiles: boolean, domains: readonly string[]): string | undefined {
  if (haveFiles) {
    for (const item of list(data, "paths")) if (pathMatchesAny(item, files)) return `paths: ${item}`;
  }
  if (domains.length > 0) {
    for (const item of list(data, "domains")) if (domains.includes(item)) return `domains: ${item}`;
  }
  return undefined;
}

/**
 * `_ctx_read_path`: what the agent reads for a selected document: its own path, or the source of a stub.
 * Refuses when the source is not a regular file inside the repository.
 */
export function readPath(ctx: RootCtx, doc: string, source: string): string {
  if (source === "") return doc;
  if (!sourceReadable(ctx, source)) {
    throw die(`context: ${doc} is selected but its source ${source} is missing; fix the link or reject the stub`);
  }
  return source;
}

export interface MatchedDoc extends ExemplarSource {
  readonly path: string;
  readonly reason: string;
}

/**
 * `_ctx_matched_docs`: one row per document that matches the files or the domains, sorted by row text.
 * `all` lifts the status rule. A document that is `load: stage` is never listed here.
 */
export function matchedDocs(ctx: RootCtx, files: readonly string[], haveFiles: boolean, domainsArg: string, all: boolean): MatchedDoc[] {
  const domains = commaWords(domainsArg);
  const rows: MatchedDoc[] = [];
  for (const doc of knowledgeDocs(ctx)) {
    const fm = documentFrontmatter(ctx, doc);
    if (fm === undefined) continue;
    const data = fm.data;
    if (scalar(data, "load") === "stage") continue;
    if (!all && !statusResolvable(scalar(data, "status"))) continue;
    let reason = docReason(data, files, haveFiles, domains);
    if (reason === undefined) continue;
    const source = scalar(data, "source");
    const shown = readPath(ctx, doc, source);
    if (source !== "") reason = `${reason}; linked by ${scalar(data, "id")}`;
    rows.push({ path: shown, reason, id: scalar(data, "id"), exemplars: exemplarsOf(data) });
  }
  return rows;
}

// --- exemplars: the files of the project a document names as the ones to write like -----------------------------------

/** Why a path cannot name an exemplar; empty when it can. Brackets, spaces and non-ASCII letters are file names' own. */
export function exemplarProblem(path: string): string {
  if (path === "") return "empty path";
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) return "must be repository-relative";
  if (/[\\"#*\t\n\r]/.test(path)) return "may not contain a backslash, '\"', '#', '*', a tab or a line break";
  if (path.endsWith("/")) return "names a directory; one file is needed";
  if (path.split("/").some((p) => p === "" || p === "." || p === "..")) return "must be a plain file path without dot segments";
  return "";
}

/** The exemplars a document hands out: none unless its status resolves, so `--all` shows no unagreed pointer. */
export function exemplarsOf(data: Frontmatter): string[] {
  return statusResolvable(scalar(data, "status")) ? list(data, "exemplars") : [];
}

export interface ExemplarSource {
  readonly id: string;
  readonly exemplars: readonly string[];
}

/**
 * The `exemplar:` rows of `jig context` for the selected documents, in their order: one per path, sorted by bytes, with
 * every id that names it. A path that is no readable file of the repository is said to be missing and refuses nothing.
 */
export function exemplarLines(ctx: RootCtx, docs: readonly ExemplarSource[]): string {
  const named = new Map<string, Set<string>>();
  for (const d of docs) {
    for (const p of d.exemplars) named.set(p, (named.get(p) ?? new Set()).add(d.id));
  }
  let text = "";
  for (const p of sortBytes([...named.keys()])) {
    const ids = printable([...(named.get(p) as Set<string>)].join(", "));
    const there = exemplarProblem(p) === "" && sourceReadable(ctx, p);
    text += `exemplar:  ${printable(p)}  (${there ? "example to follow for" : "missing; named by"} ${ids})\n`;
  }
  return text;
}
