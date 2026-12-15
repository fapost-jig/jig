// The patterns of `find -path` and of a `case` word: fnmatch(3) without FNM_PATHNAME, so `*` and `?` match a `/` too.
// Pure.

/** A `[...]` class starting at `i` (the `[`): its regular expression and the index after it, or undefined when it is not closed. */
function bracket(p: string, i: number): { re: string; next: number } | undefined {
  let j = i + 1;
  let negate = false;
  if (p[j] === "!" || p[j] === "^") {
    negate = true;
    j++;
  }
  let body = "";
  let first = true;
  while (j < p.length) {
    const c = p[j] as string;
    if (c === "]" && !first) {
      return { re: `[${negate ? "^" : ""}${body}]`, next: j + 1 };
    }
    first = false;
    if (c === "[" && p[j + 1] === ":") {
      const end = p.indexOf(":]", j + 2);
      if (end > 0) {
        const name = p.slice(j + 2, end);
        const cls: Record<string, string> = {
          alpha: "A-Za-z",
          digit: "0-9",
          alnum: "A-Za-z0-9",
          upper: "A-Z",
          lower: "a-z",
          space: " \\t\\n\\v\\f\\r",
          blank: " \\t",
          punct: "!-\\/:-@\\[-`{-~",
          xdigit: "0-9A-Fa-f",
        };
        if (cls[name] !== undefined) {
          body += cls[name];
          j = end + 2;
          continue;
        }
      }
    }
    if (c === "\\" && j + 1 < p.length) {
      body += `\\${p[j + 1] as string}`;
      j += 2;
      continue;
    }
    body += c === "]" || c === "\\" || c === "^" ? `\\${c}` : c;
    j++;
  }
  return undefined;
}

/** The regular expression that matches exactly the strings `pattern` matches as an fnmatch pattern. */
export function fnmatchRegExp(pattern: string): RegExp {
  let re = "";
  let i = 0;
  while (i < pattern.length) {
    const c = pattern[i] as string;
    if (c === "*") {
      re += "[\\s\\S]*";
      i++;
    } else if (c === "?") {
      re += "[\\s\\S]";
      i++;
    } else if (c === "[") {
      const b = bracket(pattern, i);
      if (b === undefined) {
        re += "\\[";
        i++;
      } else {
        re += b.re;
        i = b.next;
      }
    } else if (c === "\\" && i + 1 < pattern.length) {
      re += (pattern[i + 1] as string).replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
      i += 2;
    } else {
      re += c.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
      i++;
    }
  }
  return new RegExp(`^${re}$`);
}

/** `case <text> in <pattern>) ...`: whether the word matches. */
export function fnmatch(pattern: string, text: string): boolean {
  return fnmatchRegExp(pattern).test(text);
}
