// `jig knowledge summary <id> <text>`: set the one-line `summary` a reader sees in the context catalog (km_summary),
// and the frontmatter writer it goes through (fm_set, _fm_valid_scalar, _fm_quote_scalar, _fm_replace).

import type { JigCtx, Output } from "../context.ts";
import { JigError, die } from "../errors.ts";
import { revisionBump } from "../storage/revision.ts";
import { writeDocText } from "../storage/knowledge.ts";
import { allDocs, fmGet } from "./doc.ts";
import type { Doc } from "./doc.ts";
import { pageDirty } from "../status/dirty.ts";

/** `_fm_quote_scalar`: the value ready to follow `key: `, quoted when plain YAML would read it as anything but this string. */
export function quoteScalar(value: string): string {
  const first = value.slice(0, 1);
  if ("-?:,[]{}&*!|>'\"%@` ".includes(first) && first !== "") return `"${value}"`;
  if (value === "" || value.includes(": ") || value.endsWith(":") || value.endsWith(" ")) return `"${value}"`;
  return value;
}

/**
 * What awk makes of `-v name=value`: backslash sequences are processed (one-true-awk's `qstring`, the awk of macOS and
 * the BSDs); an unknown sequence keeps its backslash.
 */
export function awkAssign(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const c = value[i] as string;
    if (c !== "\\") {
      out += c;
      continue;
    }
    const n = value[i + 1];
    if (n === undefined) {
      out += "\\";
      break;
    }
    i++;
    const simple: Record<string, string> = { "\\": "\\", n: "\n", t: "\t", b: "\b", f: "\f", r: "\r", v: "\v", a: "\x07", '"': '"', "/": "/" };
    if (n in simple) {
      out += simple[n] as string;
    } else if (/[0-7]/.test(n)) {
      let digits = n;
      while (digits.length < 3 && /[0-7]/.test(value[i + 1] ?? "")) digits += value[++i] as string;
      out += String.fromCharCode(parseInt(digits, 8));
    } else {
      out += `\\${n}`;
    }
  }
  return out;
}

export type SetResult = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly message: string };

/** How a document's lines end: `\r` before the line break when its opening fence has one, as a Windows checkout writes them. */
export function lineTail(records: readonly string[]): string {
  return records[0]?.endsWith("\r") === true ? "\r" : "";
}

/** Whether a line closes the frontmatter, whichever way the document's lines end. */
export function isFence(line: string): boolean {
  return line === "---" || line === "---\r";
}

/**
 * `fm_set`: set a scalar key inside the frontmatter, replacing the existing line or appending it before the closing
 * `---`. Refuses a key that holds a list and a value that cannot be read back unchanged. `message` is what bash prints
 * on standard error when it refuses.
 */
export function setScalar(d: Doc, key: string, value: string): SetResult {
  if (!d.has) return { ok: false, message: "" };
  const isList = d.block.split("\n").some((l) => new RegExp(`^${key}:[ \\t\\n\\v\\f\\r]*(\\[|(#.*)?$)`).test(l));
  if (isList) return { ok: false, message: `jig: error: frontmatter: ${key} holds a list; use fm_list_set\n` };
  if (value.includes("#") || value.includes('"')) {
    return { ok: false, message: `jig: error: frontmatter: ${key} may not contain '#' or '"': ${value}\n` };
  }
  const shown = awkAssign(quoteScalar(value));
  const records = d.text.split("\n");
  if (records[records.length - 1] === "") records.pop();
  const written = `${key}: ${shown}${lineTail(records)}\n`;
  let out = "";
  let inBlock = false;
  let done = false;
  records.forEach((line, i) => {
    if (i === 0) {
      out += `${line}\n`;
      inBlock = true;
      return;
    }
    if (inBlock && isFence(line)) {
      if (!done) out += written;
      out += `${line}\n`;
      inBlock = false;
      done = true;
      return;
    }
    if (inBlock && line.startsWith(`${key}:`)) {
      if (!done) {
        out += written;
        done = true;
      }
      return;
    }
    out += `${line}\n`;
  });
  return { ok: true, text: out };
}

/** `km_doc_by_id`: the document declaring `want`; a miss names the ids ending in `-<want>`. */
export function docById(ctx: JigCtx, want: string): Doc {
  let near = "";
  for (const d of allDocs(ctx)) {
    if (!d.has) continue;
    const id = fmGet(d, "id");
    if (id === want) return d;
    if (id.endsWith(`-${want}`)) near = near === "" ? id : `${near}, ${id}`;
  }
  const hint = near === "" ? "" : ` (ids carry their type; did you mean: ${near}?)`;
  throw new JigError("not-found", `knowledge: no document with id: ${want}${hint}`);
}

/** `knowledge summary <id> <text>`. */
export function knowledgeSummary(ctx: JigCtx, args: readonly string[], out: Output): number {
  if (args.length < 2) throw die("usage: jig knowledge summary <id> <text>");
  const [id, text] = args as [string, string];
  if (args.length > 2) throw die(`knowledge summary: unknown argument: ${args[2] as string}`);
  if (text === "") throw die("knowledge summary: text may not be empty");
  // The reader strips a trailing `# comment` first and the grammar has no escape, so a `#` would truncate the value.
  if (text.includes("#")) throw die("knowledge summary: text may not contain '#'");

  const doc = docById(ctx, id);
  const set = setScalar(doc, "summary", text);
  if (!set.ok) {
    if (set.message !== "") out.err(set.message);
    throw die(`knowledge summary: could not write: ${id}`);
  }
  if (!writeDocText(ctx, doc.rel, set.text)) throw die(`knowledge summary: could not write: ${id}`);
  revisionBump(ctx.root, ctx.clock);
  pageDirty();
  out.out(`summary    ${doc.rel}\n`);
  return 0;
}
