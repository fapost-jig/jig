// The YAML frontmatter of a markdown file: the block between the first line `---` and the next.
//
// Real YAML, so the `yaml` library reads it, with the failsafe schema (every scalar a string, no
// implicit typing) and a LineCounter for the line number of an error. Interpreting the fields
// (types, paths, domains) is `jig context`, not this module.

import { JigError } from "../errors.ts";
import { readHead, readText } from "../os/files.ts";
import type { Frontmatter, FrontmatterValue } from "../../schemas/frontmatter.ts";

// The YAML library is the largest thing the command line loads, and most calls never meet a document with
// frontmatter: it is imported on first need (`loadYaml`), before the synchronous readers below are used.
type YamlModule = typeof import("yaml");
let yaml: YamlModule | undefined;

/** Load the YAML reader; every caller of `parseFrontmatter` and `readFrontmatter` awaits this first. */
export async function loadYaml(): Promise<void> {
  yaml ??= await import("yaml");
}

/** Whether a file starts with a frontmatter fence: the one question that decides if `loadYaml` is needed. */
export function startsWithFence(file: string): boolean {
  const head = readHead(file, 3);
  return head !== undefined && head.length === 3 && head.toString("latin1") === "---";
}

/** The shape the failsafe schema gives: a map of strings, lists and maps (schemas/frontmatter.ts holds the same rule as a zod type). */
function isValue(v: unknown): v is FrontmatterValue {
  if (typeof v === "string") return true;
  if (Array.isArray(v)) return v.every(isValue);
  if (typeof v === "object" && v !== null) return Object.values(v).every(isValue);
  return false;
}

function isFrontmatter(v: unknown): v is Frontmatter {
  return typeof v === "object" && v !== null && !Array.isArray(v) && Object.values(v).every(isValue);
}

/** One fault of a frontmatter as YAML: the line of the file (undefined when YAML names none) and what YAML says of it. */
export interface Fault {
  readonly line: number | undefined;
  readonly reason: string;
}

/** A frontmatter the YAML reader refuses, with every fault found in it, one to a line. */
export class FrontmatterError extends JigError {
  readonly faults: readonly Fault[];

  constructor(name: string, faults: readonly Fault[]) {
    const first = faults[0] as Fault;
    super("failed", `${first.line === undefined ? name : `${name}:${first.line}`}: invalid frontmatter: ${first.reason}`);
    this.faults = faults;
  }
}

/**
 * The YAML errors that cost a reader nothing: a value that starts with a character YAML reserves (`@x`), or a glob that is
 * only stars. The parsed document holds its text whole, so the document is read; only its quotes are missing.
 */
const UNQUOTED: ReadonlySet<string> = new Set(["BAD_SCALAR_START", "BAD_ALIAS"]);

export interface ParsedFrontmatter {
  readonly data: Frontmatter;
  /** The line of the file where the body starts (1-based). */
  readonly bodyLine: number;
  /** Values read whole that another YAML reader refuses for want of quotes (an unquoted `*.md`); none in most documents. */
  readonly unquoted: readonly Fault[];
}

/** The first fault of each line: YAML often follows one mistake with a second message about the same place. */
function onePerLine(faults: readonly Fault[]): Fault[] {
  const seen = new Set<number>();
  return faults.filter((f) => f.line === undefined || (!seen.has(f.line) && seen.add(f.line)));
}

/** The frontmatter of `text`, or undefined when it has none. Throws `FrontmatterError` naming the file and line on bad YAML. */
export function parseFrontmatter(text: string, name = "<text>"): ParsedFrontmatter | undefined {
  const all = text.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
  if (all[0] !== "---") return undefined;
  const end = all.indexOf("---", 1);
  if (end < 0) return undefined;
  const block = all.slice(1, end).join("\n");

  if (yaml === undefined) throw new Error("the YAML reader is not loaded: await loadYaml() first");
  const { Scalar, isCollection, isScalar, isSeq } = yaml;
  const lineCounter = new yaml.LineCounter();
  const doc = yaml.parseDocument(block, { schema: "failsafe", lineCounter, uniqueKeys: true });
  const bad: Fault[] = [];
  const unquoted: Fault[] = [];
  for (const e of doc.errors) {
    const pos = e.linePos?.[0];
    // +1: the opening `---` is line 1. The position YAML puts in the message counts from the block, so it goes.
    const fault = { line: pos ? pos.line + 1 : undefined, reason: (e.message.split("\n")[0] as string).replace(/ at line \d+, column \d+:?$/, "") };
    (UNQUOTED.has(e.code) ? unquoted : bad).push(fault);
  }
  // YAML takes `!gen/**` for a tag, `&gen/**` for an anchor and `[a: b]` for a map, and drops the text without an error.
  const at = (range: readonly number[] | null | undefined): number | undefined => (range ? lineCounter.linePos(range[0] as number).line + 1 : undefined);
  yaml.visit(doc, {
    Alias: (_key, node) => {
      if (node.resolve(doc) !== undefined) {
        bad.push({ line: at(node.range), reason: `YAML reads '*${node.source}' as the value of another key` });
        return undefined;
      }
      // An alias that names no anchor is a glob somebody wrote without quotes; toJS would throw on it.
      unquoted.push({ line: at(node.range), reason: `YAML reads '*${node.source}' as an alias` });
      return new Scalar(`*${node.source}`);
    },
    Node: (_key, node) => {
      if (node.tag !== undefined) bad.push({ line: at(node.range), reason: `YAML reads a leading '!' as a tag: ${node.tag}` });
      else if ((isScalar(node) || isCollection(node)) && node.anchor !== undefined) bad.push({ line: at(node.range), reason: `YAML reads a leading '&' as an anchor: &${node.anchor}` });
      if (!isSeq(node)) return;
      for (const item of node.items) {
        if (isCollection(item)) bad.push({ line: at(item.range), reason: "an item of a list is not plain text" });
      }
    },
  });
  if (bad.length === 0) {
    const data: unknown = doc.toJS() ?? {};
    if (isFrontmatter(data)) return { data, bodyLine: end + 2, unquoted: onePerLine(unquoted) };
    bad.push({ line: undefined, reason: "not a map of text, lists and maps" });
  }
  throw new FrontmatterError(name, onePerLine([...bad, ...unquoted]));
}

export function readFrontmatter(file: string): ParsedFrontmatter | undefined {
  const text = readText(file);
  if (text === undefined) return undefined;
  return parseFrontmatter(text, file);
}
