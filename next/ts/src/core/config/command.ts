// `jig config`: show, get, keys, set and unset (scripts/lib/config.sh, "jig config"). The words are read by cli/config.ts; this is
// what they ask for. The file is the clone's `.ai/config.local.yaml` (the main checkout's, from a worktree), and never the
// team's `.ai/config.yaml`.

import type { JigCtx, Output } from "../context.ts";
import { JigError, die } from "../errors.ts";
import { git } from "../exec.ts";
import { jsonQuote, jsonStrOrNull } from "../json.ts";
import { paths } from "../os/paths.ts";
import { layeredConfig, localConfigFile, projectConfigFile } from "../storage/config.ts";
import { isDir, isFile, readText, writeViaTemp } from "../storage/files.ts";
import { cloneRoot, revisionBump, revisionClaim, revisionDir, revisionRead } from "../storage/revision.ts";
import { KEY_LISTS, KEY_ROWS, LOCAL_KEYS_LINE, MASK, isKnownKey, isLocalKey, isSecretKey, keyRow, keyScope, isLocalOnlyKey } from "./registry.ts";
import type { KeyRow } from "./registry.ts";
import { NEW_FILE_HEADER, applyKey, hasKey, localEntries, maskedText, mentionsKey, removeKey } from "./text.ts";
import { configValueProblem } from "./validate.ts";
import { pageDirty } from "../status/dirty.ts";

const AI_DIR = ".ai";

export const SET_USAGE = "jig config set <key> <value> [<key> <value>...] --local [--dry-run | --revision <n>] [--json]";
export const UNSET_USAGE = "jig config unset <key> [<key>...] --local [--dry-run | --revision <n>] [--json]";

/** The text of `jig config help`. */
export function helpText(): string {
  return (
    `usage: ${SET_USAGE}\n` +
    `       ${UNSET_USAGE}\n` +
    "       jig config show --local\n" +
    "       jig config get <key>\n" +
    "       jig config keys [--json]\n" +
    `local keys: ${LOCAL_KEYS_LINE}\n`
  );
}

/** `_config_display_path`: `file` relative to the project when inside it, else as it is. */
export function displayPath(root: string, file: string): string {
  const prefix = `${root}/`;
  return file.startsWith(prefix) ? file.slice(prefix.length) : file;
}

/** `_config_refuse_project`. */
export function refuseProject(sub: string): JigError {
  return new JigError(
    "usage",
    `config ${sub}: only --local is supported: .ai/config.yaml is the team's file, edited by hand and reviewed like code; your own settings go in .ai/config.local.yaml (jig config ${sub} ... --local)`,
  );
}

/** `_config_warn_ignored`: the warning `jig status` prints when git does not ignore the local file. */
async function warnIgnored(ctx: JigCtx, shown: string, out: Output): Promise<void> {
  let ignored = false;
  try {
    ignored = (await git(ctx, cloneRoot(ctx.root), ["check-ignore", "-q", `${AI_DIR}/config.local.yaml`])).code === 0;
  } catch {
    ignored = false;
  }
  if (!ignored) out.err(`jig: warning: config: ${shown} is not ignored by git and can be committed (fix: jig init)\n`);
}

/** `_config_show` after its words are read and the repository is known. */
export function showLocal(ctx: JigCtx, out: Output): void {
  const file = localConfigFile(ctx);
  const shown = displayPath(ctx.root, file);
  if (!isFile(file)) {
    out.out(`no local settings: ${shown} does not exist\n`);
    return;
  }
  const text = readText(file) ?? "";
  out.out(maskedText(text));
  // The keys no reader answers from, each with the command that removes it. bash pipes `key<TAB>value<TAB>kind` lines to
  // `awk -F'\t' '$3 == "ignored"'`, so a value with a tab in it moves the kind out of the third field: mirrored here.
  for (const e of localEntries(text, isLocalKey)) {
    const fields = `${e.key}\t${e.value}\t${e.kind}`.split("\t");
    if (fields[2] === "ignored") out.out(`ignored: ${e.key} (not a local key; jig config unset ${e.key} --local)\n`);
  }
}

/** `printf '%-Ns'`: padded with blanks to N bytes (never cut). */
function pad(s: string, width: number): string {
  const n = Buffer.byteLength(s);
  return n >= width ? s : s + " ".repeat(width - n);
}

/** What answers for a key now: its value (empty when nothing answers, or when the key is a secret) and the layer it comes from. */
interface InForce {
  readonly value: string;
  readonly source: "local" | "project" | "default";
}

/** The value the clone gets for `row`'s key. A secret's value is never handed on. */
function inForce(ctx: JigCtx, row: KeyRow): InForce {
  const { value, layer } = layeredConfig(ctx, KEY_LISTS, row.key);
  const source = layer === "" ? "default" : layer;
  if (isSecretKey(row.key)) return { value: "", source };
  return { value: source === "default" ? row.default : value, source };
}

/** The value as a person reads it: a secret that is set is masked, and nothing at all is `none`. */
function shownValue(row: KeyRow, now: InForce, none: string): string {
  if (isSecretKey(row.key) && now.source !== "default") return MASK;
  return now.value === "" ? none : now.value;
}

/** The default worth naming beside the value: a file answers, with another value. */
function otherDefault(row: KeyRow, now: InForce): string | undefined {
  return now.source !== "default" && row.default !== "" && row.default !== now.value ? row.default : undefined;
}

/** A cell of the table: at least one blank stands between a long value and the next column. */
const cell = (s: string, width: number): string => `${pad(s, width - 1)} `;

/** `jig config keys` as text, after the project is known to be initialised: what each key answers now, not only its default. */
export function keysText(ctx: JigCtx): string {
  const project = readText(projectConfigFile(ctx));
  let out = `${cell("key", 31)}${cell("value", 25)}${cell("source", 9)}scope\n`;
  for (const row of KEY_ROWS) {
    const now = inForce(ctx, row);
    const other = otherDefault(row, now);
    const notes: string[] = [];
    if (other !== undefined) notes.push(`default: ${other}`);
    if (!isLocalOnlyKey(row.key) && !(project !== undefined && mentionsKey(project, row.key))) notes.push(`not mentioned in ${AI_DIR}/config.yaml`);
    const line = `${cell(row.key, 31)}${cell(shownValue(row, now, "-"), 25)}${cell(now.source, 9)}`;
    // Two formats: a row with no note would otherwise end in blanks.
    out += notes.length > 0 ? `${line}${cell(keyScope(row.key), 13)}${notes.join("; ")}\n` : `${line}${keyScope(row.key)}\n`;
  }
  out += "\n";
  out += `value: what this clone gets now; source: who gives it - ${AI_DIR}/config.local.yaml (local),\n`;
  out += `${AI_DIR}/config.yaml (project) or Jig itself (default)\n`;
  out += `scope local: may be set in ${AI_DIR}/config.local.yaml, which wins for it\n`;
  out += `scope local only: read from ${AI_DIR}/config.local.yaml and never from config.yaml\n`;
  out += "a key nothing mentions is answering on its default; nothing is wrong, and\n";
  out += `nothing but a person edits ${AI_DIR}/config.yaml (ADR-0024)\n`;
  return out;
}

/**
 * `jig config get <key>`: the value in force and where it comes from. `warning` is there when a file holds a value `jig config
 * set` would refuse: the key's reader may then answer something else.
 */
export function getText(ctx: JigCtx, key: string): { out: string; warning?: string } {
  const row = keyRow(key);
  if (row === undefined) throw new JigError("unknown-key", `config get: ${key} is not a key jig reads (jig config keys lists every key)`);
  const now = inForce(ctx, row);
  const file = now.source === "local" ? localConfigFile(ctx) : projectConfigFile(ctx);
  const other = otherDefault(row, now);
  const from = now.source === "default" ? "default" : `${now.source}: ${displayPath(ctx.root, file)}${other === undefined ? "" : `; default: ${other}`}`;
  let out = `${row.key}: ${shownValue(row, now, "not set")} (${from})\n`;
  // A key with no default often has another key answering for it, which its description names.
  if (now.source === "default" && now.value === "") out += `  ${row.description}\n`;
  const checked = now.source !== "default" && isLocalKey(row.key) && !isSecretKey(row.key);
  const problem = checked ? configValueProblem(row.key, now.value, AI_DIR) : undefined;
  return problem === undefined ? { out } : { out, warning: `config: ${row.key}: jig config set would refuse this value: ${problem}` };
}

/** `_config_entry_json`: the key's object. A secret's value is never read into it. */
function entryJson(ctx: JigCtx, row: KeyRow): string {
  const { value, source } = inForce(ctx, row);
  const allowed = row.allowed.length === 0 ? "null" : `[${row.allowed.map(jsonQuote).join(",")}]`;
  return (
    `{"key":${jsonQuote(row.key)},"value":${jsonStrOrNull(value)},"set":${source !== "default"},"source":${jsonQuote(source)},` +
    `"scope":${jsonQuote(keyScope(row.key))},"kind":${jsonQuote(row.kind)},"allowed":${allowed},` +
    `"default":${jsonStrOrNull(row.default)},"description":${jsonQuote(row.description)},"secret":${isSecretKey(row.key)}}`
  );
}

/** `_config_entries_json`: the objects of the registry's keys among `keys`, in the order given. */
function entriesJson(ctx: JigCtx, keys: readonly string[]): string {
  const parts: string[] = [];
  for (const key of keys) {
    const row = keyRow(key);
    if (row !== undefined) parts.push(entryJson(ctx, row));
  }
  return parts.join(",");
}

/** `_config_keys_json`: the producer's data for `jig config keys --json`. */
export function keysData(ctx: JigCtx): string {
  return `{"keys":[${KEY_ROWS.map((r) => entryJson(ctx, r)).join(",")}]}`;
}

export interface Pair {
  readonly key: string;
  readonly value: string;
}

/** The checks `_config_set` makes of every pair before anything else: a local key, and a value the readers understand. */
export function checkPairs(pairs: readonly Pair[]): void {
  for (const { key, value } of pairs) {
    if (!isLocalKey(key)) {
      // One message, two codes: a key Jig reads that the team owns, and a name it does not read at all.
      throw new JigError(
        isKnownKey(key) ? "not-local" : "unknown-key",
        `config set: ${key} is not a local key; the local file answers only for: ${LOCAL_KEYS_LINE} (anything else belongs to the team's .ai/config.yaml, edited by hand)`,
      );
    }
    const problem = configValueProblem(key, value, AI_DIR);
    if (problem !== undefined) {
      if (isSecretKey(key)) throw new JigError("secret-key", `config set: ${key}: refused: ${problem}`);
      throw new JigError("invalid-value", `config set: ${key}: invalid value '${value}': ${problem}`);
    }
  }
}

/**
 * `_config_land`: move the new file into place. With `expected`, a write checked against the revision its caller read: the
 * revision right above it is claimed first and nothing is written when the clone changed since; the revision is raised again
 * after the move, as the claim raised it before the file landed.
 */
function land(ctx: JigCtx, file: string, text: string, expected: string | undefined, out: Output): void {
  if (expected !== undefined) {
    const claim = revisionClaim(ctx.root, ctx.clock, Number(expected));
    if (claim === "stale") throw new JigError("stale-revision", `config: the clone changed since revision ${expected}; read the settings again and retry`);
    if (claim === "unwritable") throw die(`config: cannot claim the clone revision in ${revisionDir(ctx.root)}`);
  }
  if (!writeViaTemp(file, text)) throw die(`config: cannot write ${file}`);
  const raised = revisionBump(ctx.root, ctx.clock);
  pageDirty();
  if (raised.warning !== undefined) out.err(`jig: warning: ${raised.warning}\n`);
}

/** The revision a write is checked against: the caller's, or, in a JSON write only, the one read here before the file is. */
function expectedRevision(ctx: JigCtx, revision: string | undefined, json: boolean): string | undefined {
  if (revision !== undefined) return revision;
  return json ? String(revisionRead(ctx.root)) : undefined;
}

export interface SetRequest {
  readonly pairs: readonly Pair[];
  readonly dry: boolean;
  /** The `--revision` value, or undefined. */
  readonly revision: string | undefined;
  readonly json: boolean;
}

/** `_config_set` once the words and every pair are checked and the repository is known. Returns the JSON data in a JSON write. */
export async function setLocal(ctx: JigCtx, req: SetRequest, out: Output): Promise<string | undefined> {
  const expected = expectedRevision(ctx, req.revision, req.json);
  const file = localConfigFile(ctx);
  const dir = paths.dirname(file);
  const shown = displayPath(ctx.root, file);
  if (!isDir(dir)) throw die(`config set: no ${AI_DIR}/ directory at ${paths.dirname(dir)}; run jig init there first`);

  let text = isFile(file) ? (readText(file) ?? "") : NEW_FILE_HEADER;
  for (const { key, value } of req.pairs) text = applyKey(text, key, value);

  if (req.dry) {
    out.out(maskedText(text));
    out.err(`config: dry run, nothing written to ${shown}\n`);
    await warnIgnored(ctx, shown, out);
    return undefined;
  }
  land(ctx, file, text, expected, out);
  if (req.json) {
    await warnIgnored(ctx, shown, out);
    return `{"keys":[${entriesJson(ctx, req.pairs.map((p) => p.key))}]}`;
  }
  for (const { key, value } of req.pairs) out.out(`config: ${key}: ${value} (${shown})\n`);
  await warnIgnored(ctx, shown, out);
  return undefined;
}

export interface UnsetRequest {
  readonly keys: readonly string[];
  readonly dry: boolean;
  readonly revision: string | undefined;
  readonly json: boolean;
}

/** `_config_unset_json`: the objects of the registry's keys asked for, as they stand now, and the keys taken out of the file. */
function unsetData(ctx: JigCtx, removed: readonly string[], asked: readonly string[]): string {
  return `{"keys":[${entriesJson(ctx, asked)}],"removed":[${removed.map(jsonQuote).join(",")}]}`;
}

/** `_config_unset` once the words are checked and the repository is known. Returns the JSON data in a JSON write. */
export function unsetLocal(ctx: JigCtx, req: UnsetRequest, out: Output): string | undefined {
  const expected = expectedRevision(ctx, req.revision, req.json);
  const file = localConfigFile(ctx);
  const shown = displayPath(ctx.root, file);
  if (!isFile(file)) {
    if (req.json) return unsetData(ctx, [], req.keys);
    out.out(`no local settings: ${shown} does not exist\n`);
    return undefined;
  }
  let text = readText(file) ?? "";
  // The report is built against the file as it still is, so "unset" and "not set" say what happened, not what was asked for.
  const removed: string[] = [];
  let report = "";
  for (const key of req.keys) {
    if (hasKey(text, key)) {
      text = removeKey(text, key);
      removed.push(key);
      report += `config: unset ${key} (${shown})\n`;
    } else report += `config: ${key} is not set (${shown})\n`;
  }
  if (req.dry) {
    // stdout is the file that would be written and nothing else; the per-key lines say "would unset" on stderr.
    out.out(maskedText(text));
    out.err(report.replace(/^config: unset /gm, "config: would unset "));
    out.err(`config: dry run, nothing written to ${shown}\n`);
    return undefined;
  }
  // An untouched file is left untouched, mtime included.
  if (removed.length > 0) land(ctx, file, text, expected, out);
  if (req.json) return unsetData(ctx, removed, req.keys);
  out.out(report);
  return undefined;
}
