// What the JSON reads of `jig knowledge` say about a decision: the write that waits in Jig's own tree
// (`ot_waiting_json`, `_km_waiting_top`, `_km_waiting_decision`), the documents origin's base already decided
// (`_km_landed_paths`), and whether a decision sent now would find a document where it is judged (`_km_decidable_reasons`).
// Local git reads only: no fetch, no network.

import type { JigCtx } from "../context.ts";
import { git, inOrder, text } from "../exec.ts";
import { baseRef } from "../git/read.ts";
import { hashList, stdinHash } from "../git/hash.ts";
import { jsonQuote, jsonStrOrNull } from "../json.ts";
import { cfg } from "../storage/config.ts";
import { readText } from "../storage/files.ts";
import { isFileAt } from "../storage/knowledge.ts";
import { ownTreeRecordFile } from "../storage/revision.ts";
import { loadDoc, docSource, fmGet } from "./doc.ts";

async function sha(ctx: JigCtx, ref: string): Promise<string> {
  const r = await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return r.code === 0 ? text(r.stdout).replace(/\n+$/, "") : "";
}

async function ancestor(ctx: JigCtx, a: string, b: string): Promise<boolean> {
  return (await git(ctx, ctx.root, ["merge-base", "--is-ancestor", a, b])).code === 0;
}

/** `ot_touched_equal <a> <b>`: every path `a` touched since its merge base with `b` is the same in `b`. */
async function touchedEqual(ctx: JigCtx, a: string, b: string): Promise<boolean> {
  const mb = await git(ctx, ctx.root, ["merge-base", a, b]);
  if (mb.code !== 0) return false;
  const base = text(mb.stdout).replace(/\n+$/, "");
  const d = await git(ctx, ctx.root, ["diff", "--name-only", "--no-renames", base, a]);
  const names = d.code === 0 ? text(d.stdout).split("\n").filter((l) => l !== "") : [];
  if (names.length === 0) return false;
  return (await git(ctx, ctx.root, ["diff", "--quiet", b, a, "--", ...names])).code === 0;
}

export interface Waiting {
  /** The object `ot_waiting_json` gives, closed. */
  readonly json: string;
  readonly tip: string;
  readonly branch: string;
  readonly pr: string;
}

/** `ot_record_read knowledge`: the fields of the record, or undefined when there is none or it names no branch. */
function recordRead(ctx: JigCtx): Record<string, string> | undefined {
  const body = readText(ownTreeRecordFile(ctx.root, "knowledge"));
  if (body === undefined) return undefined;
  const r: Record<string, string> = { branch: "", base: "", pr: "", merged: "0", ended: "" };
  for (const line of body.split("\n")) {
    const i = line.indexOf(": ");
    const key = line.slice(0, line.indexOf(":"));
    if (!(key in r) || line.indexOf(":") < 0) continue;
    // `${key#*: }`: a line without `: ` keeps itself whole, which the optional fields read as empty.
    const value = i < 0 ? line : line.slice(i + 2);
    if ((key === "pr" || key === "ended") && i < 0) continue;
    r[key] = value;
  }
  return r.branch === "" ? undefined : r;
}

/** `_km_waiting_top`: the write of knowledge decisions that waits to land, or undefined. */
export async function waitingTop(ctx: JigCtx): Promise<Waiting | undefined> {
  const rec = recordRead(ctx);
  if (rec === undefined) return undefined;
  if (rec.merged === "1" || rec.ended !== "") return undefined;
  const branch = rec.branch as string;
  let tip = await sha(ctx, `refs/heads/${branch}`);
  if (tip === "") tip = await sha(ctx, `refs/remotes/origin/${branch}`);
  if (tip === "") return undefined;
  const sent = await sha(ctx, `refs/remotes/origin/${branch}`);
  const pushed = sent !== "" && (await ancestor(ctx, tip, sent));
  const base = rec.base as string;
  const ref = await baseRef(ctx, base);
  let commits = 0;
  if (ref !== "") {
    if ((await ancestor(ctx, tip, ref)) || (await touchedEqual(ctx, tip, ref))) return undefined;
    const c = await git(ctx, ctx.root, ["rev-list", "--count", `${ref}..${tip}`]);
    const n = c.code === 0 ? text(c.stdout).trim() : "";
    commits = /^[0-9]+$/.test(n) ? Number(n) : 0;
  }
  const pr = rec.pr as string;
  const json =
    `{"target":"knowledge","branch":${jsonQuote(branch)},"base":${jsonQuote(base)},"commit":${jsonQuote(tip)}` +
    `,"commits":${commits},"pushed":${pushed ? "true" : "false"},"pr":${jsonStrOrNull(pr)},"merged":false}`;
  return { json, tip, branch, pr };
}

/** `_km_waiting_field <ref> <path> <key>`: a frontmatter value of the document as it is at `ref`, or nothing. */
async function fieldAt(ctx: JigCtx, ref: string, rel: string, key: string): Promise<string> {
  const s = await sha(ctx, ref);
  if (s === "") return "";
  const r = await git(ctx, ctx.root, ["show", `${s}:${rel}`]);
  if (r.code !== 0) return "";
  const lines = text(r.stdout).split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  let inb = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i] as string;
    if (i === 0) {
      inb = l === "---";
      if (inb) continue;
    }
    if (inb && l === "---") inb = false;
    if (inb && l.startsWith(`${key}:`)) {
      return l
        .slice(key.length + 1)
        .replace(/^[ \t\r]+|[ \t\r]+$/g, "")
        .replace(/^"|"$/g, "");
    }
  }
  return "";
}

/** `_km_waiting_decision <rel> <status-here> <hash-here>`: what the waiting write decided about one document, or null. */
export async function waitingDecision(ctx: JigCtx, w: Waiting | undefined, rel: string, statusHere: string, hashHere: string): Promise<string> {
  if (w === undefined) return "null";
  const status = await fieldAt(ctx, w.tip, rel, "status");
  const hash = await fieldAt(ctx, w.tip, rel, "source_hash");
  if (status === "") return "null";
  let word = "";
  if (status !== statusHere) word = status === "rejected" ? "rejected" : "accepted";
  else if (hash !== hashHere) word = "reviewed";
  if (word === "") return "null";
  return `{"decision":"${word}","branch":${jsonQuote(w.branch)},"pr":${jsonStrOrNull(w.pr)}}`;
}

const landedOf = new WeakMap<object, Promise<string[]>>();

/** `_km_landed_paths`: the documents waiting for a decision here that origin's base already decided; asked once per call. */
export function landedPaths(ctx: JigCtx): Promise<string[]> {
  let p = landedOf.get(ctx);
  if (p === undefined) {
    p = landedRead(ctx);
    landedOf.set(ctx, p);
  }
  return p;
}

async function hashOne(ctx: JigCtx, rel: string): Promise<string> {
  try {
    return (await hashList(ctx, ctx.root, [rel]))[0] ?? "";
  } catch {
    return "";
  }
}

async function landedRead(ctx: JigCtx): Promise<string[]> {
  const ref = await baseRef(ctx, cfg(ctx, ctx.keys, "git.base_branch", "main"));
  if (ref === "") return [];
  const mbr = await git(ctx, ctx.root, ["merge-base", "HEAD", ref]);
  if (mbr.code !== 0) return [];
  const mb = text(mbr.stdout).replace(/\n+$/, "");
  const d = await git(ctx, ctx.root, ["-c", "core.quotepath=off", "diff", "--name-only", "--no-renames", ref, "--", ".ai/knowledge"]);
  if (d.code !== 0) return [];
  // Each document is asked of git side by side (the run's limit bounds it); the list keeps the order of the diff.
  const rels = text(d.stdout)
    .split("\n")
    .filter((rel) => rel !== "" && isFileAt(ctx, rel));
  const landed = await inOrder(rels, (rel) => landedOne(ctx, ref, mb, rel));
  return rels.filter((_, i) => landed[i] === true);
}

/** Whether origin's base already decided the document at `rel`, which this checkout has as the merge base `mb` had it. */
async function landedOne(ctx: JigCtx, ref: string, mb: string, rel: string): Promise<boolean> {
  if ((await git(ctx, ctx.root, ["diff", "--quiet", mb, "--", rel])).code !== 0) return false;
  const doc = loadDoc(ctx, rel);
  const st = fmGet(doc, "status");
  const bst = await fieldAt(ctx, ref, rel, "status");
  if (bst === "") return false;
  if (st === "proposed") return bst !== "proposed";
  if (st === "rejected") return false;
  if (bst === "rejected") return true;
  if (bst === "proposed") return false;
  const src = docSource(doc);
  if (src === "") return false;
  const hash = fmGet(doc, "source_hash");
  const bhash = await fieldAt(ctx, ref, rel, "source_hash");
  if (bhash === "" || bhash === hash) return false;
  const s = await sha(ctx, ref);
  if (s === "") return false;
  const shown = await git(ctx, ctx.root, ["show", `${s}:${src}`]);
  if (shown.code !== 0) return false;
  // What the base holds of the source, hashed as git stores it: stdin takes no filters.
  if ((await stdinHash(ctx, shown.stdout)) !== bhash) return false;
  return isFileAt(ctx, src) && (await hashOne(ctx, src)) === bhash;
}

/** A row of the table `_km_ref_holds` takes: a document, and for a changed source, the source and its approved hash. */
export interface HoldRow {
  readonly path: string;
  readonly src: string;
  readonly hash: string;
}

/** `_km_ref_holds <ref> <table>`: for each row, whether the commit `ref` names holds what the row describes. */
export async function refHolds(ctx: JigCtx, ref: string, rows: readonly HoldRow[]): Promise<boolean[]> {
  const s = ref === "" ? "" : await sha(ctx, ref);
  const blob = new Map<string, string>();
  if (s !== "") {
    const srcs = rows.map((r) => r.src).filter((x) => x !== "");
    const r = await git(ctx, ctx.root, ["-c", "core.quotepath=off", "ls-tree", "-r", "--full-tree", s, "--", ".ai/knowledge", ...srcs]);
    if (r.code === 0) {
      for (const line of text(r.stdout).split("\n")) {
        const tab = line.indexOf("\t");
        if (tab < 0) continue;
        const f = line.slice(0, tab).split(" ");
        blob.set(line.slice(tab + 1), f[2] ?? "");
      }
    }
  }
  return rows.map((row) => {
    let held = blob.has(row.path);
    if (held && row.src !== "") held = !blob.has(row.src) || blob.get(row.src) !== row.hash;
    return held;
  });
}

/** `_km_decidable_reasons <table>`: for each row, empty when decidable, else `not-on-base` or `landed`. */
export async function decidableReasons(ctx: JigCtx, w: Waiting | undefined, rows: readonly HoldRow[]): Promise<string[]> {
  const ref = await baseRef(ctx, cfg(ctx, ctx.keys, "git.base_branch", "main"));
  const atBase = await refHolds(ctx, ref, rows);
  const atTip = w === undefined ? atBase.map(() => false) : await refHolds(ctx, w.tip, rows);
  const landed = await landedPaths(ctx);
  return rows.map((row, i) => {
    if (landed.includes(row.path)) return "landed";
    return atBase[i] === true || atTip[i] === true ? "" : "not-on-base";
  });
}

/** `_km_decidable_json <reason>`: `,"decidable":…,"reason":…`. */
export function decidableJson(reason: string): string {
  return reason === "" ? ',"decidable":true,"reason":null' : `,"decidable":false,"reason":${jsonQuote(reason)}`;
}
