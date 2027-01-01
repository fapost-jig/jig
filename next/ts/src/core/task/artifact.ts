// `jig task artifact write|append|read <id> <kind>` (`task_artifact`, `_task_artifact_read`, `_task_artifact_read_json`
// of scripts/lib/task.sh): a task's documents written and read through Jig, so nothing but Jig needs to know where the
// workspace physically is (ADR-0029). A write is atomic, takes a closed vocabulary of kinds, refuses an empty input
// and refreshes the task's `updated_at`; a read passes the one check every reader of an artifact passes.

import { today } from "../clock.ts";
import { changeTask, warnTo } from "../storage/taskchange.ts";
import type { JigCtx } from "../context.ts";
import { JigError, die } from "../errors.ts";
import { jsonIntOrNull, jsonQuote, jsonStrOrNull } from "../json.ts";
import { paths } from "../os/paths.ts";
import { relpath } from "../install/init.ts";
import { validTaskId } from "../storage/state-read.ts";
import { exists, fileSize, isFile, isReadableFile, isSymlink, readBytes, readText } from "../storage/taskfiles.ts";
import { ARTIFACT_KINDS, artifactStat, locateArtifact } from "./artifacts.ts";
import { stateGet, usageError } from "./read.ts";
import { taskUsage } from "./usage.ts";
import { workspaceRoot } from "./workspace.ts";
import { recordChanged, touched } from "./written.ts";

/** `_task_artifact_writable_kind`. */
function writableKind(kind: string): boolean {
  return (ARTIFACT_KINDS as readonly string[]).includes(kind);
}

function unknownKind(kind: string): string {
  return `task artifact: unknown kind: ${kind} (one of: ${ARTIFACT_KINDS.join(" ")})`;
}

/** The usage refusal of `task artifact`, with the code a `--json` reader acts on. */
function usage(code: "failed" | "usage"): JigError {
  const text = (taskUsage("artifact") as string).replace(/\n+$/, "");
  return code === "usage" ? new JigError("usage", text) : usageError(text);
}

/**
 * `_task_gate_questions_v`, counted: the number of questions of design.md's `## Gate questions` section, or undefined
 * when the design has no such section. A line in a fenced code block is no heading and no question.
 */
export function gateQuestionCount(text: string): number | undefined {
  if (!text.includes("## Gate questions")) return undefined;
  const lines = text.split("\n");
  let fence = false;
  let inside = false;
  let found = false;
  let n = 0;
  for (const raw of lines) {
    const line = raw.replace(/\r$/, "").replace(/^\s+/, "").replace(/\s+$/, "");
    if (line.startsWith("```") || line.startsWith("~~~")) {
      fence = !fence;
      continue;
    }
    if (fence) continue;
    if (!inside) {
      if (line === "## Gate questions") {
        inside = true;
        found = true;
      }
      continue;
    }
    if (line.startsWith("## ") || line === "##") break;
    if (line.startsWith("### ")) n++;
  }
  return found ? n : undefined;
}

/** `_task_gate_questions_warn <id>`: a warning for a T3/T4 design with no gate questions section. */
function gateQuestionsWarn(id: string, root: string, err: (t: string) => void): void {
  const file = paths.join(root, "design.md");
  const n = isFile(file) ? gateQuestionCount(readText(file) ?? "") : undefined;
  if (n === undefined) {
    err(
      `jig: warning: task artifact: ${id}'s design.md has no \`## Gate questions\` section; the human at the gate answers it (every question only the human can answer, or one line saying there are none)\n`,
    );
  }
}

/** `_task_artifact_read <as_json> <id> <kind>`: the document as it is, or as JSON data. */
async function read(ctx: JigCtx, asJson: boolean, id: string, kind: string, err: (t: string) => void): Promise<Uint8Array | string> {
  if (!validTaskId(id)) throw new JigError("usage", `task artifact: invalid task id: ${id}`);
  if (!writableKind(kind)) throw new JigError("usage", unknownKind(kind));
  const root = await workspaceRoot(ctx, id, "task artifact", err);
  const l = locateArtifact(root, kind);
  if (l.state === "missing") throw new JigError("not-found", `task artifact: ${id} has no ${kind}`);
  if (l.state !== "present" && l.state !== "empty") throw die(`task artifact: ${kind} of ${id} is unavailable (${l.reason})`);
  const bytes = readBytes(l.path);
  if (!asJson) {
    if (bytes === undefined) throw die(`task artifact: cannot read ${kind} of ${id}`);
    return bytes;
  }
  const s = artifactStat(l.path);
  if (bytes === undefined) throw die(`task artifact: cannot read ${kind} of ${id}`);
  const content = bytes.toString("utf8");
  return (
    `{"task":${jsonQuote(id)},"kind":"${kind}",` +
    `"updated_at":${jsonStrOrNull(s.at ?? "")},` +
    `"bytes":${jsonIntOrNull(s.bytes === undefined ? "" : String(s.bytes))},` +
    `"content":${jsonQuote(content)}}\n`
  );
}

/** `_task_artifact_read_json <args...>`: the producer of `task artifact … --json`; `--json` goes with `read` only. */
export async function taskArtifactJson(project: () => Promise<JigCtx>, args: readonly string[], err: (t: string) => void): Promise<string> {
  const rest = args.filter((a) => a !== "--json");
  const ctx = await project();
  if (rest[0] !== "read") throw new JigError("usage", "task artifact: --json goes with read only");
  const r = rest.slice(1);
  if (r.length !== 2) throw usage("usage");
  if (`${r[0] as string}${r[1] as string}`.startsWith("-")) throw usage("usage");
  return (await read(ctx, true, r[0] as string, r[1] as string, err)) as string;
}

export interface ArtifactRun {
  readonly project: () => Promise<JigCtx>;
  readonly cwd: string;
  readonly stdin: () => Promise<Uint8Array>;
  readonly out: (b: Uint8Array) => void;
  readonly err: (t: string) => void;
  /** Set by a command that has already written something: a busy task does not refuse the document (storage/taskchange.ts). */
  readonly goesOn?: boolean;
}

/** `jig task artifact write|append|read <id> <kind> [--from <file>|-]`, the text form. */
export async function taskArtifact(r: ArtifactRun, args: readonly string[]): Promise<void> {
  const ctx = await r.project();
  if (args.length < 1) throw usage("failed");
  const mode = args[0] as string;
  const rest = args.slice(1);
  if (mode === "read") {
    if (rest.length !== 2) throw usage("failed");
    if (`${rest[0] as string}${rest[1] as string}`.startsWith("-")) throw usage("failed");
    r.out((await read(ctx, false, rest[0] as string, rest[1] as string, r.err)) as Uint8Array);
    return;
  }
  if (mode !== "write" && mode !== "append") throw usage("failed");
  if (rest.length < 2) throw usage("failed");
  const id = rest[0] as string;
  const kind = rest[1] as string;
  let from = "";
  let seen = false;
  for (let i = 2; i < rest.length; ) {
    const a = rest[i] as string;
    if (a !== "--from") throw die(`task artifact: unknown argument: ${a}`);
    if (rest.length - i < 2) throw die("task artifact: --from requires a value");
    if (seen) throw die("task artifact: duplicate --from");
    seen = true;
    from = rest[i + 1] as string;
    i += 2;
  }
  if (!writableKind(kind)) throw die(unknownKind(kind));
  // Validated before the workspace is touched, so an unreadable source never gets as far as the temporary file.
  const src = from !== "" && from !== "-" ? paths.resolve(r.cwd, from) : "";
  if (src !== "") {
    if (!exists(src)) throw die(`task artifact: --from: no such file: ${from}`);
    if (!isFile(src)) throw die(`task artifact: --from: not a regular file: ${from}`);
    if (!isReadableFile(src)) throw die(`task artifact: --from: file not readable: ${from}`);
  }
  const root = await workspaceRoot(ctx, id, "task artifact", r.err);
  const dest = `${root}/${kind}.md`;
  // A link is refused rather than resolved: whoever put it there says what happens to it.
  if (isSymlink(dest)) throw die(`task artifact: ${kind}.md is a link; remove it first if this document should live in the workspace`);
  // The new content is captured whole first; an empty capture is refused rather than written.
  let body: Uint8Array;
  if (src === "") body = await r.stdin();
  else {
    const b = readBytes(src);
    if (b === undefined) throw die(`task artifact: --from: file not readable: ${from}`);
    body = b;
  }
  if (body.length === 0) throw die(`task artifact: refusing to write an empty ${kind}: nothing on the input`);
  const day = today(ctx.clock);
  // The document and the state's `updated_at` in one entry: an append is made to the document as it is then.
  const refuse = r.goesOn === true ? undefined : `task artifact ${mode}`;
  const touch = changeTask(ctx, id, { refuse, warn: warnTo(r.err) }, (e) => {
    let next = body;
    if (mode === "append" && (fileSize(dest) ?? 0) > 0) {
      const old = readBytes(dest) ?? Buffer.alloc(0);
      // A document that does not end in a newline would otherwise run into the one appended after it.
      const sep = old.length > 0 && old[old.length - 1] !== 0x0a ? Buffer.from("\n") : Buffer.alloc(0);
      next = Buffer.concat([old, sep, next]);
    }
    e.put(`${kind}.md`, next);
    const state = e.read("state");
    if (state !== undefined) e.put("state", touched(state, day));
    return state !== undefined;
  });
  if (touch) recordChanged(ctx, r.err);
  // A design at a human gate says what it asks: a warning, not a refusal, for one that does not.
  if (kind === "design" && mode === "write") {
    const cls = stateGet(ctx, id, "class");
    if (cls === "T3" || cls === "T4") gateQuestionsWarn(id, root, r.err);
  }
  // An absolute path when the workspace is borrowed: it is in another worktree (ADR-0029).
  r.out(Buffer.from(`${relpath(dest, ctx.root)}\n`));
}
