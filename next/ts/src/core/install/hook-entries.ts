// The hook groups Jig puts into a runtime's own configuration (adr-20261221-jig-connects-its-hooks-into-the-runtime-config):
// for each runtime and each hook the file, the event, the group object, and the substring that finds Jig's own entry again.
// One source for the hint a person pastes, the file `jig init` creates and the group `jig init` and `jig upgrade` insert
// (core/install/runtime-config.ts), so they cannot drift apart.

export type RuntimeName = "claude" | "codex";
export type HookKind = "check-on-edit" | "session-start" | "session-end";

/** A group of a runtime's hook configuration: an optional matcher and the commands it runs. Plain JSON. */
export interface HookGroup {
  readonly matcher?: string;
  readonly hooks: ReadonlyArray<Readonly<Record<string, string | number>>>;
}

export interface HookEntry {
  readonly runtime: RuntimeName;
  readonly hook: HookKind;
  /** The file the group goes into, relative to the project. */
  readonly file: string;
  /** The files whose text naming the script counts as connected (the target first): the runtime reads each of them. */
  readonly connectedIn: readonly string[];
  /** The key under `hooks` the group is listed in. */
  readonly event: string;
  /** What a command of Jig's own group contains. */
  readonly marker: string;
  readonly group: HookGroup;
  /**
   * The hashes (`hookHash`) of the groups this entry had in earlier releases. A file git hides holds no record of what Jig wrote,
   * so this is how Jig knows its own former group there. When `group` changes, append the hash it had: append, never replace
   * (test/hook-groups-pinned.test.ts holds it).
   */
  readonly formerly: readonly string[];
  /** Whether `jig init` and `jig upgrade` connect it unasked; the session hooks only on `jig init --session-hook`. */
  readonly auto: boolean;
  /** What output names it: `check-on-edit hook`. */
  readonly label: string;
}

/** The manifest header key that records an entry: `hook.<runtime>.<hook>`. */
export function hookKey(e: Pick<HookEntry, "runtime" | "hook">): string {
  return `hook.${e.runtime}.${e.hook}`;
}

const CLAUDE_CHECK: HookGroup = {
  matcher: "Edit|Write|MultiEdit",
  hooks: [{ type: "command", command: 'bash "$CLAUDE_PROJECT_DIR"/.ai/scripts/jig-check-hook', timeout: 60 }],
};

// Codex on Windows runs `commandWindows` in the session's folder, in PowerShell (`-NoProfile -Command`) or, without one, in
// `cmd.exe /C`, so one string serves both:
// - a git alias that starts with `!` runs in the top folder of the working tree, so no path depends on the session's folder;
// - Git for Windows runs it in its own shell with its own `usr\bin` first on PATH, so `/bin/bash` is Git's bash, never WSL's;
// - `powershell -Command` answers 1 for any failing program; `exit $LASTEXITCODE` keeps the hook's status 2. To cmd the three
//   words are more arguments of the alias, which the script never reads (the space before `;` is needed there).
const CODEX_CHECK: HookGroup = {
  matcher: "apply_patch",
  hooks: [
    {
      type: "command",
      command: 'bash "$(git rev-parse --show-toplevel)/.ai/scripts/jig-check-hook"',
      commandWindows: 'git -c "alias.jig-check-hook=!/bin/bash .ai/scripts/jig-check-hook" jig-check-hook ; exit $LASTEXITCODE',
      timeout: 60,
    },
  ],
};

const SESSION_START: HookGroup = { hooks: [{ type: "command", command: ".ai/scripts/jig-session-hook" }] };
const SESSION_END: HookGroup = { hooks: [{ type: "command", command: 'bash "$CLAUDE_PROJECT_DIR"/.ai/scripts/jig-session-end-hook' }] };

const CLAUDE_SETTINGS = ".claude/settings.json";
const CLAUDE_LOCAL = ".claude/settings.local.json";

/** The Codex group up to 1.8: only its Windows command differs from today's, so replacing it keeps an approval elsewhere. */
export const CODEX_WINDOWS_ONLY_FORMER = "e3b310ebbcfe691f705240d45b5ad0ad77c4913b";

/** Every hook Jig can connect, the session hooks first as the file `--session-hook` used to create listed them. */
export const HOOK_ENTRIES: readonly HookEntry[] = [
  { runtime: "claude", hook: "session-start", file: CLAUDE_SETTINGS, connectedIn: [CLAUDE_SETTINGS], event: "SessionStart", marker: "jig-session-hook", group: SESSION_START, formerly: [], auto: false, label: "session-start hook" },
  { runtime: "claude", hook: "session-end", file: CLAUDE_SETTINGS, connectedIn: [CLAUDE_SETTINGS], event: "SessionEnd", marker: "jig-session-end-hook", group: SESSION_END, formerly: [], auto: false, label: "session-end hook" },
  { runtime: "claude", hook: "check-on-edit", file: CLAUDE_SETTINGS, connectedIn: [CLAUDE_SETTINGS, CLAUDE_LOCAL], event: "PostToolUse", marker: "jig-check-hook", group: CLAUDE_CHECK, formerly: [], auto: true, label: "check-on-edit hook" },
  { runtime: "codex", hook: "check-on-edit", file: ".codex/hooks.json", connectedIn: [".codex/hooks.json"], event: "PostToolUse", marker: "jig-check-hook", group: CODEX_CHECK, formerly: [CODEX_WINDOWS_ONLY_FORMER], auto: true, label: "check-on-edit hook" },
];

/**
 * The entries a run connects for one runtime: the ones that need no flag, and the session hooks when the run was asked for
 * them (`jig init --session-hook`). A runtime Jig knows no hooks for has none.
 */
export function ownedHooks(runtime: string, sessionHook: boolean): HookEntry[] {
  return HOOK_ENTRIES.filter((e) => e.runtime === runtime && (e.auto || sessionHook));
}

/** The entry of a runtime's hook, undefined when there is none. */
export function hookEntry(runtime: string, hook: HookKind): HookEntry | undefined {
  return HOOK_ENTRIES.find((e) => e.runtime === runtime && e.hook === hook);
}

/** A value as a single line with a space inside every bracket and after every colon and comma: how a hint shows it. */
export function inlineJson(v: unknown): string {
  if (Array.isArray(v)) return v.length === 0 ? "[]" : `[ ${v.map(inlineJson).join(", ")} ]`;
  if (v !== null && typeof v === "object") {
    const rows = Object.entries(v as Record<string, unknown>).map(([k, x]) => `${JSON.stringify(k)}: ${inlineJson(x)}`);
    return rows.length === 0 ? "{}" : `{ ${rows.join(", ")} }`;
  }
  return JSON.stringify(v);
}

/** The line a person pastes into the file's own `hooks`: `"hooks": { "<event>": [ <group> ] }`, wrapped in braces for a whole file. */
export function pasteLine(e: HookEntry, whole: boolean): string {
  const hooks = `"hooks": { ${JSON.stringify(e.event)}: [ ${inlineJson(e.group)} ] }`;
  return whole ? `{ ${hooks} }` : hooks;
}
