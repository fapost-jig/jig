// Sending a Telegram message (scripts/lib/notify.sh): `_notify_post`, the one place Jig calls Telegram, the record of a
// send's outcome, the status's question whether the latest send failed, and a phase run's stop (`jig_notify_phase`),
// whose send runs detached: this program started again with NOTIFY_SENDER, so that `jig spec stop` returns at once.
//
// The token never reaches a command line: curl reads the URL that holds it from stdin (`--config -`), and the text goes
// form-encoded from a file (`--data-urlencode text@<file>`). The detached sender reads the token from the settings
// itself; its arguments hold none.

import { nowUtc } from "../clock.ts";
import { chatId } from "../config/validate.ts";
import type { Ctx, JigCtx, LooseProject } from "../context.ts";
import { programOnPath, startSelf, text } from "../exec.ts";
import { paths } from "../os/paths.ts";
import { cfg } from "../storage/config.ts";
import { ensureDir, isFile, readText, removeQuiet, subdirs, tempFileIn, writeRecord, writeText } from "../storage/notify.ts";
import { validId } from "../spec/project.ts";
import { outcomeLine, phaseMessage, projectName, tokenOk } from "./text.ts";

/** The hidden word that starts the detached half of a send; never typed by a person. */
export const NOTIFY_SENDER = "__notify-phase-send";

/** `case "$(cfg notify.autopilot true)" in false | no | 0 | off)`. */
export function autopilotOff(value: string): boolean {
  return value === "false" || value === "no" || value === "0" || value === "off";
}

export type PostResult = { readonly ok: true } | { readonly ok: false; readonly outcome: string };

/**
 * `_notify_post <token> <chat> <text-file> <work-dir>`: send the file to the chat. On failure the outcome is one line,
 * `failed: <why>`, the token cut out, at most 200 characters. `dir` holds curl's answer while it is read.
 */
export async function post(ctx: Pick<Ctx, "exec">, token: string, chat: string, msg: string, dir: string): Promise<PostResult> {
  if (!tokenOk(token)) return { ok: false, outcome: "failed: notify.telegram.token is not a bot token (<digits>:<letters>)" };
  if (!chatId(chat)) return { ok: false, outcome: "failed: notify.telegram.chat_id is not a chat id (digits, or @name)" };
  const resp = tempFileIn(dir, "notify.resp");
  if (resp === undefined) return { ok: false, outcome: `failed: cannot write to ${dir}` };
  let code = "";
  let err = "";
  try {
    const r = await ctx.exec(
      "curl",
      ["-q", "--config", "-", "-sS", "--max-time", "10", "--connect-timeout", "5", "-o", paths.toOs(resp), "-w", "%{http_code}", "--data-urlencode", `chat_id=${chat}`, "--data-urlencode", `text@${paths.toOs(msg)}`],
      { input: `url = "https://api.telegram.org/bot${token}/sendMessage"\n` },
    );
    code = text(r.stdout).replace(/\n+$/, "");
    err = text(r.stderr);
  } catch (e) {
    err = e instanceof Error ? e.message : String(e);
  }
  const body = readText(resp) ?? "";
  removeQuiet(resp);
  if (code === "200" && /"ok":\s*true/.test(body)) return { ok: true };
  let detail = "";
  for (const line of body.split("\n")) {
    const m = /^.*"description":\s*"([^"]*)".*$/.exec(line);
    if (m) {
      detail = m[1] as string;
      break;
    }
  }
  if (detail === "") detail = err.split("\n", 1)[0] ?? "";
  if (detail === "") detail = `HTTP ${code === "" ? "000" : code}`;
  if (code !== "" && code !== "000" && !detail.startsWith(`HTTP ${code}`)) detail = `HTTP ${code}: ${detail}`;
  return { ok: false, outcome: outcomeLine(`failed: ${detail}`, token) };
}

/** `_notify_record_in <dir> <event> <outcome>`: `<dir>/notify`, `<UTC time>\t<event>\t<outcome>`, the latest send only. */
export function record(ctx: Pick<Ctx, "clock">, dir: string, event: string, outcome: string): void {
  writeRecord(dir, `${nowUtc(ctx.clock)}\t${event}\t${outcomeLine(outcome)}\n`);
}

/**
 * `jig_notify_failing`: `{ who, why }` when the latest send of all tasks, phase runs and waiting sessions failed. A tie in
 * the same second goes to a failure. A directory whose name is not a valid id is skipped.
 */
export function latestFailure(root: string): { readonly time: string; readonly who: string; readonly why: string } | undefined {
  const ws = paths.join(root, ".ai", "workspace");
  const files: { file: string; who: string }[] = [];
  for (const [kind, label] of [["tasks", "task"], ["specs", "spec"]] as const) {
    const names = subdirs(paths.join(ws, kind)).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    for (const name of names) {
      if (!validId(name)) continue;
      files.push({ file: paths.join(ws, kind, name, "notify"), who: `${label} ${name}` });
    }
  }
  files.push({ file: paths.join(root, ".ai", "runtime", "notify"), who: "a waiting session" });
  let bestTs = "";
  let best: { who: string; outcome: string } | undefined;
  for (const { file, who } of files) {
    if (!isFile(file)) continue;
    const content = readText(file);
    if (content === undefined || content === "") continue;
    const line = content.split("\n", 1)[0] as string;
    const fields = line.split("\t");
    const ts = fields[0] ?? "";
    const outcome = fields.slice(2).join("\t");
    if (ts === "") continue;
    if (bestTs === "" || ts > bestTs || (ts === bestTs && outcome.startsWith("failed: "))) {
      bestTs = ts;
      best = { who, outcome };
    }
  }
  if (best === undefined || !best.outcome.startsWith("failed: ")) return undefined;
  return { time: bestTs, who: best.who, why: best.outcome.slice("failed: ".length) };
}

/**
 * `jig_notify_phase <spec-id> <phase> <title> <text>`: the cheap checks here, the send detached. Never throws and prints
 * nothing.
 */
export function notifyPhase(ctx: Pick<JigCtx, "root" | "keys" | "env">, spec: string, phase: string, title: string, reason: string): void {
  try {
    if (autopilotOff(cfg(ctx, ctx.keys, "notify.autopilot", "true"))) return;
    if (cfg(ctx, ctx.keys, "notify.telegram.token") === "" || cfg(ctx, ctx.keys, "notify.telegram.chat_id") === "") return;
    if (!programOnPath("curl", ctx.env)) return;
    startSelf([NOTIFY_SENDER, spec, phase, title, reason], { cwd: ctx.root });
  } catch {
    // Sending never fails the command that triggered it.
  }
}

/** `_notify_phase_send`: the detached half. Builds the message, sends it, records the outcome. Never throws. */
export async function sendPhase(project: LooseProject, args: readonly string[]): Promise<void> {
  try {
    const root = project.root;
    if (root === undefined || args.length !== 4) return;
    const [spec, phase, title, reason] = args as [string, string, string, string];
    if (!validId(spec)) return;
    const ctx = { ...project.base, root };
    const token = cfg(ctx, project.keys, "notify.telegram.token");
    const chat = cfg(ctx, project.keys, "notify.telegram.chat_id");
    if (token === "" || chat === "") return;
    const dir = paths.join(root, ".ai", "workspace", "specs", spec);
    if (!ensureDir(dir)) return;
    const msg = tempFileIn(dir, "notify.text");
    if (msg === undefined) return;
    try {
      const unattended = cfg(ctx, project.keys, "autopilot.unattended", "false") === "true";
      writeText(msg, phaseMessage(unattended, await projectName(ctx, root), spec, phase, title, reason));
      const r = await post(ctx, token, chat, msg, dir);
      record(ctx, dir, "stop", r.ok ? "ok" : r.outcome);
    } finally {
      removeQuiet(msg);
    }
  } catch {
    // never dies
  }
}
