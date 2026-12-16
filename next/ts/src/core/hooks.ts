// What the runtime's hooks share (scripts/jig-session-hook, scripts/jig-session-end-hook, scripts/jig-notify-hook): each
// only starts the port through the launcher beside it with a hidden word, so each does nothing where that launcher cannot
// start the port (adr-20261211-the-bash-jig-is-deleted); and each reads the runtime's JSON only for top-level strings,
// each decoded as JSON decodes it, so a Windows path spelled with backslashes is read.

import type { JigCtx, LooseProject } from "./context.ts";
import { text } from "./exec.ts";
import { fromGitBash, installerHome, paths } from "./os/paths.ts";
import { globalJigDir } from "./storage/adapters.ts";
import { isDir, isExecutableFile, isFile, realPath } from "./storage/notify.ts";
import { isInitialised, projectRoot } from "./storage/project.ts";

/**
 * The value of a top-level `"<key>": "<value>"`, decoded as a JSON string (so `C:\\Users\\me` reads as `C:\Users\me` and `\"` as
 * `"`); undefined when the string is not closed or is not a valid JSON string. Control characters stay in what it returns.
 */
function decodedString(payload: string, key: string): string | undefined {
  const name = `"${key}"`;
  const at = payload.indexOf(name);
  if (at < 0) return undefined;
  let p = payload.slice(at + name.length).replace(/^[ \t\n\v\f\r]+/, "");
  if (!p.startsWith(":")) return undefined;
  p = p.slice(1).replace(/^[ \t\n\v\f\r]+/, "");
  if (!p.startsWith('"')) return undefined;
  // The literal ends at the first quote no backslash escapes; a backslash skips the character after it.
  let end = 1;
  while (end < p.length && p[end] !== '"') end += p[end] === "\\" ? 2 : 1;
  if (end >= p.length) return undefined;
  let v: unknown;
  try {
    v = JSON.parse(p.slice(0, end + 1));
  } catch {
    return undefined;
  }
  return typeof v === "string" ? v : undefined;
}

/**
 * `_hook_string <payload> <key>`: the value of a top-level `"<key>": "<value>"`, decoded as a JSON string (so
 * `C:\\Users\\me` reads as `C:\Users\me` and `\"` as `"`); undefined when the string is not closed, is not a valid JSON
 * string, decodes to nothing, or decodes to a control character. The payload as a whole is never parsed.
 */
export function hookString(payload: string, key: string): string | undefined {
  const v = decodedString(payload, key);
  if (v === undefined || v === "" || /[\u0000-\u001f]/.test(v)) return undefined;
  return v;
}

/**
 * `hookString` for a value that is text of several lines (a patch the runtime hands its edit tool): the same decoding, line
 * breaks and tabs kept; undefined when the string is not closed, is not valid, or decodes to nothing.
 */
export function hookText(payload: string, key: string): string | undefined {
  const v = decodedString(payload, key);
  return v === undefined || v === "" ? undefined : v;
}

/**
 * The project a hook's run works in: the checkout the payload's `"cwd"` names (a session that entered a task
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
export const SESSION_HOOK_SILENT = "installed, but does nothing: .ai/scripts/jig cannot start Jig here";
export const SESSION_HOOK_SILENT_STATUS = "does nothing (.ai/scripts/jig cannot start Jig here; jig doctor says why)";

/** The install root when `dir` is `<root>/versions/<version>/scripts`, as the launcher reads it; else undefined. */
function installRootOf(dir: string): string | undefined {
  const versions = paths.dirname(paths.dirname(dir));
  return paths.basename(versions) === "versions" ? paths.dirname(versions) : undefined;
}

/**
 * Whether a hook would reach the port in the project of `ctx`: each hook only starts `.ai/scripts/jig`, and that
 * launcher fails, and the hook does nothing, unless it finds a Node and the port
 * beside it. The launcher's own test (scripts/jig): from the launcher's real directory, the `runtime/` Node of the
 * machine-wide install — the root that directory is a version directory of (<root>/versions/<version>/scripts), else
 * the root of the `jig` on PATH, else the default root under HOME or the installers' home — else the first `node` on PATH
 * that is new enough (22.18, 23.6, 24 or later), however many older ones stand before it, except that a first `node` that
 * does not even tell its version ends the launcher; and the bundle `jig.mjs` beside
 * it, or a framework checkout's sources with their dependencies installed. Never throws.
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
    // Every `node` on PATH in turn, as the launcher asks them: one too old does not hide a new one behind it. Each is
    // found by putting its directory before the whole PATH, which a version manager's shim needs (`#!/usr/bin/env bash`).
    const searched = paths.envGet(ctx.env, "PATH") ?? "";
    const name = paths.platform === "win32" ? "node.exe" : "node";
    const asked = new Set<string>();
    for (const dir of paths.pathEntries(searched)) {
      if (dir === "") continue;
      const candidate = paths.join(dir, name);
      if (!isExecutableFile(candidate)) continue;
      const real = realPath(candidate);
      if (asked.has(real)) continue;
      asked.add(real);
      const r = await ctx.exec("node", ["--version"], { env: { PATH: `${paths.toOs(dir)}${paths.delimiter}${searched}` }, timeoutMs: 10_000 });
      const m = r.code === 0 ? /^v?([0-9]+)\.([0-9]+)/.exec(text(r.stdout)) : null;
      if (m === null) {
        // The launcher's shell part starts the first one unasked, and ends as that one does; later ones it passes over.
        if (asked.size === 1) return false;
        continue;
      }
      const major = Number(m[1]);
      const minor = Number(m[2]);
      if ((major === 22 && minor >= 18) || (major === 23 && minor >= 6) || major >= 24) return true;
    }
    return false;
  } catch {
    return false;
  }
}
