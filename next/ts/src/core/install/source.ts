// Where a command of an installed project finds the framework it reads (`jig upgrade`, and `jig init` run by the project's
// own copy): the checkout this jig runs from, else JIG_SOURCE, else the source the manifest records, else the global
// framework (adr-20261029-the-manifest-names-the-global-framework-not-its-path).

import type { JigCtx } from "../context.ts";
import { fromGitBash, paths } from "../os/paths.ts";
import { globalSource, manifestHeader } from "../storage/adapters.ts";
import { declaredVersion, isSourceRoot } from "../storage/framework.ts";
import * as fsi from "../storage/install.ts";
import { versionNewer } from "../version.ts";

/** `jig_declared_version <dir>`: the version the checkout declares (scripts/VERSION, else the one line of a 0.51.2 source's version.sh). */
export function strictDeclared(dir: string): string | undefined {
  return declaredVersion(`${dir}/scripts`);
}

/** `_upgrade_same_dir <a> <b>`: the same directory, compared physically; a path that cannot be entered is its text. */
export function sameDir(a: string, b: string): boolean {
  if (a === "" || b === "") return false;
  return (fsi.physicalDir(a) ?? a) === (fsi.physicalDir(b) ?? b);
}

/** `manifest_source`: the recorded source, `.` read as the project and `global` as the global framework; "" for none. */
export function manifestSource(ctx: JigCtx): string {
  const src = manifestHeader(ctx, "jig.source") ?? "";
  if (src === ".") return ctx.root;
  if (src === "global") return globalSource(ctx.env) ?? "";
  // A manifest bash wrote under Git Bash names the source in its own spelling (`/c/...`, `/tmp/...`).
  return paths.fromOs(fromGitBash(src));
}

/** `_upgrade_global_usable`: false only when both versions are releases and the global one is the older. */
export function globalUsable(ctx: JigCtx, global: string): boolean {
  const g = strictDeclared(global);
  if (g === undefined) return true;
  const p = manifestHeader(ctx, "jig.version");
  if (p === undefined) return true;
  return !versionNewer(p, g);
}

/**
 * The source of a jig that is no framework checkout: the recorded source when it is one here, else the global framework;
 * a global framework older than this install is none. "" for none.
 */
export function recordedOrGlobalSource(ctx: JigCtx): string {
  let src = manifestSource(ctx);
  if (src !== "" && !isSourceRoot(src)) src = "";
  const global = globalSource(ctx.env) ?? "";
  if (src === "") src = global;
  if (src !== "" && sameDir(src, global) && !globalUsable(ctx, src)) src = "";
  return src;
}

/**
 * `upgrade_source`: the checkout this jig runs from (`selfRoot`, or JIG_SOURCE), else `recordedOrGlobalSource`; undefined
 * for none.
 */
export function plainSource(ctx: JigCtx, selfRoot: string | undefined): string | undefined {
  let src = "";
  if (selfRoot !== undefined && isSourceRoot(selfRoot)) src = selfRoot;
  else {
    const pinned = ctx.env["JIG_SOURCE"] ?? "";
    if (pinned !== "" && isSourceRoot(pinned)) src = pinned;
  }
  if (src === "") src = recordedOrGlobalSource(ctx);
  return src === "" ? undefined : src;
}
