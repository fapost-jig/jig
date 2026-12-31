// What a spec's files say, read the way scripts/lib/spec.sh and common.sh read them: the counting of a roadmap
// (spec_phase_counts), the handles of its items (_spec_item_ids), the `Epic:` and `Release:` lines, the title and the
// summary of spec.md. Pure: every text is a byte string (one character per byte), as bash reads it in the C locale,
// and `[[:space:]]` is the six ASCII spaces, never what JavaScript's `\s` takes.

/** `[[:space:]]` in the C locale. */
const SP = "[ \\t\\n\\v\\f\\r]";
const NSP = "[^ \\t\\n\\v\\f\\r]";
/** `—` as its UTF-8 bytes in a byte string. */
const EM = "â\u0080\u0094";

const RE_HEADING = new RegExp(`^##${SP}`);
const RE_HEADING_LEAD = new RegExp(`^##${SP}+`);
const RE_PHASE = new RegExp(`^Phase${SP}+[0-9]+`);
const RE_PHASE_LEAD = new RegExp(`^Phase${SP}+`);
const RE_PHASE_NUM = new RegExp(`^[0-9]+${SP}*`);
const RE_PHASE_DASH = new RegExp(`^(${EM}|--|-|:)${SP}*`);
const RE_ITEM = new RegExp(`^${SP}*[-*]${SP}+\\[[ xX]\\]`);
const RE_ITEM_LEAD = new RegExp(`^${SP}*[-*]${SP}+\\[[ xX]\\]${SP}*`);
const RE_FILED = new RegExp(`^\`[A-Za-z0-9._-]+\`${SP}+(${EM}|-|--)${SP}`);
const RE_FILED_LEAD = new RegExp(`^\`[A-Za-z0-9._-]+\`${SP}+(${EM}|--|-)${SP}+`);
const RE_FOG_LEAD = new RegExp(`^fog:${SP}*`);
const RE_CONT = new RegExp(`^${SP}+${NSP}`);
const RE_LEAD_SP = new RegExp(`^${SP}+`);
const RE_TRAIL_SP = new RegExp(`${SP}+$`);
const RE_SPACES = new RegExp(`${SP}+`, "g");

/** The records awk reads from a text: split at `\n`, no empty record after a final newline. */
export function awkLines(text: string): string[] {
  if (text === "") return [];
  const parts = text.split("\n");
  if (parts[parts.length - 1] === "") parts.pop();
  return parts;
}

export interface ItemRow {
  readonly kind: "item";
  readonly checked: boolean;
  readonly done: boolean;
  /** The task id the item is filed under, or "". */
  readonly task: string;
  readonly fog: boolean;
  readonly first: number;
  readonly last: number;
  readonly text: string;
}

export interface SectionRow {
  readonly kind: "section";
  readonly head: number;
  readonly last: number;
}

export interface PhaseRow {
  readonly kind: "phase";
  /** The phase number as written, or "-" for a section that is no phase. */
  readonly phase: string;
  /** The title, "-" when there is none. */
  readonly title: string;
  readonly done: number;
  readonly total: number;
  readonly filed: number;
  readonly fog: number;
}

export type CountRow = ItemRow | SectionRow | PhaseRow;

/**
 * `spec_phase_counts <roadmap> [items]`: the roadmap counted by section. Without `items` only the phase rows; with it
 * each item before its section's row, and a section row right before each phase row. `merged` holds the ids of the
 * tasks known to have merged.
 */
export function phaseCounts(text: string, merged: ReadonlySet<string>, items: boolean): CountRow[] {
  const out: CountRow[] = [];
  let phase = "-";
  let title = "";
  let head = 0;
  let done = 0;
  let total = 0;
  let filed = 0;
  let fog = 0;
  let pending = false;
  let ichecked = false;
  let idone = false;
  let itid = "";
  let ifog = false;
  let itext = "";
  let ifirst = 0;
  let ilast = 0;
  const reset = (): void => {
    done = 0;
    total = 0;
    filed = 0;
    fog = 0;
  };
  const flush = (last: number): void => {
    if (phase !== "-" || total > 0) {
      if (items) out.push({ kind: "section", head, last });
      out.push({ kind: "phase", phase, title: title === "" ? "-" : title, done, total, filed, fog });
    }
  };
  const emit = (): void => {
    if (!pending) return;
    const t = itext.replace(/\t/g, " ").replace(RE_TRAIL_SP, "");
    out.push({ kind: "item", checked: ichecked, done: idone, task: itid, fog: ifog, first: ifirst, last: ilast, text: t });
    pending = false;
  };
  const lines = awkLines(text);
  for (let i = 0; i < lines.length; i++) {
    const nr = i + 1;
    const line = lines[i] as string;
    if (RE_HEADING.test(line)) {
      emit();
      flush(nr - 1);
      reset();
      head = nr;
      let h = line.replace(RE_HEADING_LEAD, "").replace(/\t/g, " ");
      if (RE_PHASE.test(h)) {
        h = h.replace(RE_PHASE_LEAD, "");
        phase = h.replace(/[^0-9][\s\S]*$/, "");
        h = h.replace(RE_PHASE_NUM, "").replace(RE_PHASE_DASH, "");
      } else {
        phase = "-";
      }
      title = h;
      continue;
    }
    if (RE_ITEM.test(line)) {
      emit();
      total++;
      const checked = /\[[xX]\]/.test(line);
      const t = line.replace(RE_ITEM_LEAD, "");
      let tid = "";
      let isfog = false;
      if (RE_FILED.test(t)) tid = t.slice(1).replace(/`[\s\S]*$/, "");
      else if (t.startsWith("fog:")) isfog = true;
      const isdone = checked || (tid !== "" && merged.has(tid));
      if (isdone) done++;
      else if (tid !== "") filed++;
      else if (isfog) fog++;
      if (items) {
        pending = true;
        ichecked = checked;
        idone = isdone;
        itid = tid;
        ifog = isfog;
        itext = t;
        ifirst = nr;
        ilast = nr;
      }
      continue;
    }
    if (pending && RE_CONT.test(line)) {
      const t = line.replace(RE_LEAD_SP, "");
      itext = `${itext.replace(RE_TRAIL_SP, "")} ${t}`;
      ilast = nr;
      continue;
    }
    emit();
  }
  emit();
  flush(lines.length);
  return out;
}

/** The text an item's handle is a digest of: without its filing, its spaces folded to one, trimmed by one space. */
function handleText(text: string): string {
  let t = text;
  if (RE_FILED.test(t)) t = t.replace(RE_FILED_LEAD, "");
  else t = t.replace(RE_FOG_LEAD, "");
  t = t.replace(RE_SPACES, " ");
  if (t.startsWith(" ")) t = t.slice(1);
  if (t.endsWith(" ")) t = t.slice(0, -1);
  return t;
}

/** `_spec_item_ids`: each item's handle, `i-<12 hex>` and `-2`, `-3`, … for a repeat, in roadmap order. */
export function itemHandles(rows: readonly CountRow[]): string[] {
  const seen = new Map<string, number>();
  const out: string[] = [];
  for (const r of rows) {
    if (r.kind !== "item") continue;
    const t = handleText(r.text);
    let a = 0;
    let b = 0;
    for (let i = 0; i < t.length; i++) {
      const c = t.charCodeAt(i) & 0xff;
      a = (a * 257 + c + 1) % 16777213;
      b = (b * 263 + c + 1) % 16777183;
    }
    const k = a.toString(16).padStart(6, "0") + b.toString(16).padStart(6, "0");
    const n = (seen.get(k) ?? 0) + 1;
    seen.set(k, n);
    out.push(`i-${k}${n > 1 ? `-${n}` : ""}`);
  }
  return out;
}

/** The sum `spec_progress` prints, from `items` rows and the ids of tasks checked "there" (_spec_progress_sum). */
export function progressLine(rows: readonly CountRow[], there: ReadonlySet<string>): string {
  let done = 0;
  let total = 0;
  let filed = 0;
  let fog = 0;
  let behind = 0;
  for (const r of rows) {
    if (r.kind === "item") {
      if (!r.checked && r.done && !there.has(r.task)) behind++;
    } else if (r.kind === "phase") {
      done += r.done;
      total += r.total;
      filed += r.filed;
      fog += r.fog;
    }
  }
  let line = `roadmap ${done}/${total} done, ${filed} filed, fog ${fog}`;
  if (behind > 0) line += `, ${behind} merged but unchecked`;
  return line;
}

/** Whether any item counted as done while unchecked: the only case `_spec_there_v` asks git about. */
export function hasUncheckedDone(rows: readonly CountRow[]): boolean {
  return rows.some((r) => r.kind === "item" && !r.checked && r.done);
}

/** The lines `read` gives a loop: a last line without a newline included, nothing more. */
function shellLines(text: string): string[] {
  return awkLines(text);
}

const RE_EPIC = new RegExp(`^Epic:${SP}+(${NSP}+)(${SP}+(${EM}|-|--)${SP}+finished)?${SP}*$`);

/**
 * `jig_spec_epic_v`: "<branch> open", "<branch> finished", or "" when the roadmap declares no epic; undefined when two
 * lines disagree (exit 2).
 */
export function epicLine(text: string): string | undefined {
  let found = "";
  let conflict = false;
  for (const line of shellLines(text)) {
    if (!line.startsWith("Epic:")) continue;
    const m = RE_EPIC.exec(line);
    if (m === null) continue;
    const v = `${m[1] as string} ${m[2] === undefined ? "open" : "finished"}`;
    if (found === "") found = v;
    else if (found !== v) conflict = true;
  }
  return conflict ? undefined : found;
}

export type ReleaseAnswer = { readonly level: string } | { readonly invalid: string } | { readonly conflict: true };

/** `spec_release_check`'s reading of the `Release:` lines: the level ("" for none), an invalid value, or two that disagree. */
export function releaseLevel(text: string): ReleaseAnswer {
  let found = "";
  let conflict = false;
  for (const line of awkLines(text)) {
    if (!line.startsWith("Release:")) continue;
    const v = line.replace(new RegExp(`^Release:${SP}*`), "").replace(RE_TRAIL_SP, "");
    if (!/^(patch|minor|major)$/.test(v)) return { invalid: v };
    if (found === "") found = v;
    else if (found !== v) conflict = true;
  }
  return conflict ? { conflict: true } : { level: found };
}

export type SharedIssueAnswer = { readonly issue: string } | { readonly invalid: string } | { readonly conflict: true };

const RE_ISSUE = new RegExp(`^Issue:${SP}+(${NSP}+)${SP}*$`);

/**
 * The `Issue:` line of a roadmap, the tracker issue every item of its spec shares: the issue ("" for none), a line that
 * is not `Issue: <one word>` (its value), or two lines that disagree. Two equal lines are one. Whether the word is a
 * whole issue by the project's `task.issue_pattern` is asked by the commands that read it (./issue.ts).
 */
export function sharedIssue(text: string): SharedIssueAnswer {
  let found = "";
  let conflict = false;
  for (const line of awkLines(text)) {
    if (!line.startsWith("Issue:")) continue;
    const m = RE_ISSUE.exec(line);
    if (m === null) return { invalid: line.replace(/^Issue:/, "").replace(RE_LEAD_SP, "").replace(RE_TRAIL_SP, "") };
    const v = m[1] as string;
    if (found === "") found = v;
    else if (found !== v) conflict = true;
  }
  return conflict ? { conflict: true } : { issue: found };
}

/** `jig_spec_title_v`: the text of the first `# ` heading, its leading spaces dropped; "" when there is none. */
export function specTitle(text: string): string {
  for (const line of shellLines(text)) {
    if (line.length >= 2 && line[0] === "#" && /[ \t\n\v\f\r]/.test(line[1] as string)) {
      return line.slice(1).replace(RE_LEAD_SP, "");
    }
  }
  return "";
}

/** A heading of a spec file: a blank after its `#`s, so a wrapped line that opens with a card's number (`#482`) is not one. */
export const HEADING_LINE = /^#{1,6}(?:[ \t]|$)/;

/** `spec_summary_v`: the `Summary:` paragraph of the head of spec.md, joined by one space; "" when none. */
export function specSummary(text: string): string {
  let out = "";
  let state = 0;
  for (const raw of shellLines(text)) {
    let line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.startsWith("##")) break;
    if (state === 0) {
      if (!line.startsWith("Summary:")) continue;
      line = line.slice("Summary:".length);
      state = 1;
    } else {
      if (HEADING_LINE.test(line)) break;
      state = 2;
    }
    line = line.replace(RE_LEAD_SP, "").replace(RE_TRAIL_SP, "");
    if (line === "") {
      if (state !== 1) break;
      continue;
    }
    out = out === "" ? line : `${out} ${line}`;
  }
  if (out.startsWith("<") && out.endsWith(">") && out.length >= 2) {
    const inner = out.slice(1, -1);
    if (!inner.includes("<") && !inner.includes(">")) out = "";
  }
  return out;
}
