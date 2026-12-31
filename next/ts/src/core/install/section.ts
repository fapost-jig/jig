// The marked instructions section (scripts/lib/section.sh): the part of a project's AGENTS.md between two literal marker
// lines that the framework writes and `jig upgrade` keeps current
// (adr-20260924-jig-owns-a-marked-section-of-the-instructions). The reads `jig init` needs: the state of the markers and
// the hash of the text between them, normalised to LF so the hash is the same on every platform.

import type { Ctx } from "../context.ts";
import { ownPid } from "../exec.ts";
import * as fsi from "../storage/install.ts";
import { stdinHash } from "../git/hash.ts";

/** Whole-line matches, tolerating trailing blanks and the CR of a CRLF file (`[[:space:]]` in the C locale). */
const BEGIN = /^<!-- jig:begin -->[ \t\n\v\f\r]*$/;
const END = /^<!-- jig:end -->[ \t\n\v\f\r]*$/;

export type SectionState = "absent" | "ok" | "malformed";

/** The lines of a text as grep and awk read them: split on LF, a last line without its LF still a line. */
function textLines(t: string): string[] {
  const parts = t.split("\n");
  if (parts.length > 0 && parts[parts.length - 1] === "") parts.pop();
  return parts;
}

/** `jig_section_state`: `absent` (no file, or no marker), `ok` (one begin, then one end) or `malformed` (anything else). */
export function sectionState(file: string): SectionState {
  const t = fsi.readText(file);
  if (t === undefined || !fsi.isFile(file)) return "absent";
  const lines = textLines(t);
  const begins: number[] = [];
  const ends: number[] = [];
  lines.forEach((l, i) => {
    if (BEGIN.test(l)) begins.push(i);
    if (END.test(l)) ends.push(i);
  });
  if (begins.length === 0 && ends.length === 0) return "absent";
  if (begins.length !== 1 || ends.length !== 1) return "malformed";
  return (begins[0] as number) < (ends[0] as number) ? "ok" : "malformed";
}

/** `jig_section_read`: the lines between the markers, each ending in LF, every CR taken out; "" without a file. */
export function sectionRead(file: string): string {
  const t = fsi.readText(file);
  if (t === undefined) return "";
  let inside = false;
  let out = "";
  for (const l of textLines(t)) {
    if (END.test(l)) inside = false;
    if (inside) out += `${l}\n`;
    if (BEGIN.test(l)) inside = true;
  }
  return out.replaceAll("\r", "");
}

/**
 * `jig_section_hash`: the git blob hash of the section's text, what `git hash-object --stdin` answers, worked out here
 * (`stdinHash`), since the run asks it for every file it installs.
 */
export async function sectionHash(ctx: Pick<Ctx, "exec" | "root">, file: string): Promise<string> {
  return stdinHash(ctx, sectionRead(file));
}

/**
 * `jig_section_report_state <file> <recorded>`: `unmarked` (no well-formed section, or none recorded), `current` (its hash
 * is the recorded one, or its text is that of `template`, the recorded source's) or `modified` — the one answer `jig
 * status` and `jig doctor` both print. A section brought level with that template by hand is Jig's text under an old
 * record, which `jig upgrade` rewrites (`already-placed`) while the two stay equal. The installed copy of the template is
 * not asked: in copy mode it lags a newer source, by which `upgrade` judges.
 */
export async function sectionReportState(ctx: Pick<Ctx, "exec" | "root">, file: string, recorded: string, template: string): Promise<"unmarked" | "current" | "modified"> {
  if (sectionState(file) !== "ok" || recorded === "") return "unmarked";
  if ((await sectionHash(ctx, file)) === (recorded.split(" ")[0] ?? "")) return "current";
  // The state is asked first: a missing template reads as "", which an emptied section would equal.
  return sectionState(template) === "ok" && sectionRead(file) === sectionRead(template) ? "current" : "modified";
}

/**
 * `jig_section_write <file> <section>`: the file with the text between its markers replaced by `section` (lines ending
 * in LF), every CR taken out and put back at the end of every line when the file's first line ended in one; written
 * beside the file with its mode, then renamed over it. False when the markers are not one well-formed pair.
 */
export function sectionWrite(file: string, section: string): boolean {
  if (sectionState(file) !== "ok") return false;
  const t = fsi.readText(file) ?? "";
  const crlf = (t.split("\n", 1)[0] ?? "").endsWith("\r");
  const lines = textLines(t);
  let head = "";
  for (const l of lines) {
    head += `${l}\n`;
    if (BEGIN.test(l)) break;
  }
  let tail = "";
  let from = false;
  for (const l of lines) {
    if (END.test(l)) from = true;
    if (from) tail += `${l}\n`;
  }
  let body = `${head}${section}${tail}`.replaceAll("\r", "");
  if (crlf) body = body.replaceAll("\n", "\r\n");
  const tmp = `${file}.tmp.${ownPid()}`;
  fsi.copyFile(file, tmp, true);
  fsi.writeFile(tmp, body);
  fsi.rename(tmp, file);
  return true;
}
