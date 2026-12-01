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
 * `json_utf8_clean` over a byte string (one character per byte): the bytes that are not part of a valid UTF-8 sequence
 * dropped, one at a time, as `iconv -c` drops them, and `lossy` true when any was. A sequence that encodes a surrogate
 * or a code point above U+10FFFF, or that is longer than it needs to be, is not valid.
 */
export function utf8Clean(bytes: string): { text: string; lossy: boolean } {
  let out = "";
  let lossy = false;
  const n = bytes.length;
  const at = (k: number): number => (k < n ? bytes.charCodeAt(k) & 0xff : -1);
  const cont = (c: number, lo = 0x80, hi = 0xbf): boolean => c >= lo && c <= hi;
  let i = 0;
  while (i < n) {
    const c = at(i);
    let len = 0;
    if (c < 0x80) len = 1;
    else if (c >= 0xc2 && c <= 0xdf) len = cont(at(i + 1)) ? 2 : 0;
    else if (c >= 0xe0 && c <= 0xef) {
      const lo = c === 0xe0 ? 0xa0 : 0x80;
      const hi = c === 0xed ? 0x9f : 0xbf;
      len = cont(at(i + 1), lo, hi) && cont(at(i + 2)) ? 3 : 0;
    } else if (c >= 0xf0 && c <= 0xf4) {
      const lo = c === 0xf0 ? 0x90 : 0x80;
      const hi = c === 0xf4 ? 0x8f : 0xbf;
      len = cont(at(i + 1), lo, hi) && cont(at(i + 2)) && cont(at(i + 3)) ? 4 : 0;
    }
    if (len === 0) {
      lossy = true;
      i += 1;
      continue;
    }
    out += bytes.slice(i, i + len);
    i += len;
  }
  return { text: out, lossy };
}

/** `json_int_or_null`: a non-negative integer as the number it is (leading zeros dropped), else `null`. */
export function jsonIntOrNull(s: string): string {
  return /^[0-9]+$/.test(s) ? BigInt(s).toString() : "null";
}
