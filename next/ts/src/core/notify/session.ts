// The Telegram message of a session that waits for the person (scripts/jig-notify-hook, which only starts this; ported
// from bash's `jig_notify_session`, `_notify_session_send`, `_notify_session_message` and the hook's own `_hook_cwd`
// and `_hook_port`, which are gone;
// adr-20261010-a-waiting-session-reaches-telegram).
// The runtime decides when a session waits and calls the hook with the kind of wait; Jig only forwards it:
//
//   ⏸ <project> · <task-id, or the branch when no task owns it>
//   <the task's short description>          (with a task only)
//   Waiting for your permission | Waiting for your answer
//
// The hook exits 0 in every circumstance and prints nothing, and a notification is not work going on in the checkout,
// so neither half records the checkout. The cheap checks run in the hook's own run (NOTIFY_HOOK); finding the task,
// building the text and curl run in this program started again, detached (NOTIFY_SESSION_SENDER). Neither the token nor
// the chat id is ever on a command line: the sender reads them again.

import type { JigCtx, LooseProject } from "../context.ts";
import { programOnPath, startSelf, text } from "../exec.ts";
import { currentBranch } from "../git/read.ts";
import { installerHome, paths } from "../os/paths.ts";
import { globalJigDir } from "../storage/adapters.ts";
import { cfg } from "../storage/config.ts";
import {
  ensureDir,
  isDir,
  isExecutableFile,
  isFile,
  readText,
  realPath,
  removeQuiet,
  tempFileIn,
  writeText,
} from "../storage/notify.ts";
import { isInitialised, projectRoot } from "../storage/project.ts";
import { readStateValue } from "../storage/state-read.ts";
import { candidatesForBranch } from "../task/current.ts";
import { description } from "./autopilot.ts";
import { post, record } from "./send.ts";
import { cut, projectName } from "./text.ts";

/** The hidden word scripts/jig-notify-hook runs the port with (through scripts/jig); never typed by a person. */
export const NOTIFY_HOOK = "__notify-hook";

/** The hidden word that starts the detached half of a waiting session's send; never typed by a person. */
export const NOTIFY_SESSION_SENDER = "__notify-session-send";

/** The kinds of wait the runtime's matchers map to. */
function waitKind(kind: string | undefined): kind is "permission" | "input" {
  return kind === "permission" || kind === "input";
}

/**
 * `_hook_cwd <payload>`: the value of a top-level `"cwd": "<path>"` when it holds no quote and no backslash, so nothing
 * in it needs decoding; undefined otherwise. The runtime's JSON is never parsed beyond this one plain value.
 */
export function hookCwd(payload: string): string | undefined {
  const at = payload.indexOf('"cwd"');
  if (at < 0) return undefined;
  let p = payload.slice(at + 5).replace(/^[ \t\n\v\f\r]+/, "");
  if (!p.startsWith(":")) return undefined;
  p = p.slice(1).replace(/^[ \t\n\v\f\r]+/, "");
  if (!p.startsWith('"')) return undefined;
  p = p.slice(1);
  const end = p.indexOf('"');
  if (end < 0) return undefined;
  const v = p.slice(0, end);
  if (v === "" || v.includes("\\")) return undefined;
  return v;
}

/**
 * The hook's run: `jig-notify-hook <permission|input>` with the runtime's JSON as `payload`. The checkout is the one the
 * payload's `cwd` names (a session that entered a task worktree still names the project root in CLAUDE_PROJECT_DIR),
 * else the hook's own working directory, `project.base.root`. Sends only when `notify.interactive` is `true`, the
 * Telegram keys are set and curl is there; the send itself is detached. Never throws and prints nothing.
 */
export async function notifyHook(project: LooseProject, args: readonly string[], payload: string): Promise<void> {
  try {
    const kind = args[0];
    if (!waitKind(kind)) return;
    const dir = hookCwd(payload) ?? project.base.root;
    if (!isDir(dir)) return;
    const root = await projectRoot(project.base, dir);
    if (root === undefined || !isInitialised(root)) return;
    const ctx: JigCtx = { ...project.base, root, keys: project.keys, lib: project.lib };
    if (cfg(ctx, ctx.keys, "notify.interactive", "false") !== "true") return;
    if (cfg(ctx, ctx.keys, "notify.telegram.token") === "" || cfg(ctx, ctx.keys, "notify.telegram.chat_id") === "") return;
    if (!programOnPath("curl", ctx.env)) return;
    startSelf([NOTIFY_SESSION_SENDER, kind], { cwd: root });
  } catch {
    // A hook that fails is a hook that can break the session it is attached to.
  }
}

/** What `jig doctor` says of a connected hook that cannot reach the port, and its fix; and `jig status`'s line. */
export const NOTIFY_HOOK_SILENT = "connected, but sends nothing: .ai/scripts/jig runs bash here";
export const NOTIFY_HOOK_SILENT_FIX =
  "install Node 22.18 or newer, or jig upgrade from a release, which carries scripts/jig.mjs";
export const NOTIFY_HOOK_SILENT_STATUS = "sends nothing (.ai/scripts/jig runs bash here; jig doctor says why)";

/** The install root when `dir` is `<root>/versions/<version>/scripts`, as the launcher reads it; else undefined. */
function installRootOf(dir: string): string | undefined {
  const versions = paths.dirname(paths.dirname(dir));
  return paths.basename(versions) === "versions" ? paths.dirname(versions) : undefined;
}

/**
 * Whether the hook would reach the port in the project of `ctx`: the hook only starts `.ai/scripts/jig`, and that
 * launcher hands the run to bash, which sends nothing, unless it finds a Node and the port beside it. The launcher's
 * own test (scripts/jig): from the launcher's real directory, the `runtime/` Node of the machine-wide install — the root
 * that directory is a version directory of (<root>/versions/<version>/scripts), else the root of the `jig` on PATH, else
 * the default root under HOME or the installers' home — else `node` on PATH, new enough (22.18, 23.6, 24 or later); and the
 * bundle `jig.mjs` beside it, or a framework checkout's sources with their dependencies installed. Never throws.
 */
export async function hookStartsPort(ctx: JigCtx): Promise<boolean> {
  try {
    const launcher = paths.join(ctx.root, ".ai", "scripts", "jig");
    if (!isFile(launcher)) return false;
    const here = paths.dirname(realPath(launcher));
    const ts = paths.join(here, "..", "next", "ts");
    const port =
      isFile(paths.join(here, "jig.mjs")) ||
      (isFile(paths.join(ts, "src", "cli", "main.ts")) &&
        isFile(paths.join(ts, "node_modules", "zod", "package.json")) &&
        isFile(paths.join(ts, "node_modules", "yaml", "package.json")));
    if (!port) return false;
    // The installers place a Node new enough there, for this case.
    // The default root is looked for under HOME and then USERPROFILE, as the launcher's shell part looks, on every
    // platform; and under the installers' home, where scripts/jig.cmd looks.
    const global = globalJigDir(ctx.env);
    const roots = [installRootOf(here), global === undefined ? undefined : installRootOf(global)];
    for (const home of [ctx.env["HOME"] ?? "", ctx.env["USERPROFILE"] ?? "", installerHome(ctx.env)]) {
      if (home !== "") roots.push(paths.join(paths.fromOs(home), ".local", "share", "jig"));
    }
    for (const root of roots) {
      if (root === undefined) continue;
      const runtime = paths.join(root, "runtime");
      if (isExecutableFile(paths.join(runtime, "bin", "node")) || isFile(paths.join(runtime, "node.exe"))) return true;
    }
    if (!programOnPath("node", ctx.env)) return false;
    const r = await ctx.exec("node", ["--version"]);
    if (r.code !== 0) return false;
    const m = /^v?([0-9]+)\.([0-9]+)/.exec(text(r.stdout));
    if (m === null) return false;
    const major = Number(m[1]);
    const minor = Number(m[2]);
    return (major === 22 && minor >= 18) || (major === 23 && minor >= 6) || major >= 24;
  } catch {
    return false;
  }
}

/** `_notify_session_message <kind> <id> <branch>`: the text, lines joined by a newline, no trailing one. */
export function sessionMessage(kind: string, project: string, id: string, branch: string, desc: string): string {
  let m = `⏸ ${project}`;
  if (id !== "") m += ` · ${id}`;
  else if (branch !== "") m += ` · ${cut(branch, 80)}`;
  const d = id === "" ? "" : desc.replace(/\n+$/, "");
  if (d !== "") m += `\n${cut(d, 80)}`;
  m += kind === "permission" ? "\nWaiting for your permission" : "\nWaiting for your answer";
  return m;
}

/**
 * `_notify_session_send <kind>`: the detached half. The task is the one `task current` would name for this branch; zero
 * or several name none. A wait for an answer while that task's autopilot run is `on` or `stopped` sends nothing: the
 * run's own journal has already said it stopped. A permission prompt the journal never sees, so it is sent whatever the
 * run. The outcome is recorded as `wait` in the task's workspace, or in the checkout's runtime directory when no task
 * owns the branch. Never throws.
 */
export async function sendSession(project: LooseProject, args: readonly string[]): Promise<void> {
  try {
    const root = project.root;
    const kind = args[0];
    if (root === undefined || args.length !== 1 || !waitKind(kind)) return;
    const ctx: JigCtx = { ...project.base, root, keys: project.keys, lib: project.lib };
    const token = cfg(ctx, ctx.keys, "notify.telegram.token");
    const chat = cfg(ctx, ctx.keys, "notify.telegram.chat_id");
    if (token === "" || chat === "") return;
    const branch = (await currentBranch(ctx)) ?? "";
    let id = "";
    if (branch !== "") {
      const candidates = await candidatesForBranch(ctx, branch);
      if (candidates.length === 1) id = candidates[0] as string;
    }
    if (id !== "" && kind === "input") {
      const run = readStateValue(ctx, id, "autopilot");
      if (run === "on" || run === "stopped") return;
    }
    let dir: string;
    if (id !== "") {
      dir = paths.join(root, ".ai", "workspace", "tasks", id);
    } else {
      dir = paths.join(root, ".ai", "runtime");
      if (!ensureDir(dir)) return;
    }
    if (!isDir(dir)) return;
    const msg = tempFileIn(dir, "notify.text");
    if (msg === undefined) return;
    try {
      const desc = id === "" ? "" : description(id, readText(paths.join(dir, "task.md")));
      writeText(msg, sessionMessage(kind, await projectName(ctx, root), id, branch, desc));
      const r = await post(ctx, token, chat, msg, dir);
      record(ctx, dir, "wait", r.ok ? "ok" : r.outcome);
    } finally {
      removeQuiet(msg);
    }
  } catch {
    // never dies
  }
}
