// Who signed a review receipt, and whether that is where the task's change was written: the check behind "a review is a fresh
// reader's" (jig-review §1, review-receipt-not-by-author). The receipt names the session that signed it (`review_session`) and
// the moment (`signed_at`); the answer is read, lazily and only at a gate, from that session's Claude Code transcripts, which
// `core/metrics/transcripts.ts` knows how to find. A subagent has the session id of its parent, so the session id alone cannot
// tell a reader from the author: the transcript file does (the main thread's, or one subagent's).
//
//   signer   the transcript holding a tool_result that prints the receipt's own `signed_at: <value>` line AND whose tool_use_id
//            is a Bash tool_use of a signing command (`task receipt <id> … --stage …`, no `--fixes`/`--evidence`) of the same
//            transcript: an author's re-sign over a fix prints the carried line too, but its command has no `--stage`, and a
//            `cat` of the receipt is no signing call. Of several, the latest call not after `signed_at` + a margin. Failing
//            that (the output was piped away), the latest signing command within a short window around `signed_at`. A
//            signature in no transcript (a person's `!` command) is not known: an older signature is never named for a newer
//            receipt
//   authors  the transcripts with an edit of a file of the task's change, or a mark of the implement stage, and the ancestors of
//            each subagent among them (the transcript holding the tool_use that started it), to a fixed point: a coordinator that
//            started an implementing subagent has read its report. An author subagent whose parent cannot be found leaves the
//            answer not known when the signer is not otherwise an author
//
// Nothing here throws, and only positive evidence is a verdict: what cannot be found is "not known", with why.

import type { Ctx } from "../context.ts";
import { blocks, configDir, discover, isObj, parse, toolUseIdOfMeta } from "../metrics/transcripts.ts";
import { isFile, physicalDir, readText } from "../storage/files.ts";
import { validTaskId } from "../storage/state-read.ts";
import { mtimeMs } from "../storage/taskfiles.ts";
import { paths } from "../os/paths.ts";

export interface ReviewerQuery {
  readonly task: string;
  /** The `review_session` line of the receipt: `claude-code <id>`, or `-`/empty when there is none. */
  readonly session: string;
  /** The `signed_at` line of the receipt (UTC), or empty. */
  readonly signedAt: string;
  /** The task's `created_at` day: older transcripts are not read. */
  readonly createdDay: string;
  /** The checkout that holds the task's branch and the paths of the task's own change, relative to it. */
  readonly dir: string;
  readonly files: readonly string[];
}

export type Reviewer =
  | { readonly known: false; readonly why: string }
  | { readonly known: true; readonly author: boolean; readonly where: string };

/** The margin after `signed_at` within which the signing command may have been written: the receipt prints after it runs. */
const MARGIN_MS = 5000;
/** How long before `signed_at` the signing command may have been written: a permission prompt's wait. */
const BEFORE_MS = 120_000;
const DAY_MS = 86_400_000;
const EDITING = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

interface Transcript {
  readonly file: string;
  /** "main thread", or `subagent <type> (agent-<id>)`. */
  readonly where: string;
  readonly toolUseId: string | undefined;
  readonly ids: Set<string>;
  /** The time of the latest signing command within the window around `signed_at`, in ms. */
  signedAt: number | undefined;
  /** The time of the latest signing call (not after `signed_at` + margin) whose own tool_result printed the `signed_at` line, in ms. */
  printedAt: number | undefined;
  /** The signing tool_use ids of this transcript, with their times (-Infinity without one). */
  readonly signing: Map<string, number>;
  /** The tool_use ids whose tool_result printed the receipt's `signed_at` line. */
  readonly printed: Set<string>;
  author: boolean;
}

/** A path made comparable: entered through `fromOs`, then the physical directory and the file name (a path may cross a symlink). */
function comparable(raw: string): string {
  const p = paths.fromOs(raw);
  if (!paths.isAbsolute(p)) return p;
  const dir = physicalDir(paths.dirname(p));
  return dir === undefined ? p : paths.join(dir, paths.basename(p));
}

function editedPath(name: string, input: Record<string, unknown>): string | undefined {
  const p = name === "NotebookEdit" ? input["notebook_path"] : input["file_path"];
  return typeof p === "string" && p !== "" ? p : undefined;
}

/** The text of a tool_result block: a string, or an array of `{type: "text", text}` blocks. */
function resultText(b: Record<string, unknown>): string {
  const c = b["content"];
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return "";
  return c.map((x) => (isObj(x) && typeof x["text"] === "string" ? x["text"] : "")).join("\n");
}

function scan(t: Transcript, text: string, q: ReviewerQuery, changed: readonly string[], signedMs: number): void {
  // `task receipt <id>`, the id bare or quoted, then a `--stage` somewhere after.
  const signing = new RegExp(`task receipt\\s+["']?${q.task.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']?(?![A-Za-z0-9._-])`);
  const implement = `autopilot ${q.task} stage implement`;
  const printed = `signed_at: ${q.signedAt}`;
  const id = (b: Record<string, unknown>, key: string): string => (typeof b[key] === "string" ? (b[key] as string) : "");
  for (const raw of text.split("\n")) {
    const isUse = raw.includes('"tool_use"');
    const isResult = raw.includes('"tool_result"');
    if (!isUse && !isResult) continue;
    const line = parse(raw);
    if (line === undefined) continue;
    const at = typeof line["timestamp"] === "string" ? Date.parse(line["timestamp"]) : Number.NaN;
    for (const b of blocks(line)) {
      if (b["type"] === "tool_result") {
        if (resultText(b).split(/\r?\n/).some((l) => l.trim() === printed)) t.printed.add(id(b, "tool_use_id"));
        continue;
      }
      if (b["type"] !== "tool_use") continue;
      if (typeof b["id"] === "string") t.ids.add(b["id"]);
      const input = b["input"];
      if (!isObj(input) || typeof b["name"] !== "string") continue;
      if (b["name"] === "Bash" && typeof input["command"] === "string") {
        const command = input["command"];
        if (command.includes(implement)) t.author = true;
        if (signing.test(command) && command.includes("--stage") && !command.includes("--fixes") && !command.includes("--evidence")) {
          t.signing.set(id(b, "id"), Number.isFinite(at) ? at : Number.NEGATIVE_INFINITY);
          if (Number.isFinite(at) && at >= signedMs - BEFORE_MS && at <= signedMs + MARGIN_MS && (t.signedAt === undefined || at > t.signedAt)) t.signedAt = at;
        }
      } else if (EDITING.has(b["name"])) {
        const p = editedPath(b["name"], input);
        if (p !== undefined && changed.some((c) => paths.same(c, comparable(p)))) t.author = true;
      }
    }
  }
}

/** Where the receipt of `q` was signed and whether that transcript, or an ancestor of one, wrote the change. Never throws. */
export function attributeReview(ctx: Pick<Ctx, "env">, q: ReviewerQuery): Reviewer {
  const unknown = (why: string): Reviewer => ({ known: false, why });
  try {
    const m = /^claude-code (\S+)$/.exec(q.session.trim());
    if (m === null) return unknown(q.session.trim() === "" ? "the receipt names no session" : "the receipt was signed outside Claude Code");
    const session = m[1] as string;
    if (!validTaskId(session)) return unknown("the receipt names no valid session");
    const signedMs = Date.parse(q.signedAt);
    if (!Number.isFinite(signedMs)) return unknown("the receipt has no time of signing");
    const base = configDir(ctx.env);
    if (base === undefined) return unknown("no Claude Code configuration directory");
    const found = discover(base, session);
    if (found.mains.length === 0 && found.subs.length === 0) return unknown(`no transcripts of session ${session}`);

    const since = Date.parse(q.createdDay);
    const fromMs = Number.isFinite(since) ? since - DAY_MS : 0;
    const root = physicalDir(q.dir) ?? q.dir;
    const changed = q.files.map((f) => comparable(paths.join(root, f)));
    const all: Transcript[] = [];
    const load = (file: string, where: string, toolUseId: string | undefined): void => {
      if ((mtimeMs(file) ?? 0) < fromMs || !isFile(file)) return;
      const t: Transcript = { file, where, toolUseId, ids: new Set(), signedAt: undefined, printedAt: undefined, signing: new Map(), printed: new Set(), author: false };
      scan(t, readText(file) ?? "", q, changed, signedMs);
      for (const id of t.printed) {
        const at = t.signing.get(id);
        if (at !== undefined && at <= signedMs + MARGIN_MS && (t.printedAt === undefined || at > t.printedAt)) t.printedAt = at;
      }
      all.push(t);
    };
    for (const f of found.mains) load(f, "main thread", undefined);
    for (const s of found.subs) {
      const id = paths.basename(s.file).replace(/^agent-/, "").replace(/\.jsonl$/, "");
      const meta = parse(readText(s.meta) ?? "");
      const type = meta !== undefined && typeof meta["agentType"] === "string" && meta["agentType"] !== "" ? meta["agentType"] : "agent";
      load(s.file, `subagent ${type} (agent-${id})`, toolUseIdOfMeta(s.meta));
    }

    // The signer: the transcript whose signing call printed the receipt (the latest call), else the latest signing command near `signed_at`.
    let signer: Transcript | undefined;
    for (const t of all) if (t.printedAt !== undefined && (signer === undefined || t.printedAt > (signer.printedAt as number))) signer = t;
    if (signer === undefined) for (const t of all) if (t.signedAt !== undefined && (signer === undefined || t.signedAt > (signer.signedAt as number))) signer = t;
    if (signer === undefined) return unknown("no transcript of the session holds the signing command");

    // The ancestors of an author: the transcript holding the tool_use that started it, to a fixed point.
    const authors = new Set(all.filter((t) => t.author));
    let orphan = false;
    for (let grew = true; grew; ) {
      grew = false;
      for (const a of [...authors]) {
        if (a.toolUseId === undefined) {
          if (a.where !== "main thread") orphan = true;
          continue;
        }
        const id = a.toolUseId;
        const parent = all.find((t) => t !== a && t.ids.has(id));
        if (parent === undefined) orphan = true;
        else if (!authors.has(parent)) {
          authors.add(parent);
          grew = true;
        }
      }
    }
    if (authors.has(signer)) return { known: true, author: true, where: signer.where };
    // A chain that breaks may have led to the signer: without positive evidence of it, the answer is not known.
    if (orphan) return unknown("a writing subagent's parent cannot be found");
    return { known: true, author: false, where: signer.where };
  } catch (e) {
    return unknown(e instanceof Error ? (e.message.split("\n")[0] ?? "error") : "error");
  }
}
