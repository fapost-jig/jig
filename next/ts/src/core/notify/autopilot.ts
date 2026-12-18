// The Telegram message of an autopilot run's event (scripts/lib/notify.sh: `jig_notify_autopilot`, `_notify_send`,
// `_notify_message`, `_notify_description`; adr-20261009-autopilot-stops-reach-telegram). A run that stops, ends, is
// taken over, or — unattended — approves its own design or decides for the person sends one short plain-text message:
//
//   ⏸ <project> · <task-id>
//   <the task's short description>
//   <the journal's text>
//   <open findings and where they went>   (end only, when the task has open P2/P3)
//   <the pull request URL>                (end only, when the task has one)
//
// Sending never holds up or fails the command that triggered it: the cheap checks run here, the rest in this program
// started again, detached, with NOTIFY_AUTOPILOT_SENDER.

import type { JigCtx, LooseProject } from "../context.ts";
import { programOnPath, startSelf } from "../exec.ts";
import { paths } from "../os/paths.ts";
import { taskGoal } from "../queue/facts.ts";
import { cfg } from "../storage/config.ts";
import { isDir, readText, removeQuiet, tempFileIn, writeText } from "../storage/notify.ts";
import { readStateValue, validTaskId } from "../storage/state-read.ts";
import { autopilotOff, post, record } from "./send.ts";
import { cut, projectName } from "./text.ts";

/** The hidden word that starts the detached half of an autopilot run's send; never typed by a person. */
export const NOTIFY_AUTOPILOT_SENDER = "__notify-autopilot-send";

/** The journal events that reach Telegram. */
const SENT = ["stop", "end", "approve", "decide", "handover"];

/**
 * `jig_notify_autopilot <id> <event> <text>`: the cheap checks here, the send detached. Called right after the event was
 * journaled, so a message never runs ahead of the record it reports. Never throws and prints nothing.
 */
export function notifyAutopilot(ctx: Pick<JigCtx, "root" | "keys" | "env">, id: string, event: string, text: string): void {
  try {
    if (!SENT.includes(event)) return;
    if (autopilotOff(cfg(ctx, ctx.keys, "notify.autopilot", "true"))) return;
    if (cfg(ctx, ctx.keys, "notify.telegram.token") === "" || cfg(ctx, ctx.keys, "notify.telegram.chat_id") === "") return;
    if (!programOnPath("curl", ctx.env)) return;
    startSelf([NOTIFY_AUTOPILOT_SENDER, id, event, text], { cwd: ctx.root });
  } catch {
    // Sending never fails the command that triggered it.
  }
}

/** `_notify_description`: the heading of task.md when it says more than the id, else the first sentence of its goal. */
export function description(id: string, md: string | undefined): string {
  if (md === undefined) return "";
  let head = "";
  for (const line of md.split("\n")) {
    if (line.startsWith("# ")) {
      head = line.slice(2);
      break;
    }
  }
  head = head.replace(/[ \t\n\v\f\r]+$/, "");
  if (head !== "" && head !== id) return head;
  let goal = taskGoal(md);
  if (goal === "(none)") goal = "";
  const stop = goal.indexOf(". ");
  if (stop >= 0) goal = `${goal.slice(0, stop)}.`;
  return goal;
}

/** What the message of one event reads of the task, besides the event's own text. */
export interface MessageFacts {
  readonly project: string;
  readonly unattended: boolean;
  readonly description: string;
  /** The open P2 and P3 findings. */
  readonly openMinor: number;
  /** The deferred P2 and P3 findings. */
  readonly deferredMinor?: number;
  readonly triage: string;
  readonly prUrl: string;
}

/** `_notify_message <id> <event> <text>`: the text, lines joined by a newline, no trailing one. */
export function autopilotMessage(id: string, event: string, text: string, f: MessageFacts): string {
  let mark = "🤖";
  if (event === "stop") mark = f.unattended ? "⛔" : "⏸";
  else if (event === "end") mark = "✅";
  else if (event === "handover") mark = "👤";
  let body = text;
  if (body === "" && event === "end") body = "Run ended";
  let m = `${mark} ${f.project} · ${id}`;
  const desc = f.description.replace(/\n+$/, "");
  if (desc !== "") m += `\n${cut(desc, 80)}`;
  if (body !== "") m += `\n${cut(body, 300)}`;
  if (event === "end") {
    if (f.openMinor > 0) {
      const noun = f.openMinor === 1 ? "finding" : "findings";
      m += f.triage !== "" ? `\n${f.openMinor} open ${noun} → task ${f.triage}` : `\n${f.openMinor} open ${noun}`;
    }
    const later = f.deferredMinor ?? 0;
    if (later > 0) m += `\n${later} deferred ${later === 1 ? "finding" : "findings"}`;
    if (f.prUrl !== "") m += `\n${f.prUrl}`;
  }
  return m;
}

/** `_task_open_minor_findings`, counted: the ledger's open P2 and P3 lines. */
export function openMinorCount(ledger: string | undefined): number {
  if (ledger === undefined || ledger === "") return 0;
  const rows = ledger.split("\n");
  if (rows[rows.length - 1] === "") rows.pop();
  return rows.filter((r) => {
    const f = r.split("\t");
    return (f[1] === "P2" || f[1] === "P3") && f[2] === "open";
  }).length;
}

/** The ledger's deferred P2 and P3 lines, counted: left for the sweep (adr-20261217-only-p0-and-p1-block-a-ship). */
export function deferredMinorCount(ledger: string | undefined): number {
  if (ledger === undefined || ledger === "") return 0;
  return ledger.split("\n").filter((r) => {
    const f = r.split("\t");
    return (f[1] === "P2" || f[1] === "P3") && f[2] === "deferred";
  }).length;
}

/** `_notify_send <id> <event> <text>`: the detached half. Builds the message, sends it, records the outcome. Never throws. */
export async function sendAutopilot(project: LooseProject, args: readonly string[]): Promise<void> {
  try {
    const root = project.root;
    if (root === undefined || args.length !== 3) return;
    const [id, event, text] = args as [string, string, string];
    if (!validTaskId(id)) return;
    const ctx = { ...project.base, root };
    const token = cfg(ctx, project.keys, "notify.telegram.token");
    const chat = cfg(ctx, project.keys, "notify.telegram.chat_id");
    if (token === "" || chat === "") return;
    const dir = paths.join(root, ".ai", "workspace", "tasks", id);
    if (!isDir(dir)) return;
    const msg = tempFileIn(dir, "notify.text");
    if (msg === undefined) return;
    try {
      const facts: MessageFacts = {
        project: await projectName(ctx, root),
        unattended: readStateValue(ctx, id, "autopilot_mode") === "unattended",
        description: description(id, readText(paths.join(dir, "task.md"))),
        openMinor: openMinorCount(readText(paths.join(dir, "findings"))),
        deferredMinor: deferredMinorCount(readText(paths.join(dir, "findings"))),
        triage: readStateValue(ctx, id, "triage_task") ?? "",
        prUrl: readStateValue(ctx, id, "pr_url") ?? "",
      };
      writeText(msg, autopilotMessage(id, event, text, facts));
      const r = await post(ctx, token, chat, msg, dir);
      record(ctx, dir, event, r.ok ? "ok" : r.outcome);
    } finally {
      removeQuiet(msg);
    }
  } catch {
    // never dies
  }
}
