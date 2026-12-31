// The lines of templates/gitignore and templates/gitattributes a project lacks. `jig init` appends them; `jig upgrade` only
// names them, because with no record a line that was never there cannot be told from one a person removed
// (domains/install). Whether a line is needed is git's answer, asked about a path under its rule.

import type { JigCtx } from "../context.ts";
import { git, text } from "../exec.ts";
import type { ExecResult } from "../exec.ts";
import * as fsi from "../storage/install.ts";

type ProjectFile = ".gitignore" | ".gitattributes";

export interface ProjectLine {
  readonly file: ProjectFile;
  /** The template's line. */
  readonly line: string;
  /** A path the line is there for. */
  readonly probe: string;
  /** Asked for only when this adapter is on. */
  readonly adapter?: string;
}

export const PROJECT_LINES: readonly ProjectLine[] = [
  { file: ".gitignore", line: ".ai/workspace", probe: ".ai/workspace/x" },
  { file: ".gitignore", line: ".ai/runtime", probe: ".ai/runtime/x" },
  { file: ".gitignore", line: ".ai/config.local.yaml", probe: ".ai/config.local.yaml" },
  { file: ".gitignore", line: ".claude/worktrees/", probe: ".claude/worktrees/x", adapter: "claude" },
  { file: ".gitattributes", line: ".ai/manifest text eol=lf", probe: ".ai/manifest" },
  { file: ".gitattributes", line: ".ai/scripts/** text eol=lf", probe: ".ai/scripts/x" },
  { file: ".gitattributes", line: ".ai/profiles/** text eol=lf", probe: ".ai/profiles/x" },
  { file: ".gitattributes", line: ".ai/templates/** text eol=lf", probe: ".ai/templates/x" },
  { file: ".gitattributes", line: ".claude/skills/** text eol=lf", probe: ".claude/skills/x", adapter: "claude" },
  { file: ".gitattributes", line: ".codex/skills/** text eol=lf", probe: ".codex/skills/x", adapter: "codex" },
];

/** Template lines `upgrade` leaves unnamed, each with why. */
export const UNNAMED_LINES: Readonly<Record<string, string>> = {
  "*.log": "general hygiene: nothing Jig or a runtime writes into the project depends on it",
};

/** The lines of a file without their line ends, CRLF included. */
function fileLines(t: string): string[] {
  const parts = t.split("\n").map((l) => l.replace(/\r$/, ""));
  if (parts[parts.length - 1] === "") parts.pop();
  return parts;
}

/**
 * What `jig init` appends to a file holding `current` so that it has every line of `template`; "" when it has them all.
 * Appended, never rewritten, so the file's bytes stay. The line ends are the file's own, and a last line with no line end
 * gets one before the first added line.
 */
export function linesToAppend(current: string, template: string): string {
  const has = new Set(fileLines(current));
  const missing: string[] = [];
  for (const line of fileLines(template)) {
    if (line === "" || line.startsWith("#") || has.has(line)) continue;
    has.add(line);
    missing.push(line);
  }
  if (missing.length === 0) return "";
  const eol = current.includes("\r\n") ? "\r\n" : "\n";
  const before = current === "" || current.endsWith("\n") ? "" : eol;
  return before + missing.map((l) => `${l}${eol}`).join("");
}

export interface LineAnswers {
  /** By probe: whether git ignores it; a probe git did not answer is absent. */
  readonly ignored: ReadonlyMap<string, boolean>;
  /** By probe: its `text` and `eol` attributes; a probe git did not answer is absent. */
  readonly attributes: ReadonlyMap<string, { readonly text: string; readonly eol: string }>;
}

export interface LineFacts extends LineAnswers {
  readonly ignoreText: string;
  readonly attributesText: string;
  readonly adapters: readonly string[];
  /** Link mode: Jig's files are links there, which no attribute touches. */
  readonly link: boolean;
}

export interface MissingLines {
  readonly ignore: readonly string[];
  readonly attributes: readonly string[];
}

/** A rule as a person may have written it: a `.gitignore` one with or without its outer slashes, an attribute one with any spacing. */
function ruleOf(file: ProjectFile, line: string): string {
  return file === ".gitignore" ? line.trim().replace(/^\//, "").replace(/\/$/, "") : line.trim().replace(/\s+/g, " ");
}

/** The rules a file speaks of, commented out or negated ones included: each is the person's answer about that line. */
function answered(file: ProjectFile, t: string): Set<string> {
  return new Set(fileLines(t).map((l) => ruleOf(file, l.replace(/^[#!\s]+/, ""))));
}

/** The template lines the project lacks: git does not cover the path, and the file says nothing of the line. */
export function missingLines(f: LineFacts): MissingLines {
  const spoken = { ".gitignore": answered(".gitignore", f.ignoreText), ".gitattributes": answered(".gitattributes", f.attributesText) };
  const uncovered = (r: ProjectLine): boolean => {
    if (r.file === ".gitignore") return f.ignored.get(r.probe) === false;
    const a = f.attributes.get(r.probe);
    return !f.link && a !== undefined && a.eol !== "lf" && a.text !== "unset";
  };
  const of = (file: ProjectFile): string[] =>
    PROJECT_LINES.filter((r) => r.file === file && (r.adapter === undefined || f.adapters.includes(r.adapter)) && uncovered(r) && !spoken[file].has(ruleOf(file, r.line))).map((r) => r.line);
  return { ignore: of(".gitignore"), attributes: of(".gitattributes") };
}

const nul = (words: readonly string[]): string => words.map((w) => `${w}\0`).join("");

async function askIgnored(ctx: JigCtx, probes: readonly string[]): Promise<Map<string, boolean>> {
  // `--no-index`: a tracked path is otherwise never "ignored". 0 is some ignored, 1 none; anything else is no answer.
  const ask = (ps: readonly string[]): Promise<ExecResult> => git(ctx, ctx.root, ["check-ignore", "--no-index", "-z", "--stdin"], { input: nul(ps) });
  const answers = new Map<string, boolean>();
  const take = (ps: readonly string[], r: ExecResult): boolean => {
    if (r.code !== 0 && r.code !== 1) return false;
    const out = new Set(text(r.stdout).split("\0"));
    for (const p of ps) answers.set(p, out.has(p));
    return true;
  };
  if (take(probes, await ask(probes))) return answers;
  // One path git cannot look up (a symbolic link on its way) fails the whole batch: ask each, and lose only that one.
  for (const p of probes) take([p], await ask([p]));
  return answers;
}

async function askAttributes(ctx: JigCtx, probes: readonly string[]): Promise<Map<string, { text: string; eol: string }>> {
  const answers = new Map<string, { text: string; eol: string }>();
  const r = await git(ctx, ctx.root, ["check-attr", "-z", "--stdin", "text", "eol"], { input: nul(probes) });
  if (r.code !== 0) return answers;
  const words = text(r.stdout).split("\0");
  for (let i = 0; i + 2 < words.length; i += 3) {
    const [path, name, value] = [words[i] as string, words[i + 1] as string, words[i + 2] as string];
    const a = answers.get(path) ?? { text: "unspecified", eol: "unspecified" };
    if (name === "text") a.text = value;
    else a.eol = value;
    answers.set(path, a);
  }
  return answers;
}

/** The template lines the project at `ctx.root` lacks, as git answers there now. Never fails over git's answer. */
export async function missingProjectLines(ctx: JigCtx, o: { readonly adapters: readonly string[]; readonly link: boolean }): Promise<MissingLines> {
  const probes = (file: ProjectFile): string[] =>
    PROJECT_LINES.filter((r) => r.file === file && (r.adapter === undefined || o.adapters.includes(r.adapter))).map((r) => r.probe);
  return missingLines({
    ignored: await askIgnored(ctx, probes(".gitignore")),
    attributes: o.link ? new Map() : await askAttributes(ctx, probes(".gitattributes")),
    ignoreText: fsi.readText(`${ctx.root}/.gitignore`) ?? "",
    attributesText: fsi.readText(`${ctx.root}/.gitattributes`) ?? "",
    adapters: o.adapters,
    link: o.link,
  });
}

const KEEP = "To keep a line out, leave it commented (`# <line>`); the upgrade then stops naming it.";

const quoted = (lines: readonly string[]): string => lines.map((l) => `\`${l}\``).join(", ");

/** The items of the upgrade's manual steps: its commit message, its pull request and `manual_steps` of `--json`. */
export function lineSteps(m: MissingLines): string[] {
  const without = (lines: readonly string[]): string => (lines.length === 1 ? "Without it" : "Without them");
  const out: string[] = [];
  if (m.ignore.length > 0) {
    out.push(`- Add to .gitignore: ${quoted(m.ignore)}. ${without(m.ignore)} git shows what Jig or your agent's runtime writes there as new files, and \`git add -A\` commits it. ${KEEP}`);
  }
  if (m.attributes.length > 0) {
    out.push(`- Add to .gitattributes: ${quoted(m.attributes)}. ${without(m.attributes)} Git on Windows can check Jig's files out with CRLF, and its scripts do not run. ${KEEP}`);
  }
  return out;
}

/** The notes at the end of a real run, one per file that lacks a line. */
export function lineNotes(m: MissingLines): string[] {
  const out: string[] = [];
  if (m.ignore.length > 0) {
    out.push(`.gitignore does not cover ${m.ignore.length} path(s) Jig or your agent's runtime writes, so git can commit them: ${m.ignore.join(", ")}`);
  }
  if (m.attributes.length > 0) {
    out.push(`.gitattributes does not pin ${m.attributes.length} of Jig's paths to LF, so Git on Windows can check them out with CRLF: ${m.attributes.join("; ")}`);
  }
  return out;
}

export const LINE_HINT = "add the line(s) yourself; to keep one out, leave it commented (`# <line>`) and the upgrade stops naming it";
