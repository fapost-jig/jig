// `jig task show <id>` (`task_show` of scripts/lib/task.sh): the task's state file as it is, then three derived lines
// that are never keys of it: where the human gate stands now (`_task_gate_state_v`), the last answer given at it
// (`_task_gate_answer_v`) and the last landing the person asked for (`landAsked`).

import type { JigCtx } from "../context.ts";
import { hashList, stdinHash } from "../git/hash.ts";
import { isFile, readBytes, readText } from "../storage/taskfiles.ts";
import { paths } from "../os/paths.ts";
import { requireTask, stateGet, usageError, workspaceDir } from "./read.ts";
import { taskUsage } from "./usage.ts";

/**
 * `_task_receipt_design_hash`: `-` without a design.md; else the hash of the `<file> <blob hash>` lines of design.md
 * (and, at T4, of spec.md and alternatives.md where they are).
 */
export async function designHash(ctx: JigCtx, id: string): Promise<string> {
  const dir = workspaceDir(ctx, id);
  if (!isFile(paths.join(dir, "design.md"))) return "-";
  const files = ["design.md"];
  if (stateGet(ctx, id, "class") === "T4") {
    for (const f of ["spec.md", "alternatives.md"]) if (isFile(paths.join(dir, f))) files.push(f);
  }
  const hashes = await hashList(ctx, dir, files);
  const lines = files.map((f, i) => `${f} ${hashes[i] ?? ""}`).join("\n");
  return stdinHash(ctx, `${lines}\n`);
}

/**
 * `_task_gate_state_v`: empty below T3 or without a design; `waiting` until a human approved or answered the design as
 * it is now; `approved`/`answered` while the design is the one pinned; `changed` when an approved design was rewritten.
 */
export async function gateState(ctx: JigCtx, id: string): Promise<string> {
  const cls = stateGet(ctx, id, "class");
  if (cls !== "T3" && cls !== "T4") return "";
  const design = await designHash(ctx, id);
  if (design === "-") return "";
  const gate = stateGet(ctx, id, "gate");
  if (gate !== "approved" && gate !== "answered") return "waiting";
  if (stateGet(ctx, id, "gate_design") === design) return gate;
  return gate === "answered" ? "waiting" : "changed";
}

/** `read -r a b c d` with IFS a tab: leading and trailing tabs dropped, runs of tabs one separator, the rest in `d`. */
export function readTabFields(line: string, n: number): string[] {
  let rest = line.replace(/^\t+/, "");
  const out: string[] = [];
  for (let i = 0; i < n - 1; i++) {
    const m = /\t+/.exec(rest);
    if (m === null) {
      out.push(rest);
      rest = "";
      continue;
    }
    out.push(rest.slice(0, m.index));
    rest = rest.slice(m.index + m[0].length);
  }
  out.push(rest.replace(/\t+$/, ""));
  return out;
}

/** `_task_gate_answer_v`: the last non-empty line of the task's `gate-answers`, as `{at, design, by, text}`. */
export function gateAnswer(ctx: JigCtx, id: string): { at: string; design: string; by: string; text: string } {
  const file = readText(paths.join(workspaceDir(ctx, id), "gate-answers"));
  let last = "";
  if (file !== undefined) for (const l of file.split("\n")) if (l !== "") last = l;
  if (last === "") return { at: "", design: "", by: "", text: "" };
  const [at = "", design = "", by = "", t = ""] = readTabFields(last, 4);
  return { at, design, by, text: t };
}

/** The last landing the person asked for (`jig task land --asked`), from the task's `land-asked`, as `{at, text}`. */
export function landAsked(ctx: JigCtx, id: string): { at: string; text: string } {
  const last = (readText(paths.join(workspaceDir(ctx, id), "land-asked")) ?? "").split("\n").filter((l) => l !== "").pop();
  if (last === undefined) return { at: "", text: "" };
  const [at = "", , , text = ""] = readTabFields(last, 4);
  return { at, text };
}

/** `jig task show <id>`: the state's bytes, then the derived lines. */
export async function taskShow(ctx: JigCtx, args: readonly string[], out: (b: Uint8Array) => void, err: (t: string) => void): Promise<void> {
  if (args.length !== 1) throw usageError(taskUsage("show") as string);
  const id = args[0] as string;
  const dir = requireTask(ctx, id, "task show");
  out(readBytes(paths.join(dir, "state")) ?? Buffer.alloc(0));
  let tail = "";
  const gs = await gateState(ctx, id);
  if (gs !== "") tail += `gate_state: ${gs}\n`;
  const ga = gateAnswer(ctx, id);
  if (ga.at !== "") tail += `gate_answer: ${ga.at} ${ga.text}\n`;
  const la = landAsked(ctx, id);
  if (la.at !== "") tail += `land_asked: ${la.at} ${la.text}\n`;
  if (tail !== "") out(Buffer.from(tail, "utf8"));
}
