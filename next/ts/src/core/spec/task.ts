// What `jig spec` reads of a task's workspace beside the spec's own files (scripts/lib/spec.sh: spec_task_dir,
// spec_task_state; common.sh: jig_spec_link): read only, as byte strings.

import { paths } from "../os/paths.ts";
import { isFile, readByteString } from "../storage/spec.ts";
import { EM, SP } from "./awk.ts";
import { AI_DIR, validId } from "./project.ts";
import { awkLines } from "./roadmap.ts";

/** `spec_task_dir <task-id>`: the workspace of a task in this checkout, or undefined for an id that breaks the grammar. */
export function taskDirOf(root: string, tid: string): string | undefined {
  return validId(tid) ? paths.join(root, AI_DIR, "workspace", "tasks", tid) : undefined;
}

const LEAD_SP = new RegExp(`^${SP}+`);

/**
 * `spec_task_state <task-dir> <key>` (a sed substitution that strips the key and the spaces after it, then `head -n 1`):
 * what follows the key on its first line, its leading spaces dropped and its trailing ones kept; "" when there is none.
 */
export function taskState(tdir: string, key: string): string {
  const file = paths.join(tdir, "state");
  if (!isFile(file)) return "";
  const text = readByteString(file);
  if (text === undefined) return "";
  const head = `${key}:`;
  for (const line of awkLines(text)) {
    if (line.startsWith(head)) return line.slice(head.length).replace(LEAD_SP, "");
  }
  return "";
}

const LINK_LINE = new RegExp(`^Spec: \\.ai/specs/([A-Za-z0-9._-]+)/(${SP}+(?:${EM}|-|--)${SP}+Phase${SP}+[0-9]+)?${SP}*$`);

/** The answer of `jig_spec_link`: the spec a task.md links to ("" for none), or `conflict` (exit 2). */
export type TaskLink = { readonly kind: "link"; readonly id: string } | { readonly kind: "conflict" };

/**
 * `jig_spec_link_v` over the bytes of a task.md (undefined: it cannot be read, which is exit 2 as well): a whole
 * `Spec: .ai/specs/<id>/` line, optionally followed by a dash and `Phase <n>`; an id with a leading dot or dash links
 * to nothing, and two different ids conflict.
 */
export function taskLink(text: string | undefined): TaskLink {
  if (text === undefined) return { kind: "conflict" };
  let found = "";
  let conflict = false;
  for (const line of awkLines(text)) {
    if (!line.startsWith("Spec: ")) continue;
    const m = LINK_LINE.exec(line);
    if (m === null) continue;
    const id = m[1] as string;
    if (id.startsWith(".") || id.startsWith("-")) continue;
    if (found === "") found = id;
    else if (found !== id) conflict = true;
  }
  return conflict ? { kind: "conflict" } : { kind: "link", id: found };
}
