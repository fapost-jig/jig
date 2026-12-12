// Jig's own files: where the framework lives and what it declares about itself.
//
// The scripts directory holds `VERSION` (the declared version, which the launchers, the bundle and CI read) and, for
// now, `lib/version.sh` (the same version in one `JIG_VERSION="..."` line). `VERSION` beside the `jig` launcher decides.
// `lib/version.sh` is read only for a scripts directory that has no `VERSION`, a 0.51.2 source; it stays in a newer
// source only because Jig 0.51.2 reads a newer source's version from it before it hands an upgrade over. Both are
// read as text, never run.

import { isDir, isFile, readText, realPath as osRealPath } from "../os/files.ts";
import { paths } from "../os/paths.ts";
import { lines } from "./flat.ts";

export function readTextIfFile(p: string): string | undefined {
  return readText(p);
}

export function realPath(p: string): string {
  return osRealPath(p);
}

/**
 * A scripts directory of Jig's that declares a version: its `VERSION` beside the `jig` launcher (a `VERSION` alone
 * is any project's), or the `lib/version.sh` of a source older than that file.
 */
function declaresVersion(scriptsDir: string): boolean {
  if (isFile(paths.join(scriptsDir, VERSION_FILE)) && isFile(paths.join(scriptsDir, "jig"))) return true;
  return isFile(paths.join(scriptsDir, "lib", "version.sh"));
}

/**
 * The `scripts/lib` directory of the framework, found by walking up from `startDir`: the first
 * directory whose `scripts` declares a version (a source checkout or an unpacked release) or that is
 * itself a `scripts` directory declaring one (a project's `.ai/scripts`). The directory is named even
 * where `lib` itself is gone.
 */
export function findScriptsLib(startDir: string): string | undefined {
  let dir = paths.resolve(startDir);
  for (;;) {
    if (declaresVersion(paths.join(dir, "scripts"))) return paths.join(dir, "scripts", "lib");
    if (paths.basename(dir) === "scripts" && declaresVersion(dir)) return paths.join(dir, "lib");
    const parent = paths.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** `jig_is_source_root`: a framework source checkout has skills/, templates/ and scripts/jig. */
export function isSourceRoot(dir: string): boolean {
  return isDir(paths.join(dir, "skills")) && isDir(paths.join(dir, "templates")) && isFile(paths.join(dir, "scripts", "jig"));
}

/** The file in a framework's scripts directory that declares its version: one line, `X.Y.Z`. */
export const VERSION_FILE = "VERSION";

/**
 * The version `<scriptsDir>/VERSION` declares: its one non-blank line, blanks around it ignored, free of quotes and
 * blanks; `undefined` when the file is shaped otherwise. `null` when there is no `VERSION` file, which is the case
 * where the caller reads `lib/version.sh` instead.
 */
function versionFileValue(scriptsDir: string): string | undefined | null {
  const text = readTextIfFile(paths.join(scriptsDir, VERSION_FILE));
  if (text === undefined) return null;
  const found = lines(text)
    .map((l) => l.replace(/^[ \t\r]+/, "").replace(/[ \t\r]+$/, ""))
    .filter((l) => l !== "");
  if (found.length !== 1) return undefined;
  const v = found[0] as string;
  return /^[^"\s]+$/.test(v) ? v : undefined;
}

/**
 * `jig_declared_version`: the version the framework's scripts directory `<scriptsDir>` declares, read without
 * running anything: `VERSION` when it is there, else the one `JIG_VERSION="<version>"` line of `lib/version.sh`.
 */
export function declaredVersion(scriptsDir: string): string | undefined {
  const v = versionFileValue(scriptsDir);
  return v === null ? declaredVersionSh(paths.join(scriptsDir, "lib", "version.sh")) : v;
}

/**
 * `$JIG_VERSION` of the framework's scripts directory `<scriptsDir>`: `VERSION` when it is there, else what the
 * sourced `lib/version.sh` leaves.
 */
export function loadedVersion(scriptsDir: string): string | undefined {
  const v = versionFileValue(scriptsDir);
  return v === null ? loadedVersionSh(paths.join(scriptsDir, "lib", "version.sh")) : v;
}

/**
 * `_init_source_version`: the version the framework source `<source>` declares, "" when none: `scripts/VERSION` when
 * it is there, else the first `JIG_VERSION="..."` of `scripts/lib/version.sh`.
 */
export function firstDeclaredVersion(source: string): string {
  const v = versionFileValue(paths.join(source, "scripts"));
  if (v !== null) return v ?? "";
  for (const l of lines(readTextIfFile(paths.join(source, "scripts", "lib", "version.sh")) ?? "")) {
    const m = /^JIG_VERSION="(.*)"/.exec(l);
    if (m?.[1] !== undefined) return m[1];
  }
  return "";
}

/**
 * The version a lib/version.sh declares, read without running anything. Exactly one line must be shaped
 * `JIG_VERSION="<version>"` with a value free of quotes and spaces.
 */
function declaredVersionSh(versionFile: string): string | undefined {
  const text = readTextIfFile(versionFile);
  if (text === undefined) return undefined;
  const found: string[] = [];
  for (const line of lines(text)) {
    const m = /^JIG_VERSION="([^" ]+)"[ \t\n\v\f\r]*$/.exec(line);
    if (m?.[1] !== undefined) found.push(m[1]);
  }
  return found.length === 1 ? found[0] : undefined;
}

/** `$JIG_VERSION` as the sourced version.sh leaves it: the last `JIG_VERSION="..."` assignment wins. */
function loadedVersionSh(versionFile: string): string | undefined {
  const text = readTextIfFile(versionFile);
  if (text === undefined) return undefined;
  let value: string | undefined;
  for (const line of lines(text)) {
    const m = /^JIG_VERSION="([^"]*)"/.exec(line);
    if (m?.[1] !== undefined) value = m[1];
  }
  return value;
}

export interface LocalKeyLists {
  /** `JIG_CFG_LOCAL_KEYS`: keys the local file may answer for. */
  readonly local: ReadonlySet<string>;
  /** `JIG_CFG_LOCAL_ONLY_KEYS`: keys that answer only from the local file and the default. */
  readonly localOnly: ReadonlySet<string>;
}
