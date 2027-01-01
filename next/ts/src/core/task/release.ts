// A change that raises the version the project declares is a release (adr-20261026-a-task-that-raises-the-version-is-a-
// release), whose merge `releaseHold` keeps for a person, and a release's notes name the commit of the base they describe
// (adr-20261112-release-notes-name-the-commit-they-describe). Ported from scripts/lib/common.sh: `JIG_VERSION_FILES`,
// `_jig_version_in`, `_jig_toml_version`, `_jig_release_fork`, `jig_release_raise`, `jig_release_notes_through`,
// `jig_release_notes_gap` and `jig_release_notes_refusal`. Git only, through the executor; the one fetch goes through the
// forge, as the clone's account.

import type { JigCtx } from "../context.ts";
import { git, text } from "../exec.ts";
import type { Forge } from "../forge/forge.ts";
import { isAncestor, sha, showPath } from "../git/refs.ts";
import { versionNewer } from "../install/upgrade.ts";
import { releaseVersion } from "../version.ts";

/** The files a project declares its version in, at the repository's root, in the order they are asked. */
export const VERSION_FILES = ["VERSION", "package.json", "composer.json", "pyproject.toml", "Cargo.toml", "scripts/VERSION"];

/** `_jig_toml_version <tables>`: the first `version = "…"` inside one of the tables, a table header read up to its `]`. */
function tomlVersion(content: string, tables: readonly string[]): string {
  let sec = "";
  for (const line of content.split("\n")) {
    if (/^[ \t]*\[/.test(line)) {
      const i = line.indexOf("]");
      sec = (i < 0 ? "" : line.slice(0, i + 1)).replace(/[ \t\r]/g, "");
      continue;
    }
    if (sec === "" || !tables.includes(sec)) continue;
    if (!/^[ \t]*version[ \t]*=[ \t]*["']/.test(line)) continue;
    let v = line.replace(/^[^=]*=[ \t]*/, "");
    const c = v.slice(0, 1);
    v = v.slice(1);
    const i = v.indexOf(c);
    if (i >= 0) v = v.slice(0, i);
    return v;
  }
  return "";
}

/** `_jig_version_in <file>`: the version the content declares, read the way <file>'s kind writes it; "" when none. */
export function versionIn(file: string, content: string): string {
  const lines = content.split("\n");
  switch (file) {
    case "VERSION":
    case "scripts/VERSION":
      for (const l of lines) {
        const t = l.replace(/^[ \t]+/, "").replace(/[ \t\r]+$/, "");
        if (t !== "") return t;
      }
      return "";
    case "package.json":
    case "composer.json":
      for (const l of lines) {
        const m = /^[ \t\n\v\f\r]*"version"[ \t\n\v\f\r]*:[ \t\n\v\f\r]*"([^"]*)"/.exec(l);
        if (m !== null) return m[1] as string;
      }
      return "";
    case "pyproject.toml":
      return tomlVersion(content, ["[project]", "[tool.poetry]"]);
    case "Cargo.toml":
      return tomlVersion(content, ["[package]"]);
    default:
      return "";
  }
}

/**
 * `_jig_release_fork <base> [<head>]`: the later of <head>'s merge-bases with origin/<base> and the local <base>; with
 * <origins>, origin's alone where there is one, for a merge the forge makes.
 */
export async function releaseFork(ctx: JigCtx, base: string, head: string, origins = false): Promise<string> {
  let fork = "";
  const origin = `refs/remotes/origin/${base}`;
  const refs = origins && (await sha(ctx, origin)) !== "" ? [origin] : [origin, `refs/heads/${base}`];
  for (const ref of refs) {
    if ((await sha(ctx, ref)) === "") continue;
    const r = await git(ctx, ctx.root, ["merge-base", ref, head]);
    if (r.code !== 0) continue;
    const f = text(r.stdout).replace(/\n+$/, "");
    if (f === "") continue;
    if (fork === "" || (await isAncestor(ctx, fork, f))) fork = f;
  }
  return fork;
}

/** One answer of `jig_release_raise`: the file, the old and the new version, and the level. */
export interface Raise {
  readonly file: string;
  readonly old: string;
  readonly now: string;
  readonly level: "major" | "minor-or-patch";
}

/** `jig_release_raise <base> [<head>]`: whether <head> raises the declared version against where it forked from <base>. */
export async function releaseRaise(ctx: JigCtx, base: string, head = "HEAD", origins = false): Promise<Raise | undefined> {
  const fork = await releaseFork(ctx, base, head, origins);
  if (fork === "") return undefined;
  for (const f of VERSION_FILES) {
    const now = versionIn(f, (await showPath(ctx, head, f)) ?? "");
    if (now === "") continue;
    const old = versionIn(f, (await showPath(ctx, fork, f)) ?? "");
    if (old === "" || old === now) continue;
    const o = old.replace(/^v/, "");
    const n = now.replace(/^v/, "");
    let level: Raise["level"] = "major";
    if (releaseVersion(`v${o}`) !== undefined && releaseVersion(`v${n}`) !== undefined) {
      if (!versionNewer(n, o)) continue;
      if (Number((n.split(".")[0] as string) || "0") <= Number((o.split(".")[0] as string) || "0")) level = "minor-or-patch";
    }
    return { file: f, old, now, level };
  }
  return undefined;
}

/** `jig_release_notes_through <from> [<head>]`: the newest `Release-Notes-Through:` trailer among <from>..<head>, resolved. */
export async function notesThrough(ctx: JigCtx, from: string, head = "HEAD"): Promise<string> {
  const r = await git(ctx, ctx.root, ["log", "--format=%B", `${from}..${head}`]);
  let found = "";
  for (const line of (r.code === 0 ? text(r.stdout) : "").split("\n")) {
    if (/^Release-Notes-Through:[ \t\n\v\f\r]*[0-9a-fA-F]+[ \t\n\v\f\r]*$/.test(line)) {
      found = line.replace(/^Release-Notes-Through:[ \t\n\v\f\r]*/, "").replace(/[ \t\n\v\f\r]*$/, "");
      break;
    }
  }
  if (found === "") return "";
  const full = await sha(ctx, found);
  return full !== "" ? full : found;
}

/** `git rev-parse --short <ref>`, or <ref> itself when it does not resolve. */
async function short(ctx: JigCtx, ref: string): Promise<string> {
  const r = await git(ctx, ctx.root, ["rev-parse", "--short", ref]);
  return r.code === 0 ? text(r.stdout).replace(/\n+$/, "") : ref;
}

/** `jig_release_notes_gap <tip> [<head>]`: why the notes on <head> do not describe everything up to <tip>, or "". */
export async function notesGap(ctx: JigCtx, tip: string, head = "HEAD"): Promise<string> {
  const through = await notesThrough(ctx, tip, head);
  if (through === "") {
    return `none of its commits names the commit its release notes describe; once the notes cover ${await short(ctx, tip)}, record that commit in a Release-Notes-Through: trailer (jig task set <task> notes_through <sha> adds it to the next ship)\n`;
  }
  if ((await git(ctx, ctx.root, ["cat-file", "-e", `${through}^{commit}`])).code !== 0) {
    return `Release-Notes-Through names ${through}, which is not a commit here\n`;
  }
  if (!(await isAncestor(ctx, through, tip))) {
    return `Release-Notes-Through names ${await short(ctx, through)}, which is not on the base (${tip})\n`;
  }
  const c = await git(ctx, ctx.root, ["rev-list", "--count", `${through}..${tip}`]);
  const n = c.code === 0 ? Number(text(c.stdout).trim()) : 0;
  if (!(n > 0)) return "";
  const l = await git(ctx, ctx.root, ["log", "--first-parent", "--format=  %h %s", `${through}..${tip}`]);
  const list = (l.code === 0 ? text(l.stdout) : "").replace(/\n+$/, "").split("\n").slice(0, 5).join("\n");
  return `${n} commit(s) reached the base after the commit the release notes describe (${await short(ctx, through)}):\n${list}\ndescribe them in the notes, record the new tip of the base as Release-Notes-Through, and run again\n`;
}

/**
 * `jig_release_notes_refusal <who> <base> [<head>]`: the gap against the freshest <base> — origin's, fetched now as the
 * clone's account, or the local branch where there is no origin. A fetch that fails is itself the refusal. The answer
 * keeps bash's trailing newline; "" when the notes describe the base.
 */
export async function notesRefusal(ctx: JigCtx, forge: Forge, who: string, base: string, head = "HEAD"): Promise<string> {
  let tip: string;
  if (await forge.hasOrigin()) {
    await forge.originAccount(who, "read");
    const r = await forge.gitOrigin(["fetch", "--quiet", "origin", `+refs/heads/${base}:refs/remotes/origin/${base}`]);
    if (r.code !== 0) return `could not fetch ${base} from origin, so whether the release notes still describe it cannot be told; run again when origin answers\n`;
    tip = `refs/remotes/origin/${base}`;
  } else tip = `refs/heads/${base}`;
  if ((await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", tip])).code !== 0) return "";
  return notesGap(ctx, tip, head);
}

/** What a release does at the merge: why it is held (the words after `not merged:`), whether its pull request is a draft, and the line a human's body starts with. */
export interface ReleaseHold {
  readonly hold: string;
  /** Why it is held, in words that say nothing of a draft, for a command that sends no pull request; "" when it is not. */
  readonly reason: string;
  readonly prDraft: boolean;
  /** The text put before the pull request's body for a human to see first; "" for none. */
  readonly humanBody: string;
}

/**
 * Whether a release's merge is held for a person (adr-20261026-a-task-that-raises-the-version-is-a-release): outside an
 * unattended run it is the human's, so it is under `release.merge` human, and a major release is a draft that asks for a
 * human. Only a merge at `merge` of a pull request that is not a draft and raises the version holds anything. The one rule
 * of `jig task ship` and `jig task merge-pr`.
 */
export function releaseHold(o: { raise: Raise | undefined; level: string; draft: boolean; nobodyAnswers: boolean; releaseMerge: string }): ReleaseHold {
  const none: ReleaseHold = { hold: "", reason: "", prDraft: o.draft, humanBody: "" };
  if (o.raise === undefined || o.level !== "merge" || o.draft) return none;
  const held = (hold: string): ReleaseHold => ({ ...none, hold, reason: hold });
  if (!o.nobodyAnswers) return held("this change raises the version; outside an unattended run a release's merge is the human's");
  if (o.releaseMerge !== "agent") return held("release.merge is human in this clone; the release's merge is the person's");
  if (o.raise.level === "major") {
    const reason = "a major release needs a human";
    return { hold: `${reason}; the pull request is a draft`, reason, prDraft: true, humanBody: "Needs a human: major release?\n\n" };
  }
  return none;
}
