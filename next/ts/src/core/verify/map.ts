// The project map of a narrowed run (ADR-0041, schemas/verify-map.md): `.ai/verify/<profile>.map`, parsed here and handed to a
// profile as decisions per path. Ported from _verify_map_check and _verify_map_apply in scripts/lib/verify.sh. Pure.

import { lines } from "../storage/flat.ts";
import { fnmatch } from "./fnmatch.ts";

/** The words of a map line: a CR anywhere is dropped, a `#` starts a comment, words are split at blanks, never globbed. */
function words(raw: string): string[] {
  let line = raw.replaceAll("\r", "");
  const hash = line.indexOf("#");
  if (hash >= 0) line = line.slice(0, hash);
  return line.split(/[ \t\n]+/).filter((w) => w !== "");
}

/**
 * `_verify_map_check`: the first bad line of a map as `<line>: <reason>`, or undefined when every line is usable. A line is
 * `<glob> <decision>...`, the decision `-`, `ALL`, or one or more filters; `-` and `ALL` stand alone.
 */
export function mapCheck(text: string): string | undefined {
  let n = 0;
  for (const raw of lines(text)) {
    n++;
    const w = words(raw);
    if (w.length === 0) continue;
    const glob = w[0] as string;
    const rest = w.slice(1);
    if (rest.length === 0) return `${n}: no decision for ${glob}`;
    if (rest.some((t) => t === "-" || t === "ALL") && rest.length > 1) return `${n}: '-' and 'ALL' stand alone: ${rest.join(" ")}`;
  }
  return undefined;
}

/**
 * `_verify_map_apply`: one `<path><TAB><decision>` line per path: the words of the first map line whose glob matches, or `?`
 * when none does. `**` and `*` both match across `/`; a glob is matched against the path string, never the file system.
 */
export function mapApply(map: string, files: readonly string[]): string[] {
  const rules: Array<readonly [string, string]> = [];
  for (const raw of lines(map)) {
    const w = words(raw);
    if (w.length === 0) continue;
    rules.push([(w[0] as string).replaceAll("**", "*"), w.slice(1).join(" ")]);
  }
  const out: string[] = [];
  for (const path of files) {
    if (path === "") continue;
    const hit = rules.find(([glob]) => fnmatch(glob, path));
    out.push(`${path}\t${hit === undefined ? "?" : hit[1]}`);
  }
  return out;
}
