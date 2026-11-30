// The local config file as text, edited the way scripts/lib/config.sh's awk and sed edit it: line by line, every output line
// ended by `\n` (a file without a final newline gains one), `\r` kept as a part of its line. Pure functions over text; the file
// system belongs to the callers.
//
// Two kinds of key matching, kept apart as they are in bash (see the notes on each function): a LITERAL `<key>:` at the start
// of a line (`_config_apply`, `_config_has_key`, `_config_remove`, the masked line), and the PATTERN of `_cfg_read`, where the
// key's dots stand for any character (storage/flat.ts `configValue`).

import { configValue, lines } from "../storage/flat.ts";
import { MASK } from "./registry.ts";

const lineText = (ls: readonly string[]): string => ls.map((l) => `${l}\n`).join("");

/** The two lines a new local file starts with. */
export const NEW_FILE_HEADER = `# Your own Jig settings for this clone: gitignored, never committed.\n# Only local keys are read from here (jig config set --local).\n`;

/**
 * `_config_apply`: `text` with `key` set to `value`: the first line that begins `<key>:` replaced, else a line appended. The
 * match is literal (`substr($0, 1, n) == k ":"`), not the pattern `cfg` reads with.
 */
export function applyKey(text: string, key: string, value: string): string {
  const out: string[] = [];
  let done = false;
  for (const line of lines(text)) {
    if (!done && line.startsWith(`${key}:`)) {
      out.push(`${key}: ${value}`);
      done = true;
    } else out.push(line);
  }
  if (!done) out.push(`${key}: ${value}`);
  return lineText(out);
}

/** `_config_has_key`: some line begins `<key>:`. */
export function hasKey(text: string, key: string): boolean {
  return lines(text).some((l) => l.startsWith(`${key}:`));
}

/** `_config_remove`: `text` without EVERY line that begins `<key>:`, not only the first one `cfg` reads. */
export function removeKey(text: string, key: string): string {
  return lineText(lines(text).filter((l) => !l.startsWith(`${key}:`)));
}

/**
 * `_config_print_masked`: the file as it is, except that the secret reads `********`. Masked twice over: the line that
 * begins `notify.telegram.token:`, and the secret's value wherever it appears in another line, read the way `cfg` reads
 * it (the key as a pattern, so a line `notify_telegram_token:` answers for it too).
 */
export function maskedText(text: string): string {
  const secret = configValue(text, "notify.telegram.token") ?? "";
  const prefix = "notify.telegram.token:";
  const out: string[] = [];
  for (const line of lines(text)) {
    if (line.startsWith(prefix)) out.push(`${prefix} ${MASK}`);
    else out.push(secret === "" ? line : line.split(secret).join(MASK));
  }
  return lineText(out);
}

/** `_cfg_mentions`: some line mentions `key`, a commented one included (`# key: v`). */
export function mentionsKey(text: string, key: string): boolean {
  return lines(text).some((l) => l.replace(/^[ \t]*#*[ \t]*/, "").startsWith(`${key}:`));
}

export interface LocalEntry {
  readonly key: string;
  readonly value: string;
  readonly kind: "local" | "ignored";
}

/**
 * `jig_config_local_entries`: one entry per key the file sets (the keys a sed takes from the start of a line, up to its colon:
 * letters, digits, `_`, `.` and `-`; each once, in file order), read the way `cfg` reads, with a non-empty value. `ignored` is a key outside `isLocal`.
 */
export function localEntries(text: string, isLocal: (key: string) => boolean): LocalEntry[] {
  const seen = new Set<string>();
  const out: LocalEntry[] = [];
  for (const line of lines(text)) {
    const m = /^([A-Za-z0-9_.-]*):/.exec(line);
    const key = m?.[1];
    if (key === undefined || key === "" || seen.has(key)) continue;
    seen.add(key);
    const value = configValue(text, key);
    if (value === undefined || value === "") continue;
    out.push({ key, value, kind: isLocal(key) ? "local" : "ignored" });
  }
  return out;
}
