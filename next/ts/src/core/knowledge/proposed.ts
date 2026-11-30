// `jig knowledge proposed`: every document with `status: proposed` (km_proposed), so a person coming back to the
// repository finds what waits for `accept` or `reject`.

import type { JigCtx, Output } from "../context.ts";
import { allDocs, docSource, fmGet } from "./doc.ts";

export function knowledgeProposed(ctx: JigCtx, out: Output): number {
  let text = "";
  let count = 0;
  for (const d of allDocs(ctx)) {
    if (!d.has || fmGet(d, "status") !== "proposed") continue;
    const id = fmGet(d, "id");
    const type = fmGet(d, "type");
    const summary = fmGet(d, "summary");
    const src = docSource(d);
    const rel = src === "" ? d.rel : `${d.rel}  -> ${src}`;
    count++;
    text += summary !== "" ? `proposed:  ${id}  (${type})  ${rel}  ${summary}\n` : `proposed:  ${id}  (${type})  ${rel}\n`;
  }
  text += count === 0 ? "knowledge proposed: nothing proposed\n" : `knowledge proposed: ${count} proposed\n`;
  out.out(text);
  return 0;
}
