// Connecting Jig's hooks into the runtimes' own files, shared by `jig init` and `jig upgrade`
// (adr-20261221-jig-connects-its-hooks-into-the-runtime-config): read each file a hook goes into, decide with
// core/install/runtime-config.ts, write what the decision says through a temporary file and a rename, and keep the records
// the manifest holds. The decisions are in runtime-config.ts; this file only reads and writes.

import type { Ctx } from "../context.ts";
import { ownPid } from "../exec.ts";
import * as fsi from "../storage/install.ts";
import { connectedElsewhere } from "./hook-connected.ts";
import { hookKey, ownedHooks, pasteLine } from "./hook-entries.ts";
import type { HookEntry } from "./hook-entries.ts";
import { manifestHookLines } from "./manifest.ts";
import { planHook } from "./runtime-config.ts";
import type { HookAction } from "./runtime-config.ts";

/** What a run decided for one hook. */
export interface HookOutcome {
  readonly entry: HookEntry;
  readonly action: HookAction;
  /** Why a file is not edited (`keep-malformed`), else "". */
  readonly reason: string;
  /** The hash to record, "" when the record stays as it is. */
  readonly record: string;
  /** The file's whole new text, for `install` and `replace`. */
  readonly text: string | undefined;
}

/** The manifest's records of hooks, `hook.<runtime>.<hook>` to `<hash> <file>`, in the order the manifest holds them. */
export function hookRecords(ctx: Pick<Ctx, "root">): Map<string, string> {
  return new Map(manifestHookLines(ctx));
}

/** The records after a run: those it did not change carried forward, those it took replaced. */
export function mergeRecords(records: ReadonlyMap<string, string>, outcomes: readonly HookOutcome[]): Map<string, string> {
  const out = new Map(records);
  for (const o of outcomes) if (o.record !== "") out.set(hookKey(o.entry), `${o.record} ${o.entry.file}`);
  return out;
}

type Read = { readonly kind: "ok"; readonly text: string | undefined } | { readonly kind: "refused"; readonly reason: string; readonly text: string };

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** A runtime file as text (BOM kept), undefined for none; or why Jig will not edit what is there. */
function readConfig(root: string, rel: string): Read {
  const abs = `${root}/${rel}`;
  const lossy = (): string => fsi.readText(abs) ?? "";
  if (fsi.isSymlink(abs)) return { kind: "refused", reason: "it is a symbolic link; Jig does not write through one", text: lossy() };
  if (!fsi.exists(abs)) return { kind: "ok", text: undefined };
  if (!fsi.isFile(abs)) return { kind: "refused", reason: "it is not a regular file", text: "" };
  const bytes = fsi.readBytes(abs);
  if (bytes === undefined) return { kind: "refused", reason: "it cannot be read", text: "" };
  try {
    return { kind: "ok", text: decoder.decode(bytes) };
  } catch {
    return { kind: "refused", reason: "it is not UTF-8 text", text: lossy() };
  }
}

/**
 * What a run would do for the hooks of the named runtimes, read-only: for each hook (the ones that need no flag, and the session
 * hooks when `sessionHook`) the verb, in the order of the entries. Entries on one file see the text the earlier ones leave.
 */
export function planHooks(root: string, runtimes: readonly string[], o: { sessionHook: boolean; records: ReadonlyMap<string, string> }): HookOutcome[] {
  const texts = new Map<string, Read>();
  const out: HookOutcome[] = [];
  for (const runtime of runtimes) {
    for (const entry of ownedHooks(runtime, o.sessionHook)) {
      const cur = texts.get(entry.file) ?? readConfig(root, entry.file);
      texts.set(entry.file, cur);
      const done = (action: HookAction, extra: { reason?: string; record?: string; text?: string } = {}): void => {
        out.push({ entry, action, reason: extra.reason ?? "", record: extra.record ?? "", text: extra.text });
      };
      if (cur.kind === "refused") {
        // A file Jig cannot edit that names the script, or a hook connected in another file, is the person's own connection.
        done(cur.text.includes(entry.marker) || connectedElsewhere(root, entry) ? "nothing" : "keep-malformed", { reason: cur.reason });
        continue;
      }
      const plan = planHook({ text: cur.text, entry, elsewhere: connectedElsewhere(root, entry), record: (o.records.get(hookKey(entry)) ?? "").split(" ")[0] ?? "" });
      const dir = entry.file.slice(0, entry.file.lastIndexOf("/"));
      if (plan.action === "install" && cur.text === undefined && fsi.exists(`${root}/${dir}`) && !fsi.isDir(`${root}/${dir}`)) {
        done("keep-malformed", { reason: `${dir} is not a directory` });
        continue;
      }
      done(plan.action, { ...(plan.reason === undefined ? {} : { reason: plan.reason }), record: plan.record, ...(plan.text === undefined ? {} : { text: plan.text }) });
      if (plan.text !== undefined) texts.set(entry.file, { kind: "ok", text: plan.text });
    }
  }
  return out;
}

/** The file replaced by `text` through a temporary beside it; an existing file's permission bits are kept (a copy made with its mode, then rewritten), a new one gets the default. */
function writeKeepingMode(abs: string, text: string): boolean {
  if (!fsi.isFile(abs)) return fsi.writeViaTemp(abs, text);
  const tmp = `${abs}.tmp.${ownPid()}`;
  try {
    fsi.copyFile(abs, tmp, true);
    fsi.writeFile(tmp, text);
    fsi.renameRetrying(tmp, abs);
    return true;
  } catch {
    fsi.removeForce(tmp);
    return false;
  }
}

/**
 * Write what `planHooks` decided: each file once, with the text its last writing hook left, through a temporary file and a rename.
 * A file that cannot be written turns the hooks aimed at it into refusals, so a record is never kept for what is not there.
 */
export function applyHooks(root: string, outcomes: readonly HookOutcome[]): HookOutcome[] {
  const lastText = new Map<string, string>();
  for (const o of outcomes) if (o.text !== undefined) lastText.set(o.entry.file, o.text);
  const failed = new Set<string>();
  for (const [file, text] of lastText) {
    const abs = `${root}/${file}`;
    try {
      fsi.makeDirs(abs.slice(0, abs.lastIndexOf("/")));
    } catch {
      failed.add(file);
      continue;
    }
    if (!writeKeepingMode(abs, text)) failed.add(file);
  }
  return outcomes.map((o): HookOutcome => (o.text !== undefined && failed.has(o.entry.file) ? { entry: o.entry, action: "keep-malformed", reason: "it could not be written", record: "", text: undefined } : o));
}

/** The files a run wrote or would write: those of `install` and `replace`. */
export function writtenFiles(outcomes: readonly HookOutcome[]): string[] {
  return [...new Set(outcomes.filter((o) => o.action === "install" || o.action === "replace").map((o) => o.entry.file))];
}

/** The line a run says for an outcome, `<verb> <what>`; undefined for `nothing`. */
export function hookLine(o: HookOutcome): string | undefined {
  if (o.action === "nothing") return undefined;
  return o.action === "keep-malformed" ? `keep-malformed ${o.entry.file}` : `${o.action} ${o.entry.file} (${o.entry.label})`;
}

/** The sentence under a line, for the verbs that have one. */
export function hookNote(o: HookOutcome): string | undefined {
  if (o.action === "keep-removed") return "you removed it; jig upgrade does not add it back";
  if (o.action === "keep-malformed") return o.reason;
  if (o.action === "keep-modified") return "it is not the group Jig wrote, so Jig leaves it alone";
  if (o.action === "keep-conflict") return "more than one entry names the script, so Jig does not choose";
  return undefined;
}

/** The manual step for a file Jig did not edit: what to add and where. */
export function pasteStep(o: HookOutcome): string {
  return `- Jig did not connect the ${o.entry.label} in ${o.entry.file} (${o.reason}). Add this to the file's own "hooks" yourself: ${pasteLine(o.entry, false)}`;
}

/** The step of the person who must approve a Codex hook before Codex runs it. */
export const CODEX_APPROVAL_STEP = "- Open Codex and approve the check-on-edit hook in /hooks: Codex runs a hook only after you approve it.";

/** What `jig init` says when it connected a Codex hook: Codex runs it only after the person approves it. */
export const CODEX_APPROVAL_NOTE = "Codex asks you to approve the check-on-edit hook in /hooks before it runs it.";

/** The line of the commit and the pull request for a hook an upgrade connected. */
export function connectedLine(o: HookOutcome): string {
  return `- ${o.entry.label} in ${o.entry.file}`;
}
