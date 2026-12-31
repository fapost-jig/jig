// The runtime adapters `jig init` installs through (adapters/<name>/adapter.sh, ARCHITECTURE "Adapter contract"),
// rewritten here rather than run: the port runs no bash. A framework source still declares which adapters it has by its
// `adapters/<name>/adapter.sh`; an adapter this file does not know is refused by name.

import type { JigCtx } from "../context.ts";
import { adaptersDir } from "../storage/adapters.ts";
import * as fsi from "../storage/install.ts";
import { hookConnected as connected } from "./hook-connected.ts";
import { hookEntry, pasteLine } from "./hook-entries.ts";
import type { HookEntry } from "./hook-entries.ts";
import { manifestPaths } from "./manifest.ts";

/** One file of a skill as the adapter would stage it: where it goes (relative to the project) and what it holds. */
export interface StagedFile {
  readonly rel: string;
  /** The source file, copied with its mode (`cp -p`), when the adapter copies it as it is. */
  readonly copyOf?: string;
  /** The bytes the adapter writes instead (a new file, the umask's mode), when it rewrites the file. */
  readonly bytes?: Buffer;
}

/** What a hint or a declined install answers: the text, and the adapter's exit status. */
export interface Answer {
  readonly text: string;
  readonly code: number;
}

export interface Adapter {
  readonly name: string;
  /** `adapter_<a>_skills_dir`. */
  readonly skillsDir: string;
  /** The directory a runtime reads reader agents from (`.claude/agents`, `.codex/agents`). */
  readonly agentsDir: string;
  /** Every file of `<adapterSrc>/agents`, in `find` order, copied as it is; none when the source has no agents directory. */
  stageAgents(adapterSrc: string): StagedFile[];
  /** `adapter_<a>_install_skill`, staged: every file of the skill, in `find` order. */
  stageSkill(skillSrc: string): StagedFile[];
  /** `adapter_<a>_install_instructions`: the path it created, or "" when it created nothing. */
  installInstructions(project: string, templates: string): string;
  /** `adapter_<a>_instructions_hint`: what is missing, or "". */
  instructionsHint(project: string): string;
  /** `adapter_<a>_session_hook_hint`. */
  sessionHookHint(project: string): Answer;
  /** `adapter_<a>_notify_hook_hint`: the snippet that connects the runtime's notification hook, "" when connected; 2 when not applicable. */
  notifyHookHint(project: string): Answer;
  /**
   * The snippet that connects the runtime's after-edit hook (scripts/jig-check-hook), "" when connected (the name of the script is
   * in one of the runtime's settings files); 2 when the runtime has no such hook. The hint is what a person pastes where `jig init` and
   * `jig upgrade` did not connect the hook themselves (adr-20261221-jig-connects-its-hooks-into-the-runtime-config).
   */
  checkHookHint(project: string): Answer;
  /** `adapter_<a>_instructions_file`: the file the runtime reads its instructions from. */
  readonly instructionsFile: string;
}

function base(src: string): string {
  const s = src.replace(/\/+$/, "");
  return s.slice(s.lastIndexOf("/") + 1);
}

function stageVerbatim(skillsDir: string, src: string, rewrite?: (rel: string, bytes: Buffer) => Buffer | undefined): StagedFile[] {
  const destRel = `${skillsDir}/${base(src)}`;
  return fsi.filesInFindOrder(src).map((f) => {
    const rewritten = rewrite === undefined ? undefined : rewrite(f, fsi.readBytes(`${src}/${f}`) ?? Buffer.alloc(0));
    return rewritten === undefined ? { rel: `${destRel}/${f}`, copyOf: `${src}/${f}` } : { rel: `${destRel}/${f}`, bytes: rewritten };
  });
}

function stageAgentFiles(agentsDir: string, adapterSrc: string): StagedFile[] {
  const src = `${adapterSrc.replace(/\/+$/, "")}/agents`;
  if (!fsi.isDir(src)) return [];
  return fsi.filesInFindOrder(src).map((f) => ({ rel: `${agentsDir}/${f}`, copyOf: `${src}/${f}` }));
}

/** Does any line of `file` contain `needle` (`grep -q`)? */
function fileHas(file: string, needle: string): boolean {
  const t = fsi.readText(file);
  return t !== undefined && t.includes(needle);
}

const CLAUDE_NOTIFY_HINT = `notify hook: not connected. To have a waiting session message you, add to
  .claude/settings.local.json (your own settings file; keep it out of git):
  "hooks": { "Notification": [
    { "matcher": "permission_prompt", "hooks": [ { "type": "command",
      "command": "bash \\"$CLAUDE_PROJECT_DIR\\"/.ai/scripts/jig-notify-hook permission", "async": true } ] },
    { "matcher": "idle_prompt|elicitation_dialog|elicitation_url_dialog", "hooks": [ { "type": "command",
      "command": "bash \\"$CLAUDE_PROJECT_DIR\\"/.ai/scripts/jig-notify-hook input", "async": true } ] } ] }
  In the terminal Claude Code calls it only when you seem away; in the desktop app and
  the IDE a permission prompt calls it after about 6 s even while you are there.
`;

const CHECK_WHY = `check hook: not connected. To have the project's own checks of an edited file (lint, types, format)
  run after each edit and report to the agent (and to hand it the project's knowledge for a file at its first edit),
`;

/** The hint for a hook that is not connected: the group a person pastes is the group `jig init` and `jig upgrade` insert. */
function checkHint(e: HookEntry): string {
  if (e.runtime === "codex") {
    return `${CHECK_WHY}  add to ${e.file}:\n  ${pasteLine(e, true)}\n  Codex asks you to approve the hook in /hooks before it runs.\n`;
  }
  return `${CHECK_WHY}  add to ${e.file} (or your own\n  ${e.connectedIn[1] ?? e.file}):\n  ${pasteLine(e, false)}\n`;
}

const entryOf = (runtime: string, hook: "check-on-edit" | "session-start" | "session-end"): HookEntry => hookEntry(runtime, hook) as HookEntry;

const claude: Adapter = {
  name: "claude",
  skillsDir: ".claude/skills",
  agentsDir: ".claude/agents",
  stageAgents(adapterSrc) {
    return stageAgentFiles(this.agentsDir, adapterSrc);
  },
  stageSkill(src) {
    return stageVerbatim(this.skillsDir, src);
  },
  installInstructions(project, templates) {
    if (fsi.isFile(`${project}/CLAUDE.md`)) return "";
    fsi.copyFile(`${templates}/CLAUDE.md`, `${project}/CLAUDE.md`, false);
    return "CLAUDE.md";
  },
  instructionsHint(project) {
    const claudeMd = `${project}/CLAUDE.md`;
    const agents = `${project}/AGENTS.md`;
    let head: string;
    if (fsi.isFile(claudeMd)) {
      if (fileHas(claudeMd, "jig-task")) return "";
      const lines = (fsi.readText(claudeMd) ?? "").split("\n");
      const imports = lines.some((l) => /^[ \t\v\f\r]*@AGENTS\.md[ \t\v\f\r]*$/.test(l));
      if (imports && fsi.isFile(agents) && fileHas(agents, "jig-task")) return "";
      head = "instructions: CLAUDE.md does not mention Jig, so Claude Code will not follow its workflow.";
    } else {
      head = "instructions: CLAUDE.md is missing, so Claude Code will not follow the Jig workflow.";
    }
    return `${head}\n  Run /jig-init to merge the Jig section, or add the line @AGENTS.md to CLAUDE.md\n  once AGENTS.md carries the marked section of .ai/templates/AGENTS.md.`;
  },
  sessionHookHint(project) {
    const start = entryOf("claude", "session-start");
    const end = entryOf("claude", "session-end");
    const hasStart = connected(project, start);
    const hasEnd = connected(project, end);
    if (hasStart && hasEnd) return { text: "", code: 0 };
    let t = "";
    if (!hasStart) {
      t += "housekeeping: not triggered automatically. To run it at session start,\n";
      t += `  add to ${start.file} (see .ai/templates/scheduler/README.md):\n`;
      t += `  ${pasteLine(start, false)}\n`;
    }
    if (!hasEnd) {
      t += "session end: records of a finished session lapse only by checkout.busy_ttl. To mark\n";
      t += `  them ended when the session ends, add to ${end.file}:\n`;
      t += `  ${pasteLine(end, false)}\n`;
    }
    return { text: t, code: 0 };
  },
  notifyHookHint(project) {
    for (const f of [`${project}/.claude/settings.json`, `${project}/.claude/settings.local.json`]) {
      if (fsi.isFile(f) && fileHas(f, "jig-notify-hook")) return { text: "", code: 0 };
    }
    return { text: CLAUDE_NOTIFY_HINT, code: 0 };
  },
  checkHookHint(project) {
    const e = entryOf("claude", "check-on-edit");
    return connected(project, e) ? { text: "", code: 0 } : { text: checkHint(e), code: 0 };
  },
  instructionsFile: "CLAUDE.md",
};

/** Codex reads skills from `.codex/skills` and runs a skill as `$jig-<name>`: SKILL.md's `/jig-` is rewritten. */
function codexSkill(text: string): string {
  return text.replace(/^\/jig-/gm, "$$jig-").replace(/([ \t\v\f\r`])\/jig-/g, "$1$$jig-");
}

const codex: Adapter = {
  name: "codex",
  skillsDir: ".codex/skills",
  agentsDir: ".codex/agents",
  stageAgents(adapterSrc) {
    return stageAgentFiles(this.agentsDir, adapterSrc);
  },
  stageSkill(src) {
    return stageVerbatim(this.skillsDir, src, (rel, bytes) => (rel === "SKILL.md" ? Buffer.from(codexSkill(bytes.toString("latin1")), "latin1") : undefined));
  },
  installInstructions() {
    return "";
  },
  instructionsHint(project) {
    const agents = `${project}/AGENTS.md`;
    if (fsi.isFile(agents) && fileHas(agents, "jig-task")) return "";
    const head = fsi.isFile(agents)
      ? "instructions: AGENTS.md does not mention Jig, so Codex will not follow its workflow."
      : "instructions: AGENTS.md is missing, so Codex will not follow the Jig workflow.";
    return `${head}\n  Run $jig-init to merge the Jig section, or copy it — markers included — from\n  the marked part of .ai/templates/AGENTS.md into AGENTS.md.`;
  },
  sessionHookHint() {
    return { text: "housekeeping: Jig connects no session-start hook in Codex; use a scheduler\n  (see .ai/templates/scheduler/README.md).\n", code: 2 };
  },
  notifyHookHint() {
    return { text: "notify hook: Codex has no event for a session that waits for you\n", code: 2 };
  },
  checkHookHint(project) {
    const e = entryOf("codex", "check-on-edit");
    return connected(project, e) ? { text: "", code: 0 } : { text: checkHint(e), code: 0 };
  },
  instructionsFile: "AGENTS.md",
};

const KNOWN: Readonly<Record<string, Adapter>> = { claude, codex };

/** The adapter of that name, or undefined when this port does not have it. */
export function adapterNamed(name: string): Adapter | undefined {
  return Object.prototype.hasOwnProperty.call(KNOWN, name) ? KNOWN[name] : undefined;
}

/**
 * The reader-agent files the framework ships, as a project holds them (not project documents): every file of
 * `adapters/<name>/agents` of the framework this run reaches, under its adapter's agents directory, and every path the
 * manifest lists under one — a copy-mode project whose source is not on this machine still names what it was given.
 */
export function frameworkAgentFiles(ctx: Pick<JigCtx, "root" | "env" | "lib">): string[] {
  const out = new Set<string>();
  const known = Object.values(KNOWN);
  const dir = adaptersDir(ctx, ctx.lib);
  if (dir !== undefined) {
    for (const a of known) for (const f of a.stageAgents(`${dir}/${a.name}`)) out.add(f.rel);
  }
  for (const p of manifestPaths(ctx.root)) {
    if (known.some((a) => p.startsWith(`${a.agentsDir}/`))) out.add(p);
  }
  return [...out];
}
