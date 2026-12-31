// `jig spec plan <id> --phase <n> [--format text|tsv]` (spec_plan, _spec_plan_parse, _spec_plan_enrich,
// _spec_plan_decide and _spec_plan_text in scripts/lib/spec.sh): a phase's waves of a roadmap against the tasks'
// workspaces: what may start now, what to file first, what holds a wave up. Read only.
//
// The four stages are bash's pipeline, awk program for awk program, over byte strings (one character per byte, as awk
// reads them in the C locale); each hands the next its rows as tab-separated lines, the way the pipe did.

import type { JigCtx } from "../context.ts";
import { die } from "../errors.ts";
import { paths } from "../os/paths.ts";
import { autopilotBuilding, parallelLimit } from "../queue/next.ts";
import { isFile, readByteString } from "../storage/spec.ts";
import { awkNum, awkStr, EM, lowerAscii, NSP, RE_SPACES, SP, trim } from "./awk.ts";
import { showPath } from "./git.ts";
import type { SpecOut } from "./out.ts";
import { bytesOf, padBytes } from "./out.ts";
import { AI_DIR, epicBranch, epicOf, mergedTaskWhy, roadmapRef, specsDir, validId } from "./project.ts";
import { awkLines } from "./roadmap.ts";
import { taskDirOf, taskState } from "./task.ts";
import { withEpicHint } from "./onepic.ts";

const RE_HEADING = new RegExp(`^##${SP}`);
const RE_HEADING_LEAD = new RegExp(`^##${SP}+`);
const RE_PHASE = new RegExp(`^Phase${SP}+[0-9]+`);
const RE_PHASE_LEAD = new RegExp(`^Phase${SP}+`);
const RE_PHASE_NUM = new RegExp(`^[0-9]+${SP}*`);
const RE_PHASE_DASH = new RegExp(`^(${EM}|--|-|:)${SP}*`);
const RE_WAVES = new RegExp(`^Waves${SP}*$`);
const RE_ITEM = new RegExp(`^${SP}*[-*]${SP}+\\[[ xX]\\]`);
const RE_ITEM_LEAD = new RegExp(`^${SP}*[-*]${SP}+\\[[ xX]\\]${SP}*`);
const RE_WAVE = new RegExp(`^[0-9]+\\.${SP}`);
const RE_WAVE_LEAD = new RegExp(`^[0-9]+\\.${SP}*`);
const RE_CONT = new RegExp(`^${SP}+${NSP}`);
const RE_FILED = new RegExp(`^\`[A-Za-z0-9._-]+\`${SP}+(${EM}|--|-)${SP}`);
const RE_FILED_LEAD = new RegExp(`^\`[^\`]*\`${SP}+(${EM}|--|-)${SP}+`);
const RE_FOG_LEAD = new RegExp(`^fog:${SP}*`);
const RE_AFTER = new RegExp(`${SP}\\(after:`);
const RE_DASH = new RegExp(`${SP}(${EM}|--|-)${SP}`);

/** A name as two writings of it compare: no backticks, spaces folded, A-Z folded. */
export function norm(s: string): string {
  return lowerAscii(trim(s.replace(/`/g, "").replace(RE_SPACES, " ")));
}

function clean(s: string): string {
  const t = trim(s.replace(/\t/g, " "));
  return t === "" ? "-" : t;
}

interface RawItem {
  readonly phase: string;
  readonly checked: boolean;
  text: string;
}

interface Item {
  readonly phase: string;
  readonly checked: boolean;
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly norm: string;
  /** The text as written and without its filing or `fog:`, each as `norm` gives it. */
  readonly whole: readonly string[];
}

/** An item as the Waves entries and `jig spec item` name it: by its task id, or by `norm`, its name. */
export function finishItem(raw: RawItem): Item {
  let t = raw.text;
  let kind = "plain";
  let tid = "";
  if (RE_FILED.test(t)) {
    tid = t.slice(1).replace(/`[\s\S]*$/, "");
    // The same grammar as jig_valid_id: no leading dot or dash.
    if (/^[.-]/.test(tid)) tid = "";
    else {
      t = t.replace(RE_FILED_LEAD, "");
      kind = "filed";
    }
  } else if (t.startsWith("fog:")) {
    t = t.replace(RE_FOG_LEAD, "");
    kind = "fog";
  }
  const whole = [norm(raw.text), norm(t)];
  let at = t.search(RE_AFTER);
  if (at >= 0) t = t.slice(0, at);
  at = t.search(RE_DASH);
  if (at >= 0) t = t.slice(0, at);
  return { phase: raw.phase, checked: raw.checked, id: tid, kind, title: clean(t), norm: norm(t), whole };
}

/**
 * `_spec_plan_parse`: the roadmap as rows, all phases:
 *   phase <n> <title> | waves | wave <n> | problem <wave> <unmatched|ambiguous|repeated> <entry>
 *   item <phase|-> <wave|-> <checked 0|1> <task-id|-> <filed|fog|plain> <title>
 * `lines` are the records awk reads.
 */
export function planParse(lines: readonly string[]): string[][] {
  const rows: string[][] = [];
  const raws: RawItem[] = [];
  let cur: RawItem | undefined;
  const items: Item[] = [];
  let phase = "-";
  let inwaves = false;
  let wn: number | undefined;
  let wtext = "";
  const seenw = new Set<number>();
  const worder: number[] = [];
  const went: string[] = [];
  const ewave: number[] = [];

  const endItem = (): void => {
    if (cur === undefined) return;
    items.push(finishItem(cur));
    cur = undefined;
  };
  const endWave = (): void => {
    if (wn === undefined) return;
    for (const part of wtext.split(";")) {
      let e = trim(part);
      e = trim(e.replace(/\.$/, ""));
      if (e === "" || e.startsWith("<")) continue;
      went.push(e);
      ewave.push(wn);
    }
    wn = undefined;
  };

  for (const line of lines) {
    if (RE_HEADING.test(line)) {
      endItem();
      endWave();
      let h = line.replace(RE_HEADING_LEAD, "").replace(/\t/g, " ");
      inwaves = false;
      if (RE_PHASE.test(h)) {
        h = h.replace(RE_PHASE_LEAD, "");
        phase = awkStr(awkNum(h.replace(/[^0-9][\s\S]*$/, "")));
        h = h.replace(RE_PHASE_NUM, "").replace(RE_PHASE_DASH, "");
        rows.push(["phase", phase, clean(h)]);
      } else {
        phase = "-";
        if (RE_WAVES.test(h)) {
          inwaves = true;
          rows.push(["waves"]);
        }
      }
      continue;
    }
    if (RE_ITEM.test(line)) {
      endItem();
      endWave();
      const t = line.replace(RE_ITEM_LEAD, "");
      if (t.startsWith("<")) continue;
      cur = { phase, checked: /\[[xX]\]/.test(line), text: t };
      raws.push(cur);
      continue;
    }
    if (inwaves && RE_WAVE.test(line)) {
      endItem();
      endWave();
      wn = awkNum(line.replace(/\.[\s\S]*$/, ""));
      if (!seenw.has(wn)) {
        seenw.add(wn);
        worder.push(wn);
      }
      wtext = line.replace(RE_WAVE_LEAD, "");
      continue;
    }
    if (RE_CONT.test(line)) {
      if (cur !== undefined) {
        cur.text = `${cur.text} ${trim(line)}`;
        continue;
      }
      if (wn !== undefined) {
        wtext = `${wtext} ${trim(line)}`;
        continue;
      }
    }
    endItem();
    endWave();
  }
  endItem();
  endWave();

  for (const w of worder) rows.push(["wave", awkStr(w)]);
  const first = new Map<number, number>();
  const rep = new Set<number>();
  for (let k = 0; k < went.length; k++) {
    const e = went[k] as string;
    const eid = trim(e.replace(/`/g, ""));
    const en = norm(e);
    let cnt = 0;
    let hit = -1;
    for (let i = 0; i < items.length; i++) {
      const it = items[i] as Item;
      if ((it.id !== "" && eid === it.id) || (it.norm !== "" && en === it.norm)) {
        cnt++;
        hit = i;
      }
    }
    const wave = awkStr(ewave[k] as number);
    if (cnt === 0) {
      rows.push(["problem", wave, "unmatched", clean(e)]);
      continue;
    }
    if (cnt > 1) {
      rows.push(["problem", wave, "ambiguous", clean(e)]);
      continue;
    }
    if (!first.has(hit)) {
      first.set(hit, k);
      continue;
    }
    if (!rep.has(hit)) {
      rep.add(hit);
      const f = first.get(hit) as number;
      rows.push(["problem", awkStr(ewave[f] as number), "repeated", clean(went[f] as string)]);
    }
    rows.push(["problem", wave, "repeated", clean(e)]);
  }
  for (let i = 0; i < items.length; i++) {
    const it = items[i] as Item;
    const f = first.get(i);
    const w = f !== undefined && !rep.has(i) ? awkStr(ewave[f] as number) : "-";
    rows.push(["item", it.phase, w, it.checked ? "1" : "0", it.id === "" ? "-" : it.id, it.kind, it.title]);
  }
  return rows;
}

/**
 * `_spec_plan_enrich`: each `item` row replaced by
 *   item <phase> <wave> <task-id|-> <state> <merged> <paused> <autopilot> <building> <title>
 * from the task's workspace in this checkout and the tasks known to have merged; every other row passes through.
 */
export function planEnrich(ctx: JigCtx, rows: readonly string[][], merged: ReadonlyMap<string, string>): string[] {
  const out: string[] = [];
  for (const row of rows) {
    if (row[0] !== "item") {
      out.push(row.join("\t"));
      continue;
    }
    const [, iphase, wave, checked, tid, ikind, ititle] = row as [string, string, string, string, string, string, string];
    let state = "";
    let mergedAs = "no";
    let paused = "false";
    let autopilot = "-";
    let building = "0";
    if (checked === "1") mergedAs = "roadmap";
    if (ikind === "fog") {
      state = "fog";
    } else if (tid === "-") {
      state = "not-filed";
      if (checked === "1") state = "done";
    } else {
      const tdir = taskDirOf(ctx.root, tid);
      if (tdir !== undefined && isFile(paths.join(tdir, "state"))) {
        const st = taskState(tdir, "status");
        state = st === "" ? "unknown" : st;
        if (st === "active" && (taskState(tdir, "branch") === "" || taskState(tdir, "base_commit") === "")) state = "not-started";
        if (taskState(tdir, "paused") === "true") paused = "true";
        autopilot = taskState(tdir, "autopilot");
        if (autopilot === "") autopilot = "-";
        if (autopilotBuilding(ctx, tid)) building = "1";
      } else {
        state = "no-workspace";
        if (checked === "1") state = "done";
      }
      if (mergedAs === "no") {
        const why = merged.get(tid);
        if (why === "closed" || why === "housekeeping") mergedAs = why;
      }
    }
    out.push(["item", iphase, wave, tid, state, mergedAs, paused, autopilot, building, ititle].join("\t"));
  }
  return out;
}

interface Row {
  readonly ph: string;
  readonly wv: string;
  readonly id: string;
  readonly st: string;
  readonly mg: string;
  readonly pa: string;
  readonly ap: string;
  readonly bd: string;
  readonly ti: string;
}

/**
 * `_spec_plan_decide`: the enriched rows, the phase and the slot limit; the TSV `spec plan` documents. A wave is merged
 * when every item in it merged and none of its entries is a problem; it is open when every wave numbered below it is
 * merged. Only an open wave's items may start.
 */
export function planDecide(lines: readonly string[], phase: string, limit: number): string[] {
  const want = awkNum(phase);
  const known = new Set<number>();
  const wl: number[] = [];
  const problems: string[] = [];
  const bad = new Set<number>();
  const unmerged = new Set<number>();
  const items: Row[] = [];
  for (const line of lines) {
    const f = line.split("\t");
    const g = (n: number): string => f[n - 1] ?? "";
    if (g(1) === "wave") {
      const w = awkNum(g(2));
      if (!known.has(w)) {
        known.add(w);
        wl.push(w);
      }
    } else if (g(1) === "problem") {
      problems.push(line);
      if (g(2) !== "-") bad.add(awkNum(g(2)));
    } else if (g(1) === "item") {
      const it: Row = { ph: g(2), wv: g(3), id: g(4), st: g(5), mg: g(6), pa: g(7), ap: g(8), bd: g(9), ti: g(10) };
      items.push(it);
      if (it.wv !== "-" && it.mg === "no") unmerged.add(awkNum(it.wv));
    }
  }
  wl.sort((a, b) => a - b);
  const merged = new Map<number, boolean>();
  const open = new Map<number, boolean>();
  let prev = true;
  for (const w of wl) {
    const m = !unmerged.has(w) && !bad.has(w);
    merged.set(w, m);
    open.set(w, prev);
    if (!m) prev = false;
  }
  let building = 0;
  for (const w of wl) {
    if (merged.get(w) === true || open.get(w) !== true) continue;
    for (const it of items) if (it.wv !== "-" && awkNum(it.wv) === w && awkNum(it.bd) === 1) building++;
  }
  const nextOf = (it: Row): string => {
    if (it.mg !== "no") return "done";
    if (it.wv === "-") return "unscheduled";
    if (open.get(awkNum(it.wv)) !== true) return "wait";
    switch (it.st) {
      case "fog":
        return "fog";
      case "not-filed":
        return "file";
      case "no-workspace":
        return "find";
      case "not-started":
        return "start";
      case "abandoned":
        return "abandoned";
      case "archived":
        return "unarchive";
      default:
        return "running";
    }
  };
  const itemRow = (it: Row): string => ["item", it.wv, it.id, it.st, it.mg, it.pa, it.ap, nextOf(it), it.ti].join("\t");
  const inPhase = (it: Row): boolean => it.ph !== "-" && awkNum(it.ph) === want;

  const out: string[] = [["parallel", awkStr(limit), awkStr(building)].join("\t")];
  let firstwait: number | undefined;
  for (const w of wl) {
    const here = items.filter((it) => inPhase(it) && it.wv !== "-" && awkNum(it.wv) === w);
    if (here.length === 0) continue;
    const wstate = merged.get(w) === true ? "merged" : open.get(w) === true ? "open" : "waiting";
    if (wstate === "waiting" && firstwait === undefined) firstwait = w;
    out.push(["wave", awkStr(w), wstate].join("\t"));
    for (const it of here) out.push(itemRow(it));
  }
  for (const it of items) if (inPhase(it) && it.wv === "-") out.push(itemRow(it));
  if (firstwait !== undefined) {
    for (const w of wl) {
      if (!(w < firstwait)) break;
      for (const it of items) {
        if (it.wv !== "-" && awkNum(it.wv) === w && it.mg === "no") out.push(["blocker", awkStr(w), it.id, it.st, it.ti].join("\t"));
      }
    }
  }
  for (const p of problems) out.push(p);
  return out;
}

function label(s: string, p: string, a: string, m: string): string {
  let l = s;
  if (s === "not-filed") l = "not filed";
  else if (s === "no-workspace") l = "no workspace here";
  else if (s === "not-started") l = "not started";
  if (m === "housekeeping") l += ", merged";
  if (p === "true") l += ", paused";
  if (a !== "-") l += `, autopilot ${a}`;
  return l;
}

const DASH = bytesOf(" — ");

/** `_spec_plan_text`: the TSV for a person, as a byte string. `phase` is the argument as given, `title` and `source` byte strings. */
export function planText(lines: readonly string[], phase: string, title: string, source: string): string {
  let wid = 0;
  let wl = 0;
  let wn = 0;
  let bid = 0;
  let bl = 0;
  const rows = lines.map((l) => l.split("\t"));
  for (const f of rows) {
    const g = (n: number): string => f[n - 1] ?? "";
    if (g(1) === "item") {
      const l = label(g(4), g(6), g(7), g(5));
      wid = Math.max(wid, g(3).length);
      wl = Math.max(wl, l.length);
      wn = Math.max(wn, g(8).length);
    } else if (g(1) === "blocker") {
      const l = label(g(4), "false", "-", "no");
      bid = Math.max(bid, g(3).length);
      bl = Math.max(bl, l.length);
    }
  }
  let out = `Phase ${phase}${title === "" || title === "-" ? "" : DASH + title}\n`;
  out += `roadmap: ${source}\n`;
  let nitems = 0;
  let loose = false;
  let blockers = 0;
  let start = "";
  let file = "";
  let limit = 0;
  let building = 0;
  for (const f of rows) {
    const g = (n: number): string => f[n - 1] ?? "";
    if (g(1) === "parallel") {
      limit = awkNum(g(2));
      building = awkNum(g(3));
    } else if (g(1) === "wave") {
      out += `wave ${g(2)}${DASH}${g(3)}\n`;
    } else if (g(1) === "item") {
      nitems++;
      if (g(2) === "-" && !loose) {
        out += "not in any wave:\n";
        loose = true;
      }
      out += `  ${padBytes(g(3), wid)}  ${padBytes(label(g(4), g(6), g(7), g(5)), wl)}  ${padBytes(g(8), wn)}  ${g(9)}\n`;
      if (g(8) === "start") start += (start === "" ? "" : ", ") + g(3);
      if (g(8) === "file") file += (file === "" ? "" : "; ") + g(9);
    } else if (g(1) === "blocker") {
      if (blockers === 0) out += "waiting on earlier waves:\n";
      blockers++;
      out += `  wave ${g(2)}  ${padBytes(g(3), bid)}  ${padBytes(label(g(4), "false", "-", "no"), bl)}  ${g(5)}\n`;
    } else if (g(1) === "problem") {
      const why =
        g(3) === "unmatched"
          ? "names no roadmap item"
          : g(3) === "ambiguous"
            ? "names more than one roadmap item"
            : "names an item another wave entry names too";
      out += `problem: wave ${g(2)} entry "${g(4)}" ${why}\n`;
    }
  }
  if (nitems === 0) out += "no items in this phase\n";
  const free = Math.max(0, limit - building);
  out += `may start now: ${start === "" ? "none" : start} (${free} of ${limit} slots free)\n`;
  if (file !== "") out += `to file first: ${file}\n`;
  return out;
}

/** `spec_plan`. */
export async function specPlan(init: () => Promise<JigCtx>, args: readonly string[], out: SpecOut): Promise<void> {
  let id = "";
  let phase = "";
  let format = "text";
  for (let i = 0; i < args.length; ) {
    const a = args[i] as string;
    if (a === "--phase" || a === "--format") {
      if (args.length - i < 2) throw die(`spec plan: ${a} requires a value`);
      if (a === "--phase") phase = args[i + 1] as string;
      else format = args[i + 1] as string;
      i += 2;
    } else if (a.startsWith("-")) {
      throw die(`spec plan: unknown argument: ${a}`);
    } else {
      if (id !== "") throw die(`spec plan: unexpected argument: ${a}`);
      id = a;
      i++;
    }
  }
  if (id === "") throw die("spec plan: missing spec id (usage: jig spec plan <id> --phase <n> [--format text|tsv])");
  if (!validId(id)) throw die(`spec plan: invalid spec id: ${id}`);
  if (phase === "") throw die("spec plan: missing --phase <n>");
  if (/[^0-9]/.test(phase)) throw die(`spec plan: --phase takes a phase number: ${phase}`);
  if (format !== "text" && format !== "tsv") throw die(`spec plan: --format is text or tsv: ${format}`);
  const ctx = await init();

  const roadmap = paths.join(specsDir(ctx.root), id, "roadmap.md");
  const rel = `${AI_DIR}/specs/${id}/roadmap.md`;
  if (!isFile(roadmap)) throw die(await withEpicHint(ctx, id, `spec plan: no such spec, or it has no roadmap: ${rel}`));
  const loc = await roadmapRef(ctx, id);
  if (loc.rc !== 0) {
    const epic = epicOf(roadmap);
    // The branch is bytes of the roadmap; the message is text.
    const branch = Buffer.from(epicBranch(epic), "latin1").toString("utf8");
    if (loc.rc === 2) throw die(`spec plan: git rejects the epic branch name ${branch} in ${rel}`);
    throw die(`spec plan: ${id} is built on ${branch}, which this checkout has no branch of; fetch it first`);
  }
  let source = rel;
  let text: string | undefined;
  if (loc.ref !== "") {
    source = loc.source;
    text = await showPath(ctx, loc.ref, rel);
    if (text === undefined) throw die(`spec plan: ${source} has no ${rel}`);
  } else {
    text = readByteString(roadmap);
    if (text === undefined) throw die(`spec plan: cannot read ${rel}`);
  }

  const parsed = planParse(awkLines(`${text.replace(/\n+$/, "")}\n`));
  if (!parsed.some((r) => r.length === 1 && r[0] === "waves")) {
    throw die(`spec plan: ${source} has no \`## Waves\` list; a phase run starts tasks by wave`);
  }
  const want = awkNum(phase);
  const found = parsed.find((r) => r[0] === "phase" && awkNum(r[1] as string) === want);
  if (found === undefined) throw die(`spec plan: ${source} has no Phase ${phase}`);
  const title = found[2] as string;

  const rows = planDecide(planEnrich(ctx, parsed, mergedTaskWhy(ctx.root)), phase, parallelLimit(ctx));
  if (format === "tsv") {
    out.out(`${rows.join("\n")}\n`);
    return;
  }
  out.out(planText(rows, phase, title, bytesOf(source)));
}
