// `jig knowledge proposed`: every document with `status: proposed` (km_proposed), so a person coming back to the
// repository finds what waits for `accept` or `reject`.

import type { JigCtx, Output } from "../context.ts";
import { jsonQuote, jsonStrOrNull } from "../json.ts";
import { decidableJson, decidableReasons, waitingDecision, waitingTop } from "./decidable.ts";
import { allDocs, docSource, fmGet, fmList } from "./doc.ts";
import { jsonRecords } from "./sources.ts";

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

/** `_km_json_list`: the non-empty items as a JSON array of strings. */
function jsonList(items: readonly string[]): string {
  return `[${items
    .filter((i) => i !== "")
    .map((i) => jsonQuote(i))
    .join(",")}]`;
}

/**
 * `_km_proposed_json`: the data of `knowledge proposed --json`, the documents of the text form in its order, each with
 * what a waiting decision decided about it and whether a decision sent now would be judged where it is.
 */
export async function proposedJson(ctx: JigCtx): Promise<string> {
  const w = await waitingTop(ctx);
  const docs = allDocs(ctx).filter((d) => d.has && fmGet(d, "status") === "proposed");
  const reasons = await decidableReasons(
    ctx,
    w,
    docs.map((d) => ({ path: d.rel, src: "", hash: "" })),
  );
  const recs: string[] = [];
  for (let i = 0; i < docs.length; i++) {
    const d = docs[i] as (typeof docs)[number];
    let rec = `{"id":${jsonQuote(fmGet(d, "id"))},"type":${jsonQuote(fmGet(d, "type"))},"domains":${jsonList(fmList(d, "domains"))}`;
    rec += `,"path":${jsonQuote(d.rel)},"paths":${jsonList(fmList(d, "paths"))},"summary":${jsonStrOrNull(fmGet(d, "summary"))}`;
    rec += `,"source":${jsonStrOrNull(docSource(d))},"waiting":${await waitingDecision(ctx, w, d.rel, "proposed", fmGet(d, "source_hash"))}`;
    recs.push(`${rec}${decidableJson(reasons[i] ?? "not-on-base")},"lossy":false}`);
  }
  return `{"proposals":[${jsonRecords(recs)}],"waiting":${w === undefined ? "null" : w.json}}`;
}
