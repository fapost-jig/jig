// The readers of files beside the queue that `jig queue next` decides by: a brief's goal (`jig_task_goal_v`,
// `jig_task_has_goal`), a roadmap's `Epic:` line (`jig_spec_epic`), a run's journal and the housekeeping log
// (`hklog_last_run_lines`, `hklog_ids_in`). Pure functions over the text of the files.

import { lines, trim } from "../storage/flat.ts";

const SPACE = "[ \\t\\n\\v\\f\\r]";
const GOAL_HEADING = new RegExp(`^##${SPACE}+Goal${SPACE}*$`);

/** Whether a line is the template's `## Goal` heading. */
export function isGoalHeading(line: string): boolean {
  return GOAL_HEADING.test(line);
}

/**
 * `jig_task_goal_v`: the first paragraph under `## Goal`, HTML comments left out, or `(none)`. The heading starts (or
 * restarts) the goal wherever it is; the next heading or the first blank line after text ends it.
 */
export function taskGoal(md: string | undefined): string {
  let text = "";
  if (md !== undefined) {
    let inGoal = false;
    let comment = false;
    for (const raw of lines(md)) {
      if (isGoalHeading(raw)) {
        inGoal = true;
        continue;
      }
      if (!inGoal) continue;
      if (!comment && raw.startsWith("#")) break;
      let line = raw;
      for (;;) {
        if (comment) {
          const end = line.indexOf("-->");
          if (end < 0) {
            line = "";
            break;
          }
          line = line.slice(end + 3);
          comment = false;
        }
        const open = line.indexOf("<!--");
        if (open < 0) break;
        const pre = line.slice(0, open);
        const rest = line.slice(open + 4);
        const close = rest.indexOf("-->");
        if (close < 0) {
          line = pre;
          comment = true;
          break;
        }
        line = pre + rest.slice(close + 3);
      }
      line = trim(line);
      if (line === "") {
        if (text !== "" && !comment && !raw.includes("-->")) break;
        continue;
      }
      text = text === "" ? line : `${text} ${line}`;
    }
  }
  return text === "" ? "(none)" : text;
}

/** `jig_task_has_goal`. */
export function taskHasGoal(md: string): boolean {
  return taskGoal(md) !== "(none)";
}

/** The answer of `jig_spec_epic`: the branch and its state, nothing when the roadmap declares none, or `conflict` (status 2). */
export type SpecEpic = { readonly kind: "none" } | { readonly kind: "epic"; readonly branch: string; readonly state: "open" | "finished" } | { readonly kind: "conflict" };

const EPIC_LINE = new RegExp(`^Epic:${SPACE}+([^ \\t\\n\\v\\f\\r]+)(${SPACE}+(?:—|-|--)${SPACE}+finished)?${SPACE}*$`);

/** `jig_spec_epic_v` over a roadmap's text (undefined: the file cannot be read, which is status 2 as well). */
export function specEpic(roadmap: string | undefined): SpecEpic {
  if (roadmap === undefined) return { kind: "conflict" };
  let found = "";
  let conflict = false;
  for (const line of lines(roadmap)) {
    if (!line.startsWith("Epic:")) continue;
    const m = EPIC_LINE.exec(line);
    if (m === null) continue;
    const v = `${m[1] as string} ${m[2] === undefined ? "open" : "finished"}`;
    if (found === "") found = v;
    else if (found !== v) conflict = true;
  }
  if (conflict) return { kind: "conflict" };
  if (found === "") return { kind: "none" };
  const space = found.lastIndexOf(" ");
  return { kind: "epic", branch: found.slice(0, space), state: found.slice(space + 1) as "open" | "finished" };
}

/** The answer of `jig_spec_link_v`: the spec a brief links to, nothing, or `conflict` (two different specs; status 2). */
export type SpecLink = { readonly kind: "none" } | { readonly kind: "spec"; readonly id: string } | { readonly kind: "conflict" };

const SPEC_LINK = new RegExp(`^Spec: \\.ai/specs/([A-Za-z0-9._-]+)/(${SPACE}+(?:—|-|--)${SPACE}+Phase${SPACE}+[0-9]+)?${SPACE}*$`);

/** `jig_spec_link_v` over a brief's text: a whole `Spec: .ai/specs/<id>/` line, optionally followed by `- Phase <n>`. */
export function specLink(md: string): SpecLink {
  let found = "";
  let conflict = false;
  for (const line of lines(md)) {
    if (!line.startsWith("Spec: ")) continue;
    const m = SPEC_LINK.exec(line);
    if (m === null) continue;
    const id = m[1] as string;
    if (id.startsWith(".") || id.startsWith("-")) continue;
    if (found === "") found = id;
    else if (found !== id) conflict = true;
  }
  if (conflict) return { kind: "conflict" };
  return found === "" ? { kind: "none" } : { kind: "spec", id: found };
}

/** One line of the autopilot journal, `<at> <TAB> <event> <TAB> <text>`, as `IFS=$'\t' read -r at ev text` splits it. */
export interface JournalLine {
  readonly at: string;
  readonly event: string;
  readonly text: string;
  /** The line ended with a newline; a last line without one is skipped by a loop that does not test for it. */
  readonly terminated: boolean;
}

/**
 * The lines of a journal as `IFS=$'\t' read -r at ev text` takes them: leading tabs dropped, runs of tabs one separator,
 * the rest of the line (trailing tabs dropped) the last field.
 */
export function journalLines(text: string | undefined): JournalLine[] {
  if (text === undefined || text === "") return [];
  const rows = text.split("\n");
  const last = rows.pop() as string;
  const entries = [...rows.map((r) => ({ r, ended: true })), ...(last === "" ? [] : [{ r: last, ended: false }])];
  return entries.map(({ r, ended }) => {
    const body = r.replace(/^\t+/, "");
    const first = /^[^\t]*/.exec(body)?.[0] ?? "";
    const afterFirst = body.slice(first.length).replace(/^\t+/, "");
    const second = /^[^\t]*/.exec(afterFirst)?.[0] ?? "";
    const rest = afterFirst.slice(second.length).replace(/^\t+/, "").replace(/\t+$/, "");
    return { at: first, event: second, text: rest, terminated: ended };
  });
}

/**
 * `hklog_last_run_lines` then `hklog_ids_in`: the tasks whose line in the last housekeeping run matches `re`, distinct
 * and in log order. A run starts at its `--- run ` marker; with none, the whole log is the run.
 */
export function hklogIds(log: string | undefined, re: RegExp): string[] {
  if (log === undefined) return [];
  const all = lines(log);
  let from = 0;
  for (let n = 0; n < all.length; n++) if ((all[n] as string).startsWith("--- run ")) from = n;
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const line of all.slice(from)) {
    if (line.startsWith("--- run ")) {
      seen.clear();
      ids.length = 0;
      continue;
    }
    if (!re.test(line)) continue;
    for (const field of line.split(/[ \t]+/)) {
      if (!field.startsWith("task=")) continue;
      const id = field.slice(5);
      if (!seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
  }
  return ids;
}
