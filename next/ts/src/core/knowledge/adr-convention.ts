// `jig knowledge adr-convention`: where a project keeps its decision records and how it numbers them, read from the
// sources its ADR stubs link (km_adr_convention, km_stub_sources).

import type { JigCtx, Output } from "../context.ts";
import { die } from "../errors.ts";
import { paths } from "../os/paths.ts";
import { sortBytes } from "../storage/bytes.ts";
import { isDir, isSymlink, physicalDir, readDirEntries, slashed } from "../storage/files.ts";
import { sourceProblem, readTabs } from "./check.ts";
import { allDocs, docSource, fmGet } from "./doc.ts";

/** `km_stub_sources | awk -F '\t' '$3 == "adr" { print $1 }'`: the `source:` of every live ADR stub, in document order. */
function adrSources(ctx: JigCtx): string[] {
  const res: string[] = [];
  for (const d of allDocs(ctx)) {
    if (!d.has) continue;
    const src = docSource(d);
    if (src === "") continue;
    const status = fmGet(d, "status");
    if (status !== "proposed" && status !== "active" && status !== "accepted") continue;
    const f = `${src}\t${fmGet(d, "id")}\t${fmGet(d, "type")}`.split("\t");
    if (f[2] === "adr") res.push(f[0] as string);
  }
  return res;
}

/** The awk over the sorted file names of one directory: one `adr-dir:` line. */
function describe(dir: string, names: readonly string[]): string {
  const widths = new Map<number, number>();
  let seen = false;
  let max = 0;
  let example = "";
  let plain = "";
  for (const name of names) {
    const m = /^[0-9]+/.exec(name);
    if (m !== null && m[0].length <= 9) {
      const n = Number(m[0]);
      widths.set(m[0].length, (widths.get(m[0].length) ?? 0) + 1);
      if (n > max || !seen) {
        max = n;
        example = name;
        seen = true;
      }
      continue;
    }
    if (plain === "") plain = name;
  }
  if (!seen) return `adr-dir: ${dir}  unnumbered  example ${dir}/${plain}\n`;
  let best = 0;
  let bw = 0;
  for (const [k, c] of widths) {
    if (c > best || (c === best && k > bw)) {
      best = c;
      bw = k;
    }
  }
  return `adr-dir: ${dir}  next ${String(max + 1).padStart(bw, "0")}  width ${bw}  example ${dir}/${example}\n`;
}

/** `km_adr_convention`. */
export async function knowledgeAdrConvention(ctx: JigCtx, args: readonly string[], out: Output): Promise<number> {
  if (args.length !== 0) throw die("usage: jig knowledge adr-convention");
  const root = physicalDir(ctx.root);
  if (root === undefined) throw die("knowledge adr-convention: cannot resolve the repository root");
  // A stub's `source:` is read from a file anyone can edit: every directory is checked before it is listed.
  const lines = new Set<string>();
  for (const src of adrSources(ctx)) {
    if (src === "") continue;
    if (sourceProblem(src) !== "") {
      lines.add(`invalid\t${src}`);
      continue;
    }
    const i = src.lastIndexOf("/");
    lines.add(`dir\t${i >= 0 ? src.slice(0, i) : "."}`);
  }
  if (lines.size === 0) {
    out.out("adr-dir: none (use jig knowledge new adr)\n");
    return 0;
  }
  let result = "";
  for (const line of sortBytes([...lines])) {
    const [kind, dir] = readTabs(line, 2) as [string, string];
    if (dir === "") continue;
    if (kind === "invalid") {
      result += `adr-dir: none for ${dir}  (invalid source path, not read)\n`;
      continue;
    }
    const abs = paths.join(ctx.root, dir);
    if (!isDir(abs) || isSymlink(abs)) {
      result += `adr-dir: ${dir}  (missing)\n`;
      continue;
    }
    const real = physicalDir(abs);
    if (real === undefined || !`${slashed(real)}/`.startsWith(`${slashed(root)}/`)) {
      result += `adr-dir: ${dir}  (outside the repository, not read)\n`;
      continue;
    }
    // `find -maxdepth 1 -type f`: regular files only, a link not followed; a name with a newline is two lines to sed.
    const names = (readDirEntries(abs) ?? []).filter((e) => e.kind === "file").flatMap((e) => e.name.split("\n"));
    result += describe(dir, sortBytes(names));
  }
  out.out(result);
  return 0;
}
