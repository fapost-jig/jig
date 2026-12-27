// What the tests of `jig task receipt` of the new kind share (convention-test-layers; receipt-*.test.ts): the pure helpers on the
// receipt file and on the base's moves (task-receipt-helpers.ts re-exports them for the files of the old kind), a project with T-1
// filed and started by the core and built once per file, `receipt`, a run of the core's `taskReceipt` in a context of its own
// (its environment and its clock when a test names them), `setFinding`, and `stateValue`, a key of the task's state file.
// It imports only kit.ts, helpers.ts and src/core/, so a test file that imports it stays out of the dispatcher.

import fs from "node:fs";
import path from "node:path";
import { acknowledge } from "../src/core/context/ledger.ts";
import { fixedClock } from "../src/core/clock.ts";
import { diffAcknowledgements } from "../src/core/context/diff.ts";
import type { JigCtx } from "../src/core/context.ts";
import { JigError } from "../src/core/errors.ts";
import { taskFinding } from "../src/core/task/ledger.ts";
import { taskNew } from "../src/core/task/new.ts";
import { taskReceipt } from "../src/core/task/receipt.ts";
import { taskSet } from "../src/core/task/set.ts";
import { taskStart } from "../src/core/task/start.ts";
import { copyProject, coreCtx, git, prototype, readFile, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { makeProject, tmpDir } from "./helpers.ts";

export const RECEIPT = ".ai/workspace/tasks/T-1/receipt";
export const LEDGER = ".ai/workspace/tasks/T-1/findings";

/** A key of the task's state file: what follows the colon, trimmed, or undefined. */
export const stateValue = (dir: string, key: string): string | undefined =>
  readFile(dir, ".ai/workspace/tasks/T-1/state").split("\n").find((l) => l.startsWith(`${key}:`))?.slice(key.length + 1).trim();

/** The convention the review resolves for `work.txt` (`_task_receipt_commit_work_convention`). */
export const WORK_CONVENTION = `---
id: rule-work
type: convention
status: accepted
paths:
  - work.txt
summary: Work files follow this.
---
# Work files
v1
`;

/** The three global documents, which resolve for any file, committed on the base. */
export function commitGlobals(dir: string): void {
  for (const name of ["GLOSSARY", "ARCHITECTURE", "RULES"]) writeFile(dir, `.ai/knowledge/${name}.md`, `# ${name}\n`);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "global knowledge");
}

/** `_task_receipt_commit_work_convention`. */
export function commitConvention(dir: string): void {
  writeFile(dir, ".ai/knowledge/rule-work.md", WORK_CONVENTION);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "a convention for work.txt");
}

/** Run `change` on the base, commit what it changed and merge the base into task/T-1: another task's work arriving. */
export function baseMoves(dir: string, change: () => void, message = "the base moves"): void {
  git(dir, "checkout", "-q", "main");
  change();
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
  git(dir, "checkout", "-q", "task/T-1");
  git(dir, "merge", "-q", "--no-edit", "main");
}

export const append = (dir: string, rel: string, text: string): void => fs.appendFileSync(path.join(dir, rel), text);

export const receiptText = (dir: string): string => readFile(dir, RECEIPT);

/** The value of `key` in the receipt. */
export function receiptKey(dir: string, key: string): string | undefined {
  const line = receiptText(dir)
    .split("\n")
    .find((l) => l.startsWith(`${key}:`));
  return line?.slice(key.length + 1).trim();
}

/** The day the pinned clock is on. */
export const DAY = "2026-11-27";

export interface ReceiptOpts {
  /** Commit the three global documents on the base. */
  readonly globals?: boolean;
  /** Commit the convention for work.txt on the base (it needs the globals to be read). */
  readonly convention?: boolean;
  /** work.txt and steady.txt committed on the task's branch, and the first review receipt over that. */
  readonly reviewed?: boolean;
  /** The findings ledger the first review pins (with `reviewed`). */
  readonly ledger?: string;
  /** The task's class (default T2); T4 is filed with a goal. */
  readonly cls?: string;
}

const quiet = (): void => undefined;

/** Acknowledge, at implement, what `status ready` would ask T-1 to have read (the reading an agent of the route made). */
async function ackContext(dir: string): Promise<void> {
  const silent = { out: quiet, err: quiet };
  const owed = (await diffAcknowledgements(coreCtx(dir), "T-1", "implement", silent)).filter((r) => r.ack !== "current");
  if (owed.length === 0) return;
  const files = owed.map((r) => r.path).join(",");
  await acknowledge(coreCtx(dir), { task: "T-1", filesArg: files, filesStdin: false, stage: "implement", revoke: false }, async () => "", silent);
}

async function build(t: TestCtx, o: ReceiptOpts): Promise<string> {
  const dir = makeProject(tmpDir(t), "git.base_branch: main\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n.ai/config.local.yaml\n");
  writeFile(dir, "AGENTS.md", "# agents\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "config");
  if (o.globals === true || o.convention === true) commitGlobals(dir);
  if (o.convention === true) commitConvention(dir);
  const c = coreCtx(dir);
  const cls = o.cls ?? "T2";
  await taskNew(c, ["T-1", "--class", cls, ...(cls === "T4" ? ["--goal", "The goal."] : [])], async () => "", quiet);
  await taskStart(c, ["T-1"], quiet);
  if (o.reviewed === true) {
    writeFile(dir, "work.txt", "one\n");
    writeFile(dir, "steady.txt", "keep\n");
    git(dir, "add", "work.txt", "steady.txt");
    git(dir, "commit", "-q", "-m", "task work");
    await ackContext(dir);
    if (o.ledger !== undefined) writeFile(dir, LEDGER, o.ledger);
    await taskReceipt(coreCtx(dir), ["T-1", "--stage", "review"], quiet, quiet);
  }
  return dir;
}

/**
 * A copy of the project with T-1 filed and started by the core, built once per file by the first test that asks for its shape.
 * Every shape has AGENTS.md committed; the tree is otherwise clean.
 */
export function receiptRepo(o: ReceiptOpts = {}): (t: TestCtx) => Promise<string> {
  return async (t) => copyProject(t, await prototype(`receipt-${JSON.stringify(o)}`, (bt) => build(bt, o)));
}

/** What a `taskReceipt` run gave: its exit code, what it printed, and what it said on stderr or refused with. */
export interface ReceiptRun {
  readonly code: number;
  readonly out: string;
  readonly err: string;
  /** The refusal's message, when the command ended in one. */
  readonly refused?: string;
}

/** What a run of its own is given beyond the project: variables of its environment, and the second its clock stands at. */
export interface RunOpts {
  readonly env?: Record<string, string>;
  /** Seconds since the epoch; PINNED_NOW by default. */
  readonly now?: number;
}

/** A context (one run) over the project, as `o` says. */
export function runCtx(dir: string, o: RunOpts = {}): JigCtx {
  const ctx = coreCtx(dir, o.env === undefined ? {} : { env: o.env });
  return o.now === undefined ? ctx : { ...ctx, clock: fixedClock(o.now) };
}

/** `jig task receipt T-1 <args>` through the core, in a context (one run) of its own. A refusal is the answer, code 1. */
export async function receipt(dir: string, args: readonly string[], o: RunOpts = {}): Promise<ReceiptRun> {
  let out = "";
  let err = "";
  try {
    const code = await taskReceipt(runCtx(dir, o), args, (b) => (out += b.toString()), (s) => (err += s));
    return { code, out, err };
  } catch (e) {
    if (e instanceof JigError) return { code: 1, out, err: err + e.message, refused: e.message };
    throw e;
  }
}

/** `--check`, without the `reviewer:` line (it says who signed, which receipt-author-*.test.ts cover). */
export async function check(dir: string): Promise<{ code: number; out: string }> {
  const r = await receipt(dir, ["T-1", "--check"]);
  return { code: r.code, out: r.out.split("\n").filter((l) => !l.startsWith("reviewer: ")).join("\n").trim() };
}

/** The same but through `--stage`: the receipt written, and its exit code. */
export const sign = (dir: string, stage = "review", o: RunOpts = {}): Promise<ReceiptRun> => receipt(dir, ["T-1", "--stage", stage], o);

/** One line of the ledger, dated the pinned day, as `jig task finding add` leaves it. */
export const finding = (id: string, severity: string, status: string, where: string, summary: string): string => `${id}\t${severity}\t${status}\t${where}\t${summary}\t${DAY}\t\t\t\n`;

/** `jig task finding set T-1 <args>` through the core, in a context of its own: the refusal's message, or "" when it was accepted. */
export async function setFinding(dir: string, ...args: string[]): Promise<string> {
  try {
    await taskFinding(coreCtx(dir), ["set", "T-1", ...args], quiet, quiet);
    return "";
  } catch (e) {
    if (e instanceof JigError) return e.message;
    throw e;
  }
}

/** `jig task set T-1 <key> <value>` through the core, in a context of its own: the refusal's message, or "" when it was accepted. */
export async function setTask(dir: string, key: string, value: string, o: RunOpts = {}): Promise<string> {
  try {
    await taskSet(runCtx(dir, o), ["T-1", key, value], quiet);
    return "";
  } catch (e) {
    if (e instanceof JigError) return e.message;
    throw e;
  }
}
