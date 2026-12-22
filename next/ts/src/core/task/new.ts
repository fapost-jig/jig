// `jig task new <id>` (task_new and _task_new_body of scripts/lib/task.sh), its text form: file a task — its workspace,
// its `state` claimed by an exclusive create and its brief, `task.md`, from `--from`, the framework's template or the
// built-in one, with `--goal` as the paragraph under `## Goal`. Under `--json` cli/task.ts prints the filed task as
// `task list --json` lists it (json.ts), not its path.

import { today } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { JigError, die } from "../errors.ts";
import { paths } from "../os/paths.ts";
import { PatternUnreadable, matchAtStart, stripQuotes } from "../pr/fetch.ts";
import { sharedIdRefusal, sharedIssueChecked } from "../spec/issue.ts";
import { taskLink } from "../spec/task.ts";
import { cfg } from "../storage/config.ts";
import { isSourceRoot } from "../storage/framework.ts";
import { cloneRoot } from "../storage/revision.ts";
import { validTaskId } from "../storage/state-read.ts";
import { claimFile, exists, isFile, isReadableFile, isSymlink, makeDirOnce, makeDirsOk, physicalDir, putFile, readBytes, removeQuietly } from "../storage/taskwrite.ts";
import { validClass, workspaceDir } from "./read.ts";
import { taskUsage } from "./usage.ts";
import { worktreeHolds } from "./workspace.ts";
import { notQueuedHint, recordChanged, warn } from "./write.ts";
import type { Say } from "./write.ts";

const TASKS_REL = ".ai/workspace/tasks";

/** `_task_valid_domains`: `[a-z0-9-]+` items, comma-separated, none empty. */
export function validDomains(v: string): boolean {
  if (v === "" || v.startsWith(",") || v.endsWith(",") || v.includes(",,")) return false;
  return v.split(",").every((d) => /^[a-z0-9-]+$/.test(d));
}

const SPACE = "[ \\t\\n\\v\\f\\r]";

/** `jig_goal_check <who> <goal>`: the goal of a task, one line and no heading; the trimmed goal. */
export function goalCheck(who: string, goal: string): string {
  if (/[\n\r]/.test(goal)) throw new JigError("usage", `${who}: --goal is one line: the goal paragraph of task.md`);
  if (!new RegExp(`[^ \\t\\n\\v\\f\\r]`).test(goal)) throw new JigError("usage", `${who}: --goal is empty`);
  const trimmed = goal.replace(new RegExp(`^${SPACE}+`), "").replace(new RegExp(`${SPACE}+$`), "");
  if (trimmed.startsWith("#")) throw new JigError("usage", `${who}: --goal cannot start with #: it would read as a heading`);
  return trimmed;
}

/** `_task_issue_from_id`: the tracker issue at the start of an id by the project's `task.issue_pattern`; undefined when awk cannot read the pattern. */
export function issueFromId(ctx: JigCtx, id: string): string | undefined {
  const pattern = stripQuotes(cfg(ctx, ctx.keys, "task.issue_pattern", ""));
  if (pattern === "") return "";
  let len: number | undefined;
  try {
    len = matchAtStart(pattern, id);
  } catch (e) {
    if (e instanceof PatternUnreadable) return undefined;
    throw e;
  }
  if (len === undefined || len < 1) return "";
  const after = id.slice(len, len + 1);
  return after === "" || after === "-" || after === "_" || after === "." ? id.slice(0, len) : "";
}

/** `_task_borrowed_tasks_root`: the physical tasks directory of another worktree this checkout's links to, or undefined. */
export async function borrowedTasksRoot(ctx: JigCtx): Promise<string | undefined> {
  const link = paths.join(ctx.root, ".ai", "workspace", "tasks");
  if (!isSymlink(link)) return undefined;
  const real = physicalDir(link);
  if (real === undefined) return undefined;
  return (await worktreeHolds(ctx, real, TASKS_REL)) ? real : undefined;
}

/** `_task_borrowed_tasks_root`: whether this checkout's tasks directory is a link to another worktree's. */
export async function borrowsTasks(ctx: JigCtx): Promise<boolean> {
  return (await borrowedTasksRoot(ctx)) !== undefined;
}

/** `_task_tasks_root <cmd>`: the physical tasks directory, known to be a checkout's of this repository. */
export async function tasksRoot(ctx: JigCtx, cmd: string): Promise<string> {
  const real = physicalDir(paths.join(ctx.root, ".ai", "workspace", "tasks"));
  if (real === undefined) throw die(`${cmd}: cannot inspect ${TASKS_REL}`);
  if (!(await worktreeHolds(ctx, real, TASKS_REL))) throw die(`${cmd}: ${TASKS_REL} leads to ${real}, which is no checkout of this repository`);
  return real;
}

const BUILTIN = (id: string): string =>
  `# ${id}\n\n## Goal\n\n<!-- One paragraph: what must be true when this task is done. -->\n\n## Scope\n\n` +
  "<!-- In / out. Affected areas or files if known; `jig context --files` uses the diff, not this list. -->\n\n" +
  "## Notes\n\n<!-- Working notes for this task. Nothing here survives the task unless consolidation moves it to .ai/knowledge/. -->\n";

/** `jig_source_root`: the framework checkout this jig runs from, else JIG_SOURCE; undefined from an installed copy. */
function sourceRoot(ctx: JigCtx): string | undefined {
  if (ctx.lib !== undefined) {
    const candidate = paths.dirname(paths.dirname(ctx.lib));
    if (isSourceRoot(candidate)) return candidate;
  }
  const env = ctx.env["JIG_SOURCE"] ?? "";
  return env !== "" && isSourceRoot(env) ? env : undefined;
}

const RE_HEAD = new RegExp(`^##${SPACE}+Goal${SPACE}*$`);
const RE_BLANK = new RegExp(`^${SPACE}*$`);
const RE_COMMENT = new RegExp(`^${SPACE}*<!--.*-->${SPACE}*$`);

/** awk's records of a byte string: the lines, a last one without its newline included. */
function records(bytes: string): string[] {
  if (bytes === "") return [];
  const parts = bytes.split("\n");
  if (parts[parts.length - 1] === "") parts.pop();
  return parts;
}

/** `_task_md_put_goal <goal>`: the brief with the goal as the paragraph under its first `## Goal`, or a new section at its end. */
export function putGoal(brief: string, goal: string): string {
  const out: string[] = [];
  let done = false;
  let inGoal = false;
  for (const line of records(brief)) {
    if (!done && !inGoal && RE_HEAD.test(line)) {
      out.push(line);
      inGoal = true;
      continue;
    }
    if (inGoal && RE_BLANK.test(line)) {
      out.push(line);
      continue;
    }
    if (inGoal) {
      inGoal = false;
      done = true;
      out.push(goal);
      if (RE_COMMENT.test(line)) continue;
      out.push("");
    }
    out.push(line);
  }
  if (inGoal) {
    out.push(goal);
    done = true;
  }
  if (!done) out.push("", "## Goal", "", goal);
  return out.map((l) => `${l}\n`).join("");
}

/** A text as the byte string of its UTF-8 encoding. */
function bytesOf(s: string): string {
  return Buffer.from(s, "utf8").toString("latin1");
}

/** The brief a task starts from: `--from` (a file, or `-` for standard input) as byte string, or undefined for none. */
async function givenBrief(from: string, stdin: () => Promise<string>): Promise<string | undefined> {
  if (from === "-") return bytesOf(await stdin());
  if (from !== "") return (readBytes(from) ?? Buffer.alloc(0)).toString("latin1");
  return undefined;
}

/**
 * A brief that links a spec in this checkout whose roadmap declares `Issue:` is for a task that carries that issue: an
 * id that does not is refused, naming the id to file it as. Nothing is renamed — the caller goes on using the id it
 * typed. A spec that is not in this checkout, or declares no issue, asks nothing.
 */
function sharedIssueCheck(ctx: JigCtx, id: string, brief: string, err: Say): void {
  const link = taskLink(brief);
  if (link.kind !== "link" || link.id === "") return;
  const roadmap = paths.join(ctx.root, ".ai", "specs", link.id, "roadmap.md");
  if (!isFile(roadmap)) return;
  const text = (readBytes(roadmap) ?? Buffer.alloc(0)).toString("latin1");
  const of = (v: string): string | undefined => issueFromId(ctx, v);
  const shared = sharedIssueChecked("task new", link.id, text, of, err);
  if (shared === "") return;
  const refusal = sharedIdRefusal(link.id, shared, id, of);
  if (refusal !== undefined) throw new JigError("usage", `task new: ${refusal}`);
}

/** `_task_write_task_md <id> <dest> <from> <goal>`: the brief, the placeholder `{{TASK_ID}}` replaced; one write. */
async function writeTaskMd(ctx: JigCtx, id: string, dest: string, given: string | undefined, goal: string, err: Say): Promise<void> {
  let source: string;
  if (given !== undefined) source = given;
  else {
    const src = sourceRoot(ctx);
    const tmpl = src !== undefined && isFile(paths.join(src, "templates", "task.md")) ? paths.join(src, "templates", "task.md") : undefined;
    source = tmpl !== undefined ? (readBytes(tmpl) ?? Buffer.alloc(0)).toString("latin1") : bytesOf(BUILTIN("{{TASK_ID}}"));
  }
  let brief = source.split("{{TASK_ID}}").join(id);
  if (goal !== "") brief = putGoal(brief, bytesOf(goal));
  putFile(dest, Buffer.from(brief, "latin1"), `${dest}.tmp.${process.pid}`);
  recordChanged(ctx, err);
}

/** `jig task new <id> [options]` in its text form; the workspace's path through `out`, notes on stderr. */
export async function taskNew(ctx: JigCtx, args: readonly string[], stdin: () => Promise<string>, err: Say, out: Say = () => undefined, asJson = false): Promise<string> {
  if (args.length < 1) throw new JigError("usage", (taskUsage("new") as string).replace(/\n+$/, ""));
  const id = args[0] as string;
  let cls = "";
  let domains = "";
  let from = "";
  let depth = "";
  let lean = false;
  let hotfix = false;
  let goal = "";
  let goalGiven = false;
  for (let i = 1; i < args.length; ) {
    const a = args[i] as string;
    const value = (): string => {
      if (i + 1 >= args.length) throw new JigError("usage", `task new: ${a} requires a value`);
      const v = args[i + 1] as string;
      i += 2;
      return v;
    };
    switch (a) {
      case "--lean":
        lean = true;
        depth = "lean";
        i++;
        break;
      case "--hotfix":
        hotfix = true;
        depth = "hotfix";
        i++;
        break;
      case "--class":
        cls = value();
        break;
      case "--domains":
        domains = value();
        break;
      case "--from":
        from = value();
        break;
      case "--goal":
        goal = value();
        goalGiven = true;
        break;
      default:
        throw new JigError("usage", `task new: unknown argument: ${a}`);
    }
  }
  if (!validTaskId(id)) throw new JigError("usage", `task new: invalid task id: ${id}`);
  if (cls !== "" && !validClass(cls)) throw new JigError("usage", `task new: invalid class: ${cls}`);
  if (lean && hotfix) throw new JigError("usage", "task new: --hotfix and --lean both choose the route depth; give one of them");
  if (depth === "hotfix" && (cls === "T3" || cls === "T4")) {
    throw new JigError("usage", `task new: --hotfix stops at T2: a ${cls} fix runs its full route`);
  }
  if (domains !== "" && !validDomains(domains)) throw new JigError("usage", `task new: invalid domains: ${domains}`);
  if (goalGiven) {
    if (from !== "") throw new JigError("usage", "task new: --goal and --from both write task.md; give one of them");
    goal = goalCheck("task new", goal);
  }

  // A worktree that keeps a tasks directory of its own would lose the task with the worktree.
  if (!(await borrowsTasks(ctx))) {
    const clone = cloneRoot(ctx.root);
    if (clone !== ctx.root) {
      throw die(
        `task new: this worktree keeps a .ai/workspace/tasks/ of its own, so a task filed here would be invisible to ${clone} and would go when the worktree goes; file it in ${clone}`,
      );
    }
  }

  const dir = workspaceDir(ctx, id);
  if (exists(dir)) throw new JigError("already-exists", `task new: task already exists: ${id}`);
  const ws = paths.join(ctx.root, ".ai", "workspace");
  if (exists(paths.join(ws, "tasks")) || isSymlink(paths.join(ws, "tasks"))) {
    await tasksRoot(ctx, "task new");
  } else if (exists(ws) || isSymlink(ws)) {
    const real = physicalDir(ws);
    if (real === undefined) throw die("task new: cannot inspect .ai/workspace");
    if (!(await worktreeHolds(ctx, real, ".ai/workspace"))) throw die(`task new: .ai/workspace leads to ${real}, which is no checkout of this repository`);
  }

  if (from !== "" && from !== "-") {
    if (!exists(from)) throw die(`task new: --from: no such file: ${from}`);
    if (!isFile(from)) throw die(`task new: --from: not a regular file: ${from}`);
    if (!isReadableFile(from)) throw die(`task new: --from: file not readable: ${from}`);
  }

  // The brief is read before the workspace exists: a refusal leaves nothing behind.
  const given = await givenBrief(from, stdin);
  if (given !== undefined) sharedIssueCheck(ctx, id, given, err);

  const issue = issueFromId(ctx, id);
  if (issue === undefined) warn(err, "task new: task.issue_pattern is not a pattern awk can read; no issue recorded");

  makeDirsOk(paths.dirname(dir));
  if (!makeDirOnce(dir)) {
    if (exists(dir)) throw new JigError("already-exists", `task new: task already exists: ${id}`);
    throw die(`task new: cannot create ${TASKS_REL}/${id}`);
  }

  const day = today(ctx.clock);
  let state = `task_id: ${id}\n`;
  if (issue !== undefined && issue !== "") state += `issue: ${issue}\n`;
  if (cls !== "") state += `class: ${cls}\n`;
  state += "status: active\nknowledge_consolidated: false\nroute_evidence: required\nred_first: required\ncontext_guard: required\n";
  if (domains !== "") state += `domains: ${domains}\n`;
  if (depth !== "") state += `route_depth: ${depth}\n`;
  state += `created_at: ${day}\nupdated_at: ${day}\n`;
  const file = paths.join(dir, "state");
  const tmp = `${file}.tmp.${process.pid}`;
  // The state file is the claim on the id: claimed empty, then replaced whole by the rename.
  if (!claimFile(file)) {
    removeQuietly(tmp);
    throw new JigError("already-exists", `task new: task already exists: ${id}`);
  }
  putFile(file, state, tmp);
  recordChanged(ctx, err);

  await writeTaskMd(ctx, id, paths.join(dir, "task.md"), given, goal, err);
  // Under `--json` the caller prints the filed task as data, not its path.
  if (asJson) return id;
  out(`${TASKS_REL}/${id}\n`);
  notQueuedHint(ctx, id, err);
  return id;
}
