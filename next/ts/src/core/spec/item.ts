// `jig spec item add|move|check|file` (spec_item and _spec_item_* in scripts/lib/spec.sh): a roadmap changes on
// `spec/<id>`, reaching the base (the default branch, or an open epic) through a pull request, in Jig's own tree and
// never in anybody's checkout (core/owntree, adr-20261104-a-write-goes-in-jigs-own-tree).
//
// `spec item file --new` files the task with `jig task new` once the commit that names it stands: bash runs that as a
// nested jig, the port in this process.

import type { JigCtx } from "../context.ts";
import { JigError, die } from "../errors.ts";
import { jsonIntOrNull, jsonQuote, jsonStrOrNull } from "../json.ts";
import { OwnTree, msgEpicMissing, msgEpicNameRejected, msgEpicsMany } from "../owntree/owntree.ts";
import { paths } from "../os/paths.ts";
import { cfg } from "../storage/config.ts";
import { isFile, isSymlink, readByteString, replaceByteString, writeByteString } from "../storage/spec.ts";
import { cloneRoot } from "../storage/revision.ts";
import { exists } from "../storage/taskwrite.ts";
import { goalCheck, taskNew } from "../task/new.ts";
import { taskDirOf } from "./task.ts";
import { EM, SP } from "./awk.ts";
import { baseRef, branchNameOk, showPath } from "./git.ts";
import { sharedIdRefusal, sharedIssueChecked } from "./issue.ts";
import type { IssueOf, IssueReader } from "./issue.ts";
import { check as linkCheck, insertLink } from "./link.ts";
import { mapFind, mapLoad, mapPhase, mapPlace, mapSplice, textId } from "./map.ts";
import type { MapItem, Place, RoadmapMap } from "./map.ts";
import type { SpecOut } from "./out.ts";
import { bytesOf, textOf } from "./out.ts";
import { AI_DIR, mergedTaskIds, validId } from "./project.ts";
import { awkLines, epicLine } from "./roadmap.ts";
import { withEpicHint } from "./onepic.ts";

const REVISION = /^(0|[1-9][0-9]*)$/;
const RE_OPEN_HEAD = new RegExp(`^${SP}*[-*]${SP}+\\[ \\]`);
const RE_FILE_HEAD = new RegExp(`^${SP}*[-*]${SP}+\\[[ xX]\\]${SP}*`);
const RE_FOG = new RegExp(`^fog:${SP}*`);
const RE_LEAD = new RegExp(`^${SP}+`);
const RE_TRAIL = new RegExp(`${SP}+$`);

/** `_spec_item_base <id>`: where the edit is going: the epic the roadmap on the default branch declares open, else the default branch. */
export async function itemBase(ot: OwnTree, ctx: JigCtx, id: string, who: string): Promise<string> {
  const rel = `${AI_DIR}/specs/${id}/roadmap.md`;
  const def = cfg(ctx, ctx.keys, "git.base_branch", "main");
  await ot.fetch(def);
  const start = await ot.baseRefOf(def);
  const text = start === "" ? undefined : await showPath(ctx, start, rel);
  const line = epicLine(text ?? "");
  if (line === undefined) throw die(msgEpicsMany(who, rel));
  if (line === "" || !line.endsWith(" open")) return def;
  const branch = textOf(line.slice(0, line.lastIndexOf(" ")));
  if (!(await branchNameOk(ctx, branch))) throw die(msgEpicNameRejected(who, branch));
  await ot.fetch(branch);
  if ((await baseRef(ctx, branch)) === "") throw new JigError("epic-missing", msgEpicMissing(who, id, branch));
  return branch;
}

interface Built {
  /** The roadmap as it goes in, with LF endings. */
  readonly text: string;
  /** The commit message. */
  readonly msg: string;
}

/** What the arguments of one `spec item` call say. */
interface Parsed {
  sub: string;
  id: string;
  item: string;
  phase: string;
  text: string;
  after: string;
  place: "" | "after" | "top" | "bottom";
  task: string;
  rev: string;
  merged: boolean;
  /** `--new`: the task is filed by this command. */
  isNew: boolean;
  /** `--goal` given with `--new`, and the goal. */
  goalGiven: boolean;
  goal: string;
}

function need(flag: string, left: number): void {
  if (left < 2) throw new JigError("usage", `spec item: ${flag} requires a value`);
}

/** The arguments of `_spec_item_main` up to `jig_require_init`: every usage refusal. */
function parse(argv: readonly string[], usage: string): Parsed {
  const all = argv.filter((a) => a !== "--json");
  if (all.length < 2) throw new JigError("usage", `spec item: missing arguments; ${usage}`);
  const sub = all[0] as string;
  const id = all[1] as string;
  let args = all.slice(2);
  let item = "";
  switch (sub) {
    case "add":
      break;
    case "check":
      if (args.length >= 1 && !(args[0] as string).startsWith("-")) {
        item = args[0] as string;
        args = args.slice(1);
      }
      break;
    case "move":
    case "file":
      if (args.length < 1) throw new JigError("usage", `spec item ${sub}: missing the item`);
      item = args[0] as string;
      args = args.slice(1);
      if (item.startsWith("-")) throw new JigError("usage", `spec item ${sub}: missing the item before ${item}`);
      break;
    default:
      throw new JigError("usage", `spec item: unknown subcommand: ${sub}; ${usage}`);
  }
  if (!validId(id)) throw new JigError("usage", `spec item: invalid spec id: ${id}`);
  const p: Parsed = { sub, id, item, phase: "", text: "", after: "", place: "", task: "", rev: "", merged: false, isNew: false, goalGiven: false, goal: "" };
  let newTask = "";
  let revGiven = false;
  let taskGiven = false;
  let goalGiven = false;
  for (let i = 0; i < args.length; ) {
    const a = args[i] as string;
    const left = args.length - i;
    const unexpected = (): JigError => new JigError("usage", `spec item ${sub}: unexpected argument: ${a}`);
    switch (a) {
      case "--revision":
        need(a, left);
        p.rev = args[i + 1] as string;
        revGiven = true;
        i += 2;
        break;
      case "--merged":
        if (sub !== "check") throw unexpected();
        p.merged = true;
        i++;
        break;
      case "--phase":
        if (sub === "file" || sub === "check") throw unexpected();
        need(a, left);
        p.phase = args[i + 1] as string;
        i += 2;
        break;
      case "--text":
        if (sub !== "add") throw unexpected();
        need(a, left);
        p.text = args[i + 1] as string;
        i += 2;
        break;
      case "--after":
        if (sub === "file" || sub === "check") throw unexpected();
        if (p.place !== "") throw new JigError("usage", `spec item ${sub}: give one of --after, --top, --bottom`);
        need(a, left);
        p.place = "after";
        p.after = args[i + 1] as string;
        i += 2;
        break;
      case "--top":
      case "--bottom":
        if (sub === "file" || sub === "check") throw unexpected();
        if (p.place !== "") throw new JigError("usage", `spec item ${sub}: give one of --after, --top, --bottom`);
        p.place = a === "--top" ? "top" : "bottom";
        i++;
        break;
      case "--task":
        if (sub !== "file") throw unexpected();
        need(a, left);
        p.task = args[i + 1] as string;
        taskGiven = true;
        i += 2;
        break;
      case "--new":
        if (sub !== "file") throw unexpected();
        need(a, left);
        newTask = args[i + 1] as string;
        i += 2;
        break;
      case "--goal":
        if (sub !== "file") throw unexpected();
        need(a, left);
        p.goal = args[i + 1] as string;
        goalGiven = true;
        i += 2;
        break;
      default:
        throw unexpected();
    }
  }
  if (revGiven && p.rev === "") throw new JigError("usage", "spec item: --revision is empty");
  if (p.rev !== "" && !REVISION.test(p.rev)) throw new JigError("usage", `spec item: --revision is not a revision: ${p.rev}`);
  if (p.phase !== "" && /[^0-9]/.test(p.phase)) throw new JigError("usage", `spec item ${sub}: --phase is a number: ${p.phase}`);
  switch (sub) {
    case "add": {
      if (p.phase === "") throw new JigError("usage", "spec item add: --phase is required");
      // One line in the roadmap: tabs and line breaks become spaces.
      const t = bytesOf(p.text).replace(/[\t\r\n]/g, " ").replace(RE_LEAD, "").replace(RE_TRAIL, "");
      if (t === "") throw new JigError("usage", "spec item add: --text is required and not blank");
      p.text = t;
      break;
    }
    case "move":
      if (p.phase === "" && p.place === "") throw new JigError("usage", "spec item move: say where: --phase, --after, --top or --bottom");
      if (p.place === "after" && p.phase !== "") throw new JigError("usage", "spec item move: --after names the place; --phase goes with --top or --bottom");
      break;
    case "check":
      if (p.item === "" && !p.merged) throw new JigError("usage", "spec item check: give an item or --merged");
      if (p.item !== "" && p.merged) throw new JigError("usage", "spec item check: give one of an item and --merged");
      break;
    case "file":
      if (taskGiven && p.task === "") throw new JigError("usage", "spec item file: --task is empty");
      if (p.task !== "" && newTask !== "") throw new JigError("usage", "spec item file: give one of --task and --new");
      if (p.task === "" && newTask === "") throw new JigError("usage", "spec item file: --task or --new is required");
      if (goalGiven && newTask === "") throw new JigError("usage", "spec item file: --goal goes with --new");
      if (newTask !== "") {
        if (!validId(newTask)) throw new JigError("usage", `spec item file: invalid task id: ${newTask}`);
        if (goalGiven) p.goal = goalCheck("spec item file", p.goal);
        p.task = newTask;
        p.isNew = true;
        p.goalGiven = goalGiven;
      } else if (!validId(p.task)) throw new JigError("usage", `spec item file: invalid task id: ${p.task}`);
      break;
  }
  return p;
}

/** `_spec_item_where`: the place a block goes, for add and move. */
function where(m: RoadmapMap, p: Parsed, sec: number, skip: number, lines: readonly string[], branch: string): Place {
  if (p.place === "after") {
    const i = mapFind(m, bytesOf(p.after), p.id, branch);
    if (i === skip) throw new JigError("usage", "spec item: an item cannot go after itself");
    return { at: (m.items[i] as MapItem).last, pre: false, post: false };
  }
  return mapPlace(m, sec, p.place === "top" ? "top" : "bottom", skip, lines);
}

function buildAdd(m: RoadmapMap, p: Parsed, lines: readonly string[], branch: string): { built: Built; handle: string } {
  const sec = mapPhase(m, p.phase, p.id);
  const handle = textId(p.text);
  if (m.items.some((it) => it.id === handle)) throw new JigError("already-exists", `spec item add: the roadmap of ${p.id} already has this item: ${handle}`);
  if (p.place === "after") {
    const i = mapFind(m, bytesOf(p.after), p.id, branch);
    if ((m.items[i] as MapItem).sec !== sec) throw new JigError("usage", `spec item add: ${p.after} is not in phase ${p.phase}`);
  }
  const at = where(m, p, sec, -1, lines, branch);
  const text = mapSplice(lines, at.at, at.pre, at.post, 0, 0, `- [ ] ${p.text}`);
  return { built: { text, msg: `Add a roadmap item to ${p.id}\n\n${p.text}\n` }, handle };
}

function buildMove(m: RoadmapMap, p: Parsed, lines: readonly string[], branch: string): { built: Built; handle: string } {
  const self = mapFind(m, bytesOf(p.item), p.id, branch);
  const it = m.items[self] as MapItem;
  let sec = it.sec;
  if (p.phase !== "") sec = mapPhase(m, p.phase, p.id);
  const at = where(m, p, sec, self, lines, branch);
  const block = lines.slice(it.first - 1, it.last).join("\n");
  const text = mapSplice(lines, at.at, at.pre, at.post, it.first, it.last, block);
  return { built: { text, msg: `Move a roadmap item in ${p.id}\n\n${it.text}\n` }, handle: it.id };
}

async function buildCheck(ot: OwnTree, m: RoadmapMap, p: Parsed, lines: readonly string[], merged: ReadonlySet<string>, branch: string): Promise<{ built: Built; handles: string[] }> {
  const handles: string[] = [];
  const firsts = new Set<number>();
  let text = "";
  let n = 0;
  if (p.item !== "") {
    const i = mapFind(m, bytesOf(p.item), p.id, branch);
    const it = m.items[i] as MapItem;
    if (it.checked) throw new JigError("already-closed", `spec item check: ${p.item} is checked already`);
    handles.push(it.id);
    firsts.add(it.first);
    text = it.text;
    n = 1;
  } else {
    for (const it of m.items) {
      if (!it.checked && it.task !== "" && merged.has(it.task)) {
        handles.push(it.id);
        firsts.add(it.first);
        text = text === "" ? it.text : `${text}\n${it.text}`;
        n++;
      }
    }
    if (n === 0) {
      let t = `spec item check: no unchecked item of the roadmap of ${p.id} names a task known to have merged`;
      // A first run already checked them: spec/<id> holds the checks until its pull request lands, and a second write
      // starts from there.
      if (await ot.waiting(`spec:${p.id}`)) {
        const subject = ot.r.pr === "" ? "" : ` (${ot.r.pr})`;
        t = `${t}; ${ot.r.branch} still waits to reach ${ot.r.base}${subject}: checks made there land with it`;
      }
      throw new JigError("not-found", t);
    }
  }
  const out = lines.map((l, i) => {
    if (!firsts.has(i + 1)) return l;
    const mt = RE_OPEN_HEAD.exec(l);
    return mt === null ? l : `${l.slice(0, mt[0].length - 3)}[x]${l.slice(mt[0].length)}`;
  });
  const subject = n === 1 ? `Check a roadmap item of ${p.id}` : `Check roadmap items of ${p.id}`;
  return { built: { text: out.length === 0 ? "" : `${out.join("\n")}\n`, msg: `${subject}\n\n${text}\n` }, handles };
}

/** `_spec_item_build_file`: the item gets the task in front (`fog:` goes: it is filed now), after every refusal of `spec link`. */
function buildFile(ctx: JigCtx, m: RoadmapMap, p: Parsed, lines: readonly string[], branch: string, roadmap: string, issueFromId: IssueReader, warn: (text: string) => void): { built: Built; handle: string; current: string; tdir: string; phase: string } {
  const i = mapFind(m, bytesOf(p.item), p.id, branch);
  const it = m.items[i] as MapItem;
  if (it.task !== "") throw new JigError("already-filed", `spec item file: ${p.item} already names task ${it.task}`);
  if (it.checked) throw new JigError("not-linkable", `spec item file: ${p.item} is checked; a done item files no task`);
  // A spec whose roadmap declares `Issue:` files every task under it: an id without it is refused, never renamed.
  const issueOf: IssueOf = (id) => issueFromId(ctx, id);
  const shared = sharedIssueChecked("spec item file", p.id, roadmap, issueOf, warn);
  if (shared !== "" && p.isNew) {
    const refusal = sharedIdRefusal(p.id, shared, p.task, issueOf);
    if (refusal !== undefined) throw new JigError("not-linkable", `spec item file: ${refusal}`);
  }
  const checked = p.isNew ? newTaskCheck(ctx, p.task) : linkCheck(ctx, p.id, p.task, shared, issueOf);
  const phase = (m.sections[it.sec] as { phase: string }).phase;
  const out = lines.map((l, k) => {
    if (k + 1 !== it.first) return l;
    const mt = RE_FILE_HEAD.exec(l);
    if (mt === null) return l;
    const rest = l.slice(mt[0].length).replace(RE_FOG, "");
    return `${mt[0]}\`${p.task}\` ${EM} ${rest}`;
  });
  return {
    built: { text: out.length === 0 ? "" : `${out.join("\n")}\n`, msg: `File ${p.task} from the roadmap of ${p.id}\n\n${it.text}\n` },
    handle: it.id,
    current: checked.current,
    tdir: checked.tdir,
    phase,
  };
}

/** `_spec_new_task_check <task-id>`: the refusals `task new` would give, asked before anything is written. */
function newTaskCheck(ctx: JigCtx, tid: string): { tdir: string; current: string } {
  const tdir = taskDirOf(ctx.root, tid);
  if (tdir === undefined) throw new JigError("usage", `spec item file: invalid task id: ${tid}`);
  if (exists(tdir) || isSymlink(tdir)) throw new JigError("already-exists", `spec item file: task already exists: ${tid}`);
  const ws = paths.join(ctx.root, AI_DIR, "workspace");
  if (isSymlink(ws) || isSymlink(paths.join(ws, "tasks"))) {
    throw new JigError("not-linkable", "spec item file: this checkout borrows its task workspaces; run it in the checkout that owns them");
  }
  const clone = cloneRoot(ctx.root);
  if (clone !== ctx.root) throw new JigError("not-linkable", `spec item file: this worktree keeps no task workspaces of the clone; file ${tid} in ${clone}`);
  return { tdir, current: "" };
}

/**
 * `_spec_item_new_task`: file the task after the commit that names it stands. A failure is a note: the roadmap names the
 * task, and the note says what to run. bash's nested `jig task new` has its stderr read and its stdout dropped.
 */
async function itemNewTask(ot: OwnTree, ctx: JigCtx, sid: string, tid: string, goalGiven: boolean, goal: string): Promise<boolean> {
  let said = "";
  try {
    await taskNew(ctx, goalGiven ? [tid, "--goal", goal] : [tid], () => Promise.resolve(""), (t) => {
      said += t;
    });
    return true;
  } catch (e) {
    said += `jig: error: ${e instanceof Error ? e.message : String(e)}\n`;
  }
  const err = said.replace(/\n+$/, "").replace(/\n/g, " ");
  const add = (n: string): void => {
    ot.note = `${ot.note === "" ? "" : `${ot.note}; `}${n}`;
  };
  if (err.includes("already exists")) {
    add(`the task ${tid} already exists, filed by another run after this write checked; the roadmap names it: run \`jig spec link ${sid} ${tid}\` once the item has landed`);
  } else {
    add(`could not file the task ${tid} (${err === "" ? "exit 1" : err}); run \`jig task new ${tid}\` and \`jig spec link ${sid} ${tid}\` once the item has landed`);
  }
  return false;
}

/** `_spec_item_link`: the task's `Spec:` line, as `spec link` writes it; a failure is a note. */
function itemLink(ot: OwnTree, sid: string, tid: string, phase: string, tdir: string, current: string): void {
  if (current === sid) return;
  const line = phase === "-" ? `Spec: .ai/specs/${sid}/` : `Spec: .ai/specs/${sid}/ ${EM} Phase ${phase}`;
  const taskMd = paths.join(tdir, "task.md");
  const text = readByteString(taskMd);
  if (text !== undefined && replaceByteString(taskMd, insertLink(text, line), `${taskMd}.tmp.${process.pid}`)) {
    ot.recordChanged();
    return;
  }
  ot.note = `${ot.note === "" ? "" : `${ot.note}; `}could not write the Spec: line of ${tid}; run \`jig spec link ${sid} ${tid}\` once the item has landed`;
}

export function itemJson(it: MapItem, phase: string): string {
  return (
    `{"id":"${it.id}","text":${jsonQuote(it.text)},"checked":${it.checked},"task":${jsonStrOrNull(it.task)}` +
    `,"fog":${it.fog},"phase":${jsonIntOrNull(phase)}}`
  );
}

/** `spec_item <args>`; `json` when `--json` was among them (the producer of `json_run`). */
export async function specItem(init: () => Promise<JigCtx>, args: readonly string[], json: boolean, out: SpecOut, usage: string, issueFromId: IssueReader): Promise<void> {
  const p = parse(args, usage);
  const ctx = await init();
  const merged = p.sub === "check" && p.merged ? mergedTaskIds(ctx.root) : new Set<string>();
  const ot = new OwnTree(ctx, (t) => out.err(t));
  try {
    await ot.begin(`spec item ${p.sub}`, `spec:${p.id}`, p.rev);
    const base = await itemBase(ot, ctx, p.id, "spec item");
    await ot.open(`spec/${p.id}`, base);
    const rel = `${AI_DIR}/specs/${p.id}/roadmap.md`;
    const roadmap = paths.join(ot.tree, rel);
    if (!isFile(roadmap)) {
      throw new JigError(
        "not-found",
        await withEpicHint(
          ctx,
          p.id,
          `spec item: no spec ${p.id} on ${ot.branch} or ${ot.base}; a spec only in a working tree is not reachable until it is committed, and one only on an unpushed ${ot.base} until it is pushed`,
        ),
      );
    }
    const raw = readByteString(roadmap) ?? "";
    // The ending is read by the shell, awk works on LF, and the ending goes back once on the whole stream.
    const firstLine = raw.split("\n", 1)[0] as string;
    const crlf = firstLine.endsWith("\r");
    const norm = raw.replace(/\r/g, "");
    const lines = awkLines(norm);
    const m = mapLoad(norm);

    let built: Built;
    let handles: string[];
    let file: { current: string; tdir: string; phase: string } | undefined;
    switch (p.sub) {
      case "add": {
        const r = buildAdd(m, p, lines, ot.branch);
        built = r.built;
        handles = [r.handle];
        break;
      }
      case "move": {
        const r = buildMove(m, p, lines, ot.branch);
        built = r.built;
        handles = [r.handle];
        break;
      }
      case "file": {
        const r = buildFile(ctx, m, p, lines, ot.branch, norm, issueFromId, (t) => out.err(t));
        built = r.built;
        handles = [r.handle];
        file = r;
        break;
      }
      default: {
        const r = await buildCheck(ot, m, p, lines, merged, ot.branch);
        built = r.built;
        handles = r.handles;
      }
    }

    ot.claim();
    const body = crlf ? awkLines(built.text).map((l) => `${l}\r\n`).join("") : built.text;
    if (!writeByteString(roadmap, body)) throw die(`spec item: could not write ${rel}`);
    ot.recordChanged();
    const msgFile = ot.tempFile("jig-spec-item");
    writeByteString(msgFile, built.msg);
    await ot.commitPaths(msgFile, [rel]);
    await ot.ship(`Roadmap edits: ${p.id}`, `Edits to the roadmap of \`${p.id}\`, made through Jig on a branch of its own: nobody's checkout moved. Each commit is one edit, and further edits land here.`);
    // After the record: the commit stands, so a link that fails is an answer, not a refusal.
    if (file !== undefined && (!p.isNew || (await itemNewTask(ot, ctx, p.id, p.task, p.goalGiven, p.goal)))) {
      itemLink(ot, p.id, p.task, file.phase, file.tdir, file.current);
    }

    // The item as the roadmap now has it. Its handle holds, but for one of a repeated text, which a move may renumber.
    const now = (readByteString(roadmap) ?? "").replace(/\r/g, "");
    const m2 = mapLoad(now);
    const w = bytesOf(ot.answerJson());
    let items = "";
    let text = "";
    for (const h of handles) {
      const it = m2.items[mapFind(m2, h, p.id, ot.branch)] as MapItem;
      const phase = (m2.sections[it.sec] as { phase: string }).phase;
      if (json) items += `${items === "" ? "" : ","}${itemJson(it, phase)}`;
      else text += `spec item: ${p.sub} ${it.id} in ${p.id}\n`;
    }
    if (json) {
      const id = jsonQuote(p.id);
      out.out(p.sub === "check" ? `{"spec":${id},"items":[${items}],"write":${w}}\n` : `{"spec":${id},"item":${items},"write":${w}}\n`);
    } else {
      out.out(text);
      out.out(bytesOf(ot.answerText()));
    }
  } finally {
    await ot.close();
  }
}
