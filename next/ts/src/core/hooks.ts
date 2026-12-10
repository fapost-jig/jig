// What the runtime's hooks share (scripts/jig-session-hook, scripts/jig-session-end-hook, scripts/jig-notify-hook): each
// only starts the port through the launcher beside it with a hidden word, so each does nothing where that launcher hands
// the run to bash (adr-20261209-the-port-becomes-jig-with-bash-as-its-fallback); and each reads the runtime's JSON only for
// plain top-level strings.

import type { JigCtx, LooseProject } from "./context.ts";
import { programOnPath, text } from "./exec.ts";
import { fromGitBash, installerHome, paths } from "./os/paths.ts";
import { globalJigDir } from "./storage/adapters.ts";
import { isDir, isExecutableFile, isFile, realPath } from "./storage/notify.ts";
import { isInitialised, projectRoot } from "./storage/project.ts";

/**
 * `_hook_string <payload> <key>`: the value of a top-level `"<key>": "<value>"` when it holds no quote and no backslash,
 * so nothing in it needs decoding; undefined otherwise. The runtime's JSON is never parsed beyond such plain values.
 */
export function hookString(payload: string, key: string): string | undefined {
  const name = `"${key}"`;
  const at = payload.indexOf(name);
  if (at < 0) return undefined;
  let p = payload.slice(at + name.length).replace(/^[ \t\n\v\f\r]+/, "");
  if (!p.startsWith(":")) return undefined;
  p = p.slice(1).replace(/^[ \t\n\v\f\r]+/, "");
  if (!p.startsWith('"')) return undefined;
  p = p.slice(1);
  const end = p.indexOf('"');
  if (end < 0) return undefined;
  const v = p.slice(0, end);
  if (v === "" || v.includes("\\")) return undefined;
  return v;
}

/**
 * The project a hook's run works in: the checkout the payload's plain `"cwd"` names (a session that entered a task
 * worktree may run its hook from the project root), else the hook's own working directory, `project.base.root`; undefined
 * when that is no directory or no initialised project of Jig's. A Git Bash spelling of the directory is read as bash read it.
 */
export async function hookProject(project: LooseProject, payload: string): Promise<JigCtx | undefined> {
  const named = hookString(payload, "cwd");
  // A hook run under Git Bash may be handed a directory in its spelling (`/c/...`, `/tmp/...`), which bash entered as is.
  const dir = named === undefined ? project.base.root : paths.fromOs(fromGitBash(named));
  if (!isDir(dir)) return undefined;
  const root = await projectRoot(project.base, dir);
  if (root === undefined || !isInitialised(root)) return undefined;
  return { ...project.base, root, keys: project.keys, lib: project.lib };
}

/** What `jig doctor` says of a connected hook that cannot reach the port, the fix, and `jig status`'s reason. */
export const HOOK_SILENT_FIX = "install Node 22.18 or newer, or jig upgrade from a release, which carries scripts/jig.mjs";
export const SESSION_HOOK_SILENT = "installed, but does nothing: .ai/scripts/jig runs bash here";
export const SESSION_HOOK_SILENT_STATUS = "does nothing (.ai/scripts/jig runs bash here; jig doctor says why)";

/** The install root when `dir` is `<root>/versions/<version>/scripts`, as the launcher reads it; else undefined. */
function installRootOf(dir: string): string | undefined {
  const versions = paths.dirname(paths.dirname(dir));
  return paths.basename(versions) === "versions" ? paths.dirname(versions) : undefined;
}

/**
 * Whether a hook would reach the port in the project of `ctx`: each hook only starts `.ai/scripts/jig`, and that
 * launcher hands the run to bash, which refuses the hook's word and does nothing, unless it finds a Node and the port
 * beside it. The launcher's own test (scripts/jig): from the launcher's real directory, the `runtime/` Node of the
 * machine-wide install — the root that directory is a version directory of (<root>/versions/<version>/scripts), else
 * the root of the `jig` on PATH, else the default root under HOME or the installers' home — else `node` on PATH, new
 * enough (22.18, 23.6, 24 or later); and the bundle `jig.mjs` beside it, or a framework checkout's sources with their
 * dependencies installed. Never throws.
 */
export async function hookStartsPort(ctx: JigCtx): Promise<boolean> {
  try {
    const launcher = paths.join(ctx.root, ".ai", "scripts", "jig");
    if (!isFile(launcher)) return false;
    const here = paths.dirname(realPath(launcher));
    const ts = paths.join(here, "..", "next", "ts");
    const port =
      isFile(paths.join(here, "jig.mjs")) ||
      (isFile(paths.join(ts, "src", "cli", "main.ts")) &&
        isFile(paths.join(ts, "node_modules", "zod", "package.json")) &&
        isFile(paths.join(ts, "node_modules", "yaml", "package.json")));
    if (!port) return false;
    // The installers place a Node new enough there, for this case.
    // The default root is looked for under HOME and then USERPROFILE, as the launcher's shell part looks, on every
    // platform; and under the installers' home, where scripts/jig.cmd looks.
    const global = globalJigDir(ctx.env);
    const roots = [installRootOf(here), global === undefined ? undefined : installRootOf(global)];
    for (const home of [ctx.env["HOME"] ?? "", ctx.env["USERPROFILE"] ?? "", installerHome(ctx.env)]) {
      if (home !== "") roots.push(paths.join(paths.fromOs(home), ".local", "share", "jig"));
    }
    for (const root of roots) {
      if (root === undefined) continue;
      const runtime = paths.join(root, "runtime");
      if (isExecutableFile(paths.join(runtime, "bin", "node")) || isFile(paths.join(runtime, "node.exe"))) return true;
    }
    if (!programOnPath("node", ctx.env)) return false;
    const r = await ctx.exec("node", ["--version"]);
    if (r.code !== 0) return false;
    const m = /^v?([0-9]+)\.([0-9]+)/.exec(text(r.stdout));
    if (m === null) return false;
    const major = Number(m[1]);
    const minor = Number(m[2]);
    return (major === 22 && minor >= 18) || (major === 23 && minor >= 6) || major >= 24;
  } catch {
    return false;
  }
}
