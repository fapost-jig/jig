// The JSON builders of scripts/lib/json.sh: strings escaped for `"`, `\` and every control byte (by number, not by the
// short names `JSON.stringify` gives `\b` and `\f`); every other character passes through as it is.

/** `json_quote`. */
export function jsonQuote(s: string): string {
  let out = "";
  for (const ch of s) {
    switch (ch) {
      case "\\":
        out += "\\\\";
        break;
      case '"':
        out += '\\"';
        break;
      case "\n":
        out += "\\n";
        break;
      case "\r":
        out += "\\r";
        break;
      case "\t":
        out += "\\t";
        break;
      default: {
        const code = ch.codePointAt(0) as number;
        out += code < 0x20 ? `\\u${code.toString(16).padStart(4, "0")}` : ch;
      }
    }
  }
  return `"${out}"`;
}

/** `json_str_or_null`. */
export function jsonStrOrNull(s: string): string {
  return s === "" ? "null" : jsonQuote(s);
}

/** `json_int_or_null`: a non-negative integer as the number it is (leading zeros dropped), else null. */
export function jsonIntOrNull(s: string): string {
  return /^[0-9]+$/.test(s) ? BigInt(s).toString() : "null";
}
