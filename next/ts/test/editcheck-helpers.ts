// Shared by the tests of the edit hook (core/editcheck): a project in a temporary directory, files written into it, and the
// tools of its stack as small `sh` scripts that record their calls, so that no real linter and no network is needed.

import fs from "node:fs";
import path from "node:path";
import { fixedClock } from "../src/core/clock.ts";
import type { JigCtx, LooseProject } from "../src/core/context.ts";
import { paths } from "../src/core/os/paths.ts";
import { ctxFor, makeProject, tmpDir } from "./helpers.ts";

/** The tools are `sh` scripts: where there is no `sh` to run them (Windows without Git Bash) the runs are skipped. */
export const CAN_RUN = process.platform !== "win32";

export const NOW = 1767225600; // 2026-01-01T00:00:00Z

export interface Proj {
  readonly ctx: JigCtx;
  readonly root: string;
  readonly log: string;
  /** The project's own files: writes `rel` under the root. */
  put(rel: string, body?: string): string;
  /** A tool at `rel` (executable) that records `<name> <args>` in the log and then runs `script`. */
  tool(rel: string, script?: string): string;
  /** The hook's project as the dispatcher builds it, the hook's own working directory being `cwd`. */
  loose(cwd?: string): LooseProject;
}

/** A project (git, `.ai/config.yaml` with `config`) with a clock pinned at NOW and `env` as its environment. */
export function project(t: Parameters<typeof tmpDir>[0], config = "git.base_branch: main\n", env: Record<string, string> = {}): Proj {
  // The root and every path handed out are in the port's one form (`C:/x` on Windows, adr-20261130), as the hook's own are.
  const root = paths.fromOs(makeProject(tmpDir(t, "jig-editcheck-"), config));
  const log = path.join(tmpDir(t, "jig-editcheck-log-"), "calls");
  const ctx: JigCtx = { ...ctxFor(root, env), clock: fixedClock(NOW), keys: { local: new Set(), localOnly: new Set() }, lib: undefined };
  const put = (rel: string, body = ""): string => {
    const file = `${root}/${rel}`;
    fs.mkdirSync(path.dirname(paths.toOs(file)), { recursive: true });
    fs.writeFileSync(paths.toOs(file), body);
    return file;
  };
  const tool = (rel: string, script = ""): string => {
    const name = path.basename(rel);
    const file = put(rel, `#!/bin/sh\nprintf '%s\\n' "${name} $*" >> '${log}'\n${script}\n`);
    fs.chmodSync(paths.toOs(file), 0o755);
    return file;
  };
  const loose = (cwd = root): LooseProject => ({ base: { root: cwd, exec: ctx.exec, clock: ctx.clock, env: ctx.env }, root, keys: ctx.keys, lib: undefined, initialised: true });
  return { ctx, root, log, put, tool, loose };
}

/** The calls the project's tools recorded, one per line; none when nothing ran. */
export function calls(p: Proj): string[] {
  return fs.existsSync(p.log) ? fs.readFileSync(p.log, "utf8").split("\n").filter((l) => l !== "") : [];
}

/** Who an edit's payload names as its session: `session` (null for none) and a subagent's `agent`; the runtime's own default is session "s". */
export interface Who {
  readonly session?: string | null;
  readonly agent?: string;
}

/** The session part of a payload, as the runtime writes it. */
function whoFields(who: Who): Record<string, string> {
  const session = who.session === undefined ? "s" : who.session;
  return { ...(session === null ? {} : { session_id: session }), ...(who.agent === undefined ? {} : { agent_id: who.agent }) };
}

/** Claude Code's payload for an edit of `file`, as the runtime sends it (cwd and path as they are on this machine). */
export function claudePayload(cwd: string, file: string, tool = "Edit", who: Who = {}): string {
  return JSON.stringify({ ...whoFields(who), cwd, hook_event_name: "PostToolUse", tool_name: tool, tool_input: { file_path: file } });
}

/** Codex's payload for an `apply_patch` whose patch is `patch`. */
export function codexPayload(cwd: string, patch: string, who: Who = {}): string {
  return JSON.stringify({ ...whoFields(who), cwd, hook_event_name: "PostToolUse", tool_name: "apply_patch", tool_input: { command: patch } });
}
