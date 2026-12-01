// What the awk programs of scripts/lib/spec.sh do to a byte string in the C locale, which the port repeats: the
// six ASCII spaces of `[[:space:]]` (never JavaScript's `\s`, which takes the byte 0xA0 inside a Cyrillic letter),
// a lower case that folds only A-Z, and the number awk makes of a string.

/** `[[:space:]]` in the C locale. */
export const SP = "[ \\t\\n\\v\\f\\r]";
export const NSP = "[^ \\t\\n\\v\\f\\r]";
/** `—` as its UTF-8 bytes in a byte string. */
export const EM = "â\u0080\u0094";

const LEAD = new RegExp(`^${SP}+`);
const TRAIL = new RegExp(`${SP}+$`);
export const RE_SPACES = new RegExp(`${SP}+`, "g");

/** `sub(/^[[:space:]]+/, "", s); sub(/[[:space:]]+$/, "", s)`. */
export function trim(s: string): string {
  return s.replace(LEAD, "").replace(TRAIL, "");
}

/** awk's `tolower` in the C locale: A-Z only. */
export function lowerAscii(s: string): string {
  return s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
}

const NUMBER = new RegExp(`^${SP}*[-+]?([0-9]+\\.?[0-9]*|\\.[0-9]+)([eE][-+]?[0-9]+)?`);

/** `s + 0`: the number a string starts with, else 0. */
export function awkNum(s: string): number {
  const m = NUMBER.exec(s);
  return m === null ? 0 : Number(m[0].trim());
}

/** A number as awk prints it: an integer as digits. */
export function awkStr(n: number): string {
  return String(n);
}
