// The one place the port reasons about paths: the only importer of node:path
// (test/architecture.test.ts holds that). Pure functions: no file system, no process state.
//
// The internal form of a path is what the core joins, compares and prints: `/` between parts,
// and on Windows an absolute path is `C:/x` (drive upper-case) or `//server/share/x`. A path
// enters the core through `fromOs` (what Node, git or the environment gave) and leaves it
// through `toOs` (what Node is asked to open).
//
// On POSIX the rules are the IDENTITY on both edges, byte for byte: a trailing `/`, `..`, `//`
// and a backslash (a name character there) are all kept, because the port is compared with
// bash, which treats them as bytes. Case is folded only on Windows, for the same reason.
//
// `pathRules(platform)` gives either rule set on any host, so the tests exercise both everywhere;
// `paths` is the set of the host the process runs on.

import nodeOs from "node:os";
import nodePath from "node:path";

export type Platform = "win32" | "posix";

/** The platform of this process, asked at call time (a test may stand for another one). */
export function hostPlatform(): Platform {
  return process.platform === "win32" ? "win32" : "posix";
}

export type Env = Readonly<Record<string, string | undefined>>;

export interface PathRules {
  readonly platform: Platform;
  /** The PATH delimiter: `;` on Windows, `:` elsewhere. */
  readonly delimiter: string;
  /** A path as Node, git or the environment spells it, into the internal form. Identity on POSIX. */
  fromOs(p: string): string;
  /** An internal path into what Node is asked to open. Identity on POSIX. */
  toOs(p: string): string;
  isAbsolute(p: string): boolean;
  dirname(p: string): string;
  basename(p: string): string;
  /** `path.join` where the code called it: exactly `path.posix.join` on POSIX; the internal form on Windows. */
  join(...parts: string[]): string;
  /** `path.resolve` where the code called it: exactly `path.posix.resolve` on POSIX; the internal form on Windows. */
  resolve(...parts: string[]): string;
  /** A repository-relative path from input: a backslash is a separator on Windows; leading `./` are dropped, repeatedly. */
  cleanRel(s: string): string;
  /** Whether two internal paths name the same place: bytes on POSIX, case-folded on Windows. */
  same(a: string, b: string): boolean;
  /** `p` is `root` or below it (a part boundary, never a shared prefix of a name). */
  inside(root: string, p: string): boolean;
  /** `p` relative to `root` as `a/b`; `""` for `root` itself; undefined when `p` is outside it. */
  relTo(root: string, p: string): string | undefined;
  /** `p` as `../x/y` seen from `root`, both absolute; `.` for `root` itself; `p` whole when it is on another drive or share. */
  relative(root: string, p: string): string;
  /** The directories of a PATH value, in the internal form; an empty entry stays an empty string. */
  pathEntries(value: string): string[];
  /** A variable by name: exact on POSIX, case-insensitive on Windows (`PATH` and `Path` are one). */
  envGet(env: Env, name: string): string | undefined;
}

/** Drop a trailing `/` unless the path is a root (`/`, `C:/`). */
function dropTrailing(p: string): string {
  if (p.length > 1 && p.endsWith("/") && p !== "/" && !/^[A-Za-z]:\/$/.test(p)) return p.replace(/\/+$/, "") || "/";
  return p;
}

/** `relative` of either rule set: the parts the two paths share by its `same` go, and each part of `root` left is a `..`. */
function relativeBy(rules: PathRules, root: string, p: string): string {
  const from = root.split("/").filter((x) => x !== "");
  const to = p.split("/").filter((x) => x !== "");
  // The parts that name the volume: none on POSIX, the drive, or the server and its share.
  const volume = rules.platform === "posix" ? 0 : root.startsWith("//") ? 2 : 1;
  if (root.startsWith("//") !== p.startsWith("//") && rules.platform === "win32") return p;
  let i = 0;
  while (i < from.length && i < to.length && rules.same(from[i] as string, to[i] as string)) i++;
  if (i < volume) return p;
  return [...Array<string>(from.length - i).fill(".."), ...to.slice(i)].join("/") || ".";
}

const win32Rules: PathRules = {
  platform: "win32",
  delimiter: ";",
  fromOs(p) {
    let s = p.replaceAll("\\", "/");
    // Long-path prefixes: `//?/C:/x` is `C:/x`, `//?/UNC/srv/share` is `//srv/share`.
    const long = /^\/\/[?.]\/(.*)$/.exec(s);
    if (long) {
      const rest = long[1] as string;
      s = /^UNC\//i.test(rest) ? `//${rest.slice(4)}` : rest;
    }
    // MSYS / Git Bash: `/c/x` is `C:/x`.
    const msys = /^\/([A-Za-z])(?:\/(.*))?$/.exec(s);
    if (msys && !s.startsWith("//")) return dropTrailing(`${(msys[1] as string).toUpperCase()}:/${msys[2] ?? ""}`);
    const drive = /^([A-Za-z]):(.*)$/.exec(s);
    if (drive) s = `${(drive[1] as string).toUpperCase()}:${drive[2] as string}`;
    return dropTrailing(s);
  },
  toOs(p) {
    return p.replaceAll("/", "\\");
  },
  isAbsolute(p) {
    return nodePath.win32.isAbsolute(p);
  },
  dirname(p) {
    return win32Rules.fromOs(nodePath.win32.dirname(p));
  },
  basename(p) {
    return nodePath.win32.basename(p);
  },
  join(...parts) {
    return win32Rules.fromOs(nodePath.win32.join(...parts));
  },
  resolve(...parts) {
    return win32Rules.fromOs(nodePath.win32.resolve(...parts.map(win32Rules.toOs)));
  },
  cleanRel(s) {
    return s.replaceAll("\\", "/").replace(/^(\.\/)+/, "");
  },
  same(a, b) {
    return a.toLowerCase() === b.toLowerCase();
  },
  inside(root, p) {
    return win32Rules.relTo(root, p) !== undefined;
  },
  relTo(root, p) {
    const r = root.toLowerCase();
    const q = p.toLowerCase();
    if (q === r) return "";
    const prefix = r.endsWith("/") ? r : `${r}/`;
    return q.startsWith(prefix) ? p.slice(prefix.length) : undefined;
  },
  relative(root, p) {
    return relativeBy(win32Rules, root, p);
  },
  pathEntries(value) {
    return value.split(";").map((e) => (e === "" ? e : win32Rules.fromOs(e.replace(/^"(.*)"$/, "$1"))));
  },
  envGet(env, name) {
    if (Object.hasOwn(env, name)) return env[name];
    const want = name.toLowerCase();
    for (const k of Object.keys(env)) if (k.toLowerCase() === want) return env[k];
    return undefined;
  },
};

const posixRules: PathRules = {
  platform: "posix",
  delimiter: ":",
  fromOs: (p) => p,
  toOs: (p) => p,
  isAbsolute: (p) => nodePath.posix.isAbsolute(p),
  dirname: (p) => nodePath.posix.dirname(p),
  basename: (p) => nodePath.posix.basename(p),
  join: (...parts) => nodePath.posix.join(...parts),
  resolve: (...parts) => nodePath.posix.resolve(...parts),
  cleanRel: (s) => s.replace(/^(\.\/)+/, ""),
  same: (a, b) => a === b,
  inside: (root, p) => posixRules.relTo(root, p) !== undefined,
  relTo(root, p) {
    if (p === root) return "";
    const prefix = root.endsWith("/") ? root : `${root}/`;
    return p.startsWith(prefix) ? p.slice(prefix.length) : undefined;
  },
  relative: (root, p) => relativeBy(posixRules, root, p),
  pathEntries: (value) => value.split(":"),
  envGet: (env, name) => env[name],
};

/** The rule set of a platform; both are available on every host. */
export function pathRules(platform: Platform): PathRules {
  return platform === "win32" ? win32Rules : posixRules;
}

/** The rules of the host this process runs on. */
export const paths: PathRules = pathRules(hostPlatform());

/**
 * `\` to `/` on Windows (through `fromOs`), the path itself elsewhere: how a physical path is compared and
 * printed. The platform is asked at call time.
 */
export function slashed(p: string): string {
  return pathRules(hostPlatform()).fromOs(p);
}

/**
 * A path Git Bash spells for itself, given to the port as it is, in Windows spelling. Git Bash turns an
 * argument that is one absolute path into a Windows one before Node sees it, but not a path inside a list
 * (`--files ./a.md,/c/x/b.md`): bash itself takes `/c/x` for `C:/x` and `/tmp` for the user's temporary
 * directory, where Git for Windows mounts it, so the port must too. Only those two mounts are known
 * without asking Git Bash; any other path, and every path off Windows, is returned as it is.
 */
export function fromGitBash(p: string, platform: string = process.platform, tmp: string = nodeOs.tmpdir()): string {
  if (platform !== "win32" || !p.startsWith("/") || p.startsWith("//")) return p;
  const drive = /^\/([A-Za-z])(\/|$)/.exec(p);
  if (drive !== null) return `${(drive[1] ?? "").toUpperCase()}:/${p.slice(drive[0].length)}`;
  if (p === "/tmp" || p.startsWith("/tmp/")) return `${tmp.replaceAll("\\", "/").replace(/\/+$/, "")}${p.slice(4)}`;
  return p;
}

/**
 * `git.worktree_root` when it is absolute, in the port's own form: `/…`, and on Windows also `C:/…`, `C:\…` or a Git Bash
 * spelling (`/c/…`), which bash under Git Bash read as the directory it names; undefined for a relative root.
 */
export function absoluteRoot(root: string): string | undefined {
  const p = paths.fromOs(fromGitBash(root));
  return p.startsWith("/") || paths.isAbsolute(p) ? p : undefined;
}

/**
 * The directory a run makes its temporary directories in, in the internal form: `TMPDIR` as bash reads it (a Git Bash
 * spelling such as `/tmp` made the Windows path it names), else the system's (`os.tmpdir()`: `%TEMP%` on Windows,
 * where PowerShell and cmd set no `TMPDIR`). A literal `/tmp` would be `\tmp` of the current drive there.
 */
export function tempRoot(env: Readonly<Record<string, string | undefined>>, platform: string = process.platform, tmp: string = nodeOs.tmpdir()): string {
  const set = env["TMPDIR"] ?? "";
  const dir = set !== "" ? fromGitBash(set, platform, tmp) : tmp;
  return dir.replaceAll(platform === "win32" ? "\\" : "\0", "/").replace(/(.)\/+$/, "$1");
}

/**
 * `${TMPDIR:-/tmp}` as bash's `mktemp` reads it, for the call sites that mirror one. On Windows that is
 * `tempRoot`: Node takes a bare `/tmp` for `\tmp` of the current drive, where Git Bash means its own mount, and
 * PowerShell and cmd, which run `jig.cmd`, set no `TMPDIR` at all. Elsewhere `TMPDIR` exactly as it is set, else
 * `/tmp`, so what a run prints or records stays what bash's does.
 */
export function bashTempDir(env: Readonly<Record<string, string | undefined>>, platform: string = process.platform, tmp: string = nodeOs.tmpdir()): string {
  if (platform === "win32") return tempRoot(env, platform, tmp);
  const set = env["TMPDIR"] ?? "";
  return set !== "" ? set : "/tmp";
}

/**
 * The home directory the installers put Jig under (`<home>/.local/share/jig`, `<home>/.local/bin`), in the internal
 * form: `USERPROFILE` on Windows, as install.ps1 reads it (PowerShell and cmd set no `HOME`, and a `HOME` set by hand
 * there is not where install.ps1 installs), else `HOME`. Empty when it is not set.
 */
export function installerHome(env: Readonly<Record<string, string | undefined>>, platform: string = process.platform): string {
  if (platform === "win32") {
    const profile = env["USERPROFILE"] ?? "";
    if (profile !== "") return profile.replaceAll("\\", "/").replace(/(.)\/+$/, "$1");
  }
  return env["HOME"] ?? "";
}
