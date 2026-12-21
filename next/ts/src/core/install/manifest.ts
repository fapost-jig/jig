// The install manifest, `.ai/manifest` (scripts/lib/manifest.sh, ADR-0003): a header of `key: value` lines, `---`, then
// one `<hash> <path>` line per framework-owned file. Every reader strips the CR of a CRLF line before it compares.

import type { Ctx } from "../context.ts";
import { today } from "../clock.ts";
import { globalSource, manifestHeader } from "../storage/adapters.ts";
import { byteCompare } from "../storage/bytes.ts";
import * as fsi from "../storage/install.ts";
import { fromGitBash, paths } from "../os/paths.ts";
import { ownPid } from "../exec.ts";

export { manifestHeader };

export function manifestFile(root: string): string {
  return `${root}/.ai/manifest`;
}

/** `manifest_entries`: every non-empty body line, `<hash> <path>`, CR taken off. */
export function manifestEntries(root: string): string[] {
  const t = fsi.readText(manifestFile(root));
  if (t === undefined) return [];
  const parts = t.split("\n");
  if (parts.length > 0 && parts[parts.length - 1] === "") parts.pop();
  const out: string[] = [];
  let body = false;
  for (const raw of parts) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (body) {
      if (line !== "") out.push(line);
    } else if (line === "---") body = true;
  }
  return out;
}

/** `manifest_paths`: the path of every body line (what follows its first space). */
export function manifestPaths(root: string): string[] {
  return manifestEntries(root).map((l) => (l.includes(" ") ? l.slice(l.indexOf(" ") + 1) : l));
}

/** `manifest_hash_of`: the hash the manifest records for `path`, "" when it lists none. */
export function manifestHashOf(root: string, path: string): string {
  for (const line of manifestEntries(root)) {
    const at = line.indexOf(" ");
    if (at >= 0 && line.slice(at + 1) === path) return line.slice(0, at);
  }
  return "";
}

/** `sort -k2,2` in the C locale: by the second blank-separated field, then by the whole line. */
function bySecondField(a: string, b: string): number {
  const field = (l: string): string => {
    const m = /^[ \t]*[^ \t]*([ \t]+[^ \t]*)?/.exec(l);
    return m?.[1] ?? "";
  };
  return byteCompare(field(a), field(b)) || byteCompare(a, b);
}

export interface ManifestHead {
  readonly version: string;
  readonly source: string;
  readonly adapters: string;
  readonly mode: "copy" | "link";
  /** `instructions.section`, `<hash> <path>`; empty for none. */
  readonly section: string;
  /** The `hook.<runtime>.<hook>` lines, `[key, "<hash> <file>"]`: what Jig connected in a runtime's own file, and so what a person removed. */
  readonly hooks: readonly (readonly [string, string])[];
}

/** Every `hook.*` line of the manifest's header, in the order written: the records of the hooks Jig connected. */
export function manifestHookLines(ctx: Pick<Ctx, "root">): Array<[string, string]> {
  const t = fsi.readText(manifestFile(ctx.root));
  const out: Array<[string, string]> = [];
  if (t === undefined) return out;
  for (const raw of t.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line === "---") break;
    const m = /^(hook\.[^:\s]+):[ ]?(.*)$/.exec(line);
    if (m !== null) out.push([m[1] as string, m[2] as string]);
  }
  return out;
}

/**
 * `manifest_write_entries`: the whole manifest, written beside it and renamed over it. The source is recorded as `.` when
 * it is the project itself and as `global` when it is the global framework, compared as physical paths.
 */
export function writeManifest(ctx: Pick<Ctx, "root" | "clock" | "env">, head: ManifestHead, entries: readonly string[]): void {
  const phys = (p: string): string => fsi.physicalDir(p) ?? p;
  const sourceReal = phys(head.source);
  const projectReal = phys(ctx.root);
  const globalReal = globalSource(ctx.env) ?? "";
  let source = head.source;
  if (sourceReal === projectReal) source = ".";
  else if (globalReal !== "" && sourceReal === globalReal) source = "global";
  else {
    // A Git Bash spelling already recorded is kept when it names the same directory: a manifest bash wrote under Git Bash
    // says `/tmp/...` or `/c/...` where this port says `C:/...`, and rewriting it would change a committed file for
    // nothing. Off Windows fromGitBash changes no path, so nothing is kept there.
    const recorded = manifestHeader(ctx, "jig.source") ?? "";
    const named = fromGitBash(recorded);
    if (recorded !== "" && named !== recorded && paths.same(phys(named), sourceReal)) source = recorded;
  }
  const file = manifestFile(ctx.root);
  let out = "# jig manifest. Do not edit by hand; maintained by `jig init` and `jig upgrade`.\n";
  out += `jig.version: ${head.version}\n`;
  out += `jig.source: ${source}\n`;
  out += `jig.mode: ${head.mode}\n`;
  out += `installed_at: ${today(ctx.clock)}\n`;
  out += `adapters: [${head.adapters}]\n`;
  if (head.section !== "") out += `instructions.section: ${head.section}\n`;
  for (const [key, value] of [...head.hooks].sort((a, b) => byteCompare(a[0], b[0]))) out += `${key}: ${value}\n`;
  out += "---\n";
  for (const e of [...entries].sort(bySecondField)) out += `${e}\n`;
  fsi.makeDirs(`${ctx.root}/.ai`);
  fsi.replaceFile(file, out, `${file}.tmp.${ownPid()}`);
}
