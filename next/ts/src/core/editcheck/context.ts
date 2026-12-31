// The knowledge the edit hook hands the agent at the first edit of a file in a session
// (adr-20261217-the-edit-hook-hands-a-files-knowledge-once-a-session): the rows `jig context --no-task --files <file>` resolves for
// the file — the global documents, the documents that match it with the reason, the files those name as exemplars, the
// findings review made in it before — and
// only those the session was not handed yet. A session that works beside the route, with no `jig-task`, gets the project's
// written rules this way.
//
// The memory is one flat file in the checkout's gitignored `.ai/runtime/`, `context-on-edit`: a line per row handed,
// `<seconds since the epoch>\t<session key>\t<item key>`. The session key is the payload's `session_id`, and `/<agent_id>`
// after it when a subagent edits; without a session id there is nothing to remember the row under, so nothing is handed. The
// item key is the document's path for a `global:` or `matched:` row (ten files of one domain name one convention once),
// `exemplar:` and the path for an `exemplar:` row (which documents name it depends on the edited file), and the whole row for
// a `finding:`. Lines a day old are dropped when the file is written, so a session longer than a day (or one whose
// context was compacted) is handed the documents again, and at most CONTEXT_MAX_LINES of the newest stay. Two sessions that write
// at once may lose an update, which is a document handed twice.
//
// Nothing here is the checks' business and nothing here throws: any trouble is no context.

import type { JigCtx, Output } from "../context.ts";
import { statelessContext } from "../context/stateless.ts";
import type { StatelessOptions } from "../context/stateless.ts";
import { git } from "../exec.ts";
import { hookString } from "../hooks.ts";
import { paths } from "../os/paths.ts";
import type { PathRules } from "../os/paths.ts";
import { runtimeDir } from "../storage/checkout.ts";
import { isFile, makeDirs, readText, writeViaTemp } from "../storage/files.ts";

/** What the text of one hand-out keeps: Claude Code cuts a hook's text at 10000 characters, and Codex's budget is smaller. */
export const CONTEXT_MAX_CHARS = 6000;
/** How long a row handed stays handed: a day. */
export const CONTEXT_HOLD_SECONDS = 24 * 3600;
/** The most lines the memory keeps, the newest. */
export const CONTEXT_MAX_LINES = 5000;
/** The most files of one edit that are looked at. */
const MAX_FILES = 8;

const HEADER =
  "jig context-on-edit: the project's knowledge for the files you just edited, not named yet in this session. Read each document before you edit these files further: it holds rules this code must follow.";

/** What the hook may hand: the text, and the act of recording that its rows were handed (false when it could not be written). */
export interface Handout {
  readonly text: string;
  readonly record: () => boolean;
}

/** The file the memory is in. */
export function contextMemoryFile(ctx: Pick<JigCtx, "root">): string {
  return paths.join(runtimeDir(ctx), "context-on-edit");
}

/** A part of the session key that can sit between tabs in the memory: characters of an id, at most 200. */
const KEY_PART = /^[A-Za-z0-9._:-]{1,200}$/;

/** The key the session's memory is kept under: `session_id`, and `/<agent_id>` for a subagent; undefined when there is none or it is not safe to keep. */
export function sessionKeyOf(payload: string): string | undefined {
  const session = hookString(payload, "session_id");
  if (session === undefined || !KEY_PART.test(session)) return undefined;
  const agent = hookString(payload, "agent_id");
  if (agent === undefined) return session;
  return KEY_PART.test(agent) ? `${session}/${agent}` : undefined;
}

/**
 * The key a row of `jig context` is remembered under: the path of the document for `global:` and `matched:`, `exemplar:` and
 * the path for `exemplar:`, the whole row for `finding:`; undefined for any other row, and for one that holds a tab (it would break the memory's lines).
 */
export function itemKeyOf(row: string): string | undefined {
  if (row.includes("\t") || row.includes("\n")) return undefined;
  if (row.startsWith("finding:")) return row;
  const m = /^(global|matched|exemplar):\s+(.+)$/.exec(row);
  if (m === null) return undefined;
  const exemplar = m[1] === "exemplar";
  const text = m[2] as string;
  // An exemplar's path is any file name, so its reason is what follows the last "  (".
  const reason = exemplar ? text.lastIndexOf("  (") : text.indexOf("  (");
  const path = reason < 0 ? text : text.slice(0, reason);
  return exemplar ? `exemplar:${path}` : path;
}

/** Whether git ignores the file; false when git cannot say. */
export async function ignored(ctx: JigCtx, rel: string): Promise<boolean> {
  try {
    return (await git(ctx, ctx.root, ["check-ignore", "-q", "--", rel])).code === 0;
  } catch {
    return false;
  }
}

/** The path of an edited file in the project's own form (`/`, no drive spelling of its own), without a leading `./`; undefined for the project's root and for what lies outside it or under `.ai/`. */
export function projectRel(root: string, file: string, rules: PathRules = paths): string | undefined {
  const rel = rules.relTo(root, file);
  return rel === undefined || rel === "" || rel.startsWith(".ai/") ? undefined : rel;
}

/** The files of the edit the context is for: inside the project, not under `.ai/`, existing, not ignored — documentation too. As root-relative paths. */
async function wanted(ctx: JigCtx, files: readonly string[], rules: PathRules): Promise<string[]> {
  const out: string[] = [];
  for (const file of files.slice(0, MAX_FILES)) {
    const rel = projectRel(ctx.root, file, rules);
    if (rel === undefined || !isFile(file)) continue;
    if (await ignored(ctx, rel)) continue;
    out.push(rel);
  }
  return out;
}

/** The rows of `jig context --no-task --files <rel>`, in this process: none when it dies (a stub whose source is gone), its stderr dropped. */
async function rowsOf(ctx: JigCtx, rel: string): Promise<string[]> {
  let printed = "";
  const sink: Output = {
    out: (t) => {
      printed += t;
    },
    err: () => undefined,
  };
  const o: StatelessOptions = { task: "", noTask: true, filesArg: "", filesStdin: true, domainsArg: "", all: false, format: "list" };
  try {
    await statelessContext(ctx, o, () => Promise.resolve(rel), sink);
  } catch {
    return [];
  }
  return printed.split("\n").filter((l) => itemKeyOf(l) !== undefined);
}

/** A memory line as `[time, session, item]`; undefined for a line that is not whole. */
function parseLine(line: string): readonly [number, string, string] | undefined {
  const parts = line.split("\t");
  if (parts.length !== 3) return undefined;
  const at = Number(parts[0]);
  if (!Number.isInteger(at) || parts[1] === "" || parts[2] === "") return undefined;
  return [at, parts[1] as string, parts[2] as string];
}

/** The lines of the memory that still hold at `now`, oldest first. */
function live(ctx: JigCtx, now: number): Array<readonly [number, string, string]> {
  const out: Array<readonly [number, string, string]> = [];
  for (const line of (readText(contextMemoryFile(ctx)) ?? "").split("\n")) {
    const kept = parseLine(line);
    if (kept !== undefined && now - kept[0] < CONTEXT_HOLD_SECONDS) out.push(kept);
  }
  return out;
}

/**
 * What the session `session` is to be handed for the edited `files` (absolute) at `now`: the text, and the act of recording it;
 * undefined when there is nothing new for it. The rows that did not fit CONTEXT_MAX_CHARS are cut at a row and are not recorded,
 * so that the next edit brings them.
 */
export async function handOut(ctx: JigCtx, files: readonly string[], session: string, now: number, rules: PathRules = paths): Promise<Handout | undefined> {
  try {
    const seen = new Set(live(ctx, now).filter(([, s]) => s === session).map(([, , item]) => item));
    let text = `${HEADER}\n`;
    const handed: string[] = [];
    let full = false;
    for (const rel of await wanted(ctx, files, rules)) {
      if (full) break;
      let block = "";
      for (const row of await rowsOf(ctx, rel)) {
        const key = itemKeyOf(row) as string;
        if (seen.has(key)) continue;
        const add = `${block === "" ? `${rel}:\n` : ""}${row}\n`;
        if (text.length + block.length + add.length > CONTEXT_MAX_CHARS) {
          full = true;
          break;
        }
        block += add;
        seen.add(key);
        handed.push(key);
      }
      text += block;
    }
    if (handed.length === 0) return undefined;
    return { text, record: () => remember(ctx, session, handed, now) };
  } catch {
    return undefined;
  }
}

/** Put the rows into the memory under `session` at `now`, dropping what a day old is and keeping the newest CONTEXT_MAX_LINES. */
function remember(ctx: JigCtx, session: string, items: readonly string[], now: number): boolean {
  try {
    const kept = live(ctx, now).map(([at, s, item]) => `${at}\t${s}\t${item}`);
    for (const item of items) kept.push(`${now}\t${session}\t${item}`);
    if (!makeDirs(runtimeDir(ctx))) return false;
    return writeViaTemp(contextMemoryFile(ctx), `${kept.slice(-CONTEXT_MAX_LINES).join("\n")}\n`);
  } catch {
    return false;
  }
}

/** The stdout the runtime reads as context to show the model: Claude Code's and Codex's `PostToolUse` `additionalContext`. */
export function contextJson(text: string): string {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: text } });
}
