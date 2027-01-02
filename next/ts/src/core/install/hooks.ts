// Connecting Jig's hooks into the runtimes' own files, shared by `jig init` and `jig upgrade`
// (adr-20261221-jig-connects-its-hooks-into-the-runtime-config): read each file a hook goes into, decide with
// core/install/runtime-config.ts, write what the decision says through a temporary file and a rename, and keep the records
// the manifest holds. The decisions are in runtime-config.ts; this file only reads and writes.
//
// A settings file the repository's own `.gitignore` hides lives in one copy of the project, so it is decided apart: no record is
// read or written for it, and a missing or former group is written only when a person asks (`jig init --hooks`, a first `jig init`,
// `--session-hook`); every other run says `keep-ignored`.

import type { Ctx } from "../context.ts";
import { git, ownPid, text } from "../exec.ts";
import { paths } from "../os/paths.ts";
import { declaredVersion } from "../storage/framework.ts";
import * as fsi from "../storage/install.ts";
import { versionCore, versionNewer } from "../version.ts";
import { connectedElsewhere } from "./hook-connected.ts";
import { CODEX_WINDOWS_ONLY_FORMER, hookKey, ownedHooks, pasteLine } from "./hook-entries.ts";
import type { HookEntry } from "./hook-entries.ts";
import { manifestHeader, manifestHookLines } from "./manifest.ts";
import { planHook } from "./runtime-config.ts";
import type { HookAction } from "./runtime-config.ts";

/**
 * Which jig a person is told to run `init --hooks` with: the project's own copy, that copy once an upgrade has renewed it, or
 * the running jig, where no upgrade renews what `.ai/scripts` leads to.
 */
export type HooksStep = "project" | "upgrade" | "running";

/**
 * The step follows the code the printed command will run, never the manifest: `code` is the version `.ai/scripts` declares at the
 * time the person runs it, "" when it declares none. Code older than the running jig may not know the flag. A linked `.ai/scripts`
 * (or a directory kept where the link belongs) is not renewed by an upgrade.
 */
export function stepFor(linked: boolean, code: string, running: string): HooksStep {
  const mine = versionCore(running);
  if (mine === "" || (versionCore(code) !== "" && !versionNewer(mine, code))) return "project";
  return linked ? "running" : "upgrade";
}

/** The version `.ai/scripts` declares, through its link; `coming`, what a dry run would put where nothing is kept. */
export function hooksStepAt(root: string, linked: boolean, running: string, coming?: string): HooksStep {
  const there = declaredVersion(`${root}/.ai/scripts`);
  const code = coming !== undefined && (!linked || there === undefined) ? coming : (there ?? "");
  return stepFor(linked, code, running);
}

/** The words of the step, for every message that names `init --hooks`. */
export function hooksStep(step: HooksStep = "project", quote = "`"): string {
  if (step === "running") return `${quote}jig init --hooks${quote}`;
  const command = `${quote}.ai/scripts/jig init --hooks${quote}`;
  return step === "upgrade" ? `${quote}jig upgrade${quote}, then ${command}` : command;
}

/** The runtime files git hides here, and how a hidden one is decided. */
export interface Hidden {
  readonly files: ReadonlySet<string>;
  /** The files git could not answer for; a run treats them as not hidden. */
  readonly failed: ReadonlySet<string>;
  /** Whether a missing or former group is written: the person asked for this copy's hooks. */
  readonly connect: boolean;
  /** The copy of the project a hidden file is read and judged in: the run's, or the checkout a run in Jig's tree was started in. */
  readonly root: string;
}

/**
 * Whether `git check-ignore -v -z` of one path names a `.gitignore` of the repository: a person's own excludes (`info/exclude`,
 * switched-off `core.excludesFile`) and a negated pattern do not hide a file from everybody.
 */
export function ignoredByGitignore(out: string): boolean {
  const [source = "", , pattern = ""] = out.split("\0");
  return (source === ".gitignore" || source.endsWith("/.gitignore")) && !paths.isAbsolute(source) && !pattern.startsWith("!");
}

/**
 * The files of `files` git does not track and the repository's `.gitignore` hides, and those git could not answer for. One git a
 * file: a path git refuses (beyond a symbolic link) would otherwise spoil the answer for the others.
 */
export async function hiddenFiles(ctx: Pick<Ctx, "exec">, root: string, files: readonly string[]): Promise<{ hidden: Set<string>; failed: Set<string> }> {
  const hidden = new Set<string>();
  const failed = new Set<string>();
  for (const file of files) {
    const r = await git(ctx, root, ["-c", "core.excludesFile=", "check-ignore", "-v", "-z", "--stdin"], { input: `${file}\0` });
    if (r.code === 0) {
      if (ignoredByGitignore(text(r.stdout))) hidden.add(file);
    } else if (r.code !== 1) failed.add(file);
  }
  return { hidden, failed };
}

/**
 * What `planHooks` needs to know of hidden files in this run. Git is asked only about a file a run would say or write something
 * of, were it shared or hidden: a shared file whose hooks are connected and recorded starts none. A connected hook with no record,
 * as in every hidden file, reads as one to record, so git is asked about its file on each run.
 */
export async function hiddenHooks(ctx: Pick<Ctx, "exec" | "root">, runtimes: readonly string[], o: { sessionHook: boolean; records: ReadonlyMap<string, string>; connect: boolean; root?: string }): Promise<Hidden> {
  const copy = o.root ?? ctx.root;
  const all = new Set(runtimes.flatMap((r) => ownedHooks(r, o.sessionHook).map((e) => e.file)));
  const plan = { sessionHook: o.sessionHook, records: o.records };
  const either = [...planHooks(ctx.root, runtimes, plan), ...planHooks(ctx.root, runtimes, { ...plan, hidden: { files: all, failed: new Set(), connect: false, root: copy } })];
  const asked = await hiddenFiles(ctx, ctx.root, [...new Set(either.filter((x) => x.action !== "nothing").map((x) => x.entry.file))]);
  return { files: asked.hidden, failed: asked.failed, connect: o.connect, root: copy };
}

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
  readonly hidden?: boolean;
  /** The hash of the group a `replace` takes away. */
  readonly replaced?: string;
  /** `keep-ignored` of a hook that is there in its former form, not missing. */
  readonly update?: boolean;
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
export function planHooks(root: string, runtimes: readonly string[], o: { sessionHook: boolean; records: ReadonlyMap<string, string>; hidden?: Hidden | undefined }): HookOutcome[] {
  const texts = new Map<string, Read>();
  const out: HookOutcome[] = [];
  for (const runtime of runtimes) {
    for (const entry of ownedHooks(runtime, o.sessionHook)) {
      const hidden = o.hidden?.files.has(entry.file) === true ? o.hidden : undefined;
      const from = hidden?.root ?? root;
      const cur = texts.get(entry.file) ?? readConfig(from, entry.file);
      texts.set(entry.file, cur);
      const done = (action: HookAction, extra: { reason?: string; record?: string; text?: string; replaced?: string; update?: boolean } = {}): void => {
        out.push({
          entry,
          action,
          reason: extra.reason ?? "",
          record: hidden === undefined ? (extra.record ?? "") : "",
          text: extra.text,
          ...(extra.replaced === undefined ? {} : { replaced: extra.replaced }),
          ...(hidden === undefined ? {} : { hidden: true, update: extra.update === true }),
        });
      };
      if (cur.kind === "refused") {
        // A file Jig cannot edit that names the script, or a hook connected in another file, is the person's own connection.
        done(cur.text.includes(entry.marker) || connectedElsewhere(from, entry) ? "nothing" : "keep-malformed", { reason: cur.reason });
        continue;
      }
      // A hidden file holds no record: what Jig wrote there before is known by its group alone.
      const record = hidden === undefined ? ((o.records.get(hookKey(entry)) ?? "").split(" ")[0] ?? "") : "";
      const plan = planHook({ text: cur.text, entry, elsewhere: connectedElsewhere(from, entry), record, ...(hidden === undefined ? {} : { formerly: entry.formerly }) });
      const dir = entry.file.slice(0, entry.file.lastIndexOf("/"));
      if (plan.action === "install" && cur.text === undefined && fsi.exists(`${from}/${dir}`) && !fsi.isDir(`${from}/${dir}`)) {
        done("keep-malformed", { reason: `${dir} is not a directory` });
        continue;
      }
      if (hidden !== undefined && plan.action === "already-placed") {
        done("nothing");
        continue;
      }
      // Only the session hooks are here by a flag of their own; check-on-edit waits to be asked for.
      if (hidden !== undefined && !hidden.connect && entry.auto && (plan.action === "install" || plan.action === "replace")) {
        done("keep-ignored", { update: plan.action === "replace" });
        continue;
      }
      done(plan.action, { ...(plan.reason === undefined ? {} : { reason: plan.reason }), record: plan.record, ...(plan.text === undefined ? {} : { text: plan.text }), ...(plan.replaced === undefined ? {} : { replaced: plan.replaced }) });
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
  return outcomes.map((o): HookOutcome => (o.text !== undefined && failed.has(o.entry.file) ? { ...o, action: "keep-malformed", reason: "it could not be written", record: "", text: undefined } : o));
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
export function hookNote(o: HookOutcome, say: { merged?: boolean; step?: boolean; way?: HooksStep } = {}): string | undefined {
  // `merged`: the command is in the project once this run's change is. `step`: nothing else here prints the lines to add.
  // `way`: which jig runs that command (`stepFor`).
  if (o.action === "keep-ignored") {
    const what = o.update === true ? "bring the hook up to date" : "connect the hook";
    return `git ignores this file, so an upgrade does not write it; to ${what} in this copy of the project, run ${hooksStep(say.way)} here${say.merged === true ? " once this version is merged" : ""}`;
  }
  if (o.action === "keep-malformed" && o.hidden === true && say.step === true) {
    return `${o.reason}; ${say.merged === true ? "once this version is merged, " : ""}run ${hooksStep(say.way)}, which prints the lines to add`;
  }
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
const CODEX_APPROVAL_NOTE = "Codex asks you to approve the check-on-edit hook in /hooks before it runs it.";

/** The same where only the Windows command of the hook changed: Codex hashes the command of its own platform. */
const CODEX_WINDOWS_APPROVAL =
  "On Windows, approve the check-on-edit hook again in /hooks: its Windows command changed, and Codex skips a changed hook until you do. On macOS and Linux an approval you gave stands.";

/** What a run that wrote a Codex hook says of its approval, a step of a person or a sentence of `jig init`; else undefined. */
export function codexApproval(outcomes: readonly HookOutcome[], as: "step" | "note"): string | undefined {
  const written = outcomes.filter((o) => o.entry.runtime === "codex" && (o.action === "install" || o.action === "replace"));
  if (written.length === 0) return undefined;
  if (written.every((o) => o.replaced === CODEX_WINDOWS_ONLY_FORMER)) return as === "step" ? `- ${CODEX_WINDOWS_APPROVAL}` : CODEX_WINDOWS_APPROVAL;
  return as === "step" ? CODEX_APPROVAL_STEP : CODEX_APPROVAL_NOTE;
}

/** The line of the commit and the pull request for a hook an upgrade connected. */
export function connectedLine(o: HookOutcome): string {
  return `- ${o.entry.label} in ${o.entry.file}`;
}
