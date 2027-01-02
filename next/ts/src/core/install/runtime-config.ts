// The editor of a runtime's hook configuration (`.claude/settings.json`, `.codex/hooks.json`), pure: text in, text and a
// decision out, no file touched (adr-20261221-jig-connects-its-hooks-into-the-runtime-config). Jig inserts one new group at the
// end of the file's own `hooks.<Event>` list, or replaces the text of its own group, and changes no other byte. A file it cannot
// edit with certainty is refused and left as it is: JSON with comments or a trailing comma, a root or a `hooks` that is not an
// object, an event that is not a list, a key twice on the path. A small scanner of strict JSON finds the positions; after the
// edit the whole result is read back and must be the old value plus exactly the one group, or the edit is refused.

import { createHash } from "node:crypto";
import type { HookEntry, HookGroup } from "./hook-entries.ts";

export type HookAction = "install" | "keep-removed" | "already-placed" | "nothing" | "replace" | "keep-modified" | "keep-conflict" | "keep-malformed" | "keep-ignored";

export interface PlanInput {
  /** The file's text with its BOM, if any; undefined when there is no file. */
  readonly text: string | undefined;
  readonly entry: Pick<HookEntry, "event" | "marker" | "group">;
  /** The hook is connected, by its script's name, in another settings file the runtime reads. */
  readonly elsewhere: boolean;
  /** The hash the manifest records for this hook, "" for none. */
  readonly record: string;
  /** For a file that holds no record (git hides it): the hashes of the groups this entry had before (hook-entries.ts). */
  readonly formerly?: readonly string[];
}

export interface HookPlan {
  readonly action: HookAction;
  /** The whole new text of the file, for `install` and `replace`. */
  readonly text?: string;
  /** The hash to record for the hook when the action takes it (install, replace, already-placed), else "". */
  readonly record: string;
  /** The hash of the group a `replace` takes away. */
  readonly replaced?: string;
  /** Why a file is refused (`keep-malformed`). */
  readonly reason?: string;
}

const BOM = "﻿";

/** The hash a group is recorded under: SHA-1 of its canonical JSON, so the file's formatting does not matter. */
export function hookHash(group: HookGroup): string {
  return createHash("sha1").update(JSON.stringify(group)).digest("hex");
}

/** The file Jig creates when there is none. */
export function createdText(event: string, group: HookGroup): string {
  return `${JSON.stringify({ hooks: { [event]: [group] } }, null, 2)}\n`;
}

// --- the scanner ----------------------------------------------------------------------------------------------------------

interface Node {
  readonly kind: "object" | "array" | "scalar";
  /** The offset of the first character, and of the one after the last. */
  readonly start: number;
  readonly end: number;
  readonly members: readonly Member[];
  readonly items: readonly Node[];
}

interface Member {
  readonly key: string;
  readonly start: number;
  readonly value: Node;
}

const WS = /[ \t\r\n]/;

/** The positions of every value of a text that `JSON.parse` has already accepted; anything else is an error of Jig's own. */
function scan(s: string): Node {
  let i = 0;
  const skip = (): void => {
    while (i < s.length && WS.test(s[i] as string)) i++;
  };
  const string = (): string => {
    const from = i;
    i++;
    while (s[i] !== '"') i += s[i] === "\\" ? 2 : 1;
    i++;
    return JSON.parse(s.slice(from, i)) as string;
  };
  const value = (): Node => {
    skip();
    const start = i;
    const c = s[i];
    if (c === "{") {
      i++;
      const members: Member[] = [];
      skip();
      while (s[i] !== "}") {
        skip();
        const at = i;
        const key = string();
        skip();
        i++; // the colon
        members.push({ key, start: at, value: value() });
        skip();
        if (s[i] === ",") i++;
        skip();
      }
      i++;
      return { kind: "object", start, end: i, members, items: [] };
    }
    if (c === "[") {
      i++;
      const items: Node[] = [];
      skip();
      while (s[i] !== "]") {
        items.push(value());
        skip();
        if (s[i] === ",") i++;
        skip();
      }
      i++;
      return { kind: "array", start, end: i, members: [], items };
    }
    if (c === '"') string();
    else while (i < s.length && !/[,\]} \t\r\n]/.test(s[i] as string)) i++;
    return { kind: "scalar", start, end: i, members: [], items: [] };
  };
  return value();
}

// --- the shape of the file ------------------------------------------------------------------------------------------------

interface Shape {
  readonly nl: string;
  readonly unit: string;
  /** Whether the file has more than one line (not counting a final newline). */
  readonly multiline: boolean;
}

function shapeOf(s: string): Shape {
  const nl = s.includes("\r\n") ? "\r\n" : "\n";
  const multiline = /[\r\n]/.test(s.replace(/[\r\n]+$/, ""));
  // The first indented line of a file is its first level: its whole indentation is one step.
  const lead = /(?:^|\n)([ \t]+)\S/.exec(s)?.[1];
  const unit = lead !== undefined && (/^\t+$/.test(lead) || /^ +$/.test(lead)) ? lead : "  ";
  return { nl, unit, multiline };
}

/** The whitespace at the start of the line that holds `pos`, and whether nothing but whitespace stands before `pos` on it. */
function lineIndent(s: string, pos: number): { indent: string; alone: boolean } {
  const from = s.lastIndexOf("\n", pos - 1) + 1;
  const m = /^[ \t]*/.exec(s.slice(from, pos)) as RegExpExecArray;
  return { indent: m[0], alone: m[0].length === pos - from };
}

/** `value` as JSON text: one line, or broken over lines with the file's step and newline, indented by `ind` after its first line. */
function render(value: unknown, pretty: boolean, ind: string, shape: Shape): string {
  if (!pretty) return JSON.stringify(value);
  return JSON.stringify(value, null, shape.unit)
    .split("\n")
    .map((l, k) => (k === 0 ? l : ind + l))
    .join(shape.nl);
}

// --- the edit -------------------------------------------------------------------------------------------------------------

type Refused = { readonly ok: false; readonly reason: string };
type Edit = { readonly ok: true; readonly text: string; readonly expected: unknown } | Refused;

/** What the file says about the event, once it is known to be an editable file. */
interface Reading {
  readonly body: string;
  readonly bom: string;
  readonly root: Record<string, unknown>;
  readonly tree: Node;
  readonly hooksNode: Node | undefined;
  readonly eventNode: Node | undefined;
  /** The index in the event's list of every group whose command names the marker. */
  readonly ours: readonly number[];
}

const refuse = (reason: string): Refused => ({ ok: false, reason });

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

function namesMarker(group: unknown, marker: string): boolean {
  if (!isObject(group) || !Array.isArray(group["hooks"])) return false;
  return group["hooks"].some((h) => isObject(h) && [h["command"], h["commandWindows"]].some((c) => typeof c === "string" && c.includes(marker)));
}

function read(text: string, event: string, marker: string): { ok: true; r: Reading } | Refused {
  const bom = text.startsWith(BOM) ? BOM : "";
  const body = text.slice(bom.length);
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return refuse("not plain JSON (comments, a trailing comma or other text); Jig edits only plain JSON");
  }
  if (!isObject(parsed)) return refuse("its top level is not an object");
  let tree: Node;
  try {
    tree = scan(body);
  } catch {
    return refuse("could not read its structure");
  }
  const rootHooks = tree.members.filter((m) => m.key === "hooks");
  if (rootHooks.length > 1) return refuse('"hooks" appears twice');
  const hooksNode = rootHooks[0]?.value;
  const hooks = parsed["hooks"];
  if (hooksNode !== undefined && !isObject(hooks)) return refuse('"hooks" is not an object');
  const events = hooksNode === undefined ? [] : hooksNode.members.filter((m) => m.key === event);
  if (events.length > 1) return refuse(`"hooks.${event}" appears twice`);
  const eventNode = events[0]?.value;
  const list = isObject(hooks) ? hooks[event] : undefined;
  if (eventNode !== undefined && !Array.isArray(list)) return refuse(`"hooks.${event}" is not a list`);
  const ours = Array.isArray(list) ? list.flatMap((g, k) => (namesMarker(g, marker) ? [k] : [])) : [];
  return { ok: true, r: { body, bom, root: parsed, tree, hooksNode, eventNode, ours } };
}

/** The text with `[a, b)` replaced by `inserted`. */
const splice = (s: string, a: number, b: number, inserted: string): string => s.slice(0, a) + inserted + s.slice(b);

/** A new child, made by `make` for a broken-over-lines or a one-line container, appended to the object or list `c` of `s`. */
function append(s: string, c: Node, make: (pretty: boolean, ind: string) => string, shape: Shape): string {
  const children = c.kind === "array" ? c.items.map((n) => ({ start: n.start, end: n.end })) : c.members.map((m) => ({ start: m.start, end: m.value.end }));
  const base = lineIndent(s, c.start).indent;
  if (children.length === 0) {
    // Inserted right after the opening bracket: whatever stands between the brackets stays where it is.
    if (!shape.multiline) return splice(s, c.start + 1, c.start + 1, make(false, ""));
    const ind = base + shape.unit;
    const inner = s.slice(c.start + 1, c.end - 1);
    return splice(s, c.start + 1, c.start + 1, `${shape.nl}${ind}${make(true, ind)}${/[\r\n]/.test(inner) ? "" : shape.nl + base}`);
  }
  const first = children[0] as { start: number; end: number };
  const second = children[1];
  const last = children[children.length - 1] as { start: number; end: number };
  if (/[\r\n]/.test(s.slice(c.start + 1, first.start))) {
    const at = lineIndent(s, last.start);
    const ind = at.alone ? at.indent : base + shape.unit;
    return splice(s, last.end, last.end, `,${shape.nl}${ind}${make(true, ind)}`);
  }
  const gap = second === undefined ? " " : (/^,([ \t]*)/.exec(s.slice(first.end, second.start))?.[1] ?? " ");
  return splice(s, last.end, last.end, `,${gap}${make(false, "")}`);
}

/** A copy of a parsed value that can be changed: the edit is compared with the file's value plus one change. */
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function insertGroup(r: Reading, event: string, group: HookGroup): Edit {
  const shape = shapeOf(r.body);
  const expected = clone(r.root);
  let text: string;
  if (r.eventNode !== undefined) {
    text = append(r.body, r.eventNode, (p, ind) => render(group, p, ind, shape), shape);
    ((expected["hooks"] as Record<string, unknown>)[event] as unknown[]).push(group);
  } else if (r.hooksNode !== undefined) {
    text = append(r.body, r.hooksNode, (p, ind) => `${JSON.stringify(event)}: ${render([group], p, ind, shape)}`, shape);
    (expected["hooks"] as Record<string, unknown>)[event] = [group];
  } else {
    text = append(r.body, r.tree, (p, ind) => `"hooks": ${render({ [event]: [group] }, p, ind, shape)}`, shape);
    expected["hooks"] = { [event]: [group] };
  }
  return { ok: true, text, expected };
}

function replaceGroup(r: Reading, event: string, index: number, group: HookGroup): Edit {
  const shape = shapeOf(r.body);
  const list = r.eventNode as Node;
  const node = list.items[index] as Node;
  const at = lineIndent(r.body, node.start);
  const pretty = /[\r\n]/.test(r.body.slice(node.start, node.end));
  const ind = at.alone ? at.indent : lineIndent(r.body, list.start).indent;
  const expected = clone(r.root);
  ((expected["hooks"] as Record<string, unknown>)[event] as unknown[])[index] = group;
  return { ok: true, text: splice(r.body, node.start, node.end, render(group, pretty, ind, shape)), expected };
}

/** The edit, read back: the new text must parse to the old value plus exactly the change, or the edit is refused. */
function checked(edit: Edit, r: Reading): { ok: true; text: string } | Refused {
  if (!edit.ok) return edit;
  try {
    if (JSON.stringify(JSON.parse(edit.text)) !== JSON.stringify(edit.expected)) return refuse("the edit did not read back as the file plus one group");
  } catch {
    return refuse("the edit did not read back as JSON");
  }
  return { ok: true, text: r.bom + edit.text };
}

// --- the decision ---------------------------------------------------------------------------------------------------------

/**
 * What to do with one hook against its file and the manifest's record (the table of the design): the verb, the new text
 * when the verb writes, and the hash to record. `text` is undefined for a file that is not there.
 */
export function planHook(i: PlanInput): HookPlan {
  const { entry, record } = i;
  const none = (action: HookAction, extra: Partial<HookPlan> = {}): HookPlan => ({ action, record: "", ...extra });
  const now = hookHash(entry.group);
  // No group of ours in the file (or no file): connected in another file, removed by the person, or to be inserted.
  const missing = (r: Reading | undefined): HookPlan => {
    if (i.elsewhere) return none("nothing");
    if (record !== "") return none("keep-removed");
    if (r === undefined) return { action: "install", text: createdText(entry.event, entry.group), record: now };
    const made = checked(insertGroup(r, entry.event, entry.group), r);
    return made.ok ? { action: "install", text: made.text, record: now } : none("keep-malformed", { reason: made.reason });
  };
  if (i.text === undefined) return missing(undefined);
  const parsed = read(i.text, entry.event, entry.marker);
  // A file Jig cannot edit that names the script anyway is the person's own connection.
  if (!parsed.ok) return i.text.includes(entry.marker) || i.elsewhere ? none("nothing") : none("keep-malformed", { reason: parsed.reason });
  const r = parsed.r;
  if (r.ours.length === 0) return i.text.includes(entry.marker) ? none("nothing") : missing(r);
  if (r.ours.length > 1) return none("keep-conflict");
  const index = r.ours[0] as number;
  const found = ((r.root["hooks"] as Record<string, unknown>)[entry.event] as unknown[])[index] as HookGroup;
  const had = hookHash(found);
  if (had === now) return record === now ? none("nothing") : { action: "already-placed", record: now };
  if (record === "" && i.formerly?.includes(had) !== true) return none("nothing");
  if (record !== "" && record !== had) return none("keep-modified");
  const edit = checked(replaceGroup(r, entry.event, index, entry.group), r);
  return edit.ok ? { action: "replace", text: edit.text, record: now, replaced: had } : none("keep-malformed", { reason: edit.reason });
}
