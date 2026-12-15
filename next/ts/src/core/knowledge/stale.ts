// `jig knowledge stale`: documents that drifted from the code they describe (km_stale, ADR-0010), and linked
// sources whose text nobody approved (km_source_states). A report; it fails only under `--strict`.

import type { JigCtx, Output } from "../context.ts";
import { die } from "../errors.ts";
import { git, text } from "../exec.ts";
import { hashList } from "../git/hash.ts";
import { sourceReadable } from "../storage/knowledge.ts";
import { allDocs, fmGet, fmList, globPattern, nonEmpty, repoFiles } from "./doc.ts";
import type { Doc } from "./doc.ts";
import { warnMalformed } from "./docs.ts";
import { globRegExp, statusResolvable } from "./match.ts";

/** `km_date_num` and the `-gt` of `[`: whether the first date is later; a value that is no number compares false. */
function later(a: string, b: string): boolean {
  const x = a.replaceAll("-", "");
  const y = b.replaceAll("-", "");
  if (!/^[0-9]+$/.test(x) || !/^[0-9]+$/.test(y)) return false;
  return Number(x) > Number(y);
}

export interface SourceState {
  readonly state: string;
  readonly doc: Doc;
  readonly src: string;
}

/**
 * `km_source_states`: for every stub (a document with a `source:`), in document order: `ok`, `changed` (the source
 * hashes to something else than `source_hash`), `unrecorded` (no hash was ever recorded), `missing`, or the stub's own
 * status when context does not resolve it (`unknown` when it has none). One git process hashes every present source.
 */
export async function sourceStates(ctx: JigCtx): Promise<SourceState[]> {
  const rows: { state: string; recorded: string; doc: Doc; src: string }[] = [];
  for (const doc of allDocs(ctx)) {
    if (!doc.has) continue;
    const src = fmGet(doc, "source");
    if (src === "") continue;
    const status = fmGet(doc, "status");
    if (!statusResolvable(status)) rows.push({ state: status === "" ? "unknown" : status, recorded: "-", doc, src });
    else if (!sourceReadable(ctx, src)) rows.push({ state: "missing", recorded: "-", doc, src });
    else rows.push({ state: "hash", recorded: fmGet(doc, "source_hash") || "-", doc, src });
  }
  const hashed = rows.filter((r) => r.state === "hash").map((r) => r.src);
  let hashes: string[];
  try {
    hashes = await hashList(ctx, ctx.root, hashed);
  } catch {
    throw die("knowledge: could not hash the linked sources");
  }
  let n = 0;
  return rows.map((r) => {
    if (r.state !== "hash") return { state: r.state, doc: r.doc, src: r.src };
    const current = hashes[n++] ?? "";
    const state = r.recorded === "-" ? "unrecorded" : r.recorded === current ? "ok" : "changed";
    return { state, doc: r.doc, src: r.src };
  });
}

export async function knowledgeStale(ctx: JigCtx, strict: boolean, out: Output): Promise<number> {
  // The reads below are the line reader's, so a document YAML refuses is read anyway; saying so is a warning on stderr.
  await warnMalformed(ctx, out, "knowledge");
  const repo = await repoFiles(ctx);
  const matches = (glob: string): boolean => {
    const re = globRegExp(glob);
    return repo.some((f) => re.test(f));
  };
  let docs = 0;
  let stale = 0;
  let unreviewed = 0;
  let orphaned = 0;
  let planned = 0;
  let changed = 0;
  let lines = "";

  for (const doc of allDocs(ctx)) {
    if (!doc.has) continue;
    if (!statusResolvable(fmGet(doc, "status"))) continue;

    let anyMatch = false;
    let firstUnmatched = "";
    const specs: string[] = [];
    for (const glob of nonEmpty(fmList(doc, "paths"))) {
      if (matches(glob)) {
        anyMatch = true;
        specs.push(globPattern(glob));
      } else if (firstUnmatched === "") {
        firstUnmatched = glob;
      }
    }
    // A document without `paths` makes no claim about code and cannot drift.
    if (!anyMatch && firstUnmatched === "") continue;

    docs++;
    const reviewed = fmGet(doc, "reviewed_at");
    // Globs matching nothing mean one of two things, told apart by `reviewed_at`: stamped once, the document did
    // match code that has since moved (orphaned); never stamped, the code is not written yet (planned).
    if (!anyMatch) {
      if (reviewed === "") {
        planned++;
        lines += `planned:    ${doc.rel}  (no file matches yet: ${firstUnmatched})\n`;
      } else {
        orphaned++;
        lines += `orphaned:   ${doc.rel}  (reviewed ${reviewed}, no file matches: ${firstUnmatched})\n`;
      }
      continue;
    }
    if (reviewed === "") {
      unreviewed++;
      lines += `unreviewed: ${doc.rel}  (never reconciled with the code)\n`;
      continue;
    }
    const r = await git(ctx, ctx.root, ["log", "-1", "--date=short", "--format=%cd", "--", ...specs]);
    const last = r.code === 0 ? text(r.stdout).replace(/\n+$/, "") : "";
    if (last === "") continue;
    if (later(last, reviewed)) {
      stale++;
      lines += `stale:      ${doc.rel}  (reviewed ${reviewed}, code changed ${last})\n`;
    }
  }

  // A linked source drifts by content, not by date.
  for (const s of await sourceStates(ctx)) {
    if (s.state === "changed") {
      changed++;
      lines += `changed:    ${s.doc.rel}  (source ${s.src} differs from the approved text)\n`;
    } else if (s.state === "unrecorded") {
      changed++;
      lines += `changed:    ${s.doc.rel}  (source ${s.src} has no approved text recorded)\n`;
    }
  }

  lines += `knowledge stale: ${docs} documents with paths, ${stale} stale, ${unreviewed} unreviewed, ${orphaned} orphaned, ${planned} planned, ${changed} changed sources\n`;
  out.out(lines);
  if (!strict) return 0;
  return stale + unreviewed + orphaned + changed === 0 ? 0 : 1;
}
