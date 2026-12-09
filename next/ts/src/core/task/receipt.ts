// `jig task receipt` (`task_receipt` of scripts/lib/task.sh): the review receipt a reviewer signs — what the review read,
// pinned by content (design.md, review-receipt) — written with `--stage`, checked with `--check`, and read back as the
// interdiff a re-review reads with `--since-review`
// (adr-20261019-a-re-review-reads-what-changed-since-review, adr-20261029-a-global-knowledge-edit-narrows-a-re-review).
//
// The knowledge the review relied on is resolved in this process, through the context core run in the checkout that
// holds the task's working tree, where bash starts `jig context` there again.

import type { JigCtx } from "../context.ts";
import { today } from "../clock.ts";
import { die } from "../errors.ts";
import { git, text } from "../exec.ts";
import type { ExecResult } from "../exec.ts";
import { baseRef, currentBranch } from "../git/read.ts";
import { hashList } from "../git/hash.ts";
import { resolvePathsIn } from "../context/stateless.ts";
import { taskWorktrees, worktreeFor } from "../housekeeping/worktree.ts";
import { paths } from "../os/paths.ts";
import { byteCompare } from "../storage/bytes.ts";
import { freeTempPath, isFile, readText, removeQuiet, replaceTaskFile } from "../storage/taskfiles.ts";
import { requireTask, stateGet, usageError, workspaceDir } from "./read.ts";
import { taskBase } from "./current.ts";
import { designHash } from "./show.ts";
import { taskUsage } from "./usage.ts";
import { workspaceRoot } from "./workspace.ts";
import { awkRecords, recordChanged } from "./written.ts";

/** What the review must not count as the task's change: consolidation writes these after the review (ADR-0030). */
const KNOWLEDGE = ".ai/knowledge";
const SPECS = ".ai/specs";
const OWN_CHANGE = ["--", ".", `:(exclude)${KNOWLEDGE}`, `:(exclude)${SPECS}`];

/** `jig_knowledge_is_global`: the three global documents, which resolve for any file. */
const GLOBALS = new Set([`${KNOWLEDGE}/GLOSSARY.md`, `${KNOWLEDGE}/ARCHITECTURE.md`, `${KNOWLEDGE}/RULES.md`]);

/** What `$(...)` keeps of a command's output: everything but its trailing newlines. */
function chomp(s: string): string {
  return s.replace(/\n+$/, "");
}

/** The lines of a text, as `while read` sees them, the empty ones dropped. */
function nonEmptyLines(s: string): string[] {
  return s.split("\n").filter((l) => l !== "");
}

/** `LC_ALL=C sort -u`. */
function sortUnique(lines: readonly string[]): string[] {
  return [...new Set(lines)].sort(byteCompare);
}

function out(r: ExecResult): string {
  return text(r.stdout);
}

/** `_task_review_dir <id>`: the checkout that holds the task's working tree; undefined when its branch is out nowhere. */
export async function reviewDir(ctx: JigCtx, id: string): Promise<string | undefined> {
  const branch = stateGet(ctx, id, "branch");
  if (branch === "" || branch === ((await currentBranch(ctx)) ?? "detached")) return ctx.root;
  const dir = worktreeFor(branch, await taskWorktrees(ctx));
  return dir === "" ? undefined : dir;
}

/**
 * `_task_review_tree <dir> [--all]`: the tree `git add -A` would stage in `dir` right now, through a throwaway index, minus
 * the knowledge and the specs unless `all`; undefined when git cannot say.
 */
export async function reviewTree(ctx: JigCtx, dir: string, all = false): Promise<string | undefined> {
  const tmpdir = ctx.env["TMPDIR"] !== undefined && ctx.env["TMPDIR"] !== "" ? paths.fromOs(ctx.env["TMPDIR"]) : "/tmp";
  const index = freeTempPath(tmpdir, "jig-task-review-tree");
  if (index === undefined) return undefined;
  const env = { env: { GIT_INDEX_FILE: paths.toOs(index) } };
  try {
    if ((await git(ctx, dir, ["rev-parse", "--verify", "--quiet", "HEAD"])).code === 0) {
      if ((await git(ctx, dir, ["read-tree", "HEAD"], env)).code !== 0) return undefined;
    }
    if ((await git(ctx, dir, ["add", "-A"], env)).code !== 0) return undefined;
    if (!all) await git(ctx, dir, ["rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", KNOWLEDGE, SPECS], env);
    const w = await git(ctx, dir, ["write-tree"], env);
    if (w.code !== 0) return undefined;
    return chomp(out(w));
  } finally {
    removeQuiet(index);
  }
}

/**
 * `_task_review_merge_base <id> <dir>`: the merge base of the task's base branch and the HEAD of `dir`; else the
 * `base_commit` the task recorded, while it names a commit; else undefined.
 */
export async function reviewMergeBase(ctx: JigCtx, id: string, dir: string): Promise<string | undefined> {
  const ref = await baseRef(ctx, taskBase(ctx, id));
  if (ref !== "") {
    const r = await git(ctx, dir, ["merge-base", ref, "HEAD"]);
    if (r.code === 0) return chomp(out(r));
  }
  const mb = stateGet(ctx, id, "base_commit");
  if (mb !== "" && (await git(ctx, dir, ["rev-parse", "--verify", "--quiet", `${mb}^{commit}`])).code === 0) return mb;
  return undefined;
}

/** `git diff-tree -r --no-renames --name-only <a> <b> -- <the task's own change>`, its failure read as nothing. */
async function ownChangeNames(ctx: JigCtx, dir: string, a: string, b: string): Promise<{ ok: boolean; names: string[] }> {
  const r = await git(ctx, dir, ["diff-tree", "-r", "--no-renames", "--name-only", a, b, ...OWN_CHANGE]);
  return { ok: r.code === 0, names: nonEmptyLines(out(r)) };
}

/** `_task_review_changed_files <id> <dir>`: the paths of the task's own change, sorted; undefined without a merge base. */
async function reviewChangedFiles(ctx: JigCtx, id: string, dir: string): Promise<string[] | undefined> {
  const mb = await reviewMergeBase(ctx, id, dir);
  if (mb === undefined) return undefined;
  const tree = await reviewTree(ctx, dir);
  if (tree === undefined) return undefined;
  return sortUnique((await ownChangeNames(ctx, dir, mb, tree)).names);
}

/** `git hash-object --stdin` of some bytes. */
async function hashStdin(ctx: JigCtx, input: string | Buffer): Promise<string> {
  return chomp(out(await git(ctx, ctx.root, ["hash-object", "--stdin"], { input })));
}

/** `_task_receipt_diff_hash <id> <dir>`: the hash of the task's own change by content; `tree:<id>` without a merge base. */
async function diffHash(ctx: JigCtx, id: string, dir: string): Promise<string | undefined> {
  const tree = await reviewTree(ctx, dir);
  if (tree === undefined) return undefined;
  const mb = await reviewMergeBase(ctx, id, dir);
  if (mb === undefined) return `tree:${tree}`;
  const r = await git(ctx, dir, ["diff-tree", "-r", "--no-renames", mb, tree, ...OWN_CHANGE]);
  return hashStdin(ctx, r.stdout);
}

/**
 * `jig context --no-task --files - [--domains <d>] --format paths`, run in `dir` as bash runs it there: the documents
 * that resolve for `files`; undefined when it refused.
 */
async function resolvedDocs(ctx: JigCtx, dir: string, files: readonly string[], domains: string): Promise<string[] | undefined> {
  const printed = await resolvePathsIn(ctx, dir, `${files.join("\n")}\n`, domains);
  return printed === undefined ? undefined : nonEmptyLines(chomp(printed));
}

/**
 * `_task_receipt_context_lines <id> <dir> [--write]`: `<path> <content hash>`, sorted, for every document the review
 * relied on; a document the task edited counts at its merge-base content, one it added not at all. With `write` each
 * content is stored as a blob. Nothing without a merge base; undefined when it cannot be computed.
 */
async function contextLines(ctx: JigCtx, id: string, dir: string, write: boolean): Promise<string[] | undefined> {
  const mb = await reviewMergeBase(ctx, id, dir);
  if (mb === undefined) return [];
  const files = await reviewChangedFiles(ctx, id, dir);
  if (files === undefined) return undefined;
  const full = await reviewTree(ctx, dir, true);
  if (full === undefined) return undefined;
  const ownR = await git(ctx, dir, ["diff-tree", "-r", "--no-renames", "--name-only", mb, full, "--", KNOWLEDGE]);
  const own = new Set(ownR.code === 0 ? nonEmptyLines(out(ownR)) : []);
  const spaced = stateGet(ctx, id, "domains").replaceAll(",", " ");
  const matched = await resolvedDocs(ctx, dir, files, spaced === "" ? "" : spaced.replaceAll(" ", ","));
  if (matched === undefined) return undefined;
  const lines: string[] = [];
  for (const path of matched) {
    let hash: string;
    if (own.has(path)) {
      if ((await git(ctx, dir, ["cat-file", "-e", `${mb}:${path}`])).code !== 0) continue;
      const content = (await git(ctx, dir, ["cat-file", "--filters", `${mb}:${path}`])).stdout;
      if (write) {
        const w = await git(ctx, dir, ["hash-object", "-w", "--no-filters", "--stdin"], { input: content });
        if (w.code !== 0) return undefined;
        hash = chomp(out(w));
      } else {
        hash = chomp(out(await git(ctx, ctx.root, ["hash-object", "--no-filters", "--stdin"], { input: content })));
      }
    } else if (isFile(paths.join(dir, path))) {
      if (write) {
        const w = await git(ctx, dir, ["hash-object", "-w", "--no-filters", "--", path]);
        if (w.code !== 0) return undefined;
        hash = chomp(out(w));
      } else {
        hash = (await hashList(ctx, dir, [path]))[0] ?? "";
      }
    } else {
      hash = "-";
    }
    lines.push(`${path} ${hash}`);
  }
  return lines.sort(byteCompare);
}

/** `_task_receipt_context_hash <id> <dir>`: the hash of the context lines; `-` without a merge base. */
async function contextHash(ctx: JigCtx, id: string, dir: string): Promise<string | undefined> {
  if ((await reviewMergeBase(ctx, id, dir)) === undefined) return "-";
  const lines = await contextLines(ctx, id, dir, false);
  if (lines === undefined) return undefined;
  return hashStdin(ctx, lines.length === 0 ? "" : `${lines.join("\n")}\n`);
}

/** `_task_receipt_findings_hash <id>`: the hash of the findings ledger, `-` when the task has none. */
async function findingsHash(ctx: JigCtx, id: string): Promise<string> {
  const dir = workspaceDir(ctx, id);
  if (!isFile(paths.join(dir, "findings"))) return "-";
  return (await hashList(ctx, dir, ["findings"]))[0] ?? "";
}

function receiptFile(ctx: JigCtx, id: string): string {
  return paths.join(workspaceDir(ctx, id), "receipt");
}

/** `_task_receipt_get <id> <key>`: the first value of `key` in the task's receipt, empty when there is none. */
export function receiptGet(ctx: JigCtx, id: string, key: string): string {
  const t = readText(receiptFile(ctx, id));
  if (t === undefined) return "";
  for (const line of awkRecords(t)) {
    const m = /^([^:]*):[ \t\n\r\f\v]*(.*)$/.exec(line);
    if (m !== null && m[1] === key) return m[2] as string;
  }
  return "";
}

/**
 * `_task_receipt_changed <id> [cheap]`: the parts of the receipt that no longer match — `tree` (a receipt from before
 * `diff`), `diff`, `context`, `design`, `findings` — joined by `, `; empty when it matches or the task has none. `cheap`
 * leaves `context` out.
 */
export async function receiptChanged(ctx: JigCtx, id: string, cheap = false): Promise<string> {
  if (!isFile(receiptFile(ctx, id))) return "";
  const changed: string[] = [];
  const dir = await reviewDir(ctx, id);
  if (receiptGet(ctx, id, "diff") === "") {
    const cur = dir === undefined ? "" : ((await reviewTree(ctx, dir)) ?? "");
    if (cur !== receiptGet(ctx, id, "tree")) changed.push("tree");
  } else {
    const cur = dir === undefined ? "" : ((await diffHash(ctx, id, dir)) ?? "");
    if (cur !== receiptGet(ctx, id, "diff")) changed.push("diff");
    if (!cheap) {
      const c = dir === undefined ? "" : ((await contextHash(ctx, id, dir)) ?? "");
      if (c !== receiptGet(ctx, id, "context")) changed.push("context");
    }
  }
  if ((await designHash(ctx, id)) !== receiptGet(ctx, id, "design")) changed.push("design");
  if ((await findingsHash(ctx, id)) !== receiptGet(ctx, id, "findings")) changed.push("findings");
  return changed.join(", ");
}

/** Whether the task has a receipt and every part of it still matches. */
export async function receiptCurrent(ctx: JigCtx, id: string): Promise<boolean> {
  return isFile(receiptFile(ctx, id)) && (await receiptChanged(ctx, id)) === "";
}

/**
 * Pin the receipt's `findings:` to the ledger as it is now, leaving every other line as it was. Only for a dismissal of
 * a P2 or P3 written while the receipt was current: such a finding blocks nothing, and the agent may dismiss it on its
 * own, so the review that signed the receipt still stands (adr-20261207-review-findings-are-decided-in-the-task).
 */
export async function receiptRepinFindings(ctx: JigCtx, id: string, err: (t: string) => void): Promise<void> {
  const file = receiptFile(ctx, id);
  const t = readText(file);
  if (t === undefined) return;
  const hash = await findingsHash(ctx, id);
  const body = awkRecords(t)
    .map((l) => (/^findings:/.test(l) ? `findings: ${hash}` : l))
    .join("\n");
  replaceTaskFile(file, `${body}\n`);
  recordChanged(ctx, err);
}

/** `_task_receipt_gloss <changed>`: what each reason means, so the task's own work moving reads apart from the knowledge. */
export function receiptGloss(changed: string): string {
  const said: Record<string, string> = {
    tree: "tree: the working tree",
    diff: "diff: the task's own change",
    context: "context: the knowledge the review relied on, not the code",
    design: "design: the approved design",
    findings: "findings: the ledger",
  };
  const parts = changed.split(", ");
  return ["tree", "diff", "context", "design", "findings"]
    .filter((r) => parts.includes(r))
    .map((r) => said[r] as string)
    .join("; ");
}

/**
 * `_task_receipt_gate_message <id>`: empty when the receipt needs no attention; else the refusal (without the command's
 * prefix) for a stale receipt, or for a T4 task with none.
 */
export async function receiptGateMessage(ctx: JigCtx, id: string): Promise<string> {
  if (isFile(receiptFile(ctx, id))) {
    const changed = await receiptChanged(ctx, id);
    if (changed === "") return "";
    return `review is stale: code changed since review on ${receiptGet(ctx, id, "reviewed_at")} (${changed}; ${receiptGloss(changed)}); re-review and run: jig task receipt ${id} --stage ${receiptGet(ctx, id, "stage")}`;
  }
  if (stateGet(ctx, id, "class") === "T4") return `T4 needs a review receipt; run the independent review, then: jig task receipt ${id} --stage review`;
  return "";
}

/** `task_receipt_check <id> [cheap]`: the `receipt:` line and its status, 1 for stale and for a T4 task with none. */
export async function receiptCheck(ctx: JigCtx, id: string, cheap = false): Promise<{ line: string; rc: number }> {
  if (!isFile(receiptFile(ctx, id))) {
    if (stateGet(ctx, id, "class") === "T4") return { line: "receipt: none (required for T4)\n", rc: 1 };
    return { line: "receipt: none\n", rc: 0 };
  }
  const changed = await receiptChanged(ctx, id, cheap);
  if (changed === "") {
    if (cheap && receiptGet(ctx, id, "diff") !== "") {
      return { line: `receipt: not checked (knowledge not resolved; jig task receipt ${id} --check)\n`, rc: 0 };
    }
    return { line: "receipt: current\n", rc: 0 };
  }
  return { line: `receipt: stale (${changed}, reviewed ${receiptGet(ctx, id, "reviewed_at")})\n`, rc: 1 };
}

/** `task_receipt_write <id> <stage>`: write the receipt, replacing any earlier one, and print it. */
async function receiptWrite(
  ctx: JigCtx,
  id: string,
  stage: string,
  emit: (b: string | Buffer) => void,
  err: (t: string) => void,
  extra = "",
): Promise<void> {
  await workspaceRoot(ctx, id, "task receipt");
  const dir = await reviewDir(ctx, id);
  if (dir === undefined) {
    throw die(`task receipt: ${stateGet(ctx, id, "branch")} is not checked out in any worktree; review the task where its branch is`);
  }
  const tree = await reviewTree(ctx, dir);
  if (tree === undefined) throw die("task receipt: could not read the working tree");
  const diff = await diffHash(ctx, id, dir);
  if (diff === undefined) throw die("task receipt: could not read the task's change");
  const context = await contextHash(ctx, id, dir);
  if (context === undefined) throw die("task receipt: could not resolve the knowledge for the task's change");
  const docs = await contextLines(ctx, id, dir, true);
  if (docs === undefined) throw die("task receipt: could not resolve the knowledge for the task's change");
  const mergeBase = (await reviewMergeBase(ctx, id, dir)) ?? "";
  const baseCommit = stateGet(ctx, id, "base_commit");
  const h = await git(ctx, dir, ["rev-parse", "--verify", "--quiet", "HEAD"]);
  const head = h.code === 0 ? chomp(out(h)) : "";
  const design = await designHash(ctx, id);
  const findings = await findingsHash(ctx, id);
  let stages = receiptGet(ctx, id, "stages");
  if (stages === "") stages = receiptGet(ctx, id, "stage");
  const seen = new Set<string>();
  const list: string[] = [];
  for (const s of `${stages},${stage}`.split(",")) {
    if (s.trim() === "" || seen.has(s)) continue;
    seen.add(s);
    list.push(s);
  }
  let body =
    `stage: ${stage}\nstages: ${list.join(",")}\nreviewed_at: ${today(ctx.clock)}\ntree: ${tree}\ndiff: ${diff}\n` +
    `context: ${context}\nmerge_base: ${mergeBase}\nbase_commit: ${baseCommit}\nhead: ${head}\ndesign: ${design}\nfindings: ${findings}\n`;
  body += extra;
  for (const d of docs) body += `context_doc: ${d}\n`;
  replaceTaskFile(receiptFile(ctx, id), body);
  recordChanged(ctx, err);
  emit(body);
}

/**
 * What `--fixes` and the evidence-only form share, "" when the author may sign the receipt again over a fix: the
 * evidence is a single non-empty line, the receipt is stale only in the task's own change and the ledger (never in the
 * knowledge or the design, which are a reviewer's to read), and no P0 or P1 is unresolved. `flag` names the form in the
 * refusal.
 */
function signAgainRefusal(changed: readonly string[], lines: readonly string[][], evidence: string, flag: string): string {
  if (evidence === "" || evidence.includes("\n") || evidence.includes("\t")) {
    return "task receipt: --evidence must be a single non-empty line with no tab";
  }
  const reviewers = changed.filter((c) => c !== "diff" && c !== "tree" && c !== "findings");
  if (reviewers.length > 0) return `task receipt: ${flag} cannot sign a receipt stale in ${reviewers.join(", ")}; that needs a re-review`;
  const blocking = lines.filter((f) => (f[1] === "P0" || f[1] === "P1") && (f[2] === "open" || f[2] === "fixed"));
  if (blocking.length > 0) {
    return `task receipt: ${flag} is refused while a P0 or P1 is unresolved (${blocking.map((f) => f[0] ?? "").join(" ")}); a fix of one is closed by a re-review`;
  }
  return "";
}

/**
 * The refusal of `--fixes`, "" when the author may close the named findings and sign the receipt again: the checks of
 * `signAgainRefusal`, and each named finding is a P2 the author marked `fixed`. A P3 line is accepted too, but only in a
 * ledger written before P3s left it (adr-20261207-review-findings-are-decided-in-the-task, amendment 2026-12-09).
 */
export function fixesRefusal(changed: readonly string[], ledger: string, ids: readonly string[], evidence: string): string {
  if (ids.length === 0 || ids.some((f) => f === "")) return "task receipt: --fixes names no finding";
  const lines = awkRecords(ledger).map((l) => l.split("\t"));
  const shared = signAgainRefusal(changed, lines, evidence, "--fixes");
  if (shared !== "") return shared;
  for (const fid of ids) {
    const f = lines.find((l) => l[0] === fid);
    if (f === undefined) return `task receipt: unknown finding: ${fid}`;
    if (f[1] !== "P2" && f[1] !== "P3") return `task receipt: ${fid} is a ${f[1] ?? ""}; only a P2 or P3 is closed by its fix's evidence`;
    if (f[2] !== "fixed") return `task receipt: ${fid} is ${f[2] ?? ""}, not fixed; set it fixed once the fix is in`;
  }
  return "";
}

/**
 * The refusal of `--evidence` without `--fixes`, "" when the author may sign the receipt again over the fix of the P3s
 * the review named in its report (a P3 is not in the ledger): the checks of `signAgainRefusal`, and no P2 (or P3 line of
 * an older ledger) waiting in `fixed`, which `--fixes` closes and names.
 */
export function p3FixesRefusal(changed: readonly string[], ledger: string, evidence: string): string {
  const lines = awkRecords(ledger).map((l) => l.split("\t"));
  const shared = signAgainRefusal(changed, lines, evidence, "--evidence");
  if (shared !== "") return shared;
  const waiting = lines.filter((f) => (f[1] === "P2" || f[1] === "P3") && f[2] === "fixed");
  if (waiting.length > 0) {
    const ids = waiting.map((f) => f[0] ?? "").join(",");
    return `task receipt: ${ids} fixed and not closed; close ${waiting.length > 1 ? "them" : "it"} with --fixes ${ids} --evidence <text>, whose evidence covers the P3 fix too`;
  }
  return "";
}

/** The ledger's text and what made the receipt stale, for a re-sign over a fix: dies when the task has no receipt. */
async function signAgainInputs(ctx: JigCtx, id: string, flag: string): Promise<{ file: string; ledger: string; changed: string[] }> {
  await workspaceRoot(ctx, id, "task receipt");
  if (!isFile(receiptFile(ctx, id))) throw die(`task receipt: ${id} has no receipt; ${flag} signs again a review that happened`);
  const file = paths.join(workspaceDir(ctx, id), "findings");
  const ledger = readText(file) ?? "";
  const changed = (await receiptChanged(ctx, id)).split(", ").filter((c) => c !== "");
  return { file, ledger, changed };
}

/**
 * `jig task receipt <id> --fixes <F-id>[,...] --evidence <text>`: close the P2 findings the author fixed, on the
 * evidence of the task's own checks, and sign the receipt again at its stage, naming them. No review round for them.
 */
async function receiptFixes(ctx: JigCtx, id: string, list: string, evidence: string, emit: (b: string | Buffer) => void, err: (t: string) => void): Promise<void> {
  const { file, ledger, changed } = await signAgainInputs(ctx, id, "--fixes");
  const ids = list.split(",").map((f) => f.trim());
  const refusal = fixesRefusal(changed, ledger, ids, evidence);
  if (refusal !== "") throw die(refusal);
  const day = today(ctx.clock);
  const rewritten = awkRecords(ledger).map((l) => {
    const f = l.split("\t");
    if (!ids.includes(f[0] ?? "")) return `${l}\n`;
    while (f.length < 7) f.push("");
    f[2] = "closed";
    f[5] = day;
    f[6] = `evidence: ${evidence}`;
    return `${f.join("\t")}\n`;
  });
  replaceTaskFile(file, rewritten.join(""));
  recordChanged(ctx, err);
  const stage = receiptGet(ctx, id, "stage");
  await receiptWrite(ctx, id, stage, emit, err, `fixes: ${ids.join(",")}\nevidence: ${evidence}\n`);
}

/**
 * `jig task receipt <id> --evidence <text>`: sign the receipt again over the author's fix of the P3s the review named in
 * its report, on the evidence of the task's own checks. It changes no ledger line.
 */
async function receiptP3Fixes(ctx: JigCtx, id: string, evidence: string, emit: (b: string | Buffer) => void, err: (t: string) => void): Promise<void> {
  const { ledger, changed } = await signAgainInputs(ctx, id, "--evidence");
  const refusal = p3FixesRefusal(changed, ledger, evidence);
  if (refusal !== "") throw die(refusal);
  const stage = receiptGet(ctx, id, "stage");
  await receiptWrite(ctx, id, stage, emit, err, `fixes: P3 named in the review\nevidence: ${evidence}\n`);
}

/** `_task_since_review_full`: the full verdict, on stdout for a report and on stderr for paths. */
function full(format: string, why: string, emit: (b: string | Buffer) => void, err: (t: string) => void): number {
  const line = `re-review: full — ${why}\n`;
  if (format === "paths") err(line);
  else emit(line);
  return 1;
}

/**
 * `_task_since_review_knowledge <id> <dir>`: whether a re-review may stay narrow although `context` moved — the same
 * documents resolve and only global ones changed. The moved documents as `[path, old, new]`, or why it must be full.
 */
async function sinceReviewKnowledge(ctx: JigCtx, id: string, dir: string): Promise<{ moved: Array<[string, string, string]> } | { why: string }> {
  const old: string[] = [];
  for (const line of awkRecords(readText(receiptFile(ctx, id)) ?? "")) {
    const m = /^context_doc:[ \t\n\r\f\v]*(.*)$/.exec(line);
    if (m !== null) old.push(m[1] as string);
  }
  if (old.length === 0 || chomp(old.join("\n")) === "") {
    return { why: "the knowledge the review relied on changed, and the receipt does not list which documents it read" };
  }
  const now = await contextLines(ctx, id, dir, true);
  if (now === undefined) return { why: "could not resolve the knowledge for the task's change" };
  const pathOf = (l: string): string => l.replace(/ [^ ]*$/, "");
  const oldPaths = sortUnique(chomp(old.join("\n")).split("\n").map(pathOf));
  const newPaths = sortUnique(now.map(pathOf));
  if (oldPaths.join("\n") !== newPaths.join("\n")) {
    const a = new Set(oldPaths);
    const b = new Set(newPaths);
    const only = [...oldPaths.filter((p) => !b.has(p)), ...newPaths.filter((p) => !a.has(p))].sort(byteCompare);
    return { why: `a document resolves for the task's files that did not at the review, or no longer does: ${(only[0] ?? "").replace(/^[ \t]*/, "")}` };
  }
  const moved: Array<[string, string, string]> = [];
  for (const line of now) {
    const cut = line.lastIndexOf(" ");
    const hash = line.slice(cut + 1);
    const path = line.slice(0, cut);
    let oldHash = "";
    for (const o of old) {
      if (pathOf(o) === path) {
        const fields = o.trim().split(/[ \t]+/);
        oldHash = fields[fields.length - 1] ?? "";
        break;
      }
    }
    if (hash === oldHash) continue;
    if (!GLOBALS.has(path)) return { why: `${path}, which resolves for the task's files, changed since the review` };
    if (hash === "-" || oldHash === "-" || (await git(ctx, dir, ["cat-file", "-e", `${oldHash}^{blob}`])).code !== 0) {
      return { why: `what the review read in ${path} is no longer in the repository` };
    }
    moved.push([path, oldHash, hash]);
  }
  if (moved.length === 0) return { why: "the knowledge the review relied on changed" };
  return { moved };
}

/** `_task_receipt_since_review <id> <report|paths>`: what the task's own change did since its receipt was written. */
async function sinceReview(ctx: JigCtx, id: string, format: string, emit: (b: string | Buffer) => void, err: (t: string) => void): Promise<number> {
  if (!isFile(receiptFile(ctx, id))) return full(format, `${id} has no review receipt`, emit, err);
  const dir = await reviewDir(ctx, id);
  if (dir === undefined) return full(format, `${stateGet(ctx, id, "branch")} is not checked out in any worktree`, emit, err);
  const changed = await receiptChanged(ctx, id);
  if (changed === "") {
    const line = "re-review: none — the receipt is current\n";
    if (format === "paths") err(line);
    else emit(line);
    return 0;
  }
  const parts = changed.split(", ");
  if (parts.includes("design")) return full(format, "the approved design changed since the review", emit, err);
  if (parts.includes("tree")) return full(format, "the receipt predates the task's own diff; it pins the whole tree", emit, err);
  let knowledge: Array<[string, string, string]> = [];
  if (parts.includes("context")) {
    const k = await sinceReviewKnowledge(ctx, id, dir);
    if ("why" in k) return full(format, k.why, emit, err);
    knowledge = k.moved;
  }
  const oldTree = receiptGet(ctx, id, "tree");
  const oldMb = receiptGet(ctx, id, "merge_base");
  if (oldMb === "") return full(format, "the receipt does not record what its diff was measured from", emit, err);
  if (
    (await git(ctx, dir, ["cat-file", "-e", `${oldTree}^{tree}`])).code !== 0 ||
    (await git(ctx, dir, ["cat-file", "-e", `${oldMb}^{commit}`])).code !== 0
  ) {
    return full(format, "what the review read is no longer in the repository", emit, err);
  }
  const newTree = await reviewTree(ctx, dir);
  if (newTree === undefined) return full(format, "could not read the working tree", emit, err);
  const oldFiles = await ownChangeNames(ctx, dir, oldMb, oldTree);
  if (!oldFiles.ok) return full(format, "could not read the reviewed change", emit, err);
  const newFiles = await reviewChangedFiles(ctx, id, dir);
  if (newFiles === undefined) return full(format, "could not read the task's change", emit, err);
  const touched = new Set([...oldFiles.names, ...newFiles]);
  const d = await git(ctx, dir, ["diff-tree", "-r", "--no-renames", "--name-only", oldTree, newTree]);
  if (d.code !== 0) return full(format, "could not compare with the reviewed tree", emit, err);
  const files = nonEmptyLines(out(d)).filter((p) => touched.has(p));
  if (format === "paths") {
    emit(files.map((f) => `${f}\n`).join(""));
    return 0;
  }
  emit(`re-review: narrow (${changed})\n`);
  emit(`task: ${id}\nreviewed: ${receiptGet(ctx, id, "reviewed_at")} (tree ${oldTree})\n`);
  emit(`changed since review: ${files.length} paths\n`);
  if (files.length > 0) {
    const r = await git(ctx, dir, ["--literal-pathspecs", "diff", "--no-color", "--no-ext-diff", oldTree, newTree, "--", ...files]);
    emit(r.stdout);
    if (r.stderr.length > 0) err(text(r.stderr));
  }
  if (knowledge.length === 0) return 0;
  emit(`knowledge changed since review: ${knowledge.length} documents\n`);
  let rc = 0;
  for (const [path, oldHash, newHash] of knowledge) {
    emit(`knowledge: ${path}\n`);
    const r = await git(ctx, dir, ["diff", "--no-color", "--no-ext-diff", oldHash, newHash]);
    emit(r.stdout);
    if (r.stderr.length > 0) err(text(r.stderr));
    rc = r.code;
  }
  return rc;
}

/** `jig task receipt <id> --stage review|architecture-review | --check | --since-review [--format report|paths]`. */
export async function taskReceipt(ctx: JigCtx, args: readonly string[], emit: (b: string | Buffer) => void, err: (t: string) => void): Promise<number> {
  if (args.length < 1) throw usageError(taskUsage("receipt") as string);
  const id = args[0] as string;
  requireTask(ctx, id, "task receipt");
  let stage = "";
  let hasStage = false;
  let check = false;
  let since = false;
  let format = "";
  let hasFormat = false;
  let fixes = "";
  let hasFixes = false;
  let evidence = "";
  let hasEvidence = false;
  for (let i = 1; i < args.length; ) {
    const a = args[i] as string;
    if (a === "--stage") {
      if (args.length - i < 2) throw die("task receipt: --stage requires a value");
      stage = args[i + 1] as string;
      hasStage = true;
      i += 2;
    } else if (a === "--check") {
      check = true;
      i += 1;
    } else if (a === "--since-review") {
      since = true;
      i += 1;
    } else if (a === "--fixes" || a === "--evidence") {
      if (args.length - i < 2) throw die(`task receipt: ${a} requires a value`);
      if (a === "--fixes") fixes = args[i + 1] as string;
      else evidence = args[i + 1] as string;
      if (a === "--fixes") hasFixes = true;
      else hasEvidence = true;
      i += 2;
    } else if (a === "--format") {
      if (args.length - i < 2) throw die("task receipt: --format requires a value");
      format = args[i + 1] as string;
      hasFormat = true;
      i += 2;
    } else throw die(`task receipt: unknown argument: ${a}`);
  }
  if (hasFixes || hasEvidence) {
    if (check || hasStage || since || hasFormat) throw die("task receipt: --fixes and --evidence take no --stage, --check, --since-review or --format");
    if (!hasEvidence) throw die("task receipt: --fixes requires --evidence");
    if (!hasFixes) {
      await receiptP3Fixes(ctx, id, evidence, emit, err);
      return 0;
    }
    await receiptFixes(ctx, id, fixes, evidence, emit, err);
    return 0;
  }
  if (check && hasStage) throw die("task receipt: --stage and --check are mutually exclusive");
  if (since) {
    if (check || hasStage) throw die("task receipt: --since-review takes no --stage or --check");
    const f = format === "" ? "report" : format;
    if (f !== "report" && f !== "paths") throw die(`task receipt: invalid format: ${format}`);
    return sinceReview(ctx, id, f, emit, err);
  }
  if (hasFormat) throw die("task receipt: --format goes with --since-review");
  if (check) {
    const r = await receiptCheck(ctx, id);
    emit(r.line);
    return r.rc;
  }
  if (!hasStage) throw usageError(taskUsage("receipt") as string);
  if (stage !== "review" && stage !== "architecture-review") {
    throw die(`task receipt: invalid stage: ${stage} (expected review|architecture-review)`);
  }
  await receiptWrite(ctx, id, stage, emit, err);
  return 0;
}
