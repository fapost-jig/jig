// The text of a Telegram message and of a send's outcome (scripts/lib/notify.sh): the shape of a bot token, a cut by
// characters, the outcome as one masked line, and the project's name. Pure, but for the project's name, which asks git.

import { MASK } from "../config/registry.ts";
import type { Ctx } from "../context.ts";
import { git, text } from "../exec.ts";
import { paths } from "../os/paths.ts";
import { cloneRoot } from "../storage/revision.ts";

/** `jig_notify_token_ok`: `<digits>:<letters, digits, _ and ->`, one colon, nothing else. */
export function tokenOk(token: string): boolean {
  if (/[^A-Za-z0-9_:-]/.test(token)) return false;
  const parts = token.split(":");
  if (parts.length !== 2) return false;
  const [id, secret] = parts as [string, string];
  return /^[0-9]+$/.test(id) && secret !== "";
}

/**
 * `_notify_cut <text> <n>`: at most `n` characters, `…` when anything was cut. Counted in characters, never bytes, so a cut
 * never splits one (Telegram refuses invalid UTF-8). The trailing line breaks are dropped, as `$(...)` drops them.
 */
export function cut(s: string, max: number): string {
  const chars = [...s];
  const kept = chars.length > max ? `${chars.slice(0, max).join("")}…` : s;
  return kept.replace(/\n+$/, "");
}

/** `_notify_outcome <outcome> [<token>]`: one line with no tab, the token masked, at most 200 characters. */
export function outcomeLine(outcome: string, token = ""): string {
  let o = outcome.replace(/[\t\r\n]/g, " ");
  if (token !== "") o = o.split(token).join(MASK);
  return cut(o, 200);
}

/**
 * `_notify_project`: the repository's name from origin's URL, the same in every clone and worktree; with no origin, the
 * main clone's directory name.
 */
export async function projectName(ctx: Pick<Ctx, "exec">, root: string): Promise<string> {
  const r = await git(ctx, root, ["remote", "get-url", "origin"]);
  let url = r.code === 0 ? text(r.stdout).replace(/\n+$/, "") : "";
  url = url.replace(/\/$/, "");
  url = url.replace(/\.git$/, "");
  url = url.slice(url.lastIndexOf("/") + 1);
  url = url.slice(url.lastIndexOf(":") + 1);
  if (url === "") {
    url = cloneRoot(root).replace(/\/$/, "");
    url = url.slice(url.lastIndexOf("/") + 1);
  }
  return url;
}

/** `_notify_phase_message`: the text of a phase run's stop, no trailing line break. */
export function phaseMessage(unattended: boolean, project: string, spec: string, phase: string, title: string, reason: string): string {
  let m = `${unattended ? "⛔" : "⏸"} ${project} · ${spec} · phase ${phase}`;
  if (title !== "") m += `\n${cut(title, 80)}`;
  if (reason !== "") m += `\n${cut(reason, 300)}`;
  return m;
}

/** `_notify_trim`: no carriage return anywhere, no blank around. */
export function trim(s: string): string {
  return s.replace(/\r/g, "").replace(/^[\s]+/, "").replace(/[\s]+$/, "");
}

/** The directory part of a path, for a test of the record's place. */
export const dirOf = paths.dirname;
