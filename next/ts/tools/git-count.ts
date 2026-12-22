// How many git processes each test file starts: a measure, not a gate (convention-test-layers; the gate on git is the time
// budget of tools/budget.ts, whose timing of a file a pull request writes no process started behind this module's back
// escapes).
//
//   NODE_OPTIONS=--import=./tools/git-count.ts JIG_GIT_COUNT_DIR=<dir> node tools/test.ts <files>
//   node tools/git-count.ts --sum <dir>
//
// Preloaded into every process of the run through NODE_OPTIONS (`node --test` hands it on to the process of each test file),
// it replaces `spawn`, `spawnSync`, `execFile` and `execFileSync` of node:child_process by wrappers that count the calls whose
// program is `git` (or `git.exe`), and when a process of a test file ends it writes `<count>\t<test file>` to
// `<dir>/<pid>.tsv`. `--sum` prints the files, the one with most git processes first, and the total.
//
// What it does not see: a process that a test file starts and that starts git itself (the bundle, a shell script, `bash`)
// — those git processes belong to the grandchild and are not counted — and a git started through a shell string
// (`execSync`, `exec`), which the suite does not do. It does nothing at all when JIG_GIT_COUNT_DIR is not set.

import fs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

/** Whether the program a call starts is git. */
export function isGit(file: unknown): boolean {
  return typeof file === "string" && /^git(\.exe)?$/i.test(path.basename(file));
}

const dir = process.env.JIG_GIT_COUNT_DIR;

if (dir !== undefined && dir !== "") {
  const cp = createRequire(import.meta.url)("node:child_process") as Record<string, unknown> & { execFile: Record<symbol, unknown> };
  let count = 0;
  type Fn = (this: unknown, file: unknown, ...rest: unknown[]) => unknown;
  for (const name of ["spawn", "spawnSync", "execFile", "execFileSync"]) {
    const orig = cp[name] as Fn;
    const wrapped: Fn = function (this: unknown, file, ...rest) {
      if (isGit(file)) count++;
      return orig.call(this, file, ...rest);
    };
    // `util.promisify(execFile)` finds its own function under a symbol; it would start git without passing through here.
    const custom = (orig as unknown as Record<symbol, Fn | undefined>)[promisify.custom];
    if (custom !== undefined) {
      (wrapped as unknown as Record<symbol, Fn>)[promisify.custom] = function (this: unknown, file, ...rest) {
        if (isGit(file)) count++;
        return custom.call(this, file, ...rest);
      };
    }
    cp[name] = wrapped;
  }
  // The ESM named imports of node:child_process (`import { spawn } from …`) see the replacements only after this.
  syncBuiltinESMExports();

  process.on("exit", () => {
    const script = process.argv[1];
    if (script === undefined) return;
    const rel = path.relative(process.cwd(), script).replaceAll("\\", "/");
    // Only the process of a test file is a row: the runner and a Node a test starts (the bundle, a launcher) are not.
    if (!rel.startsWith("test/") || !rel.endsWith(".test.ts")) return;
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `${process.pid}.tsv`), `${count}\t${rel}\n`);
    } catch {
      // A measure never fails a test.
    }
  });
}

/** The rows `<count>\t<file>` of every `*.tsv` in `d`, summed per file, most first. */
export function sum(d: string): Array<[string, number]> {
  const total = new Map<string, number>();
  for (const name of fs.readdirSync(d)) {
    if (!name.endsWith(".tsv")) continue;
    for (const line of fs.readFileSync(path.join(d, name), "utf8").split("\n")) {
      const m = /^([0-9]+)\t(\S.*?)\r?$/.exec(line);
      if (m !== null) total.set(m[2] as string, (total.get(m[2] as string) ?? 0) + Number(m[1]));
    }
  }
  return [...total].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length === 4 && process.argv[2] === "--sum") {
    const rows = sum(process.argv[3] as string);
    for (const [file, n] of rows) process.stdout.write(`${n}\t${file}\n`);
    process.stdout.write(`${rows.reduce((a, r) => a + r[1], 0)}\ttotal (${rows.length} file(s))\n`);
  } else {
    process.stderr.write("usage: node tools/git-count.ts --sum <dir>   (counting: NODE_OPTIONS=--import=./tools/git-count.ts JIG_GIT_COUNT_DIR=<dir> node tools/test.ts <files>)\n");
    process.exitCode = 2;
  }
}
