// Small file-system questions and writes shared by the readers above: `[ -f ]`, `[ -d ]`, `[ -L ]`,
// `cd -P && pwd -P`, and a write that goes through a temporary and a rename.

import fs from "node:fs";

export function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

export function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function isSymlink(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * A path with `/` between its parts, as bash prints it and as the port compares and prints paths. On
 * Windows Node gives `C:\x\y`, and a path built there by joining with `/` would never equal it;
 * elsewhere a backslash is a character of a name, and the path is returned as it is.
 */
export function slashed(p: string): string {
  return process.platform === "win32" ? p.replaceAll("\\", "/") : p;
}

/** `cd -P <p> && pwd -P`: the physical path, `/`-separated (slashed), or undefined when it cannot be entered. */
export function physicalDir(p: string): string | undefined {
  try {
    if (!fs.statSync(p).isDirectory()) return undefined;
    return slashed(fs.realpathSync.native(p));
  } catch {
    return undefined;
  }
}

export function readText(p: string): string | undefined {
  try {
    return fs.readFileSync(p, "utf8");
  } catch {
    return undefined;
  }
}

/** Write through `<file>.tmp.<pid>` and a rename; false (the temporary removed) when it fails. */
export function writeViaTemp(file: string, text: string): boolean {
  const tmp = `${file}.tmp.${process.pid}`;
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
    return true;
  } catch {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // nothing to do
    }
    return false;
  }
}

export function makeDirs(p: string): boolean {
  try {
    fs.mkdirSync(p, { recursive: true });
    return true;
  } catch {
    return false;
  }
}

/** `[ -f p ] && [ -r p ]`. */
export function isReadableFile(p: string): boolean {
  try {
    if (!fs.statSync(p).isFile()) return false;
    fs.accessSync(p, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

/** `sed '/^#/d;/^$/d' file`: the lines of a file without comments and empty lines; nothing when it cannot be read. */
export function readDataLines(p: string): string[] {
  const text = readText(p);
  if (text === undefined) return [];
  return text.split("\n").filter((l) => l !== "" && !l.startsWith("#"));
}
