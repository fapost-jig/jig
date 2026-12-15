// The record of a write in Jig's own tree (scripts/lib/owntree.sh: ot_record_read, ot_record_write, ot_targets): what a
// read answers from, with no network. One file per target, `.ai/runtime/writes/<target with : as ->` in the clone's
// main checkout, or under an odd git common directory.

import { paths } from "../os/paths.ts";
import { readRecordText, recordNames, recordsDir, writeRecordText } from "../storage/owntree.ts";
import { validTaskId } from "../storage/state-read.ts";

/** What a write is for: `knowledge` or `spec:<id>`. */
export type Target = string;

/** `_ot_record_file`'s test: a target names a record. */
export function validTarget(target: string): boolean {
  if (target === "knowledge") return true;
  return target.startsWith("spec:") && validTaskId(target.slice(5));
}

/** `_ot_record_file <target>`: the record's path, or undefined for what is no target. */
export function recordFile(root: string, target: Target): string | undefined {
  if (!validTarget(target)) return undefined;
  return paths.join(recordsDir(root), target.replace(":", "-"));
}

/**
 * A record as read (bash's OT_R_*). Values are kept as the file holds them: `pushed` and `merged` are `0` or `1` when
 * Jig wrote them, and a record written before `ended` or `sent` were kept has neither.
 */
export interface WriteRecord {
  branch: string;
  base: string;
  commit: string;
  pushed: string;
  pr: string;
  merged: string;
  ended: string;
  sent: string;
}

export function emptyRecord(): WriteRecord {
  return { branch: "", base: "", commit: "", pushed: "0", pr: "", merged: "0", ended: "", sent: "" };
}

/** `ot_record_read <target>`: the record's fields (empty ones when there is none) and whether it names a branch. */
export function readRecord(root: string, target: Target): { ok: boolean; rec: WriteRecord } {
  const rec = emptyRecord();
  const file = recordFile(root, target);
  if (file === undefined) return { ok: false, rec };
  const text = readRecordText(file);
  if (text === undefined) return { ok: false, rec };
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  for (const key of lines) {
    const at = key.indexOf(": ");
    const value = at < 0 ? key : key.slice(at + 2);
    const has = value !== key;
    if (key.startsWith("branch:")) rec.branch = value;
    else if (key.startsWith("base:")) rec.base = value;
    else if (key.startsWith("commit:")) {
      if (has) rec.commit = value;
    } else if (key.startsWith("pushed:")) rec.pushed = value;
    else if (key.startsWith("pr:")) {
      if (has) rec.pr = value;
    } else if (key.startsWith("merged:")) rec.merged = value;
    else if (key.startsWith("ended:")) {
      if (has) rec.ended = value;
    } else if (key.startsWith("sent:")) {
      if (has) rec.sent = value;
    }
  }
  return { ok: rec.branch !== "", rec };
}

/** The text `ot_record_write` puts in a record. */
export function recordText(r: WriteRecord): string {
  let t = `branch: ${r.branch}\nbase: ${r.base}\ncommit: ${r.commit}\npushed: ${r.pushed}\npr: ${r.pr}\nmerged: ${r.merged}\n`;
  if (r.sent !== "") t += `sent: ${r.sent}\n`;
  if (r.ended !== "") t += `ended: ${r.ended}\n`;
  return t;
}

/** Move the record into place whole; throws what the system throws. */
export function putRecord(file: string, r: WriteRecord, pid: number): void {
  writeRecordText(file, recordText(r), pid);
}

/** `ot_targets`: the targets that have a record, in the glob's order. */
export function targets(root: string): Target[] {
  const out: Target[] = [];
  for (const name of recordNames(recordsDir(root))) {
    if (name === "knowledge") out.push("knowledge");
    else if (name.startsWith("spec-") && validTaskId(name.slice(5))) out.push(`spec:${name.slice(5)}`);
  }
  return out;
}
