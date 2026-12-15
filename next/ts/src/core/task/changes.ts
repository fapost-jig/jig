// `jig task changes <id> --base <ref>` (`task_changes` of scripts/lib/task.sh, `jig_git_change_rows`,
// `jig_check_review_path` and `jig_review_commit` of common.sh): a read-only inventory of what changed since a base, by
// layer — committed, staged, unstaged, untracked. The task id establishes context, not ownership of a hunk.

import type { JigCtx } from "../context.ts";
import { die } from "../errors.ts";
import { git, text } from "../exec.ts";
import { sortBytes } from "../storage/bytes.ts";
import { requireTask, usageError } from "./read.ts";
import { taskUsage } from "./usage.ts";

/** `jig_check_review_path`: a literal repository-relative path. */
function checkPath(p: string): void {
  if (p === "" || p.startsWith("/") || p.includes("\t") || p.includes("\n")) {
    throw die(`task changes: unsupported path (absolute, empty, tab or newline): ${p}`);
  }
  const s = `/${p}/`;
  if (s.includes("/../") || s.includes("/./") || s.includes("//")) {
    throw die(`task changes: path must be repository-relative without dot segments: ${p}`);
  }
}

/** `jig_review_commit`. */
async function reviewCommit(ctx: JigCtx, ref: string): Promise<string> {
  if (ref === "" || ref.startsWith("-")) throw die(`task changes: invalid base: ${ref}`);
  const r = await git(ctx, ctx.root, ["rev-parse", "--verify", `${ref}^{commit}`]);
  if (r.code !== 0) throw die(`task changes: cannot resolve commit: ${ref}`);
  return text(r.stdout).replace(/\n+$/, "");
}

const DIFF = ["--no-ext-diff", "--no-textconv", "--ignore-submodules=none", "--no-renames"];

/** `jig_git_change_rows`: `<path>\t<layer>` rows, sorted and unique. */
async function changeRows(ctx: JigCtx, base: string, head: string): Promise<string[]> {
  const rows: string[] = [];
  const layers: Array<[string, string[]]> = [
    ["committed", ["diff", ...DIFF, "--name-only", "-z", base, head, "--"]],
    ["staged", ["diff", ...DIFF, "--cached", "--name-only", "-z", head, "--"]],
    ["unstaged", ["diff", ...DIFF, "--name-only", "-z", "--"]],
    ["untracked", ["ls-files", "--others", "--exclude-standard", "-z"]],
  ];
  for (const [layer, args] of layers) {
    const r = await git(ctx, ctx.root, args);
    if (r.code !== 0) throw die(`task changes: Git inventory failed for ${layer}`);
    const out = text(r.stdout);
    const parts = out.split("\0");
    // `read -d ''` reads only NUL-terminated records.
    parts.pop();
    for (const p of parts) {
      checkPath(p);
      rows.push(`${p}\t${layer}`);
    }
  }
  return [...new Set(sortBytes(rows))];
}

/** `jig_has_line`. */
function hasLine(line: string, textBlock: string): boolean {
  return `\n${textBlock}\n`.includes(`\n${line}\n`);
}

/** `jig task changes <id> --base <ref> [--files <list>|-] [--format report|paths]`. */
export async function taskChanges(ctx: JigCtx, args: readonly string[], stdin: () => Promise<string>, err: (t: string) => void): Promise<string> {
  if (args.length < 1) throw usageError(taskUsage("changes") as string);
  const id = args[0] as string;
  requireTask(ctx, id, "task changes", err);
  let base = "";
  let format = "report";
  let files = "";
  let hasFiles = false;
  for (let i = 1; i < args.length; i++) {
    const a = args[i] as string;
    const value = (): string => {
      if (i + 1 >= args.length) throw die(`task changes: ${a} requires a value`);
      i++;
      return args[i] as string;
    };
    if (a === "--base") base = value();
    else if (a === "--files") {
      const v = value();
      if (hasFiles) throw die("task changes: duplicate --files");
      hasFiles = true;
      if (v === "-") files = (await stdin()).replace(/\n+$/, "");
      else {
        if (v.includes("\n")) throw die("task changes: use stdin for a multiline scope");
        files = v.replaceAll(",", "\n").replace(/\n+$/, "");
      }
    } else if (a === "--format") format = value();
    else throw die(`task changes: unknown argument: ${a}`);
  }
  if (format !== "report" && format !== "paths") throw die(`task changes: invalid format: ${format}`);
  if (base === "") throw die("task changes: --base is required; establish the task baseline first");
  base = await reviewCommit(ctx, base);
  const head = await reviewCommit(ctx, "HEAD");
  for (const p of files.split("\n")) if (p !== "") checkPath(p);
  const rows = await changeRows(ctx, base, head);
  const path = (row: string): string => row.slice(0, row.indexOf("\t"));
  const selected = rows.filter((row) => !hasFiles || hasLine(path(row), files));
  const unique = (list: readonly string[]): string[] => [...new Set(sortBytes(list.map(path)))];
  if (format === "paths") return unique(selected).map((p) => `${p}\n`).join("");
  const candidates = unique(rows).length;
  const kept = unique(selected).length;
  let out = `task: ${id}\nbase: ${base}\nhead: ${head}\nselected: ${kept} paths; excluded: ${candidates - kept} candidate paths\n`;
  for (const row of selected) {
    const i = row.indexOf("\t");
    out += `${row.slice(i + 1).padEnd(10)} ${row.slice(0, i)}\n`;
  }
  return `${out}inventory only; task ownership and review remain unassessed\n`;
}
