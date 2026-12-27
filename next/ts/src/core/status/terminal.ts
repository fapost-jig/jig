// The terminal form of `jig status` (`_status_terminal_report`, `_status_terminal` and its helpers of
// scripts/lib/status.sh; adr-20261005-output-is-decorated-only-on-a-terminal): the plain report (report.ts) read back line
// by line and regrouped into sections, as bash does — what needs the reader first, then the install, the settings, the
// tasks (grouped by epic and spec), knowledge and specs, and what was recorded in this checkout lately. Every other
// reader (a pipe, an agent, the status page) gets the plain report; only `jig status` at a terminal gets this.

import type { JigCtx } from "../context.ts";
import { WIDTH } from "../output.ts";
import type { Out } from "../output.ts";
import { paths } from "../os/paths.ts";
import { byteCompare } from "../storage/bytes.ts";
import { cloneRoot } from "../storage/revision.ts";
import { taskGroups } from "./page.ts";
import { phaseRows } from "./specs.ts";

// --- bash's parameter expansions, each returning the text whole when the separator is not in it ----------------------

/** `${s%%sep*}`. */
function beforeFirst(s: string, sep: string): string {
  const i = s.indexOf(sep);
  return i < 0 ? s : s.slice(0, i);
}

/** `${s#*sep}`. */
function afterFirst(s: string, sep: string): string {
  const i = s.indexOf(sep);
  return i < 0 ? s : s.slice(i + sep.length);
}

/** `${s%sep*}`. */
function beforeLast(s: string, sep: string): string {
  const i = s.lastIndexOf(sep);
  return i < 0 ? s : s.slice(0, i);
}

/** `${s##*sep}`. */
function afterLast(s: string, sep: string): string {
  const i = s.lastIndexOf(sep);
  return i < 0 ? s : s.slice(i + sep.length);
}

/** `${s%suffix}`. */
function stripSuffix(s: string, suffix: string): string {
  return s.endsWith(suffix) ? s.slice(0, s.length - suffix.length) : s;
}

/** A `case` pattern whose only special character is `*`, matched against the whole of `s`. */
function glob(s: string, pattern: string): boolean {
  const re = new RegExp(`^${pattern.split("*").map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\s\\S]*")}$`);
  return re.test(s);
}

interface Need {
  readonly level: "fail" | "warn";
  readonly text: string;
  readonly details: Array<readonly [string, string]>;
}

/** What one terminal report tells the reader (`_STT_*`). */
interface Gathered {
  version: string;
  needs: Need[];
  /** Task lines that need nothing, without "task ", each line under it after a tab. */
  tasks: string[];
  /** Work recorded here: label, command, age. */
  others: Array<readonly [string, string, string]>;
  /** The task the report says holds this checkout, "" for none. */
  holder: string;
  install: Array<readonly [string, string]>;
  know: Array<readonly [string, string, string]>;
  cfg: string[];
  rest: string[];
  hooks: string[];
  instr: string[];
  instrOwn: string[];
  agent: string;
  autopilot: string;
  current: string;
  next: string;
  flow: string;
  parked: string;
  unseen: boolean;
  mode: string;
  currentFw: boolean;
  init: boolean;
  ntasks: number;
  finished: string;
}

/**
 * `_status_task_needs`: a `task ...` line asks for the reader — paused, blocking findings, a stale review, a lowered
 * class, a start ahead of the queue, a waived gate hook. Only the fields the line builder writes are looked at.
 */
export function taskNeeds(line: string): boolean {
  let head = beforeFirst(line, " worktree=");
  head = beforeFirst(head, " base=");
  head = beforeFirst(head, " paused");
  if (glob(head, "* lowered=*") || glob(head, "* out_of_order=*") || glob(head, "* waived=*")) return true;
  let t = line;
  // The words after the pause reason, peeled off from the end.
  for (;;) {
    const last = afterLast(t, " ");
    if (last.startsWith("blocking=")) {
      const n = last.slice("blocking=".length);
      if (n === "" || /[^0-9]/.test(n)) break;
      return true;
    }
    if (last === "review=stale") return true;
    if (last !== "autopilot=on" && last !== "autopilot=answered" && last !== "autopilot=stopped") break;
    if (!t.includes(" ")) break;
    t = beforeLast(t, " ");
  }
  return glob(t, "* paused") || glob(t, "* paused (*)");
}

/** `_status_terminal`'s reading loop: the plain report's lines, gathered. */
function gather(lines: readonly string[], out: Out): Gathered {
  const g: Gathered = {
    version: "",
    needs: [],
    tasks: [],
    others: [],
    holder: "",
    install: [],
    know: [],
    cfg: [],
    rest: [],
    hooks: [],
    instr: [],
    instrOwn: [],
    agent: "",
    autopilot: "",
    current: "",
    next: "",
    flow: "",
    parked: "",
    unseen: false,
    mode: "",
    currentFw: false,
    init: false,
    ntasks: 0,
    finished: "",
  };
  const need = (level: "fail" | "warn", text: string): void => {
    g.needs.push({ level, text, details: [] });
  };
  const detail = (label: string, text: string): void => {
    g.needs[g.needs.length - 1]?.details.push([label, text]);
  };
  let prevNeed = false;
  let list = "";
  let tline = "";
  let waitb = false;
  let keptb = false;
  let hk = "";
  for (const l of lines) {
    // A line indented by two spaces belongs to the list named above it, or to the task line above it.
    if (l.startsWith("  ")) {
      // The reasons and steps of the kept worktrees, two lines each, under the count they explain (kept.ts).
      if (keptb) {
        if (l.startsWith("    ")) detail("do", l.slice(4));
        else detail("why", l.slice(2));
        continue;
      }
      if (waitb) {
        // A run of the `waiting for you:` block: its id (with a marker in parentheses, if any) is the label.
        const t = l.slice(2);
        const v = beforeFirst(t, " ");
        if (v.endsWith(":")) detail(beforeFirst(t, ": "), afterFirst(t, ": "));
        else detail(`${beforeFirst(t, "): ")})`, afterFirst(t, "): "));
        continue;
      }
      if (list !== "") {
        detail(list, l.slice(2));
        continue;
      }
      if (tline === "need") {
        if (l.startsWith("  hook waived: ")) detail("waived", l.slice("  hook waived: ".length));
        else detail("queue", l.slice(2));
        continue;
      }
      if (tline === "task") {
        g.tasks[g.tasks.length - 1] += `\t${l.slice(2)}`;
        continue;
      }
    }
    list = "";
    tline = "";
    waitb = false;
    keptb = false;
    // A hint is a detail of the line it follows; the newer-release hint is an item of its own.
    if (glob(l, "hint: jig v* is out; *")) {
      const t = l.slice("hint: ".length);
      need("warn", beforeFirst(t, "; "));
      detail("hint", afterFirst(t, "; "));
      prevNeed = false;
      continue;
    }
    if (l.startsWith("hint: ")) {
      if (prevNeed) detail("hint", l.slice("hint: ".length));
      else need("warn", l.slice("hint: ".length));
      prevNeed = false;
      continue;
    }
    prevNeed = false;
    const rest = (prefix: string): string => l.slice(prefix.length);
    if (l.startsWith("jig ")) {
      if (g.version === "") g.version = rest("jig ");
    } else if (l === "initialised: yes") g.init = true;
    else if (l.startsWith("initialised: ")) {
      need("warn", l);
      prevNeed = true;
    } else if (glob(l, "config.local: * is not ignored by git* (fix: *)")) {
      need("warn", beforeLast(l, " (fix: "));
      detail("fix", stripSuffix(afterLast(l, " (fix: "), ")"));
    } else if (glob(l, "config.local: ignored *") || glob(l, "config.local: * is ignored (set it in *")) need("warn", l);
    else if (l.startsWith("config.local: ")) g.cfg.push(rest("config.local: "));
    else if (l.startsWith("notify: ")) need("warn", l);
    else if (l.startsWith("gate hook: ")) need("fail", l);
    else if (l.startsWith("agent.git: invalid value ")) need("fail", l);
    else if (l.startsWith("agent.git: ")) g.agent = rest("agent.git: ");
    else if (l.startsWith("autopilot.git: invalid value ")) need("fail", l);
    else if (l.startsWith("autopilot.git: ")) g.autopilot = rest("autopilot.git: ");
    else if (l.startsWith("manifest: version=")) {
      const m = afterFirst(rest("manifest: version="), " mode=");
      g.mode = beforeFirst(m, " source=");
    } else if (l.startsWith("manifest: ")) need("warn", l);
    else if (glob(l, "framework versions: * current")) {
      g.currentFw = true;
      g.install.push(["framework", `${beforeFirst(afterFirst(l, "project="), " ")} (project = global, current)`]);
    } else if (glob(l, "framework versions: *=unavailable")) {
      g.install.push(["framework", `${beforeFirst(afterFirst(l, "project="), " ")} (global jig unavailable)`]);
    } else if (l.startsWith("framework versions: ")) {
      need("warn", l);
      prevNeed = true;
    } else if (l.startsWith("upgrade pull request: ")) need("warn", l);
    else if (l === "drift: 0 modified, 0 missing, 0 pending") g.install.push(["drift", out.join("0 modified", "0 missing", "0 pending")]);
    // Pending is left off the plain line when it cannot be told, and "could not check" is not "nothing pending".
    else if (l === "drift: 0 modified, 0 missing") g.install.push(["drift", out.join("0 modified", "0 missing", "pending unknown")]);
    else if (l.startsWith("drift: ")) need("warn", l);
    else if (l === "modified:" || l === "missing:") list = l.slice(0, -1);
    else if (l === "proposals: none") g.know.push(["proposals", "none", ""]);
    else if (l.startsWith("proposals: ") || l.startsWith("sources changed: ")) need("warn", l);
    else if (l.startsWith("profiles unreached: ")) need("warn", l);
    else if (l === "specs: none") g.know.push(["specs", "none", ""]);
    else if (glob(l, "specs: * (jig spec list)")) g.know.push(["specs", stripSuffix(rest("specs: "), " (jig spec list)"), "jig spec list"]);
    // A draft waits for nobody: a row beside the specs, not something to do.
    else if (glob(l, "drafts: * (jig spec draft list)")) {
      g.know.push(["drafts", stripSuffix(rest("drafts: "), " (jig spec draft list)"), "jig spec draft list"]);
    } else if (glob(l, "epic: *, branch missing")) need("warn", l);
    else if (l.startsWith("roadmap behind: ")) need("warn", l);
    else if (l.startsWith("epic not on base: ")) need("warn", l);
    else if (l.startsWith("epic: ")) g.know.push(["epic", rest("epic: "), ""]);
    else if (l.startsWith("task ")) {
      g.ntasks++;
      if (taskNeeds(l)) {
        need("warn", l);
        tline = "need";
      } else {
        g.tasks.push(rest("task "));
        tline = "task";
      }
    } else if (l === "no active tasks") {
      // nothing
    } else if (glob(l, "(* finished; jig task list --all)")) g.finished = beforeFirst(l.slice(1), " ");
    else if (l.startsWith("current task: ambiguous")) need("warn", l);
    else if (l.startsWith("current task: ")) g.current = rest("current task: ");
    // The queue's advice is a fact about the tasks, never something the reader must do.
    else if (l.startsWith("next: ")) g.next = rest("next: ");
    // The flow is a fact about the tasks too, unless it cannot work.
    else if (glob(l, "flow: *, not usable: * (jig doctor)") || glob(l, "flow: *, which origin does not have*")) need("warn", l);
    else if (l.startsWith("flow: ")) g.flow = rest("flow: ");
    // The staging drift report: each line asks the reader for something.
    else if (l.startsWith("staging: ")) need("warn", l);
    // Waiting at the staging branch is a fact about the tasks, not an ask.
    else if (l.startsWith("parked: ")) g.parked = rest("parked: ");
    // Runs waiting for a person: one item, each run a detail under it.
    else if (l.startsWith("waiting for you: ")) {
      need("warn", l);
      waitb = true;
    } else if (glob(l, "checkout held by: task *; another task does not start here")) {
      // The first of them: the row names who holds HEAD, and the refusal of a start counts the rest.
      g.holder = beforeFirst(beforeFirst(rest("checkout held by: task "), ";"), ",");
    } else if (glob(l, "seen here: * (jig *, * ago)")) {
      const t0 = rest("seen here: ");
      const v = beforeFirst(t0, " (jig ");
      const t = stripSuffix(afterLast(t0, " (jig "), " ago)");
      g.others.push([v, beforeLast(t, ", "), afterLast(t, ", ")]);
    }
    // A runtime that does not name its sessions is a boundary, not something to fix.
    else if (l === "sessions: not observable (no active runtime names its sessions here)") g.unseen = true;
    else if (l.startsWith("sessions: ")) need("warn", l);
    else if (l === "housekeeping: 0 days ago") hk = "ran today";
    else if (l === "housekeeping: never") hk = "never ran";
    else if (l.startsWith("housekeeping: ")) hk = `ran ${rest("housekeeping: ")}`;
    else if (glob(l, "needs consolidation: * (see *)") || glob(l, "worktrees kept: * (see *)") || glob(l, "wrong base: * (see *)")) {
      need("warn", beforeLast(l, " (see "));
      detail("see", stripSuffix(afterLast(l, " (see "), ")"));
      keptb = l.startsWith("worktrees kept: ");
    } else if (glob(l, "session hook (*): installed")) g.hooks.push(stripSuffix(l, ": installed"));
    else if (l.startsWith("session hook (")) need("warn", l);
    else if (glob(l, "check-on-edit hook (*): installed")) g.hooks.push(stripSuffix(l, ": installed"));
    // Not installed is an offer, not a need: the pipe form carries the line and `jig doctor` prints the lines to add.
    else if (l.startsWith("check-on-edit hook (")) {
      // nothing
    }
    else if (glob(l, "notify hook (*): connected")) g.hooks.push(stripSuffix(l, ": connected"));
    else if (l.startsWith("notify hook (")) need("warn", l);
    else if (glob(l, "instructions (*): ok")) g.instr.push(beforeFirst(rest("instructions ("), ")"));
    // Text a person changed in their own section is theirs to keep, and an upgrade keeps it.
    else if (glob(l, "instructions (*): Jig section in AGENTS.md was changed here; upgrades keep your text")) {
      g.instrOwn.push(beforeFirst(rest("instructions ("), ")"));
    } else if (l.startsWith("instructions (")) need("warn", l);
    else if (l === "") {
      // nothing
    } else g.rest.push(l);
  }
  // `_status_terminal_hooks`: the session hooks installed and the runtimes whose instructions carry Jig's section.
  const parts = [...g.hooks];
  if (g.instr.length > 0) parts.push(`instructions (${g.instr.join(", ")})`);
  if (g.instrOwn.length > 0) parts.push(`instructions changed here (${g.instrOwn.join(", ")})`);
  if (parts.length > 0) g.install.push(["hooks", out.join(...parts)]);
  if (hk !== "") g.install.push(["housekeeping", hk]);
  return g;
}

/** `_status_terminal_settings`: agent.git and the config.local keys in effect; related keys folded into one row. */
function settings(g: Gathered, out: Out): string {
  if (g.agent === "" && g.cfg.length === 0) return "";
  const labels: string[] = [];
  const texts: string[][] = [];
  if (g.agent !== "") {
    labels.push("agent.git");
    texts.push([out.join(beforeFirst(g.agent, " ("), stripSuffix(afterFirst(g.agent, " ("), ")"))]);
  }
  if (g.autopilot !== "") {
    labels.push("autopilot.git");
    texts.push([out.join(beforeFirst(g.autopilot, " ("), stripSuffix(afterFirst(g.autopilot, " ("), ")"))]);
  }
  const keys: string[] = [];
  const vals: string[] = [];
  for (const t of g.cfg) {
    const k = beforeFirst(t, "=");
    if (k === "agent.git" || k === "autopilot.git") continue;
    keys.push(k);
    vals.push(afterFirst(t, "="));
  }
  const done = new Set<string>();
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i] as string;
    const p = beforeFirst(k, ".");
    if (done.has(p)) continue;
    const sub: string[] = [];
    for (let j = 0; j < keys.length; j++) {
      const kj = keys[j] as string;
      if (beforeFirst(kj, ".") === p && kj !== p) sub.push(`${afterFirst(kj, ".")} ${vals[j] as string}`);
    }
    if (sub.length >= 2) {
      done.add(p);
      labels.push(p);
      texts.push(sub);
    } else {
      labels.push(k);
      texts.push((vals[i] as string) === "" ? [] : [vals[i] as string]);
    }
  }
  // Nothing left when the one key is an agent.git the report refused: that is under "Needs you".
  if (labels.length === 0) return "";
  let w = 12;
  for (const k of labels) if (out.len(k) + 3 > w) w = out.len(k) + 3;
  let s = g.cfg.length > 0 ? out.section("Settings", "config.local") : out.section("Settings");
  // A row of several keys that would run past the section's width goes on under itself, whole items to a line.
  const room = WIDTH - 2 - w;
  for (let i = 0; i < labels.length; i++) {
    let label = labels[i] as string;
    let line = "";
    for (const item of texts[i] as string[]) {
      if (line !== "" && out.len(line) + out.len(out.sep) + out.len(item) > room) {
        s += out.row(["plain", w, label], ["plain", 0, line]);
        label = "";
        line = "";
      }
      line = line !== "" ? `${line}${out.sep}${item}` : item;
    }
    s += out.row(["plain", w, label], ["plain", 0, line]);
  }
  return s;
}

/** `_status_terminal_task_row`: one task's row, on `branch` of a group's tree, or flat when it is empty. */
function taskRow(out: Out, branch: string, cls: string, w: number, id: string, notes: string): string {
  const cstyle = cls === "T3" || cls === "T4" ? "warn" : cls === "T0" || cls === "T1" ? "dim" : "plain";
  if (branch !== "") return out.row(["dim", 3, branch], [cstyle, 4, cls], ["bold", w, id], ["warn", 0, notes]);
  return out.row([cstyle, 4, cls], ["bold", w, id], ["warn", 0, notes]);
}

/**
 * `_status_terminal_tasks`: one row per task that needs nothing — its class, its id and what differs from a task on its
 * branch here — grouped by the epic or spec it belongs to when any does, then the queue's advice, the flow, the parked
 * tasks and the current task.
 */
async function tasks(ctx: JigCtx, g: Gathered, out: Out): Promise<string> {
  const ids: string[] = [];
  const classes: string[] = [];
  const notes: string[] = [];
  for (const entry of g.tasks) {
    // The lines under the task line came after a tab.
    let t = entry;
    let extra = "";
    if (t.includes("\t")) {
      extra = afterFirst(t, "\t");
      t = beforeFirst(t, "\t");
    }
    const id = beforeFirst(t, " ");
    const rest = afterFirst(t, " ");
    // The worktree's path is the one field a person chose: cut it out before the rest is split into words.
    const words = glob(rest, "* worktree=* uncommitted=*") ? `${beforeFirst(rest, " worktree=")} worktree uncommitted=${afterLast(rest, " uncommitted=")}` : rest;
    let cls = "";
    const note: string[] = [];
    for (const wd of words.split(/[ \t\n]+/)) {
      if (wd === "") continue;
      if (wd.startsWith("class=")) cls = wd.slice(6);
      else if (wd === "status=active") continue;
      else if (wd.startsWith("status=")) note.push(wd.slice(7));
      else if (wd.startsWith("depth=")) note.push(wd.slice(6));
      else if (wd === "worktree") note.push("worktree");
      else if (wd === "uncommitted=0") continue;
      else if (wd.startsWith("uncommitted=")) note.push(`${wd.slice(12)} uncommitted`);
      else if (wd.startsWith("base=")) note.push(`base ${wd.slice(5)}`);
      else if (wd.startsWith("staging=")) note.push(`${wd.slice(8)} staging`);
      else if (wd === "autopilot=on") note.push("autopilot on");
      else if (wd === "autopilot=handed-over") note.push("autopilot handed over");
      else if (wd.startsWith("queue=")) note.push(`queue ${wd.slice(6)}`);
      else if (wd.startsWith("priority=")) note.push(`priority ${wd.slice(9)}`);
      else note.push(wd);
    }
    while (extra !== "") {
      note.push(beforeFirst(extra, "\t"));
      extra = extra.includes("\t") ? afterFirst(extra, "\t") : "";
    }
    ids.push(id);
    classes.push(cls !== "" ? cls : "-");
    notes.push(note.join(out.sep));
  }
  if (g.ntasks === 0 && g.finished === "" && g.current === "" && g.next === "" && g.flow === "" && g.parked === "") return "";
  let counts = g.ntasks > 0 ? `${g.ntasks} active` : "no active tasks";
  if (g.finished !== "") counts = out.join(counts, `${g.finished} finished`);
  let s = out.section("Tasks", counts);
  let w = 20;
  for (const id of ids) if (out.len(id) + 3 > w) w = out.len(id) + 3;
  let grouping = ids.length > 0 ? taskGroups(ctx, ids, []) : { groups: [], of: new Map<string, string>() };
  // The progress is read only when some task belongs to a spec, as bash reads it.
  if (grouping.groups.length > 0) grouping = taskGroups(ctx, ids, await phaseRows(ctx));
  if (grouping.groups.length === 0) {
    for (let i = 0; i < ids.length; i++) s += taskRow(out, "", classes[i] as string, w, ids[i] as string, notes[i] as string);
  } else {
    // One pass per group, and one more for "Other tasks".
    const passes = [...grouping.groups.map((gr) => ({ key: gr.key, title: gr.title, text: `(${gr.kind}${gr.total !== undefined ? `${out.sep}${gr.done ?? 0}/${gr.total} done` : ""})` })), { key: "", title: "Other tasks", text: "" }];
    for (const p of passes) {
      const members: number[] = [];
      for (let i = 0; i < ids.length; i++) if ((grouping.of.get(ids[i] as string) ?? "") === p.key) members.push(i);
      if (members.length === 0) continue;
      s += out.row(["bold", out.len(p.title) + 2, p.title], ["dim", 0, p.text]);
      const last = members[members.length - 1];
      for (const i of members) s += taskRow(out, i === last ? out.treeLast : out.tree, classes[i] as string, w, ids[i] as string, notes[i] as string);
    }
  }
  if (g.next !== "") s += out.row(["dim", 4, out.mark], ["plain", 0, `next: ${g.next}`]);
  if (g.flow !== "") s += out.row(["dim", 4, out.mark], ["plain", 0, `flow: ${g.flow}`]);
  if (g.parked !== "") s += out.row(["dim", 4, out.mark], ["plain", 0, `parked: ${g.parked}`]);
  if (g.current !== "") s += out.row(["dim", 4, out.mark], ["plain", 0, `current task: ${g.current}`]);
  return s;
}

/** One folded row of the activity: age, subject, command, the ids it names. */
type Fold = readonly [age: string, subject: string, command: string, ids: string];

/** awk's `$0 + 0`: the number a field starts with, 0 for none. */
function awkNumber(s: string): number {
  const m = /^[ \t]*[-+]?(\d+(\.\d*)?|\.\d+)/.exec(s);
  return m === null ? 0 : Number(m[0]);
}

/**
 * `_status_activity_fold`: the records, youngest first, folded — the latest a row of its own, the rest grouped by command
 * and by the hour of their age, a group's age being its youngest record's — and the oldest record's age.
 */
export function activityFold(others: ReadonlyArray<readonly [string, string, string]>, more: string): { rows: Fold[]; oldest: string } {
  const keyed = others.map(([label, cmd, age]) => {
    let s = Math.trunc(awkNumber(age));
    if (age.endsWith("m")) s *= 60;
    else if (age.endsWith("h")) s *= 3600;
    return { line: `${String(s).padStart(10, "0")}\t${age}\t${label}\t${cmd}`, s, age, label, cmd };
  });
  keyed.sort((a, b) => byteCompare(a.line, b.line));
  const name = (l: string): string => (l.startsWith("task ") ? l.slice(5) : l);
  const rows: Fold[] = [];
  let oldest = "";
  const order: string[] = [];
  const groups = new Map<string, { age: string; cmd: string; c: number; t: number; o: number; ids: string; more: boolean; one: string }>();
  keyed.forEach((r, n) => {
    oldest = r.age;
    if (n === 0) {
      rows.push([r.age, name(r.label), r.cmd, ""]);
      return;
    }
    const k = `${Math.trunc(r.s / 3600)}\t${r.cmd}`;
    let gr = groups.get(k);
    if (gr === undefined) {
      gr = { age: r.age, cmd: r.cmd, c: 0, t: 0, o: 0, ids: "", more: false, one: "" };
      groups.set(k, gr);
      order.push(k);
    }
    gr.c++;
    if (r.label.startsWith("task ")) {
      gr.t++;
      if (gr.t <= 3) gr.ids += `${gr.t > 1 ? ", " : ""}${name(r.label)}`;
      else gr.more = true;
    } else gr.o++;
    gr.one = name(r.label);
  });
  for (const k of order) {
    const gr = groups.get(k);
    if (gr === undefined) continue;
    if (gr.c === 1) {
      rows.push([gr.age, gr.one, gr.cmd, ""]);
      continue;
    }
    const subj = gr.o === 0 ? `${gr.c} tasks` : gr.t === 0 ? `${gr.c} sessions` : `${gr.c} records`;
    rows.push([gr.age, subj, gr.cmd, gr.more ? `${gr.ids}, ${more}` : gr.ids]);
  }
  return { rows, oldest };
}

/**
 * `_status_fit_ids`: as many of the comma-separated `list` as fit in `room` characters, whole, followed by "more" when
 * any is left out; "more" alone when not even the first fits.
 */
export function fitIds(out: Out, room: number, list0: string): string {
  const more = out.more;
  let list = list0;
  let cut = false;
  if (list.endsWith(`, ${more}`)) {
    list = list.slice(0, list.length - `, ${more}`.length);
    cut = true;
  }
  let fit = "";
  while (list !== "") {
    const id = beforeFirst(list, ", ");
    list = id === list ? "" : afterFirst(list, ", ");
    const t = fit !== "" ? `${fit}, ${id}` : id;
    let need = out.len(t);
    // Whatever is still left needs room for the "more" that says so.
    if (list !== "" || cut) need += 2 + out.len(more);
    if (need > room) return fit !== "" ? `${fit}, ${more}` : more;
    fit = t;
  }
  return cut ? `${fit}, ${more}` : fit;
}

/**
 * `_status_terminal_activity`: what was recorded in this checkout lately, folded, then who holds HEAD here, as the report's
 * `checkout held by:` line says.
 */
function activity(g: Gathered, out: Out): string {
  const n = g.others.length;
  const { rows, oldest } = n > 0 ? activityFold(g.others, out.more) : { rows: [] as Fold[], oldest: "" };
  let s: string;
  if (n === 0) s = out.section("Recent activity here", "no records");
  else if (n === 1) s = out.section("Recent activity here", `1 record, ${oldest} ago`);
  else s = out.section("Recent activity here", `${n} records, last ${oldest}`);
  // The command first, so that what it was run on has the rest of the line.
  let cw = 12;
  for (const r of rows) if (out.len(r[2]) + 3 > cw) cw = out.len(r[2]) + 3;
  if (cw > 30) cw = 30;
  const room = WIDTH - 2 - 6 - cw;
  for (const [age, subject0, cmd, ids] of rows) {
    let subject = subject0;
    let style = "bold";
    if (/^[0-9][\s\S]* /.test(subject)) {
      style = "plain";
      if (ids !== "") subject = `${subject}: ${fitIds(out, room - out.len(subject) - 2, ids)}`;
    }
    s += out.row(["dim", 6, age], ["plain", cw, cmd], [style, 0, subject]);
  }
  // Only the task is named: the record's command may be this very report.
  let hold = g.holder !== "" ? `task ${g.holder} holds HEAD here` : "nothing here holds HEAD";
  if (g.unseen) hold = out.join(hold, "sessions not observable");
  s += out.row(["dim", 6, out.mark], ["plain", 0, hold]);
  return s;
}

/** `_status_terminal_report`: the terminal form of the plain report `lines`. */
export async function terminalReport(ctx: JigCtx, lines: readonly string[], out: Out): Promise<string> {
  const name = paths.basename(cloneRoot(ctx.root));
  const g = gather(lines, out);
  const n = g.needs.length;
  let head = `jig ${g.version}`;
  if (name !== "") head += out.join("", name);
  if (!g.init) head += out.join("", "not initialised");
  else {
    if (g.mode !== "") head += out.join("", `${g.mode} mode`);
    if (g.currentFw) head += out.join("", "up to date");
  }
  let verdict = "nothing needs you";
  let vlevel = "ok";
  if (n > 0) {
    vlevel = g.needs.some((x) => x.level === "fail") ? "fail" : "warn";
    verdict = n === 1 ? "1 item needs you" : `${n} items need you`;
  }
  let s = out.heading(head, vlevel, verdict);
  if (n > 0) {
    s += out.section("Needs you", String(n));
    for (const level of ["fail", "warn"]) {
      for (const x of g.needs) {
        if (x.level !== level) continue;
        s += `  ${out.status(level, x.text)}`;
        for (const [label, text] of x.details) s += `  ${out.detail(label, text)}`;
      }
    }
  }
  // An uninitialised project's report stops before everything else.
  if (!g.init) return s;
  if (g.install.length > 0) {
    s += out.section("Install");
    for (const [key, text] of g.install) s += out.row(["ok", 6, "ok"], ["plain", 14, key], ["plain", 0, text]);
  }
  s += settings(g, out);
  s += await tasks(ctx, g, out);
  if (g.know.length > 0) {
    s += out.section("Knowledge & specs");
    for (const [key, text, hint] of g.know) s += out.row(["plain", 12, key], ["plain", 40, text], ["dim", 0, hint]);
  }
  s += activity(g, out);
  if (g.rest.length > 0) {
    s += out.section("Other");
    for (const t of g.rest) s += out.row(["plain", 0, t]);
  }
  return s;
}
