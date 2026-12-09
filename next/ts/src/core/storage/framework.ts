// Jig's own files: where the framework lives and what it declares about itself.
//
// The scripts directory holds `VERSION` (the declared version, which the bundle and CI read), `lib/version.sh` (the
// same version for the bash fallback and for a Jig 0.51.2 that reads this source) and `lib/config.sh` (the list of
// keys a person's local config may answer for). All are read as text, never run. While `lib/version.sh` is there the
// port reads the version from it, as bash does, so the two engines agree on any tree, the bash tests' fixtures of
// 0.51.2 that change only that file included; `VERSION` decides once `lib/` is gone.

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
 * The version `<scriptsDir>/VERSION` declares when there is no `lib/version.sh` beside it: its one non-blank line,
 * blanks around it ignored, free of quotes and blanks; `undefined` when the file is missing or shaped otherwise.
 * `null` while `lib/version.sh` is there (bash's file, which the caller reads instead, parsed or not).
 */
function versionFileValue(scriptsDir: string): string | undefined | null {
  if (isFile(paths.join(scriptsDir, "lib", "version.sh"))) return null;
  const text = readTextIfFile(paths.join(scriptsDir, VERSION_FILE));
  if (text === undefined) return undefined;
  const found = lines(text)
    .map((l) => l.replace(/^[ \t\r]+/, "").replace(/[ \t\r]+$/, ""))
    .filter((l) => l !== "");
  if (found.length !== 1) return undefined;
  const v = found[0] as string;
  return /^[^"\s]+$/.test(v) ? v : undefined;
}

/**
 * `jig_declared_version`: the version the framework's scripts directory `<scriptsDir>` declares, read without
 * running anything: `lib/version.sh`'s one `JIG_VERSION="<version>"` line while that file is there, else `VERSION`.
 */
export function declaredVersion(scriptsDir: string): string | undefined {
  const v = versionFileValue(scriptsDir);
  return v === null ? declaredVersionSh(paths.join(scriptsDir, "lib", "version.sh")) : v;
}

/**
 * `$JIG_VERSION` of the framework's scripts directory `<scriptsDir>`: what the sourced `lib/version.sh` leaves
 * while that file is there, else `VERSION`.
 */
export function loadedVersion(scriptsDir: string): string | undefined {
  const v = versionFileValue(scriptsDir);
  return v === null ? loadedVersionSh(paths.join(scriptsDir, "lib", "version.sh")) : v;
}

/**
 * `_init_source_version`: the version the framework source `<source>` declares, "" when none: the first
 * `JIG_VERSION="..."` of `scripts/lib/version.sh` while that file is there, else `scripts/VERSION`.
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

function assigned(text: string, name: string): string[] {
  for (const line of lines(text)) {
    const m = new RegExp(`^${name}="([^"]*)"`).exec(line);
    if (m?.[1] !== undefined) return m[1].split(/[ \t\n]+/).filter((w) => w !== "");
  }
  return [];
}

/** The two key lists of scripts/lib/config.sh. */
export function readLocalKeyLists(configSh: string): LocalKeyLists {
  const text = readTextIfFile(configSh) ?? "";
  return {
    local: new Set(assigned(text, "JIG_CFG_LOCAL_KEYS")),
    localOnly: new Set(assigned(text, "JIG_CFG_LOCAL_ONLY_KEYS")),
  };
}
