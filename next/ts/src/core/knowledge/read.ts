// `jig knowledge read <id> --json`: a document's whole file, frontmatter included, whatever its status, and for a stub
// the file it links as it is now (_km_read_json). Nothing is written and no revision moves.

import type { JigCtx } from "../context.ts";
import { die } from "../errors.ts";
import { cleanText, jsonQuote, utf8Clean } from "../json.ts";
import { isReadableFile, readBytes, readRegularRawName } from "../storage/files.ts";
import { rawSource, sourceReadable } from "../storage/knowledge.ts";
import { paths } from "../os/paths.ts";
import { docSource, fmGet } from "./doc.ts";
import { docById } from "./summary.ts";

/** `"path":…,"bytes":…,"content":…,"lossy":…` of one file, its name and its text free of bytes that are not UTF-8. */
function fileFields(name: string, abs: string, what: string, given?: Buffer): string {
  const bytes = given ?? readBytes(abs);
  if (bytes === undefined) throw die(`knowledge read: cannot read ${what}`);
  const n = cleanText(name);
  const c = utf8Clean(bytes);
  const lossy = n.lossy || c.lossy;
  return `"path":${jsonQuote(n.text)},"bytes":${bytes.length},"content":${jsonQuote(c.text)},"lossy":${lossy ? "true" : "false"}`;
}

/** `_km_read_json <id>`. */
export async function readJson(ctx: JigCtx, id: string): Promise<string> {
  const doc = docById(ctx, id);
  const status = fmGet(doc, "status");
  const head = `{"id":${jsonQuote(id)},"status":${status === "" ? "null" : jsonQuote(status)},`;
  const own = fileFields(doc.rel, paths.join(ctx.root, doc.rel), paths.join(ctx.root, doc.rel));
  // `,"path"` comes after `status`, and `bytes` before `content`, as bash builds the object.
  let source = "null";
  const src = docSource(doc);
  if (src !== "" && sourceReadable(ctx, src) && isReadableFile(paths.join(ctx.root, src))) {
    source = `{${fileFields(src, paths.join(ctx.root, src), paths.join(ctx.root, src))}}`;
  } else if (src.includes("\uFFFD") && !src.startsWith("/") && !`/${src}/`.includes("/../")) {
    // A name with bytes that are not UTF-8 is read by those bytes, as bash reads it; it says it lost them.
    const bytes = readRegularRawName(ctx.root, rawSource(ctx, doc.rel));
    if (bytes !== undefined) source = `{${fileFields(src, "", src, bytes)}}`;
  }
  return cleanText(`${head}${own},"source":${source}}`).text;
}
