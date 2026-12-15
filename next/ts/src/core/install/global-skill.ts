// The per-user copy of jig-pr-review (scripts/lib/globalskill.sh `jig_global_skill_place`;
// adr-20261112-the-pr-review-skill-is-installed-per-user), placed by the installer through `jig self-update
// --place-skill <source> <version>` once it has installed <source>.
//
// Reviewing a colleague's pull request needs no project, so this one skill goes where each runtime reads a person's own
// skills: ~/.claude/skills for Claude Code (when ~/.claude exists) and ~/.agents/skills for Codex (when ~/.codex exists).
// A symbolic link into the installed version where links can be made; elsewhere a copy carrying a .jig-global marker,
// which is how a later run knows the copy is Jig's to replace. A link into another version of the same install root is
// Jig's too, and is moved to <source>: otherwise the link into the version just left would stay, and dangle once that
// version is pruned.
//
// The lines name paths in the internal form: `C:/Users/...` on Windows, where the bash Jig under Git Bash printed
// `/c/Users/...`. Nothing parses them; install.ps1 reads only the installer's last line.
//
// Removing it is how a person turns it off: beside each skill it places, Jig leaves a record (.jig-pr-review.placed in the
// same skills directory); a record with no skill beside it means the person removed the skill, and no later run puts it
// back until the record is deleted too.

import type { Env } from "../clock.ts";
import { paths } from "../os/paths.ts";
import * as fsi from "../storage/install.ts";

export const GLOBAL_SKILL = "jig-pr-review";
export const GLOBAL_SKILL_MARKER = ".jig-global";
export const GLOBAL_SKILL_RECORD = ".jig-pr-review.placed";

/** What is at a skill path: nothing, Jig's link (to <source> or to another version of its root), Jig's marked copy, or the person's. */
export type SkillOwner = "none" | "link" | "moved-link" | "copy" | "foreign";

/** `jig_global_skill_record`: the record beside <path>, in the same skills directory — never inside the skill it outlives. */
export function skillRecord(path: string): string {
  return paths.join(paths.dirname(path), GLOBAL_SKILL_RECORD);
}

/** `jig_global_skill_targets`: one path per runtime present for this user; nothing for a runtime whose own directory is absent. */
export function skillTargets(env: Env): string[] {
  const raw = env["HOME"] ?? "";
  if (raw === "") return [];
  const home = paths.fromOs(raw);
  const out: string[] = [];
  if (fsi.isDir(paths.join(home, ".claude"))) out.push(paths.join(home, ".claude", "skills", GLOBAL_SKILL));
  if (fsi.isDir(paths.join(home, ".codex"))) out.push(paths.join(home, ".agents", "skills", GLOBAL_SKILL));
  return out;
}

/** The target a link at <path> names, a relative one led by the link's directory (`_jig_global_skill_link_of`). */
function linkTarget(path: string): string | undefined {
  const t = fsi.readLink(path);
  if (t === undefined) return undefined;
  // Concatenated, not joined: `..` stays as written, as bash keeps it.
  return paths.isAbsolute(t) ? t : `${paths.dirname(path)}/${t}`;
}

/** A release version as the launchers' `heal_root_of` and the cache directory take one: three numeric fields, nothing else. */
const RELEASE_VERSION = /^[0-9]+\.[0-9]+\.[0-9]+$/;

/**
 * The install root <source> is a version of: <root> for <root>/versions/<X.Y.Z>, else <source> itself (the single checkout
 * of the installers up to 0.51.2, which held its skills at <root>/skills, and any clone that merely sits in a directory
 * named `versions`).
 */
export function installRoot(source: string): string {
  const parent = paths.dirname(source);
  return paths.basename(parent) === "versions" && RELEASE_VERSION.test(paths.basename(source)) ? paths.dirname(parent) : source;
}

/**
 * Whether <target> is the skill of a version of <source>'s install root: <root>/skills/jig-pr-review or
 * <root>/versions/<X.Y.Z>/skills/jig-pr-review, compared by text as bash compares it (the version it names may be gone
 * already; Jig writes its links absolute and physical). A <source> named for a release under a `versions` directory is
 * taken for a version: the entry is the installer's, run with a version of the default install root.
 */
function intoSameRoot(target: string, source: string): boolean {
  const root = installRoot(source);
  if (target === paths.join(root, "skills", GLOBAL_SKILL)) return true;
  const prefix = `${paths.join(root, "versions")}/`;
  if (!target.startsWith(prefix)) return false;
  return /^[0-9]+\.[0-9]+\.[0-9]+\/skills\/jig-pr-review$/.test(target.slice(prefix.length));
}

/** `jig_global_skill_owner`, with a link into another version of the same install root told apart as `moved-link`. */
export function skillOwner(path: string, source: string): SkillOwner {
  if (fsi.isSymlink(path)) {
    const target = linkTarget(path);
    if (target === undefined) return "foreign";
    const a = fsi.physicalDir(target);
    const b = fsi.physicalDir(paths.join(source, "skills", GLOBAL_SKILL));
    if (a !== undefined && b !== undefined && a === b) return "link";
    return intoSameRoot(target, source) ? "moved-link" : "foreign";
  }
  if (!fsi.exists(path)) return "none";
  if (fsi.isDir(path) && fsi.isFile(paths.join(path, GLOBAL_SKILL_MARKER))) return "copy";
  return "foreign";
}

/** `_jig_global_skill_remember`: write the record for <path>, once. A record that cannot be written costs only the opt-out. */
function remember(path: string): void {
  const record = skillRecord(path);
  if (fsi.isFile(record)) return;
  try {
    fsi.writeFile(
      record,
      `Jig placed ${GLOBAL_SKILL} in this directory.\nRemove ${GLOBAL_SKILL} and Jig will not put it back; delete this file too to have it placed again.\n`,
    );
  } catch {
    // the skill stands without its record
  }
}

/** `_jig_global_skill_links_work`: whether a symbolic link to a directory can be made in <dir>. */
function linksWorkIn(dir: string): boolean {
  const target = paths.join(dir, `.jig-link-target.${process.pid}`);
  const probe = paths.join(dir, `.jig-link-probe.${process.pid}`);
  let ok = false;
  try {
    fsi.makeDirs(target);
    fsi.makeSymlink(target, probe);
    ok = fsi.isSymlink(probe);
  } catch {
    ok = false;
  }
  fsi.removeForce(probe);
  fsi.removeTree(target);
  return ok;
}

/**
 * A link at <path> to <to>, made beside it and moved in. A link already at <path> (Jig's, into another version) is removed
 * first, as bash removes it: Windows refuses to rename over a link to a directory.
 */
function link(to: string, path: string): boolean {
  const tmp = `${path}.jig-tmp.${process.pid}`;
  try {
    fsi.removeForce(tmp);
    fsi.makeSymlink(to, tmp);
    if (fsi.isSymlink(path)) fsi.removeForce(path);
    fsi.rename(tmp, path);
    return true;
  } catch {
    fsi.removeForce(tmp);
    return false;
  }
}

/**
 * `_jig_global_skill_copy`: a fresh marked copy at <path>, built beside it and moved in, so a failed copy never leaves half a
 * skill where the runtime reads it. The old copy is moved aside, not deleted, until the new one is in place.
 */
function copy(source: string, path: string, version: string): boolean {
  const tmp = `${path}.jig-tmp.${process.pid}`;
  try {
    fsi.removeTree(tmp);
    fsi.copyTree(paths.join(source, "skills", GLOBAL_SKILL), tmp);
    fsi.writeFile(paths.join(tmp, GLOBAL_SKILL_MARKER), `source: ${source}\nversion: ${version}\n`);
  } catch {
    fsi.removeTree(tmp);
    return false;
  }
  let old: string | undefined;
  if (fsi.exists(path) || fsi.isSymlink(path)) {
    old = `${path}.jig-old.${process.pid}`;
    try {
      fsi.rename(path, old);
    } catch {
      fsi.removeTree(tmp);
      return false;
    }
  }
  try {
    fsi.rename(tmp, path);
  } catch {
    fsi.removeTree(tmp);
    if (old !== undefined) {
      try {
        fsi.rename(old, path);
      } catch {
        // the person keeps the old copy under its aside name
      }
    }
    return false;
  }
  if (old !== undefined) {
    if (fsi.isSymlink(old)) fsi.removeForce(old);
    else fsi.removeTree(old);
  }
  return true;
}

export interface PlaceSkillOpts {
  readonly env: Env;
  /** Whether links can be made in a directory; the real probe when absent (tests stand in for a system that copies). */
  readonly linksWork?: ((dir: string) => boolean) | undefined;
}

/**
 * `jig_global_skill_place <source> <version>`: place or refresh the skill for every runtime present. One line per path:
 * `pr-review skill: <what> <path>`. Never fails: a path it cannot write is reported and the next one tried, and the
 * person's own content is left exactly as it was. A path that is empty while its record is there was emptied by the
 * person: it is reported and left empty.
 */
export function placeGlobalSkill(source: string, version: string, o: PlaceSkillOpts): string[] {
  const lines: string[] = [];
  const skill = paths.join(source, "skills", GLOBAL_SKILL);
  if (!fsi.isDir(skill)) return lines;
  const linksWork = o.linksWork ?? linksWorkIn;
  for (const path of skillTargets(o.env)) {
    const owner = skillOwner(path, source);
    const dir = paths.dirname(path);
    if (owner === "link") {
      remember(path);
      lines.push(`pr-review skill: linked ${path}`);
      continue;
    }
    if (owner === "foreign") {
      lines.push(`pr-review skill: left alone ${path} (not installed by Jig)`);
      continue;
    }
    if (owner === "none" && fsi.isFile(skillRecord(path))) {
      lines.push(`pr-review skill: removed by you, left out ${path} (delete ${skillRecord(path)} to have it placed again)`);
      continue;
    }
    try {
      fsi.makeDirs(dir);
    } catch {
      lines.push(`pr-review skill: could not create ${dir}`);
      continue;
    }
    if ((owner === "none" || owner === "moved-link") && linksWork(dir) && link(skill, path)) {
      remember(path);
      lines.push(`pr-review skill: linked ${path}`);
    } else if (copy(source, path, version)) {
      remember(path);
      lines.push(`pr-review skill: copied ${path} (${version})`);
    } else {
      lines.push(`pr-review skill: could not write ${path}`);
    }
  }
  return lines;
}
