// `jig task receipt` (`task_receipt` of scripts/lib/task.sh): the review receipt a reviewer signs — what the review read,
// pinned by content (design.md, review-receipt) — written with `--stage`, checked with `--check`, and read back as the
// interdiff a re-review reads with `--since-review`
// (adr-20261019-a-re-review-reads-what-changed-since-review, adr-20261029-a-global-knowledge-edit-narrows-a-re-review).
//
// The knowledge the review relied on is resolved in this process, through the context core run in the checkout that
// holds the task's working tree, where bash starts `jig context` there again.

import { adoptedFloor, isAdopted } from "./adopted.ts";
import type { JigCtx } from "../context.ts";
import { nowUtc, today } from "../clock.ts";
import { die } from "../errors.ts";
import { git, text } from "../exec.ts";
import type { ExecResult } from "../exec.ts";
import { baseRef, currentBranch } from "../git/read.ts";
import { hashList, stdinHash } from "../git/hash.ts";
import { unreadRulesText } from "../context/rules.ts";
import { reviewStage } from "../context/selectors.ts";
import { resolvePathsIn } from "../context/stateless.ts";
import { taskWorktrees, worktreeFor } from "../housekeeping/worktree.ts";
import { bashTempDir, paths } from "../os/paths.ts";
import { byteCompare } from "../storage/bytes.ts";
import { copyOlder, freeTempPath, isFile, readText, removeQuiet, replaceTaskFile } from "../storage/taskfiles.ts";
import { claudeSession } from "../metrics/transcripts.ts";
import { executorSetting, requireTask, stateGet, usageError, workspaceDir } from "./read.ts";
import { attributeReview } from "./reviewer.ts";
import type { Reviewer } from "./reviewer.ts";
import { taskBase } from "./current.ts";
import { designHash } from "./show.ts";
import { taskUsage } from "./usage.ts";
import { workspaceRoot } from "./workspace.ts";
import { changeTask, warnTo } from "../storage/taskchange.ts";
import type { TaskEntry } from "../storage/taskchange.ts";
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

/** The tree `git add -A` would stage in a checkout right now: whole, and without the knowledge and the specs. */
export interface ReviewTrees {
  readonly own: string;
  readonly full: string;
}

/**
 * What every command over the throwaway index is told. `add -A` believes the copied stat data, so all of it is compared
 * whatever the person's configuration leaves out, and no entry is marked as never to be looked at (`core.ignoreStat`). The
 * copy stands alone: it is not split into a shared index in the repository, and untracked files are looked for, not
 * remembered: a precaution, no case is known where the untracked cache answers otherwise.
 */
const INDEX_CONFIG = [
  "-c", "core.untrackedCache=false",
  "-c", "core.splitIndex=false",
  "-c", "core.trustctime=true",
  "-c", "core.checkStat=default",
  "-c", "core.ignoreStat=false",
];

/** The attributes that make `git add` store something other than the file's bytes. */
const CONVERTING = ["text", "crlf", "eol", "filter", "ident", "working-tree-encoding"];

/** Whether `git add` may change the bytes of a file with these attributes (`check-attr` values), whatever the index holds. */
function convertsOnAdd(a: Readonly<Record<string, string>>): boolean {
  const plain = (v: string | undefined): boolean => v === undefined || v === "unspecified" || v === "unset";
  const t = a.text ?? "unspecified";
  if (!plain(a.filter) || a.ident === "set" || !plain(a["working-tree-encoding"]) || t === "set" || t === "input") return true;
  // A filter driver named `unset` or `unspecified` reads here as no filter: `check-attr` prints the same word for both.
  // `text=auto` alone leaves a file alone whose index blob holds CRLF, so it does not count.
  return t !== "auto" && t !== "unset" && (!plain(a.eol) || !plain(a.crlf));
}

type OverIndex = (args: readonly string[], input?: Buffer) => Promise<ExecResult>;

/**
 * Fill the throwaway `index` from a copy of the checkout's own: `read-tree --reset HEAD` over it leaves exactly HEAD's
 * entries, and keeps the stat data of those whose blob is HEAD's, so the `add -A` that follows reads only what changed.
 * What keeps that stat data from being believed too much is cleared: entries flagged assume-unchanged or skip-worktree,
 * and files whose attributes convert them on add, are replaced by plain entries. False when anything fails.
 *
 * What stays believed is what `git status` believes: an edit of the same length that also puts the file's mtime back is
 * told by the ctime alone, which git may compare by whole seconds (so not within the second the entry was recorded in) and
 * which on Windows is the time the file was created.
 */
async function seedIndex(ctx: JigCtx, dir: string, index: string, over: OverIndex): Promise<boolean> {
  const where = await git(ctx, dir, ["rev-parse", "--path-format=absolute", "--git-path", "index"]);
  if (where.code !== 0) return false;
  const real = paths.fromOs(chomp(out(where)));
  // The copy is dated no later than its original (see `copyFileOlder`).
  if (!paths.isAbsolute(real) || !isFile(real) || !copyOlder(real, index)) return false;
  if ((await over(["read-tree", "--reset", "HEAD"])).code !== 0) return false;
  const listed = await over(["ls-files", "-v", "-s", "-z"]);
  if (listed.code !== 0) return false;
  // Paths are bytes: they go through latin1 strings and back, never through utf8.
  const entries: Array<{ tag: string; info: string; path: string }> = [];
  for (const rec of listed.stdout.toString("latin1").split("\0")) {
    if (rec === "") continue;
    const m = /^(.) (\d+) ([0-9a-f]+) (\d)\t([^]*)$/.exec(rec);
    if (m === null) return false;
    entries.push({ tag: m[1] as string, info: `${m[2]} ${m[3]} ${m[4]}\t${m[5]}\0`, path: m[5] as string });
  }
  const asked = await over(["check-attr", "-z", "--stdin", ...CONVERTING], Buffer.from(entries.map((e) => `${e.path}\0`).join(""), "latin1"));
  if (asked.code !== 0) return false;
  const fields = asked.stdout.toString("latin1").split("\0");
  if (fields.pop() !== "" || fields.length % 3 !== 0) return false;
  const attrs = new Map<string, Record<string, string>>();
  for (let i = 0; i < fields.length; i += 3) {
    const path = fields[i] as string;
    const known = attrs.get(path) ?? {};
    known[fields[i + 1] as string] = fields[i + 2] as string;
    attrs.set(path, known);
  }
  const reset = entries.filter((e) => e.tag !== "H" || convertsOnAdd(attrs.get(e.path) ?? {}));
  if (reset.length === 0) return true;
  return (await over(["update-index", "-z", "--index-info"], Buffer.from(reset.map((e) => e.info).join(""), "latin1"))).code === 0;
}

/**
 * `_task_review_tree <dir>`: the tree `git add -A` would stage in `dir` right now, through a throwaway index, whole and
 * without the knowledge and the specs; undefined when git cannot say. The index starts from a copy of the checkout's own,
 * so the files that did not change are not read again (`seedIndex`); where that fails it starts from `read-tree HEAD`.
 */
export async function reviewTrees(ctx: JigCtx, dir: string): Promise<ReviewTrees | undefined> {
  const tmpdir = paths.fromOs(bashTempDir(ctx.env));
  const index = freeTempPath(tmpdir, "jig-task-review-tree");
  if (index === undefined) return undefined;
  const over: OverIndex = (args, input) => git(ctx, dir, [...INDEX_CONFIG, ...args], { env: { GIT_INDEX_FILE: paths.toOs(index) }, throwawayIndex: true, ...(input === undefined ? {} : { input }) });
  try {
    if ((await git(ctx, dir, ["rev-parse", "--verify", "--quiet", "HEAD"])).code === 0) {
      if (!(await seedIndex(ctx, dir, index, over))) {
        removeQuiet(index);
        if ((await over(["read-tree", "HEAD"])).code !== 0) return undefined;
      }
    }
    if ((await over(["add", "-A"])).code !== 0) return undefined;
    const full = await over(["write-tree"]);
    if (full.code !== 0) return undefined;
    await over(["rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", KNOWLEDGE, SPECS]);
    const own = await over(["write-tree"]);
    if (own.code !== 0) return undefined;
    return { own: chomp(out(own)), full: chomp(out(full)) };
  } finally {
    removeQuiet(index);
  }
}

/**
 * `_task_review_merge_base <id> <dir>`: the merge base of the task's base branch and the HEAD of `dir`; else the
 * `base_commit` the task recorded, while it names a commit; else undefined.
 */
export async function reviewMergeBase(ctx: JigCtx, id: string, dir: string): Promise<string | undefined> {
  if (isAdopted(ctx, id)) {
    // A round on an existing branch: its own change starts where the branch was taken (adoptedFloor), not at the base.
    const f = await adoptedFloor(ctx, id, dir);
    if (f !== undefined) return f.commit;
  }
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
async function reviewChangedFiles(ctx: JigCtx, id: string, dir: string, trees: ReviewTrees): Promise<string[] | undefined> {
  const mb = await reviewMergeBase(ctx, id, dir);
  if (mb === undefined) return undefined;
  return sortUnique((await ownChangeNames(ctx, dir, mb, trees.own)).names);
}

/** `_task_receipt_diff_hash <id> <dir>`: the hash of the task's own change by content; `tree:<id>` without a merge base. */
async function diffHash(ctx: JigCtx, id: string, dir: string, trees: ReviewTrees): Promise<string | undefined> {
  const mb = await reviewMergeBase(ctx, id, dir);
  if (mb === undefined) return `tree:${trees.own}`;
  const r = await git(ctx, dir, ["diff-tree", "-r", "--no-renames", mb, trees.own, ...OWN_CHANGE]);
  return stdinHash(ctx, r.stdout);
}

/**
 * The hash of the task's own change by content, as the receipt takes it, for a reader outside the receipt (the loop
 * signals): undefined when the task's branch is checked out nowhere or the trees cannot be read.
 */
export async function taskChangeHash(ctx: JigCtx, id: string): Promise<string | undefined> {
  const dir = await reviewDir(ctx, id);
  if (dir === undefined) return undefined;
  const trees = await reviewTrees(ctx, dir);
  if (trees === undefined) return undefined;
  return diffHash(ctx, id, dir, trees);
}

/**
 * The paths of the task's own change, sorted, and the checkout that holds it, for a reader outside the receipt (the risk tests):
 * undefined when the task's branch is checked out nowhere, the trees cannot be read or there is no merge base.
 */
export async function taskChangedFiles(ctx: JigCtx, id: string): Promise<{ dir: string; files: string[] } | undefined> {
  const dir = await reviewDir(ctx, id);
  if (dir === undefined) return undefined;
  const trees = await reviewTrees(ctx, dir);
  if (trees === undefined) return undefined;
  const files = await reviewChangedFiles(ctx, id, dir, trees);
  return files === undefined ? undefined : { dir, files };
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
async function contextLines(ctx: JigCtx, id: string, dir: string, write: boolean, trees: ReviewTrees): Promise<string[] | undefined> {
  const mb = await reviewMergeBase(ctx, id, dir);
  if (mb === undefined) return [];
  const files = await reviewChangedFiles(ctx, id, dir, trees);
  if (files === undefined) return undefined;
  const ownR = await git(ctx, dir, ["diff-tree", "-r", "--no-renames", "--name-only", mb, trees.full, "--", KNOWLEDGE]);
  const own = new Set(ownR.code === 0 ? nonEmptyLines(out(ownR)) : []);
  const spaced = stateGet(ctx, id, "domains").replaceAll(",", " ");
  const matched = await resolvedDocs(ctx, dir, files, spaced === "" ? "" : spaced.replaceAll(" ", ","));
  if (matched === undefined) return undefined;
  // The documents on disk are hashed by one process, in the order they are listed.
  const rows: Array<{ path: string; hash: string }> = [];
  const onDisk: Array<{ path: string; hash: string }> = [];
  for (const path of matched) {
    const row = { path, hash: "" };
    if (own.has(path)) {
      if ((await git(ctx, dir, ["cat-file", "-e", `${mb}:${path}`])).code !== 0) continue;
      const content = (await git(ctx, dir, ["cat-file", "--filters", `${mb}:${path}`])).stdout;
      if (write) {
        const w = await git(ctx, dir, ["hash-object", "-w", "--no-filters", "--stdin"], { input: content });
        if (w.code !== 0) return undefined;
        row.hash = chomp(out(w));
      } else {
        row.hash = chomp(out(await git(ctx, ctx.root, ["hash-object", "--no-filters", "--stdin"], { input: content })));
      }
    } else if (isFile(paths.join(dir, path))) {
      onDisk.push(row);
    } else {
      row.hash = "-";
    }
    rows.push(row);
  }
  if (onDisk.length > 0) {
    const names = onDisk.map((r) => r.path);
    let hashes: string[];
    if (write) {
      const w = await git(ctx, dir, ["hash-object", "-w", "--no-filters", "--stdin-paths"], { input: `${names.join("\n")}\n` });
      if (w.code !== 0) return undefined;
      hashes = nonEmptyLines(out(w));
    } else {
      hashes = await hashList(ctx, dir, names);
    }
    onDisk.forEach((r, i) => {
      r.hash = hashes[i] ?? "";
    });
  }
  return rows.map((r) => `${r.path} ${r.hash}`).sort(byteCompare);
}

/** The hash of context lines, as `contextHash` makes it. */
function hashContextLines(ctx: JigCtx, lines: readonly string[]): Promise<string> {
  return stdinHash(ctx, lines.length === 0 ? "" : `${lines.join("\n")}\n`);
}

/** `_task_receipt_context_hash <id> <dir>`: the hash of the context lines; `-` without a merge base. */
async function contextHash(ctx: JigCtx, id: string, dir: string, trees: ReviewTrees): Promise<string | undefined> {
  if ((await reviewMergeBase(ctx, id, dir)) === undefined) return "-";
  const lines = await contextLines(ctx, id, dir, false, trees);
  if (lines === undefined) return undefined;
  return hashContextLines(ctx, lines);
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
  const dir = await reviewDir(ctx, id);
  return changedIn(ctx, id, cheap, dir, dir === undefined ? undefined : await reviewTrees(ctx, dir));
}

/** What a receipt pins, and what the same parts are now. */
export interface ReceiptPins {
  readonly tree: string;
  readonly diff: string;
  readonly context: string;
  readonly design: string;
  readonly findings: string;
}

/**
 * The parts of a receipt that no longer match, joined by `, ` (the decision of `receiptChanged`, on the values it read). A
 * receipt from before `diff` (its `diff` is empty) is compared by `tree`; else by `diff`, and by `context` unless `cheap`.
 * `current.diff` and `current.context` are read only when the comparison needs them, so a part left undefined is not compared.
 */
export function changedParts(pinned: ReceiptPins, current: Partial<ReceiptPins> & Pick<ReceiptPins, "tree" | "design" | "findings">, cheap = false): string {
  const changed: string[] = [];
  if (pinned.diff === "") {
    if (current.tree !== pinned.tree) changed.push("tree");
  } else {
    if ((current.diff ?? "") !== pinned.diff) changed.push("diff");
    if (!cheap && (current.context ?? "") !== pinned.context) changed.push("context");
  }
  if (current.design !== pinned.design) changed.push("design");
  if (current.findings !== pinned.findings) changed.push("findings");
  return changed.join(", ");
}

/** `receiptChanged` over a working tree already read: `dir` and its `trees`, undefined where they could not be had. */
async function changedIn(ctx: JigCtx, id: string, cheap: boolean, dir: string | undefined, trees: ReviewTrees | undefined): Promise<string> {
  const pinned: ReceiptPins = {
    tree: receiptGet(ctx, id, "tree"),
    diff: receiptGet(ctx, id, "diff"),
    context: receiptGet(ctx, id, "context"),
    design: receiptGet(ctx, id, "design"),
    findings: receiptGet(ctx, id, "findings"),
  };
  const have = dir !== undefined && trees !== undefined;
  const diff = pinned.diff !== "" ? (have ? ((await diffHash(ctx, id, dir, trees)) ?? "") : "") : undefined;
  const context = pinned.diff !== "" && !cheap ? (have ? ((await contextHash(ctx, id, dir, trees)) ?? "") : "") : undefined;
  const design = await designHash(ctx, id);
  const findings = await findingsHash(ctx, id);
  return changedParts(pinned, { tree: trees?.own ?? "", ...(diff === undefined ? {} : { diff }), ...(context === undefined ? {} : { context }), design, findings }, cheap);
}

/** Whether the task has a receipt and every part of it still matches. */
export async function receiptCurrent(ctx: JigCtx, id: string): Promise<boolean> {
  return isFile(receiptFile(ctx, id)) && (await receiptChanged(ctx, id)) === "";
}

/**
 * Pin the receipt's `findings:` to `hash`, the ledger's as it is written in the same entry, leaving every other line as it
 * was. Only for a dismissal or deferral of a P2 or P3 written while the receipt was current: such a finding blocks nothing,
 * and the agent may dismiss it on its own, so the review that signed the receipt still stands
 * (adr-20261207-review-findings-are-decided-in-the-task).
 */
export function receiptRepinFindings(e: TaskEntry, hash: string): void {
  const t = e.read("receipt");
  if (t === undefined) return;
  const body = awkRecords(t)
    .map((l) => (/^findings:/.test(l) ? `findings: ${hash}` : l))
    .join("\n");
  e.put("receipt", `${body}\n`);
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
 * Where the receipt was signed and whether that is where the task's change was written, read from the transcripts of the
 * session its `review_session` names (never the checker's own). Not known, with why, when the receipt carries no session.
 */
async function signedBy(ctx: JigCtx, id: string): Promise<Reviewer> {
  // The person's setting, not the signer's word: another runtime's process reviews outside this session's transcripts, and
  // the coordinator that wrote the change enters its report.
  const runtime = executorSetting(ctx, id, "review_runtime").value;
  if (runtime !== "" && runtime !== "claude") return { known: false, why: `the review runs in ${runtime}'s own process, entered by the coordinator` };
  const session = receiptGet(ctx, id, "review_session");
  if (session === "" || session === "-") return { known: false, why: "the receipt names no session" };
  const change = await taskChangedFiles(ctx, id);
  if (change === undefined) return { known: false, why: "the task's change cannot be read" };
  return attributeReview(ctx, { task: id, session, signedAt: receiptGet(ctx, id, "signed_at"), createdDay: stateGet(ctx, id, "created_at"), dir: change.dir, files: change.files });
}

/**
 * The author's short step after a stale receipt's re-review, "" unless `--fixes pull-request` would accept. The script
 * cannot tell a colleague's small fix from the author's own edit, so the words carry the condition.
 */
function pullRequestStep(ctx: JigCtx, id: string, changed: string): string {
  const ledger = readText(paths.join(workspaceDir(ctx, id), "findings")) ?? "";
  if (fixesRefusal(changed.split(", "), ledger, [PULL_REQUEST], "-", stateGet(ctx, id, "pr_url")) !== "") return "";
  return `; or, only when every edit since then is a small fix a colleague asked for on the pull request (a few lines, no new behaviour): jig task receipt ${id} --fixes ${PULL_REQUEST} --evidence "<what ran green>"`;
}

/**
 * `_task_receipt_gate_message <id>`: empty when the receipt needs no attention; else the refusal (without the command's
 * prefix) for a stale receipt, or for a T4 task with none.
 */
export async function receiptGateMessage(ctx: JigCtx, id: string): Promise<string> {
  if (isFile(receiptFile(ctx, id))) {
    const changed = await receiptChanged(ctx, id);
    if (changed === "") {
      const who = await signedBy(ctx, id);
      if (!who.known || !who.author) return "";
      const stage = receiptGet(ctx, id, "stage");
      const session = receiptGet(ctx, id, "review_session").replace(/^claude-code /, "");
      return `review is the author's: the receipt was signed in the ${who.where} of session ${session}, which wrote the task's change; a review is a fresh reader's (jig-review §1) — start the jig-reviewer agent and let it sign: jig task receipt ${id} --stage ${stage}; where no subagent can start, a person signs it from their own terminal`;
    }
    return `review is stale: code changed since review on ${receiptGet(ctx, id, "reviewed_at")} (${changed}; ${receiptGloss(changed)}); re-review and run: jig task receipt ${id} --stage ${receiptGet(ctx, id, "stage")}${pullRequestStep(ctx, id, changed)}`;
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
    // The status page reads no transcript: its line is the same whoever signed.
    if (cheap) return { line: "receipt: current\n", rc: 0 };
    const who = await signedBy(ctx, id);
    if (who.known && who.author) {
      return { line: `receipt: author's review (signed where the change was written, reviewed ${receiptGet(ctx, id, "reviewed_at")})\n`, rc: 1 };
    }
    return { line: `receipt: current\n${who.known ? `reviewer: ${who.where}, not the author` : `reviewer: not known (${who.why})`}\n`, rc: 0 };
  }
  return { line: `receipt: stale (${changed}, reviewed ${receiptGet(ctx, id, "reviewed_at")})\n`, rc: 1 };
}

/** The ledger a re-sign looked at (undefined: the task had none) and what it leaves of it. */
interface Signed {
  readonly checked: string | undefined;
  readonly next: string | undefined;
}

/**
 * `task_receipt_write <id> <stage>`: write the receipt, replacing any earlier one, and print it. A re-sign over a fix gives
 * the ledger it checked: under the task's lock it must still be that one, and the findings it closes and the receipt that
 * pins them are written together.
 */
async function receiptWrite(
  ctx: JigCtx,
  id: string,
  stage: string,
  emit: (b: string | Buffer) => void,
  err: (t: string) => void,
  opts: { readonly extra?: string; readonly carry?: boolean; readonly over?: Signed } = {},
): Promise<void> {
  const extra = opts.extra ?? "";
  const carry = opts.carry === true;
  await workspaceRoot(ctx, id, "task receipt");
  const dir = await reviewDir(ctx, id);
  if (dir === undefined) {
    throw die(`task receipt: ${stateGet(ctx, id, "branch")} is not checked out in any worktree; review the task where its branch is`);
  }
  if (isAdopted(ctx, id)) {
    const f = await adoptedFloor(ctx, id, dir);
    if (f?.warning !== undefined) err(`jig: warning: ${f.warning}\n`);
  }
  const trees = await reviewTrees(ctx, dir);
  if (trees === undefined) throw die("task receipt: could not read the working tree");
  const tree = trees.own;
  const diff = await diffHash(ctx, id, dir, trees);
  if (diff === undefined) throw die("task receipt: could not read the task's change");
  // The documents are read once, and stored as they are hashed: a stored blob has the id a plain hash gives.
  const docs = await contextLines(ctx, id, dir, true, trees);
  if (docs === undefined) throw die("task receipt: could not resolve the knowledge for the task's change");
  const mergeBase = (await reviewMergeBase(ctx, id, dir)) ?? "";
  const context = mergeBase === "" ? "-" : await hashContextLines(ctx, docs);
  const baseCommit = stateGet(ctx, id, "base_commit");
  const h = await git(ctx, dir, ["rev-parse", "--verify", "--quiet", "HEAD"]);
  const head = h.code === 0 ? chomp(out(h)) : "";
  const design = await designHash(ctx, id);
  const over = opts.over;
  const findings = over === undefined || over.next === over.checked ? await findingsHash(ctx, id) : await stdinHash(ctx, over.next ?? "");
  let stages = receiptGet(ctx, id, "stages");
  if (stages === "") stages = receiptGet(ctx, id, "stage");
  const seen = new Set<string>();
  const list: string[] = [];
  for (const s of `${stages},${stage}`.split(",")) {
    if (s.trim() === "" || seen.has(s)) continue;
    seen.add(s);
    list.push(s);
  }
  // The session and the moment of the review: a fresh signature names this run's; the author's re-sign over a fix names
  // the review that happened, so it carries both from the receipt it replaces (a receipt from before them carries none).
  const session = claudeSession(ctx.env);
  const where = session !== "" ? `claude-code ${session}` : "-";
  const signed = carry
    ? ["review_session", "signed_at"].map((k) => (receiptGet(ctx, id, k) === "" ? "" : `${k}: ${receiptGet(ctx, id, k)}\n`)).join("")
    : `review_session: ${where}\nsigned_at: ${nowUtc(ctx.clock)}\n`;
  let body =
    `stage: ${stage}\nstages: ${list.join(",")}\nreviewed_at: ${today(ctx.clock)}\ntree: ${tree}\ndiff: ${diff}\n` +
    `context: ${context}\nmerge_base: ${mergeBase}\nbase_commit: ${baseCommit}\nhead: ${head}\ndesign: ${design}\nfindings: ${findings}\n` + signed;
  body += extra;
  for (const d of docs) body += `context_doc: ${d}\n`;
  if (over === undefined) replaceTaskFile(receiptFile(ctx, id), body);
  else {
    changeTask(ctx, id, { refuse: "task receipt", warn: warnTo(err) }, (e) => {
      if (e.read("findings") !== over.checked) {
        throw die(`task receipt: the findings of ${id} changed while they were being checked; nothing was closed and the receipt was not signed. Read them (jig task findings ${id}), then run the command again`);
      }
      if (over.next !== undefined && over.next !== over.checked) e.put("findings", over.next);
      e.put("receipt", body);
    });
  }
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

/** What `--fixes` takes instead of finding ids: the small fixes a colleague asked for on the task's pull request. */
const PULL_REQUEST = "pull-request";

/**
 * The refusal of `--fixes`, "" when the author may close the named findings and sign the receipt again: the checks of
 * `signAgainRefusal`, and each named finding is a P2 the author marked `fixed`. A P3 line is accepted too, but only in a
 * ledger written before P3s left it (adr-20261207-review-findings-are-decided-in-the-task, amendment 2026-12-09).
 *
 * `pull-request` in place of the ids closes nothing, so it also refuses a ledger that moved since the review: the author
 * who set their own P1 `closed` would otherwise sign over it. It needs `prUrl`, the pull request `jig task ship` recorded
 * (adr-20261019-a-re-review-reads-what-changed-since-review, amendment 2026-12-25).
 */
export function fixesRefusal(changed: readonly string[], ledger: string, ids: readonly string[], evidence: string, prUrl = ""): string {
  if (ids.length === 0 || ids.some((f) => f === "")) return "task receipt: --fixes names no finding";
  const lines = awkRecords(ledger).map((l) => l.split("\t"));
  const shared = signAgainRefusal(changed, lines, evidence, "--fixes");
  if (shared !== "") return shared;
  if (ids.includes(PULL_REQUEST)) {
    if (ids.length > 1) return `task receipt: --fixes ${PULL_REQUEST} takes no finding beside it`;
    if (changed.includes("findings")) return `task receipt: --fixes ${PULL_REQUEST} cannot sign over a ledger that changed since the review; that needs a re-review`;
    if (prUrl === "") return `task receipt: --fixes ${PULL_REQUEST} needs a pull request recorded by jig task ship, and the task has none; that needs a re-review`;
    return "";
  }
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
async function signAgainInputs(ctx: JigCtx, id: string, flag: string): Promise<{ checked: string | undefined; ledger: string; changed: string[] }> {
  await workspaceRoot(ctx, id, "task receipt");
  if (!isFile(receiptFile(ctx, id))) throw die(`task receipt: ${id} has no receipt; ${flag} signs again a review that happened`);
  const file = paths.join(workspaceDir(ctx, id), "findings");
  // Read before the first check: what is signed is this ledger and no later one.
  const checked = isFile(file) ? (readText(file) ?? "") : undefined;
  const changed = (await receiptChanged(ctx, id)).split(", ").filter((c) => c !== "");
  return { checked, ledger: checked ?? "", changed };
}

/**
 * `jig task receipt <id> --fixes <F-id>[,...] --evidence <text>`: close the P2 findings the author fixed, on the
 * evidence of the task's own checks, and sign the receipt again at its stage, naming them. No review round for them.
 * `--fixes pull-request` signs again over the small fixes asked for on the pull request, and changes no ledger line.
 */
async function receiptFixes(ctx: JigCtx, id: string, list: string, evidence: string, emit: (b: string | Buffer) => void, err: (t: string) => void): Promise<void> {
  const { checked, ledger, changed } = await signAgainInputs(ctx, id, "--fixes");
  const ids = list.split(",").map((f) => f.trim());
  const prUrl = stateGet(ctx, id, "pr_url");
  const refusal = fixesRefusal(changed, ledger, ids, evidence, prUrl);
  if (refusal !== "") throw die(refusal);
  const stage = receiptGet(ctx, id, "stage");
  if (ids.includes(PULL_REQUEST)) {
    await receiptWrite(ctx, id, stage, emit, err, { extra: `fixes: ${PULL_REQUEST}\npull_request: ${prUrl}\nevidence: ${evidence}\n`, carry: true, over: { checked, next: checked } });
    return;
  }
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
  await receiptWrite(ctx, id, stage, emit, err, { extra: `fixes: ${ids.join(",")}\nevidence: ${evidence}\n`, carry: true, over: { checked, next: rewritten.join("") } });
}

/**
 * `jig task receipt <id> --evidence <text>`: sign the receipt again over the author's fix of the P3s the review named in
 * its report, on the evidence of the task's own checks. It changes no ledger line.
 */
async function receiptP3Fixes(ctx: JigCtx, id: string, evidence: string, emit: (b: string | Buffer) => void, err: (t: string) => void): Promise<void> {
  const { checked, ledger, changed } = await signAgainInputs(ctx, id, "--evidence");
  const refusal = p3FixesRefusal(changed, ledger, evidence);
  if (refusal !== "") throw die(refusal);
  const stage = receiptGet(ctx, id, "stage");
  await receiptWrite(ctx, id, stage, emit, err, { extra: `fixes: P3 named in the review\nevidence: ${evidence}\n`, carry: true, over: { checked, next: checked } });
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
async function sinceReviewKnowledge(ctx: JigCtx, id: string, dir: string, trees: ReviewTrees): Promise<{ moved: Array<[string, string, string]> } | { why: string }> {
  const old: string[] = [];
  for (const line of awkRecords(readText(receiptFile(ctx, id)) ?? "")) {
    const m = /^context_doc:[ \t\n\r\f\v]*(.*)$/.exec(line);
    if (m !== null) old.push(m[1] as string);
  }
  if (old.length === 0 || chomp(old.join("\n")) === "") {
    return { why: "the knowledge the review relied on changed, and the receipt does not list which documents it read" };
  }
  const now = await contextLines(ctx, id, dir, true, trees);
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
  const trees = await reviewTrees(ctx, dir);
  if (trees === undefined) return full(format, "could not read the working tree", emit, err);
  const changed = await changedIn(ctx, id, false, dir, trees);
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
    const k = await sinceReviewKnowledge(ctx, id, dir, trees);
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
  const newTree = trees.own;
  const oldFiles = await ownChangeNames(ctx, dir, oldMb, oldTree);
  if (!oldFiles.ok) return full(format, "could not read the reviewed change", emit, err);
  const newFiles = await reviewChangedFiles(ctx, id, dir, trees);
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

/**
 * The receipt is written; the rule documents no reviewer has acknowledged are only warned about, in the checkout that
 * holds the task's change. A list that cannot be made is a warning of one line, never a refusal.
 */
async function warnUnreadRules(ctx: JigCtx, id: string, stage: string, err: (t: string) => void): Promise<void> {
  try {
    const dir = await reviewDir(ctx, id);
    if (dir === undefined) return;
    // Writing the receipt has already said what the round is measured from.
    const text = await unreadRulesText(ctx, id, stage, dir, err, () => undefined);
    if (text !== "") err(`jig: warning: task receipt: ${text}`);
  } catch (e) {
    err(`jig: warning: task receipt: the rule documents with no review acknowledgement could not be listed: ${e instanceof Error ? e.message : String(e)}\n`);
  }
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
  if (!reviewStage(stage)) {
    throw die(`task receipt: invalid stage: ${stage} (expected review|architecture-review)`);
  }
  await receiptWrite(ctx, id, stage, emit, err);
  await warnUnreadRules(ctx, id, stage, err);
  return 0;
}
