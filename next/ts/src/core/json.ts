// JSON strings as scripts/lib/json.sh writes them (`json_quote`): not `JSON.stringify`, which spells some control bytes
// by name (`\b`, `\f`) where bash writes `\u0008` and `\u000c`.

/**
 * `json_quote`: the string in double quotes with `\`, `"`, newline, carriage return and tab escaped by name, and every other
 * byte below 0x20 as `\u00xx` in lower-case hex. `/`, 0x7f and everything above ASCII are written as they are.
 */
export function jsonQuote(s: string): string {
  let out = "";
  for (const ch of s) {
    switch (ch) {
      case "\\":
        out += "\\\\";
        continue;
      case '"':
        out += '\\"';
        continue;
      case "\n":
        out += "\\n";
        continue;
      case "\r":
        out += "\\r";
        continue;
      case "\t":
        out += "\\t";
        continue;
    }
    const c = ch.codePointAt(0) as number;
    out += c < 0x20 ? `\\u${c.toString(16).padStart(4, "0")}` : ch;
  }
  return `"${out}"`;
}

/** `json_str_or_null`: `null` for an empty string, else the quoted string. */
export function jsonStrOrNull(s: string): string {
  return s === "" ? "null" : jsonQuote(s);
}

/**
 * `json_utf8_clean` over bytes: the text without what is not valid UTF-8, and whether anything was dropped. A byte
 * sequence that is not UTF-8 decodes to U+FFFD, and iconv -c drops those same sequences, so the replacement characters go.
 * NUL is dropped too, as `$(cat)` drops it.
 */
export function utf8Clean(buf: Buffer): { text: string; lossy: boolean } {
  return cleanText(buf.toString("utf8"));
}

/** `json_utf8_clean` over text read as UTF-8 (its bytes that were not UTF-8 are U+FFFD by now). */
export function cleanText(s: string): { text: string; lossy: boolean } {
  const noNul = s.includes("\0") ? s.replaceAll("\0", "") : s;
  if (!noNul.includes("\uFFFD")) return { text: noNul, lossy: false };
  return { text: noNul.replaceAll("\uFFFD", ""), lossy: true };
}

/** `json_int_or_null`: a non-negative integer as the number it is (leading zeros dropped), else `null`. */
export function jsonIntOrNull(s: string): string {
  return /^[0-9]+$/.test(s) ? BigInt(s).toString() : "null";
}
