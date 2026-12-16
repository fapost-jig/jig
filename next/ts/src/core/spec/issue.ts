// The `Issue:` line of a roadmap as the commands that file and link tasks apply it: every item of a spec that declares one
// shares that tracker issue, so every task of the spec carries it at the start of its id (core/task/new.ts `issueFromId`,
// adr-20261010: the id is the one place an issue is read from). `issueOf` is `issueFromId` of the project, passed in so
// that this module imports nothing from the task domain.

import type { JigCtx } from "../context.ts";
import { JigError } from "../errors.ts";
import { sharedIssue } from "./roadmap.ts";

/** The project's reading of the issue at the start of an id: "" for none, undefined when `task.issue_pattern` is unreadable. */
export type IssueOf = (id: string) => string | undefined;

/** `issueFromId` of core/task/new.ts, which cli/spec.ts hands to the spec commands that need it. */
export type IssueReader = (ctx: JigCtx, id: string) => string | undefined;

/**
 * The issue a roadmap's `Issue:` line declares, checked: "" without the line. A refusal when two lines disagree, when the
 * value is not one word, or when it is not a whole issue by `task.issue_pattern` (which includes the pattern being unset).
 * A pattern awk cannot read never refuses the work (adr-20261010): the line goes unchecked, "" with a warning to `warn`.
 */
export function sharedIssueChecked(who: string, sid: string, roadmap: string, issueOf: IssueOf, warn: (text: string) => void): string {
  const a = sharedIssue(roadmap);
  const at = `.ai/specs/${sid}/roadmap.md`;
  if ("conflict" in a) throw new JigError("usage", `${who}: ${at} has Issue: lines that disagree; keep one`);
  if ("invalid" in a) throw new JigError("usage", `${who}: ${at} has an Issue: line that is not \`Issue: <issue>\`: "${a.invalid}"`);
  if (a.issue === "") return "";
  const read = issueOf(a.issue);
  if (read === undefined) {
    warn(`jig: warning: ${who}: task.issue_pattern is not a pattern awk can read; the Issue: line of ${at} is not checked\n`);
    return "";
  }
  if (read !== a.issue) {
    throw new JigError("usage", `${who}: ${at} says Issue: ${a.issue}, which is not a whole issue by task.issue_pattern (is it set, in .ai/config.yaml?)`);
  }
  return a.issue;
}

/** The checked `Issue:` of a roadmap that may be unreadable or absent: "" for none. */
export function sharedIssueOrNone(roadmap: string | undefined, issueOf: IssueOf): string {
  if (roadmap === undefined) return "";
  const a = sharedIssue(roadmap);
  if (!("issue" in a) || a.issue === "") return "";
  return issueOf(a.issue) === a.issue ? a.issue : "";
}

/**
 * The refusal for a task of a spec whose items share `issue`, or undefined when its id carries that issue. No command
 * renames an id to fit (adr-20261010 refused ids built from the issue): an id with none is refused with the id to file it as.
 */
export function sharedIdRefusal(sid: string, issue: string, tid: string, issueOf: IssueOf): string | undefined {
  const own = issueOf(tid);
  if (own === issue) return undefined;
  const share = `the items of ${sid} share ${issue}`;
  if (own !== undefined && own !== "") return `${share}, and ${tid} carries ${own}`;
  const named = `${issue}-${tid}`;
  if (issueOf(named) !== issue) return `${share}, and ${tid} cannot carry it: ${named} is no id by task.issue_pattern`;
  return `${share}, and ${tid} carries none; file it as ${named}`;
}
