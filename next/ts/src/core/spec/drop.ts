// `jig spec drop <task-id>` (spec_drop and its helpers in scripts/lib/spec.sh, ot_spec_drop_refusal in owntree.sh,
// jig_spec_drop_rewrite in common.sh): close the roadmap items that name an abandoned task, with why in their text
// (adr-20261029-an-abandoned-task-says-why-and-its-roadmap-item-follows).
//
// Two forms. The text form edits the roadmap in this checkout, on the epic or on `spec/<id>`, and refuses wherever that
// would leave the edit in a tree it never leaves. With `--revision` or `--json` the edit is made in Jig's own tree
// (`_spec_drop_in_own_tree`), on `spec/<id>`, reaching the base through a pull request, and nobody's checkout moves.

import type { JigCtx } from "../context.ts";
import { JigError, asFailureCode, die } from "../errors.ts";
import { git, text as gitText } from "../exec.ts";
import { jsonQuote } from "../json.ts";
import { OwnTree, msgCheckedOut, msgEpicMissing, msgEpicNameRejected, msgEpicsMany, msgOtherCommits, msgStillWaits } from "../owntree/owntree.ts";
import { emptyRecord, readRecord } from "../owntree/record.ts";
import type { WriteRecord } from "../owntree/record.ts";
import { baseRef, branchNameOk, isAncestor, sha, showPath, touchedEqual } from "../git/refs.ts";
import { today } from "../clock.ts";
import { paths } from "../os/paths.ts";
import { cfg } from "../storage/config.ts";
import { isFile, isReadableFile, readByteString, replaceByteString, writeByteString } from "../storage/spec.ts";
import { taskBase } from "../task/current.ts";
import { EM, SP } from "./awk.ts";
import { completeHint } from "./done.ts";
import { headBranch } from "./git.ts";
import { itemBase, itemJson } from "./item.ts";
import { mapLoad } from "./map.ts";
import type { MapItem } from "./map.ts";
import { SpecExit, bytesOf, textOf } from "./out.ts";
import type { SpecOut } from "./out.ts";
import { AI_DIR, epicOf, validId } from "./project.ts";
import { awkLines, epicLine } from "./roadmap.ts";
import { cutOwnBranch, raise, refuseDirty, shipLevel, switchToExisting } from "./start.ts";
import { taskDirOf, taskLink, taskState } from "./task.ts";

const REVISION = /^(0|[1-9][0-9]*)$/;
const LEVELS = ["none", "commit", "push", "pr", "merge"];
const RE_CONT = new RegExp(`^${SP}+[^ \\t\\n\\v\\f\\r]`);
const RE_BULLET = new RegExp(`^${SP}*[-*]${SP}`);
const RE_ITEM = new RegExp(`^${SP}*[-*]${SP}+\\[[ xX]\\]`);
const RE_ITEM_LEAD = new RegExp(`^${SP}*[-*]${SP}+\\[[ xX]\\]${SP}*`);
const RE_OPEN = new RegExp(`^${SP}*[-*]${SP}+\\[ \\]`);
const RE_REST = new RegExp(`^${SP}+(${EM}|-|--)${SP}`);

export interface Rewrite {
  /** 0 an item was closed, 3 no item names the task, 4 every one that does is closed already. */
  readonly rc: 0 | 3 | 4;
  /** The lines that changed, as the awk prints them. */
  readonly out: string[];
  /** The whole roadmap as rewritten, with LF endings. */
  readonly text: string;
}

/**
 * `jig_spec_drop_rewrite`: the roadmap with every unchecked item that names the task checked and <suffix> after its last
 * line. A matched item is held until the line after its last continuation line, so the suffix ends the item rather than
 * its first line. The id is compared as a string, not a pattern: `.` is legal in an id.
 */
export function dropRewrite(roadmap: string, tid: string, suffix: string): Rewrite {
  const head = `\`${tid}\``;
  const tmp: string[] = [];
  const out: string[] = [];
  let held: string[] = [];
  let matched = 0;
  let marked = 0;
  const flush = (): void => {
    if (held.length === 0) return;
    held[held.length - 1] += suffix;
    for (const l of held) {
      tmp.push(l);
      out.push(l);
    }
    held = [];
  };
  for (const raw of awkLines(roadmap)) {
    let line = raw;
    if (held.length > 0 && RE_CONT.test(line) && !RE_BULLET.test(line)) {
      held.push(line);
      continue;
    }
    flush();
    if (RE_ITEM.test(line)) {
      const t = line.replace(RE_ITEM_LEAD, "");
      if (t.startsWith(head) && RE_REST.test(t.slice(head.length))) {
        matched++;
        if (RE_OPEN.test(line)) {
          line = line.replace("[ ]", "[x]");
          marked++;
          held = [line];
          continue;
        }
      }
    }
    tmp.push(line);
  }
  flush();
  const rc = matched === 0 ? 3 : marked === 0 ? 4 : 0;
  return { rc, out, text: tmp.length === 0 ? "" : `${tmp.join("\n")}\n` };
}

/** `_spec_drop_suffix`: what closes an item of an abandoned task, as the task's `state` records it. */
function dropSuffix(ctx: JigCtx, tdir: string): string {
  let day = taskState(tdir, "abandoned_at");
  if (day === "") day = today(ctx.clock);
  const reason = taskState(tdir, "abandoned_reason");
  const moved = taskState(tdir, "moved_to");
  let suffix = moved !== "" ? ` ${EM} moved to ${moved} (${day})` : ` ${EM} dropped (${day})`;
  if (reason !== "") suffix += `: ${reason}`;
  return suffix;
}

/** What `ot_spec_drop_refusal` answers: the sentence, and the code it refuses with (`failed` when none). */
export interface Refusal {
  readonly msg: string;
  readonly code: string;
}

function refuse(r: Refusal): never {
  throw r.code === "" ? die(r.msg) : new JigError(asFailureCode(r.code), r.msg);
}

/** `ot_spec_drop_refusal <task-id> state`: what the command asks of the task and of agent.git, before anything is fetched or opened. */
export function dropRefusalState(ctx: JigCtx, tid: string): Refusal | undefined {
  if (!validId(tid)) return { code: "usage", msg: `spec drop: invalid task id: ${tid}` };
  const tdir = paths.join(ctx.root, AI_DIR, "workspace", "tasks", tid);
  const taskMd = paths.join(tdir, "task.md");
  if (!isFile(taskMd)) return { code: "not-found", msg: `spec drop: unknown task: ${tid} (no ${AI_DIR}/workspace/tasks/${tid}/task.md)` };
  const st = taskState(tdir, "status");
  const from = taskState(tdir, "archived_from");
  if (!(st === "abandoned" || (st === "archived" && from === "abandoned"))) {
    return { code: "wrong-status", msg: `spec drop: ${tid} is ${st === "" ? "unknown" : textOf(st)}; abandon it first: jig task abandon ${tid} --reason <text>` };
  }
  const link = taskLink(isReadableFile(taskMd) ? readByteString(taskMd) : undefined);
  if (link.kind === "conflict") return { code: "", msg: `spec drop: ${tid} links to more than one spec in its task.md` };
  if (link.id === "") return { code: "not-found", msg: `spec drop: ${tid} is not linked to a spec` };
  const level = cfg(ctx, ctx.keys, "agent.git", "none");
  if (!LEVELS.includes(level)) return { code: "", msg: `spec drop: invalid agent.git: ${level} (expected none|commit|push|pr|merge)` };
  if (level === "none") {
    return {
      code: "git-not-allowed",
      msg: "spec drop: agent.git is none in this clone, so Jig commits nothing; set it with `jig config set --local agent.git commit` (or higher), or make the change in an agent session",
    };
  }
  return undefined;
}

/** `ot_spec_drop_roadmap_check <spec> <task-id> <where> <roadmap>`: what the roadmap says of the task. */
export function dropRoadmapCheck(sid: string, tid: string, where: string, roadmap: string): Refusal | undefined {
  switch (dropRewrite(roadmap, tid, "").rc) {
    case 3:
      return { code: "not-found", msg: `spec drop: no item in the roadmap of ${sid} on ${where} names ${tid}; read it again` };
    case 4:
      return { code: "already-closed", msg: `spec drop: every item in the roadmap of ${sid} on ${where} that names ${tid} is closed already` };
    default:
      return undefined;
  }
}

/**
 * `ot_spec_drop_roadmap_check <spec> <task-id> <where> -` over a roadmap read as `$(...)`: one that is empty or missing is
 * not there.
 */
function roadmapCheckRead(sid: string, tid: string, where: string, text: string | undefined): Refusal | undefined {
  const body = (text ?? "").replace(/\n+$/, "");
  if (body === "") return { code: "not-found", msg: noRoadmap(sid, where) };
  const rc = dropRewrite(`${body}\n`, tid, "").rc;
  if (rc === 0) return undefined;
  if (rc === 3 || rc === 4) return dropRoadmapCheck(sid, tid, where, `${body}\n`);
  return { code: "", msg: `spec drop: could not read the roadmap of ${sid} on ${where}` };
}

/**
 * `ot_spec_drop_refusal <task-id> all`: what `jig spec drop <task-id> --json` would refuse, asked of local refs only — the
 * actions table's `drop-item` row. It may find less than the command, which asks origin as it writes, never more.
 */
export async function dropRefusalAll(ctx: JigCtx, tid: string): Promise<Refusal | undefined> {
  const state = dropRefusalState(ctx, tid);
  if (state !== undefined) return state;
  const tdir = paths.join(ctx.root, AI_DIR, "workspace", "tasks", tid);
  const link = taskLink(readByteString(paths.join(tdir, "task.md")));
  const sid = link.kind === "link" ? link.id : "";
  const rel = `${AI_DIR}/specs/${sid}/roadmap.md`;
  const def = cfg(ctx, ctx.keys, "git.base_branch", "main");
  let base = def;
  let ref = await baseRef(ctx, def);
  const defaultRef = ref;
  let text = ref === "" ? undefined : await showPath(ctx, ref, rel);
  const line = epicLine(`${(text ?? "").replace(/\n+$/, "")}\n`);
  if (line === undefined) return { code: "", msg: msgEpicsMany("spec item", rel) };
  if (line.endsWith(" open")) {
    base = textOf(line.slice(0, -" open".length));
    if (!(await branchNameOk(ctx, base))) return { code: "", msg: msgEpicNameRejected("spec item", base) };
    ref = await baseRef(ctx, base);
    if (ref === "") return { code: "epic-missing", msg: msgEpicMissing("spec item", sid, base) };
    text = await showPath(ctx, ref, rel);
  }

  // The branch the write goes on: the record's, else the spec's own.
  const got = readRecord(ctx.root, `spec:${sid}`);
  const branch = got.ok ? got.rec.branch : `spec/${sid}`;
  const r = got.ok ? got.rec : emptyRecord();
  let tip = await sha(ctx, `refs/heads/${branch}`);
  if (tip !== "") {
    // As ot_judge reads the tip: origin's when it is ahead of the local branch.
    const remoteTip = await sha(ctx, `refs/remotes/origin/${branch}`);
    if (remoteTip !== "" && (await isAncestor(ctx, tip, remoteTip))) tip = remoteTip;
    const ot = new OwnTree(ctx, () => undefined);
    const holder = await ot.holder(branch);
    if (holder !== "") return { code: "branch-checked-out", msg: msgCheckedOut("spec drop", branch, holder) };
    // A write that still waits for another base, judged from the record and local refs as ot_judge judges it.
    if (got.ok && r.base !== "" && r.base !== base && r.merged !== "1" && r.ended === "") {
      const recBaseRef = await baseRef(ctx, r.base);
      const landed =
        (await isAncestor(ctx, tip, ref)) ||
        (defaultRef !== "" && (await isAncestor(ctx, tip, defaultRef))) ||
        (recBaseRef !== "" && (await isAncestor(ctx, tip, recBaseRef))) ||
        (r.pr === "" && (await touchedEqual(ctx, tip, ref))) ||
        (r.pr === "" && recBaseRef !== "" && (await touchedEqual(ctx, tip, recBaseRef)));
      if (!landed) return { code: "write-still-waits", msg: msgStillWaits("spec drop", branch, r.base, r.pr, base, `spec:${sid}`) };
    }
    if (await otherCommits(ctx, branch, r, ref, defaultRef)) {
      const hasOrigin = (await git(ctx, ctx.root, ["remote", "get-url", "origin"])).code === 0;
      return { code: "branch-has-other-commits", msg: msgOtherCommits("spec drop", branch, hasOrigin) };
    }
    const own = roadmapCheckRead(sid, tid, branch, await showPath(ctx, `refs/heads/${branch}`, rel));
    if (own !== undefined) return own;
  }
  // The base's own copy, which the write is cut from or caught up to.
  return roadmapCheckRead(sid, tid, base, ref === "" ? undefined : await showPath(ctx, ref, rel));
}

/** `_ot_sd_other_commits <branch> <base-ref> <default-ref>`: the local branch carries commits no write of Jig's made. */
async function otherCommits(ctx: JigCtx, branch: string, r: WriteRecord, ref: string, defaultRef: string): Promise<boolean> {
  const tip = await sha(ctx, `refs/heads/${branch}`);
  if (tip === "") return false;
  if (r.branch === branch && r.commit === tip) return false;
  const refs = [ref, defaultRef].filter((x) => x !== "");
  const own = await sha(ctx, `refs/remotes/origin/${branch}`);
  if (own !== "") refs.push(own);
  const out = await git(ctx, ctx.root, ["rev-list", "-1", tip, "--not", ...refs]);
  if (out.code !== 0 || gitText(out.stdout).replace(/\n+$/, "") === "") return false;
  if (ref !== "" && (await touchedEqual(ctx, tip, ref))) return false;
  return true;
}

/** `_ot_sd_no_roadmap <spec> <where>`. */
function noRoadmap(sid: string, where: string): string {
  return `spec drop: no roadmap of ${sid} on ${where}; a spec only in a working tree is not reachable until it is committed, and one only on an unpushed base until it is pushed`;
}

// --- in Jig's own tree ----------------------------------------------------------------------------------------------

/**
 * `_spec_drop_in_own_tree <as_json> <task-id> [--revision <n>] [--json]`: the same edit as the text form's, made in Jig's
 * own tree; it has none of the refusals the text form makes about a checkout. With `--json` it runs inside `json_run`
 * and answers with the item it closed and the write; without it, `--revision` alone checks the same write and the answer
 * is text.
 */
async function dropInOwnTree(init: () => Promise<JigCtx>, argv: readonly string[], asJson: boolean, out: SpecOut): Promise<void> {
  const usage = "usage: jig spec drop <task-id> [--revision <n>] [--json]";
  const args = argv.filter((a) => a !== "--json");
  if (args.length < 1) throw new JigError("usage", `spec drop: missing task id (${usage})`);
  if ((args[0] as string).startsWith("-")) throw new JigError("usage", `spec drop: missing task id before ${args[0] as string} (${usage})`);
  const tid = args[0] as string;
  let rev = "";
  let revGiven = false;
  for (let i = 1; i < args.length; ) {
    if (args[i] === "--revision") {
      if (args.length - i < 2) throw new JigError("usage", "spec drop: --revision requires a value");
      rev = args[i + 1] as string;
      revGiven = true;
      i += 2;
    } else {
      throw new JigError("usage", `spec drop: unexpected argument: ${args[i] as string}`);
    }
  }
  if (revGiven && rev === "") throw new JigError("usage", "spec drop: --revision is empty");
  if (rev !== "" && !REVISION.test(rev)) throw new JigError("usage", `spec drop: --revision is not a revision: ${rev}`);
  const ctx = await init();
  const tdir = taskDirOf(ctx.root, tid);
  if (tdir === undefined) throw new JigError("usage", `spec drop: invalid task id: ${tid}`);
  const refusal = dropRefusalState(ctx, tid);
  if (refusal !== undefined) refuse(refusal);
  const link = taskLink(readByteString(paths.join(tdir, "task.md")));
  const sid = link.kind === "link" ? link.id : "";
  if (!validId(sid)) throw new JigError("usage", `spec drop: invalid spec id: ${sid}`);
  const suffix = dropSuffix(ctx, tdir);

  const ot = new OwnTree(ctx, (t) => out.err(t));
  try {
    await ot.begin("spec drop", `spec:${sid}`, rev);
    const base = await itemBase(ot, ctx, sid, "spec item");
    await ot.open(`spec/${sid}`, base);
    const rel = `${AI_DIR}/specs/${sid}/roadmap.md`;
    const roadmap = paths.join(ot.tree, rel);
    // Where the roadmap was read: the branch when it exists, else the base it was cut from.
    const where = ot.isNewBranch ? ot.base : ot.branch;
    if (!isFile(roadmap)) throw new JigError("not-found", noRoadmap(sid, where));
    const raw = readByteString(roadmap) ?? "";
    const crlf = (raw.split("\n", 1)[0] as string).endsWith("\r");
    const norm = raw.replace(/\r/g, "");
    // The first item that names the task and is still open: the one the answer reports. The rewrite keeps the roadmap's
    // structure, so its place stays.
    const m = mapLoad(norm);
    const first = m.items.findIndex((it) => it.task === tid && !it.checked);
    const check = dropRoadmapCheck(sid, tid, where, norm);
    if (check !== undefined) refuse(check);
    const rw = dropRewrite(norm, tid, suffix);
    if (rw.rc !== 0) throw die(`spec drop: could not read ${rel} on ${where}`);
    if (first < 0) throw die(`spec drop: could not find the item ${tid} closed in ${rel}`);

    const reason = taskState(tdir, "abandoned_reason");
    const moved = taskState(tdir, "moved_to");
    const msg = `Close ${tid} in the roadmap of ${sid}\n\n${moved !== "" ? `Moved to ${moved}. ` : ""}${reason !== "" ? reason : "Abandoned."}\n`;

    ot.claim();
    const body = crlf ? awkLines(rw.text).map((l) => `${l}\r\n`).join("") : rw.text;
    if (!writeByteString(roadmap, body)) throw die(`spec drop: could not write ${rel}`);
    ot.recordChanged();
    const msgFile = ot.tempFile("jig-spec-drop");
    writeByteString(msgFile, msg);
    await ot.commitPaths(msgFile, [rel]);
    await ot.ship(
      `Roadmap edits: ${sid}`,
      `Edits to the roadmap of \`${sid}\`, made through Jig on a branch of its own: nobody's checkout moved. Each commit is one edit, and further edits land here.`,
    );

    // The item as the roadmap now has it, by its place.
    const m2 = mapLoad((readByteString(roadmap) ?? "").replace(/\r/g, ""));
    const it = m2.items[first] as MapItem;
    const phase = (m2.sections[it.sec] as { phase: string }).phase;
    if (asJson) {
      out.out(`{"spec":${jsonQuote(sid)},"task":${jsonQuote(tid)},"item":${itemJson(it, phase)},"write":${bytesOf(ot.answerJson())}}\n`);
    } else {
      out.out(`spec drop: ${tid} closed in ${rel}\n`);
      out.out(`${rw.out.map((l) => `  ${l}`).join("\n")}\n`);
      out.out(bytesOf(ot.answerText()));
    }
  } finally {
    await ot.close();
  }
}

// --- in the checkout ------------------------------------------------------------------------------------------------

/** `_spec_done_phase_refusal <task-id> <task-dir> drop`: why `spec drop` must not run in a phase run's task branch, or "". */
async function phaseRefusal(ctx: JigCtx, tid: string, tdir: string): Promise<string> {
  const phase = taskState(tdir, "autopilot_phase");
  if (phase === "") return "";
  const branch = taskState(tdir, "branch");
  if (branch === "") return "";
  if ((await headBranch(ctx)) !== textOf(branch)) return "";
  return `spec drop: ${tid} runs in phase ${textOf(phase)}; in a phase run the coordinator rewrites its roadmap item after the merge, in the epic checkout: jig spec drop ${tid}`;
}

/**
 * `_spec_drop_own_branch_refusal`: HEAD is the abandoned task's own branch, which never ships. An edit there would stay
 * in that tree and never reach the base.
 */
async function ownBranchRefusal(ctx: JigCtx, tid: string, tdir: string): Promise<string> {
  const branch = taskState(tdir, "branch");
  if (branch === "") return "";
  // Only a branch the task was started on is its own: a filed task's recorded branch with no fork point, or a project on
  // one branch whose task records the base itself, is not.
  if (taskState(tdir, "base_commit") === "") return "";
  const b = textOf(branch);
  if ((await headBranch(ctx)) !== b) return "";
  const base = taskBase(ctx, tid);
  if (b === base) return "";
  if (b === cfg(ctx, ctx.keys, "git.base_branch", "main")) return "";
  return `spec drop: ${tid} is checked out here on its own branch, which never ships; run jig spec drop ${tid} in a checkout of ${base}`;
}

/** The exit 3 of `spec drop`: the reason on stderr, which the dispatcher prints bare. */
function exit3(out: SpecOut, line: string): never {
  out.err(`${line}\n`);
  throw new SpecExit(3);
}

function warn(out: SpecOut, msg: string): void {
  out.err(`jig: warning: ${msg}\n`);
}

/**
 * `_spec_drop_to_spec_branch`: for a spec with no open epic, put HEAD on `spec/<sid>` the way `spec resume` does, before
 * the roadmap is edited. Returns false when nothing is left to do.
 */
async function toSpecBranch(ctx: JigCtx, tid: string, sid: string, roadmap: string, suffix: string, def: string, out: SpecOut): Promise<boolean> {
  const branch = `spec/${sid}`;
  const here = await headBranch(ctx);
  if (here === branch) return true;
  if (here !== def) {
    exit3(out, `spec drop: ${tid} lands on ${def} through ${branch}, and neither is checked out here; run jig spec drop ${tid} on ${def} or on ${branch}`);
  }
  const rw = readByteString(roadmap);
  const rc = rw === undefined ? 2 : dropRewrite(rw, tid, suffix).rc;
  switch (rc) {
    case 0:
      break;
    case 3:
      out.out(`spec drop: no item in ${AI_DIR}/specs/${sid}/roadmap.md names ${tid}; nothing to rewrite\n`);
      return false;
    case 4:
      out.out(`spec drop: ${tid} already closed in ${AI_DIR}/specs/${sid}/roadmap.md\n`);
      return false;
    default:
      throw die(`spec drop: could not read ${AI_DIR}/specs/${sid}/roadmap.md`);
  }
  await refuseDirty(ctx, "spec drop");
  let on = branch;
  if (!(await switchToExisting(ctx, sid, "spec drop", def, out))) on = await cutOwnBranch(ctx, sid, "spec drop");
  out.out(`spec drop: switched to ${on}\n`);
  return true;
}

/**
 * `_spec_drop_commit`: land the edit on `spec/<sid>` as a local commit of the roadmap alone, so that neither the default
 * branch nor the tree is left holding it; push and the pull request stay `spec ship`'s.
 */
async function dropCommit(ctx: JigCtx, tid: string, sid: string, rel: string, clean: boolean, tdir: string, out: SpecOut): Promise<void> {
  const branch = `spec/${sid}`;
  const { level, key } = shipLevel(ctx);
  if (level === "none") {
    out.out(`spec drop: ${key} is none in this clone; commit ${rel} on ${branch} and open its pull request yourself\n`);
    return;
  }
  if (!clean) {
    out.out(`spec drop: ${rel} holds changes not committed on ${branch} yet; land them together with jig spec ship ${sid} --message-file <file>\n`);
    return;
  }
  const reason = taskState(tdir, "abandoned_reason");
  const moved = taskState(tdir, "moved_to");
  const r = await git(ctx, ctx.root, [
    "commit",
    "--quiet",
    "-m",
    `Close ${tid} in the roadmap of ${sid}`,
    "-m",
    `${moved !== "" ? `Moved to ${textOf(moved)}. ` : ""}${reason !== "" ? textOf(reason) : "Abandoned."}`,
    "--",
    rel,
  ]);
  if (r.code === 0) {
    const short = gitText((await git(ctx, ctx.root, ["rev-parse", "--short", "HEAD"])).stdout).replace(/\n+$/, "");
    out.out(`spec drop: committed ${short} on ${branch}; land it with jig spec ship ${sid} --message-file <file>\n`);
  } else {
    warn(out, `spec drop: could not commit ${rel} on ${branch}; commit it yourself, then jig spec ship ${sid} --message-file <file>`);
  }
}

/** The text form: the roadmap edited in this checkout. */
async function dropInCheckout(init: () => Promise<JigCtx>, args: readonly string[], out: SpecOut): Promise<void> {
  if (args.length < 1) throw die("spec drop: missing task id (usage: jig spec drop <task-id>)");
  if (args.length !== 1) throw die(`spec drop: unexpected argument: ${args[1] as string}`);
  const tid = args[0] as string;
  const ctx = await init();
  const tdir = taskDirOf(ctx.root, tid);
  if (tdir === undefined) throw die(`spec drop: invalid task id: ${tid}`);
  const taskMd = paths.join(tdir, "task.md");
  if (!isFile(taskMd)) throw die(`spec drop: unknown task: ${tid} (no ${AI_DIR}/workspace/tasks/${tid}/task.md)`);
  const st = taskState(tdir, "status");
  const from = taskState(tdir, "archived_from");
  if (!(st === "abandoned" || (st === "archived" && from === "abandoned"))) {
    throw die(`spec drop: ${tid} is ${st === "" ? "unknown" : textOf(st)}; abandon it first: jig task abandon ${tid} --reason <text>`);
  }
  let refusal = await phaseRefusal(ctx, tid, tdir);
  if (refusal === "") refusal = await ownBranchRefusal(ctx, tid, tdir);
  if (refusal !== "") exit3(out, refusal);
  const link = taskLink(isReadableFile(taskMd) ? readByteString(taskMd) : undefined);
  if (link.kind === "conflict") throw die(`spec drop: ${tid} links to more than one spec in its task.md`);
  const sid = link.id;
  if (sid === "") {
    out.out(`spec drop: ${tid} is not linked to a spec\n`);
    return;
  }
  if ((ctx.env["JIG_INTERNAL_SPEC_REMOVING"] ?? "") === sid) {
    out.out(`spec drop: spec ${sid} is being removed; nothing to rewrite\n`);
    return;
  }
  // A spec that is not here, or has no roadmap yet, has no item to say anything: an ordinary state, never a reason to fail
  // the abandon that ran this.
  const rel = `${AI_DIR}/specs/${sid}/roadmap.md`;
  const roadmap = paths.join(ctx.root, AI_DIR, "specs", sid, "roadmap.md");
  if (!isFile(roadmap)) {
    out.out(`spec drop: ${AI_DIR}/specs/${sid}/ has no roadmap.md here; nothing to rewrite\n`);
    return;
  }
  const suffix = dropSuffix(ctx, tdir);

  // Where the edit has to land. A spec with an open epic: the epic, whose copy of the roadmap is the current one,
  // whatever base the task recorded. A spec without one whose task belongs on the default branch: `spec/<sid>`. Anything
  // else: the task's own base when it started, else what `task start` would have cut it from, and only on a checkout of
  // it.
  let epic = epicOf(roadmap);
  epic = epic.endsWith(" open") ? epic.slice(0, -" open".length) : "";
  const def = cfg(ctx, ctx.keys, "git.base_branch", "main");
  let base = textOf(epic);
  if (base === "") base = textOf(taskState(tdir, "base_branch"));
  if (base === "") base = taskBase(ctx, tid);
  let onSpec = false;
  let clean = false;
  if (epic === "" && base === def) {
    onSpec = true;
    const hereBefore = await headBranch(ctx);
    if (!(await toSpecBranch(ctx, tid, sid, roadmap, suffix, def, out))) return;
    // A `spec/<sid>` left from an earlier session may predate the item the default branch holds: nothing would be closed,
    // and HEAD would have moved for nothing. Back to the default branch, naming what to do.
    const text = isFile(roadmap) ? readByteString(roadmap) : undefined;
    const rc = text === undefined ? 3 : dropRewrite(text, tid, suffix).rc;
    if (rc === 3 && hereBefore === def) {
      if ((await git(ctx, ctx.root, ["switch", "--quiet", def])).code !== 0) {
        throw die(`spec drop: spec/${sid} does not name ${tid}, and switching back to ${def} failed`);
      }
      exit3(
        out,
        `spec drop: spec/${sid} does not name ${tid}, ${def} does; switched back to ${def}. Merge ${def} into spec/${sid}, then run jig spec drop ${tid} again`,
      );
    }
    if (!isFile(roadmap)) {
      out.out(`spec drop: spec/${sid} has no ${rel}; nothing to rewrite\n`);
      return;
    }
    if ((await git(ctx, ctx.root, ["ls-files", "--error-unmatch", "--", rel])).code === 0 && (await git(ctx, ctx.root, ["diff", "--quiet", "HEAD", "--", rel])).code === 0) {
      clean = true;
    }
  } else if ((await headBranch(ctx)) !== base) {
    exit3(out, `spec drop: ${tid} lands on ${base}, which is not checked out here; run jig spec drop ${tid} in a checkout of ${base}`);
  }

  const current = readByteString(roadmap);
  const rw = current === undefined ? undefined : dropRewrite(current, tid, suffix);
  if (rw === undefined) throw die(`spec drop: could not read ${rel}`);
  switch (rw.rc) {
    case 0: {
      if (!replaceByteString(roadmap, rw.text, `${roadmap}.tmp.${process.pid}`)) throw die(`spec drop: could not write ${rel}`);
      raise(ctx, out);
      out.out(`spec drop: ${tid} closed in ${rel}\n`);
      out.out(`${rw.out.map((l) => `  ${l}`).join("\n")}\n`);
      if (onSpec) {
        await dropCommit(ctx, tid, sid, rel, clean, tdir, out);
      } else {
        // On an epic the way a phase run's checkmarks are made: a commit on the epic, by whoever runs this there.
        out.out(`spec drop: commit ${rel} on ${base} now, as the checkmarks of a phase run are\n`);
      }
      completeHint(sid, rw.text, out);
      break;
    }
    case 3:
      out.out(`spec drop: no item in ${rel} names ${tid}; nothing to rewrite\n`);
      break;
    default:
      out.out(`spec drop: ${tid} already closed in ${rel}\n`);
  }
}

/** `spec_drop <args>`; `json` when `--json` was among them (the producer of `json_run`). */
export async function specDrop(init: () => Promise<JigCtx>, args: readonly string[], json: boolean, out: SpecOut): Promise<void> {
  if (json || args.includes("--revision")) return dropInOwnTree(init, args, json, out);
  return dropInCheckout(init, args, out);
}
