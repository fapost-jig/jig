// The marked instructions section (scripts/lib/section.sh): the part of a project's AGENTS.md between two literal marker
// lines that the framework writes and `jig upgrade` keeps current
// (adr-20260924-jig-owns-a-marked-section-of-the-instructions). The reads `jig init` needs: the state of the markers and
// the hash of the text between them, normalised to LF so the hash is the same on every platform.

import { createHash } from "node:crypto";
import type { Ctx } from "../context.ts";
import { git, ownPid, text } from "../exec.ts";
import * as fsi from "../storage/install.ts";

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
 * `jig_section_hash`: the git blob hash of the section's text, what `git hash-object --stdin` answers (stdin takes no
 * filters): the repository's object hash over `blob <length>\0<bytes>`, worked out here, since the run asks it for every
 * file it installs and a process each is what a Windows user waits for. A repository whose object format this does not
 * know still asks git.
 */
export async function sectionHash(ctx: Pick<Ctx, "exec" | "root">, file: string): Promise<string> {
  const body = sectionRead(file);
  const f = await git(ctx, ctx.root, ["rev-parse", "--show-object-format"]);
  // Outside a repository git hashes as SHA-1, and so does a git too old to name the format.
  const format = f.code === 0 ? text(f.stdout).trim() : "sha1";
  if (format === "sha1" || format === "sha256") return blobHash(format, Buffer.from(body, "utf8"));
  const r = await git(ctx, ctx.root, ["hash-object", "--stdin"], { input: body });
  return text(r.stdout).replace(/\n+$/, "");
}

/** git's object id of a blob with these bytes, in the hash `format` names. */
export function blobHash(format: "sha1" | "sha256", bytes: Buffer): string {
  return createHash(format).update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

/**
 * `jig_section_report_state <file> <recorded>`: `unmarked` (no well-formed section, or none recorded), `current` (its hash
 * is the recorded one) or `modified` — the one answer `jig status` and `jig doctor` both print.
 */
export async function sectionReportState(ctx: Pick<Ctx, "exec" | "root">, file: string, recorded: string): Promise<"unmarked" | "current" | "modified"> {
  if (sectionState(file) !== "ok" || recorded === "") return "unmarked";
  return (await sectionHash(ctx, file)) === (recorded.split(" ")[0] ?? "") ? "current" : "modified";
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
