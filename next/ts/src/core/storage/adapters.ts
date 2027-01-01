// Where the runtime adapters are, as `_jig_checkout_adapters_dir` finds them: in the framework source the
// manifest records, else in the framework checkout this copy of Jig runs from.

import type { Ctx } from "../context.ts";
import { isDir, isExecutableFile, isFile, lstatKind, readLink, readText, realPath } from "../os/files.ts";
import { fromGitBash, paths } from "../os/paths.ts";
import type { PathRules } from "../os/paths.ts";
import { lines } from "./flat.ts";
import { isSourceRoot } from "./framework.ts";

/** `manifest_header_get`: a `key: value` line above the manifest's `---`; one leading space of the value is dropped. */
export function manifestHeader(ctx: Pick<Ctx, "root">, key: string): string | undefined {
  const text = readText(paths.join(ctx.root, ".ai", "manifest"));
  if (text === undefined) return undefined;
  for (const raw of lines(text)) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line === "---") return undefined;
    if (line.startsWith(`${key}:`)) {
      const v = line.slice(line.indexOf(":") + 1);
      return v.startsWith(" ") ? v.slice(1) : v;
    }
  }
  return undefined;
}

/**
 * Every `hook.<runtime>.<hook>: <hash> <file>` line above the `---` of a manifest's text, as `[key, value]` in the order written:
 * the records of the hooks Jig connected. The one reader of their shape, for a manifest on disk and one read from git.
 */
export function hookRecordLines(manifest: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const raw of manifest.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line === "---") break;
    const m = /^(hook\.[^:\s]+):[ ]?(.*)$/.exec(line);
    if (m !== null) out.push([m[1] as string, m[2] as string]);
  }
  return out;
}

/** The directories of a PATH value, split on the platform's delimiter (`:` or `;`), in the internal form. */
export function pathEntries(value: string, rules: PathRules = paths): string[] {
  return rules.pathEntries(value);
}

/** Whether `exe` is the dispatcher of a framework checkout, `<root>/scripts/jig`, in either separator; the root when it is. */
export function dispatcherRoot(exe: string, rules: PathRules = paths): string | undefined {
  const norm = rules.fromOs(exe);
  const tail = "/scripts/jig";
  return norm.length >= tail.length && rules.same(norm.slice(-tail.length), tail) ? norm.slice(0, -tail.length) : undefined;
}

/** `command -v jig`: the first executable file called `jig` on PATH; a relative hit answers as bash does, non-absolute. */
function jigOnPath(env: Ctx["env"], rules: PathRules): string | undefined {
  for (const entry of rules.pathEntries(rules.envGet(env, "PATH") ?? "")) {
    const candidate = rules.join(entry === "" ? "." : entry, "jig");
    if (isExecutableFile(candidate)) return candidate;
  }
  return undefined;
}

/**
 * The directory the `jig` the PATH selects is linked from, physical, when that `jig` is a symbolic link (a version of the
 * machine-wide install is selected by one); undefined when `jig` is not on PATH or is a file (no links: the version's own
 * `scripts` directory is on PATH instead).
 */
export function globalJigLinkDir(env: Ctx["env"], rules: PathRules = paths): string | undefined {
  const found = jigOnPath(env, rules);
  if (found === undefined || !rules.isAbsolute(found) || lstatKind(found) !== "symlink") return undefined;
  try {
    return realPath(rules.dirname(found));
  } catch {
    return undefined;
  }
}

/**
 * The physical directory of the file the `jig` on PATH leads to through its links; undefined when there is none. Where
 * a project's launcher (scripts/jig) looks for the machine-wide install it takes its Node from.
 */
export function globalJigDir(env: Ctx["env"], rules: PathRules = paths): string | undefined {
  const found = jigOnPath(env, rules);
  if (found === undefined || !rules.isAbsolute(found)) return undefined;
  const resolved = resolveLinks(found, rules);
  if (resolved === undefined) return undefined;
  try {
    return realPath(rules.dirname(resolved));
  } catch {
    return undefined;
  }
}

/** `jig_resolve_path`: follow a chain of links to the file, resolving each relative target against its link's directory. */
function resolveLinks(file: string, rules: PathRules): string | undefined {
  let p = file;
  for (let hops = 0; hops < 64; hops++) {
    const kind = lstatKind(p);
    if (kind === undefined) return undefined;
    if (kind !== "symlink") return p;
    const target = readLink(p);
    if (target === undefined) return undefined;
    p = rules.isAbsolute(target) ? target : rules.join(rules.dirname(p), target);
  }
  return undefined;
}

/**
 * `jig_global_source`: the framework checkout behind the `jig` the PATH selects, physical, when that is the
 * dispatcher of a framework source checkout (`.../scripts/jig` in a directory with skills/, templates/ and scripts/jig).
 */
export function globalSource(env: Ctx["env"], rules: PathRules = paths): string | undefined {
  const found = jigOnPath(env, rules);
  if (found === undefined || !rules.isAbsolute(found)) return undefined;
  const resolved = resolveLinks(found, rules);
  if (resolved === undefined) return undefined;
  let dir: string;
  try {
    dir = realPath(rules.dirname(resolved));
  } catch {
    return undefined;
  }
  const root = dispatcherRoot(rules.join(dir, rules.basename(resolved)), rules);
  return root !== undefined && isSourceRoot(root) ? root : undefined;
}

/**
 * The adapters directory this run can reach, or undefined. `lib` is the framework's `scripts/lib`.
 * The manifest's `jig.source` of `global` names the global framework (`globalSource`).
 */
export function adaptersDir(ctx: Pick<Ctx, "root" | "env">, lib: string | undefined): string | undefined {
  let src = manifestHeader(ctx, "jig.source") ?? "";
  if (src === ".") src = ctx.root;
  else if (src === "global") src = globalSource(ctx.env) ?? "";
  else src = paths.fromOs(fromGitBash(src));
  if (src !== "" && isDir(paths.join(src, "adapters"))) return paths.join(src, "adapters");
  const candidates: string[] = [];
  if (lib !== undefined) candidates.push(paths.resolve(lib, "..", ".."));
  const pinned = ctx.env["JIG_SOURCE"];
  if (pinned !== undefined && pinned !== "") candidates.push(paths.fromOs(pinned));
  for (const c of candidates) {
    if (isSourceRoot(c)) return isDir(paths.join(c, "adapters")) ? paths.join(c, "adapters") : undefined;
  }
  return undefined;
}

/** `[ -f <adapters>/<name>/adapter.sh ]`. */
export function adapterPresent(dir: string, name: string): boolean {
  return isFile(paths.join(dir, name, "adapter.sh"));
}
