// How many tests a change adds and removes, and how many there are in all (convention-test-layers, "A test earns its place"): the line
// CI writes for every pull request, so that growth is seen when it happens. It judges nothing and fails no change.
//
//   node tools/test-delta.ts <rev>    compare the tree with <rev>; exit 2 when git does not answer
//
// The count is test-layers.ts's, one file at a time: a file with more tests than before adds the difference, one with fewer removes it.
// So a test that moved to another file stands on both sides, and one replaced by another in the same file on neither.

import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scanTree, testCount } from "./test-layers.ts";

export interface FileCount {
  readonly file: string;
  readonly before: number;
  readonly after: number;
}

export interface Delta {
  readonly added: number;
  readonly removed: number;
  readonly total: number;
  /** The files whose number of tests changed. */
  readonly files: readonly FileCount[];
}

/** `before` and `after`: the text of each test file, `before` of those the change touches only. */
export function delta(touched: readonly string[], before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): Delta {
  const count = (texts: ReadonlyMap<string, string>, file: string): number => testCount(texts.get(file) ?? "");
  const files = touched.map((file) => ({ file, before: count(before, file), after: count(after, file) })).filter((f) => f.before !== f.after);
  const sum = (of: (f: FileCount) => number): number => files.reduce((n, f) => n + Math.max(0, of(f)), 0);
  return {
    added: sum((f) => f.after - f.before),
    removed: sum((f) => f.before - f.after),
    total: [...after.values()].reduce((n, text) => n + testCount(text), 0),
    files,
  };
}

export const deltaLine = (d: Delta): string => `Tests: ${d.added} added, ${d.removed} removed, ${d.total} in all`;

const isTest = (file: string): boolean => file.startsWith("test/") && file.endsWith(".test.ts");

function main(argv: readonly string[]): number {
  const [rev] = argv;
  if (rev === undefined || argv.length > 1) {
    process.stderr.write("usage: node tools/test-delta.ts <rev>\n");
    return 2;
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const git = (...args: string[]): string => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });
  try {
    const touched = git("diff", "--relative", "--no-renames", "--name-only", "-z", rev, "--", "test").split("\0").filter(isTest);
    const known = new Set(git("ls-tree", "-r", "--name-only", "-z", rev, "test/").split("\0"));
    const before = new Map(touched.filter((f) => known.has(f)).map((f) => [f, git("show", `${rev}:./${f}`)]));
    const d = delta(touched, before, new Map([...scanTree(root)].filter(([f]) => isTest(f))));
    process.stdout.write(`${deltaLine(d)}\n${d.files.map((f) => `- ${f.file}: ${f.before} -> ${f.after}\n`).join("")}`);
    return 0;
  } catch (e) {
    process.stderr.write(`tools/test-delta.ts: ${(e as Error).message}\n`);
    return 2;
  }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
