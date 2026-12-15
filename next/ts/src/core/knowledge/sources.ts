// `jig knowledge sources [--diff <id>] [--json]`: every stub with the state of the file it links, or the difference
// between the text approved for one stub and that file now (km_sources, km_sources_list, km_sources_diff,
// _km_sources_json, _km_sources_diff_json).

import type { JigCtx, Output } from "../context.ts";
import { JigError, die } from "../errors.ts";
import { git, text } from "../exec.ts";
import { hashList } from "../git/hash.ts";
import { cleanText, jsonIntOrNull, jsonQuote, jsonStrOrNull, utf8Clean } from "../json.ts";
import { fileSize, isFile, readBytes } from "../storage/files.ts";
import { sourceReadable } from "../storage/knowledge.ts";
import { paths } from "../os/paths.ts";
import { decidableJson, decidableReasons, waitingDecision, waitingTop } from "./decidable.ts";
import type { HoldRow } from "./decidable.ts";
import { docSource, fmGet } from "./doc.ts";
import type { Doc } from "./doc.ts";
import { statusResolvable } from "./match.ts";
import { sourceStates } from "./stale.ts";
import { docById } from "./summary.ts";
import { unifiedDiff } from "./udiff.ts";

/** `wc -c` of a source that is a regular file, as text; empty otherwise. */
function sizeOf(ctx: JigCtx, src: string): string {
  const abs = paths.join(ctx.root, src);
  if (!isFile(abs)) return "";
  const n = fileSize(abs);
  return n === undefined ? "" : String(n);
}

function sourcesList(ctx: JigCtx, states: Awaited<ReturnType<typeof sourceStates>>): string {
  let text = "";
  let changed = 0;
  let unrecorded = 0;
  let missing = 0;
  for (const s of states) {
    if (s.state === "changed") changed++;
    else if (s.state === "unrecorded") unrecorded++;
    else if (s.state === "missing") missing++;
    const size = s.state === "missing" ? "" : sizeOf(ctx, s.src);
    text += `${s.state.padEnd(11)} ${s.doc.rel} -> ${s.src}${size === "" ? "" : ` (${size} bytes)`}\n`;
  }
  return `${text}knowledge sources: ${states.length} linked, ${changed} changed, ${unrecorded} unrecorded, ${missing} missing\n`;
}

interface DiffFacts {
  readonly doc: Doc;
  readonly src: string;
  readonly state: string;
  /** The recorded hash; empty when none, or when the source is missing. */
  readonly hash: string;
  /** Whether git still has the approved text. */
  readonly stored: boolean;
}

/** `_km_diff_facts <id>`. */
async function diffFacts(ctx: JigCtx, id: string): Promise<DiffFacts> {
  const doc = docById(ctx, id);
  const src = docSource(doc);
  if (src === "") throw new JigError("not-found", `knowledge sources: ${id} links no source`);
  if (!sourceReadable(ctx, src)) return { doc, src, state: "missing", hash: "", stored: false };
  const hash = fmGet(doc, "source_hash");
  let state: string;
  if (hash === "") state = "unrecorded";
  else {
    let current = "";
    try {
      current = (await hashList(ctx, ctx.root, [src]))[0] ?? "";
    } catch {
      current = "";
    }
    state = current === hash ? "ok" : "changed";
  }
  let stored = false;
  if (state === "changed") stored = (await git(ctx, ctx.root, ["cat-file", "-e", `${hash}^{blob}`])).code === 0;
  return { doc, src, state, hash, stored };
}

/** `_km_diff_text`: the unified diff of the approved text against the source now. */
async function diffText(ctx: JigCtx, f: DiffFacts): Promise<Buffer> {
  const old = await git(ctx, ctx.root, ["cat-file", "-p", f.hash]);
  if (old.code !== 0) throw die(`knowledge sources: could not read ${f.hash}`);
  const now = readBytes(paths.join(ctx.root, f.src)) ?? Buffer.alloc(0);
  // Compared as bytes, one character per byte, and given back as those bytes.
  const d = unifiedDiff(old.stdout.toString("latin1"), now.toString("latin1"), `${f.src} (approved)`, f.src);
  return Buffer.from(d, "latin1");
}

async function sourcesDiff(ctx: JigCtx, id: string): Promise<string> {
  const f = await diffFacts(ctx, id);
  switch (f.state) {
    case "missing":
      throw die(`knowledge sources: ${id} links ${f.src}, which is missing`);
    case "unrecorded":
      return `knowledge sources: ${id} has no recorded source_hash; review ${f.src} whole\n`;
    case "ok":
      return `knowledge sources: ${f.src} is unchanged since it was approved\n`;
  }
  if (!f.stored) return `knowledge sources: no stored text for ${f.hash}; review ${f.src} whole\n`;
  return text(await diffText(ctx, f));
}

/** `knowledge sources [--diff <id>]`. */
export async function knowledgeSources(ctx: JigCtx, args: readonly string[], out: Output): Promise<number> {
  if (args.length === 0) {
    out.out(sourcesList(ctx, await sourceStates(ctx)));
    return 0;
  }
  if (args[0] !== "--diff" || args.length !== 2) throw die("usage: jig knowledge sources [--diff <id>]");
  out.out(await sourcesDiff(ctx, args[1] as string));
  return 0;
}

/**
 * `_km_json_records`: the records joined by commas, each one free of bytes that are not UTF-8; one that held such bytes
 * ends in `"lossy":true}` instead of `"lossy":false}`.
 */
export function jsonRecords(recs: readonly string[]): string {
  return recs
    .map((r) => {
      const c = cleanText(r);
      return c.lossy ? c.text.replace(/"lossy":false\}$/, '"lossy":true}') : c.text;
    })
    .join(",");
}

/** `_km_sources_json`: the data of `knowledge sources --json`. */
export async function sourcesJson(ctx: JigCtx): Promise<string> {
  const w = await waitingTop(ctx);
  const states = await sourceStates(ctx);
  const rows: HoldRow[] = states.map((s) =>
    s.state === "changed" || s.state === "missing" ? { path: s.doc.rel, src: s.src, hash: fmGet(s.doc, "source_hash") } : { path: s.doc.rel, src: "", hash: "" },
  );
  const reasons = await decidableReasons(ctx, w, rows);
  let changed = 0;
  let unrecorded = 0;
  let missing = 0;
  let landed = 0;
  const recs: string[] = [];
  for (let i = 0; i < states.length; i++) {
    const s = states[i] as (typeof states)[number];
    const reason = reasons[i] ?? "not-on-base";
    if (reason === "landed" && (s.state === "changed" || s.state === "unrecorded")) landed++;
    if (s.state === "changed") changed++;
    else if (s.state === "unrecorded") unrecorded++;
    else if (s.state === "missing") missing++;
    const size = s.state === "missing" ? "" : sizeOf(ctx, s.src);
    const status = fmGet(s.doc, "status");
    let rec = `{"id":${jsonQuote(fmGet(s.doc, "id"))},"state":${jsonQuote(s.state)},"status":${jsonStrOrNull(status)}`;
    rec += `,"path":${jsonQuote(s.doc.rel)},"source":${jsonQuote(s.src)},"bytes":${jsonIntOrNull(size)}`;
    rec += `,"waiting":${await waitingDecision(ctx, w, s.doc.rel, status, fmGet(s.doc, "source_hash"))}`;
    recs.push(`${rec}${decidableJson(reason)},"lossy":false}`);
  }
  const counts = `{"linked":${states.length},"changed":${changed},"unrecorded":${unrecorded},"missing":${missing},"landed":${landed}}`;
  return `{"sources":[${jsonRecords(recs)}],"counts":${counts},"waiting":${w === undefined ? "null" : w.json}}`;
}

/** `_km_sources_diff_json <id>`: the data of `knowledge sources --diff <id> --json`. */
export async function sourcesDiffJson(ctx: JigCtx, id: string): Promise<string> {
  const f = await diffFacts(ctx, id);
  const status = fmGet(f.doc, "status");
  const state = statusResolvable(status) ? f.state : status === "" ? "unknown" : status;
  let diff = "null";
  let lossy = false;
  if (f.state === "changed" && f.stored) {
    const c = utf8Clean(await diffText(ctx, f));
    if (c.text !== "") diff = jsonQuote(c.text);
    lossy = c.lossy;
  }
  const name = cleanText(f.src);
  if (name.lossy) lossy = true;
  return (
    `{"id":${jsonQuote(id)},"source":${jsonQuote(name.text)},"state":${jsonQuote(state)},"approved_hash":${jsonStrOrNull(f.hash)}` +
    `,"diff":${diff},"lossy":${lossy ? "true" : "false"}}`
  );
}
