// `jig knowledge exemplars add|remove <id> <path>`: the files of the project a document names as the ones to write like
// (adr-20261231-knowledge-points-at-exemplary-code). `add` takes only a file that is there; `remove` takes out what is
// listed, a broken pointer included. Neither writes over a list it cannot read whole.

import type { JigCtx, Output } from "../context.ts";
import { die } from "../errors.ts";
import { prepareDocuments } from "../storage/knowledge.ts";
import { printable } from "../text.ts";
import { exemplarThere, exemplarsListProblem, exemplarsMustExist } from "./check.ts";
import { fmGet, fmList, nonEmpty, repoFiles } from "./doc.ts";
import { exemplarProblem } from "./docs.ts";
import { docById } from "./summary.ts";
import { fmListSetAt } from "./write.ts";

const USAGE = "usage: jig knowledge exemplars add|remove <id> <path>";

export async function knowledgeExemplars(ctx: JigCtx, args: readonly string[], out: Output): Promise<number> {
  const [op, id, path] = args;
  if (args.length !== 3 || (op !== "add" && op !== "remove") || id === undefined || path === undefined) throw die(USAGE);
  const d = docById(ctx, id);
  await prepareDocuments(ctx);
  const unreadable = exemplarsListProblem(ctx, d);
  if (unreadable !== "") throw die(`knowledge exemplars: ${d.rel}: ${unreadable}; mend it first`);
  const current = nonEmpty(fmList(d, "exemplars"));
  const listed = current.includes(path);
  const shown = printable(path);
  if (listed === (op === "add")) {
    out.out(`unchanged  ${d.rel}  ${shown} (${listed ? "already" : "not"} listed)\n`);
    return 0;
  }
  if (op === "add") {
    const problem = exemplarProblem(path);
    if (problem !== "") throw die(`knowledge exemplars: invalid exemplar '${shown}': ${problem}`);
    if (exemplarsMustExist(fmGet(d, "status")) && !exemplarThere(ctx, await repoFiles(ctx), path)) {
      throw die(`knowledge exemplars: not a file of the repository with this exact case: ${shown}`);
    }
  }
  const next = op === "add" ? [...current, path] : current.filter((p) => p !== path);
  if (!fmListSetAt(ctx, d.rel, "exemplars", next, out)) throw die(`knowledge exemplars: failed to write ${d.rel}`);
  out.out(`${op === "add" ? "added      " : "removed    "}${d.rel}  ${shown}\n`);
  return 0;
}
