// The dispatcher's prelude, `jig_checkout_record`: before a working command runs, say that a session is
// working here (adr-20260924-a-checkout-records-what-is-happening-in-it). Three records, all under the
// clone's gitignored `.ai/runtime/`:
//
//   <checkout>/.ai/runtime/checkout        what this checkout last ran
//   <checkout>/.ai/runtime/working/<name>  one file per piece of work in progress here
//   <clone root>/.ai/runtime/taken/<task>/<session>  which session works which task
//
// Nothing here may fail a command or print: every step gives up quietly, as bash's `|| true` does.
// Ported from scripts/lib/checkout.sh (`_jig_checkout_record_inner`, `_jig_checkout_take`,
// `_jig_checkout_revive`, `_jig_checkout_works`); `jig_record_changed`'s second half,
// the redraw of the status page, is not here: core/status/status.ts draws it when the command ends.

import { nowUtc } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { paths } from "../os/paths.ts";
import { textLines } from "../os/lines.ts";
import { currentBranch, worktreeList } from "../git/read.ts";
import {
  ensureDir,
  isDirectory,
  mtimeSeconds,
  recordLines,
  recordValue,
  runtimeDir,
  takenDir,
  takenRecordsOf,
  writeRecord,
} from "../storage/checkout.ts";
import { cfg } from "../storage/config.ts";
import { revisionBump } from "../storage/revision.ts";
import { stateFile, validTaskId } from "../storage/state-read.ts";
import { hasState, taskIdsWithState } from "../storage/tasks.ts";
import { checkoutSession } from "./session.ts";
import { pageDirty } from "../status/dirty.ts";

/** `jig_duration_seconds` for the busy window; the default stands for anything it refuses. */
export function busySeconds(ctx: JigCtx): number {
  const raw = cfg(ctx, ctx.keys, "checkout.busy_ttl", "12h");
  const m = /^([0-9]+)([dhms]?)$/.exec(raw);
  if (m === null) return 43200;
  const n = Number(m[1]);
  switch (m[2]) {
    case "h":
      return n * 3600;
    case "m":
      return n * 60;
    case "s":
      return n;
    default:
      return n * 86400;
  }
}

function stateOf(ctx: JigCtx, id: string): string {
  return stateFile(ctx, id);
}

/** Rule 1 of the name: a task the arguments name, unless its branch is checked out in another worktree. */
async function nameFromArgs(ctx: JigCtx, head: string, words: readonly string[]): Promise<string | undefined> {
  let list: string | undefined;
  for (const a of words) {
    if (a.startsWith("-")) continue;
    if (!validTaskId(a) || !hasState(ctx, a)) continue;
    list ??= await worktreeList(ctx);
    const branch = recordValue(stateOf(ctx, a), "branch") ?? "";
    const elsewhere = branch !== "" && list !== "" && branch !== head && textLines(list).includes(`branch refs/heads/${branch}`);
    if (elsewhere) continue;
    return a;
  }
  return undefined;
}

/** Rule 2: the live task whose branch is checked out here. */
function nameFromHead(ctx: JigCtx, head: string): string | undefined {
  if (head === "") return undefined;
  for (const id of taskIdsWithState(ctx)) {
    if ((recordValue(stateOf(ctx, id), "branch") ?? "") !== head) continue;
    const status = recordValue(stateOf(ctx, id), "status") ?? "";
    if (status === "active" || status === "ready") return id;
  }
  return undefined;
}

/** The task subcommands that work a task, and so take it for the session that runs them. */
const WORKING_TASK_COMMANDS = new Set(["start", "bootstrap", "set", "artifact", "finding", "autopilot", "receipt"]);

/**
 * `_jig_checkout_works`: the task a command works, and so takes: the first argument after the command that is a valid
 * id with a workspace. Working is a `context` call or a task subcommand of WORKING_TASK_COMMANDS; reading about a task,
 * filing, ordering, shipping or closing it is not. Left out as bash leaves them out: `task set <id> status consolidated`
 * (the close: a record written first would raise the revision before the command's own `--revision` claim),
 * `task artifact read` (reading), and `task artifact write|append <id> task` on a task nobody started (no `branch:` in
 * its state: that is filing it, often by a session busy with something else).
 */
function taskWorked(ctx: JigCtx, words: readonly string[]): string | undefined {
  let rest: readonly string[];
  let filing = false;
  if (words[0] === "context") {
    rest = words.slice(1);
  } else if (words[0] === "task" && WORKING_TASK_COMMANDS.has(words[1] ?? "")) {
    if (/^task set .* status consolidated( |$)/.test(words.join(" "))) return undefined;
    if (words[1] === "artifact") {
      if (words[2] === "read") return undefined;
      if ((words[2] === "write" || words[2] === "append") && words[4] === "task") filing = true;
    }
    rest = words.slice(2);
  } else {
    return undefined;
  }
  for (const a of rest) {
    if (a.startsWith("-")) continue;
    if (!validTaskId(a) || !hasState(ctx, a)) continue;
    if (filing && (recordValue(stateOf(ctx, a), "branch") ?? "") === "") return undefined;
    return a;
  }
  return undefined;
}

/** `_jig_checkout_take`: this session's record for the task the command works. Nothing without a session id. */
function take(ctx: JigCtx, words: readonly string[], session: string): void {
  const id = taskWorked(ctx, words);
  if (id === undefined || session === "") return;
  const dir = paths.join(takenDir(ctx), id);
  if (!isDirectory(dir) && !ensureDir(dir)) return;
  const file = paths.join(dir, session);
  let since = "";
  const old = recordValue(file, "since");
  if (old !== undefined) {
    since = old;
    const mtime = mtimeSeconds(file);
    // against a file's mtime: the real clock
    const age = mtime === undefined ? undefined : Math.floor(Date.now() / 1000) - mtime;
    if (age === undefined || age > busySeconds(ctx)) since = "";
  }
  if (since === "") since = nowUtc(ctx.clock);
  const cmd = words.join(" ").replaceAll("\n", " ").replaceAll("\t", " ");
  if (!writeRecord(file, `checkout: ${ctx.root}\nsince: ${since}\ncommand: ${cmd}\n`)) return;
  revisionBump(ctx.root, ctx.clock);
  pageDirty();
}

/** `_jig_checkout_revive`: a session that goes on after its end was marked takes the mark off its own taken records. */
function revive(ctx: JigCtx, session: string): void {
  if (session === "") return;
  for (const f of takenRecordsOf(ctx, session)) {
    if (recordValue(f, "ended") === undefined) continue;
    const body = recordLines(f)
      .filter((l) => !l.startsWith("ended: "))
      .map((l) => `${l}\n`)
      .join("");
    writeRecord(f, body);
    revisionBump(ctx.root, ctx.clock);
    pageDirty();
  }
}

async function recordInner(ctx: JigCtx, words: readonly string[]): Promise<void> {
  const runtime = runtimeDir(ctx);
  if (!isDirectory(runtime) && !ensureDir(runtime)) return;
  const head = (await currentBranch(ctx)) ?? "";

  // The checkout's own record; `branch_reported` is carried over untouched.
  const told = recordValue(paths.join(runtime, "checkout"), "branch_reported") ?? "";
  let body = `command: ${words.join(" ")}\n`;
  if (told !== "") body += `branch_reported: ${told}\n`;
  writeRecord(paths.join(runtime, "checkout"), body);

  const session = checkoutSession(ctx);
  take(ctx, words, session);
  revive(ctx, session);

  const name = (await nameFromArgs(ctx, head, words)) ?? nameFromHead(ctx, head) ?? session;
  if (name === "" || !validTaskId(name)) return;
  const working = paths.join(runtime, "working");
  if (!isDirectory(working) && !ensureDir(working)) return;
  const cmd = words.join(" ").replaceAll("\n", " ").replaceAll("\r", " ");
  let record = `command: ${cmd}\n`;
  if (session !== "" && session !== name) record += `session: ${session}\n`;
  writeRecord(paths.join(working, name), record);
}

/**
 * `jig_checkout_record <command-words...>`: writes at most three records and prints nothing. `ctx.root` is
 * the repository root and the project must hold `.ai/config.yaml` (the recorder is quiet where `jig_require_init` would die).
 * Skipped under JIG_INTERNAL_REDRAW.
 */
export async function recordCheckout(ctx: JigCtx, words: readonly string[]): Promise<void> {
  if ((ctx.env["JIG_INTERNAL_REDRAW"] ?? "") !== "") return;
  try {
    await recordInner(ctx, words);
  } catch {
    // a record that cannot be written never fails the command
  }
}

/**
 * `jig_checkout_notice <words>`: for a command a session orients itself with (`status`, `task current|list`), the
 * lines a session is owed on stderr when HEAD moved under it since it was last told, and the record that it has now
 * been told. Never under JIG_INTERNAL_REDRAW, and never a failure of the command.
 */
export async function checkoutNotice(ctx: JigCtx, words: readonly string[], err: (text: string) => void): Promise<void> {
  if ((ctx.env["JIG_INTERNAL_REDRAW"] ?? "") !== "") return;
  const orienting = words[0] === "status" || (words[0] === "task" && (words[1] === "current" || words[1] === "list"));
  if (!orienting) return;
  try {
    const head = (await currentBranch(ctx)) ?? "";
    if (head === "") return;
    const runtime = runtimeDir(ctx);
    const session = checkoutSession(ctx);
    const file = session !== "" ? paths.join(runtime, "told", session) : paths.join(runtime, "checkout");
    const told = recordValue(file, "branch_reported") ?? "";
    if (told === head) return;
    if (told !== "") {
      err(
        `checkout: HEAD here moved ${told} -> ${head} since you were told\n` +
          "  another session may be working on this checkout; to give the branch\n" +
          "  back, move that task to a worktree of its own with\n" +
          '  "jig task start <id> --worktree" — do not just switch this checkout\n' +
          "  back under it\n",
      );
    }
    if (session !== "") {
      const dir = paths.join(runtime, "told");
      if (!isDirectory(dir) && !ensureDir(dir)) return;
      writeRecord(file, `branch_reported: ${head}\n`);
      return;
    }
    const cmd = recordValue(file, "command") ?? "";
    if (!isDirectory(runtime) && !ensureDir(runtime)) return;
    writeRecord(file, `${cmd !== "" ? `command: ${cmd}\n` : ""}branch_reported: ${head}\n`);
  } catch {
    // The notice never fails the command.
  }
}
