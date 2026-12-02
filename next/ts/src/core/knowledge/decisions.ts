// The working-tree writes that decide or retire a document: `accept`, `reject` and `reviewed` in their plain text form
// (km_accept, km_reject, km_reviewed and their checks), `supersede` (km_supersede) and `paths add|remove`
// (km_paths_edit). Every id is checked before the first write, as bash checks it. The forms that commit in Jig's own
// tree (`--json`, `--revision`, `decide`: _km_decide_main) are not here.

import type { JigCtx, Output } from "../context.ts";
import { JigError, die } from "../errors.ts";
import { today } from "../clock.ts";
import { hashList } from "../git/hash.ts";
import { git, text as gitText } from "../exec.ts";
import { sourceReadable } from "../storage/knowledge.ts";
import { isFile, isSymlink } from "../storage/files.ts";
import { paths } from "../os/paths.ts";
import { sourceProblem } from "./check.ts";
import { docSource, fmGet, fmList, listText, nonEmpty } from "./doc.ts";
import type { Doc } from "./doc.ts";
import { statusResolvable } from "./match.ts";
import { docById } from "./summary.ts";
import { fmListSetAt, fmSetAt } from "./write.ts";

/** `km_dedupe_ids`: the ids without repeats, in the order first given. */
function dedupe(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}

/** `jig_hash "$JIG_PROJECT/<src>"`: the blob hash of a file of the repository; empty when git cannot hash it. */
async function hashOf(ctx: JigCtx, src: string): Promise<string> {
  try {
    return (await hashList(ctx, ctx.root, [src]))[0] ?? "";
  } catch {
    return "";
  }
}

/** `km_source_state`, for a stub whose status resolves: missing, unrecorded, ok or changed. */
export async function sourceState(ctx: JigCtx, d: Doc): Promise<string> {
  const src = docSource(d);
  if (!sourceReadable(ctx, src)) return "missing";
  const recorded = fmGet(d, "source_hash");
  if (recorded === "") return "unrecorded";
  return (await hashOf(ctx, src)) === recorded ? "ok" : "changed";
}

/** `km_require_proposed <id>`. */
function requireProposed(ctx: JigCtx, id: string): Doc {
  const d = docById(ctx, id);
  const status = fmGet(d, "status");
  if (status !== "proposed") throw new JigError("not-proposed", `knowledge: not a proposed document: ${id} (status: ${status || "none"})`);
  return d;
}

/** `km_accept_check <id>...`. */
export async function acceptCheck(ctx: JigCtx, ids: readonly string[]): Promise<void> {
  if (ids.length < 1) throw die("usage: jig knowledge accept <id>...");
  let list: Set<string> | undefined;
  for (const id of dedupe(ids)) {
    const d = requireProposed(ctx, id);
    const src = docSource(d);
    if (src === "") continue;
    if (list === undefined) {
      const r = await git(ctx, ctx.root, ["ls-files", "-z"]);
      if (r.code !== 0) throw die("knowledge accept: could not list the files git tracks");
      list = new Set(gitText(r.stdout).replaceAll("\0", "\n").split("\n").filter((f) => f !== ""));
    }
    const isTracked = list.has(src) && isFile(paths.join(ctx.root, src)) && !isSymlink(paths.join(ctx.root, src));
    if (sourceProblem(src) !== "" || !isTracked) {
      throw new JigError(
        "source-missing",
        `knowledge accept: ${id} links ${src}, which is missing, invalid or not tracked by git with this exact case; fix the link or reject it`,
      );
    }
  }
}

/** `knowledge accept <id>...`. */
export async function knowledgeAccept(ctx: JigCtx, ids: readonly string[], out: Output): Promise<number> {
  await acceptCheck(ctx, ids);
  let count = 0;
  for (const id of dedupe(ids)) {
    const d = docById(ctx, id);
    const target = fmGet(d, "type") === "adr" ? "accepted" : "active";
    if (!fmSetAt(ctx, d.rel, "status", target, out)) throw die(`knowledge accept: could not write: ${id}`);
    // The text a human approved, by content (ADR-0036 as amended).
    const src = docSource(d);
    if (src !== "" && !fmSetAt(ctx, d.rel, "source_hash", await hashOf(ctx, src), out)) {
      throw die(`knowledge accept: could not record the source hash of: ${id}`);
    }
    out.out(`accepted   ${d.rel}  (status: ${target})\n`);
    count++;
  }
  out.out(`knowledge accept: ${count} accepted\n`);
  return 0;
}

/** `km_require_rejectable <id>`: a proposal, or an accepted stub whose source needs a decision. */
export async function requireRejectable(ctx: JigCtx, id: string): Promise<void> {
  const d = docById(ctx, id);
  const status = fmGet(d, "status");
  if (status === "proposed") return;
  if (docSource(d) !== "" && statusResolvable(status)) {
    const state = await sourceState(ctx, d);
    if (state === "changed" || state === "unrecorded" || state === "missing") return;
    throw new JigError("not-proposed", `knowledge: not a proposed document, nor a linked source that needs a decision: ${id} (status: ${status}, source: ${state})`);
  }
  throw new JigError("not-proposed", `knowledge: not a proposed document: ${id} (status: ${status || "none"})`);
}

/** `knowledge reject <id>...`. */
export async function knowledgeReject(ctx: JigCtx, ids: readonly string[], out: Output): Promise<number> {
  if (ids.length < 1) throw die("usage: jig knowledge reject <id>...");
  for (const id of dedupe(ids)) await requireRejectable(ctx, id);
  let count = 0;
  let packs = 0;
  for (const id of dedupe(ids)) {
    const d = docById(ctx, id);
    const type = fmGet(d, "type");
    const was = fmGet(d, "status");
    if (type === "domain" || type === "glossary" || type === "rule") packs++;
    if (!fmSetAt(ctx, d.rel, "status", "rejected", out)) throw die(`knowledge reject: could not write: ${id}`);
    if (was === "proposed") out.out(`rejected   ${d.rel}  (status: rejected)\n`);
    else out.out(`rejected   ${d.rel}  (status: rejected; link to ${docSource(d)} dropped)\n`);
    count++;
  }
  out.out(`knowledge reject: ${count} rejected\n`);
  // A rejected pack keeps its domain's only slot (ADR-0019).
  if (packs > 0) out.err("jig: warning: a rejected domain pack keeps its domain's only slot; to revise a draft instead, edit it while it is still proposed\n");
  return 0;
}

/** `km_reviewed_check <id>...`: a stub whose source is gone is refused before anything is written. */
export function reviewedCheck(ctx: JigCtx, ids: readonly string[]): void {
  for (const id of dedupe(ids)) {
    const d = docById(ctx, id);
    const src = docSource(d);
    if (src !== "" && !sourceReadable(ctx, src)) {
      throw new JigError("source-missing", `knowledge reviewed: ${id} links ${src}, which is missing; fix the link or reject it`);
    }
  }
}

/** `knowledge reviewed <id>... [--date YYYY-MM-DD]`. */
export async function knowledgeReviewed(ctx: JigCtx, args: readonly string[], out: Output): Promise<number> {
  const usage = "usage: jig knowledge reviewed <id>... [--date YYYY-MM-DD]";
  if (args.length < 1) throw die(usage);
  let date = "";
  const ids: string[] = [];
  for (let i = 0; i < args.length; ) {
    const a = args[i] as string;
    if (a === "--date") {
      if (args.length - i < 2) throw die("knowledge reviewed: --date requires a value");
      date = args[i + 1] as string;
      i += 2;
    } else if (a.startsWith("-")) {
      throw die(`knowledge reviewed: unknown argument: ${a}`);
    } else {
      ids.push(a);
      i++;
    }
  }
  if (ids.length < 1) throw die(usage);
  if (date === "") date = today(ctx.clock);
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date)) throw die(`knowledge reviewed: invalid date '${date}' (expected YYYY-MM-DD)`);

  reviewedCheck(ctx, ids);
  for (const id of dedupe(ids)) {
    const d = docById(ctx, id);
    // Reviewing a stub approves its source as it is now.
    const src = docSource(d);
    if (src !== "" && !fmSetAt(ctx, d.rel, "source_hash", await hashOf(ctx, src), out)) throw die(`knowledge reviewed: failed to write ${d.rel}`);
    if (!fmSetAt(ctx, d.rel, "reviewed_at", date, out)) throw die(`knowledge reviewed: failed to write ${d.rel}`);
    out.out(`reviewed   ${d.rel}  ${date}\n`);
  }
  return 0;
}

/** `knowledge supersede <old-id> --by <new-id>`. */
export function knowledgeSupersede(ctx: JigCtx, args: readonly string[], out: Output): number {
  let oldId = "";
  let newId = "";
  for (let i = 0; i < args.length; ) {
    const a = args[i] as string;
    if (a === "--by") {
      if (args.length - i < 2) throw die("knowledge supersede: --by requires an id");
      newId = args[i + 1] as string;
      i += 2;
    } else if (a.startsWith("-") || oldId !== "") {
      throw die(`knowledge supersede: unknown argument: ${a}`);
    } else {
      oldId = a;
      i++;
    }
  }
  if (oldId === "" || newId === "") throw die("usage: jig knowledge supersede <old-id> --by <new-id>");
  if (oldId === newId) throw die(`knowledge supersede: a document cannot supersede itself: ${oldId}`);
  const oldDoc = docById(ctx, oldId);
  const newDoc = docById(ctx, newId);
  const oldType = fmGet(oldDoc, "type");
  const newType = fmGet(newDoc, "type");
  const oldStatus = fmGet(oldDoc, "status");
  const newStatus = fmGet(newDoc, "status");
  if (oldType !== newType) {
    throw die(`knowledge supersede: ${oldId} is type ${oldType} but ${newId} is type ${newType}; a document is replaced by one of its own type`);
  }
  if (oldStatus === "superseded") throw die(`knowledge supersede: ${oldId} is already superseded`);
  if (!statusResolvable(oldStatus)) throw die(`knowledge supersede: ${oldId} is ${oldStatus}; only an active or accepted document is superseded`);
  if (!statusResolvable(newStatus)) {
    throw die(`knowledge supersede: ${newId} is ${newStatus}; the replacing document must be active or accepted (accept it first)`);
  }
  const held = fmGet(newDoc, "supersedes");
  if (held !== "") throw die(`knowledge supersede: ${newId} already supersedes ${held}; one document replaces one`);
  if (fmGet(oldDoc, "supersedes") === newId) throw die(`knowledge supersede: ${oldId} already supersedes ${newId}; that would be a cycle`);

  if (!fmSetAt(ctx, oldDoc.rel, "status", "superseded", out)) throw die(`knowledge supersede: could not write: ${oldId}`);
  if (!fmSetAt(ctx, newDoc.rel, "supersedes", oldId, out)) {
    fmSetAt(ctx, oldDoc.rel, "status", oldStatus, out);
    throw die(`knowledge supersede: could not write: ${newId}`);
  }
  out.out(`superseded ${oldDoc.rel}  by ${newId}\n`);
  out.out(`supersedes ${newDoc.rel}  ${oldId}\n`);
  return 0;
}

/** `knowledge paths add|remove <id> <glob>` (km_paths_edit). */
export function knowledgePathsEdit(ctx: JigCtx, op: string, args: readonly string[], out: Output): number {
  if (args.length !== 2) throw die(`usage: jig knowledge paths ${op} <id> <glob>`);
  const [id, glob] = args as [string, string];
  const d = docById(ctx, id);
  const has = (list: string, item: string): boolean => `\n${list}\n`.includes(`\n${item}\n`);
  const listed = has(listText(fmList(d, "paths")), glob);
  // fm_list_add and fm_list_remove: the list without its empty items, the change, then fm_list_set.
  const current = nonEmpty(fmList(d, "paths"));
  const failed = `knowledge paths: failed to write ${d.rel}`;
  if (op === "add") {
    if (listed) {
      out.out(`unchanged  ${d.rel}  ${glob} (already listed)\n`);
      return 0;
    }
    if (has(current.join("\n"), glob)) throw die(failed);
    if (!fmListSetAt(ctx, d.rel, "paths", [...current, ...glob.split("\n")], out)) throw die(failed);
    out.out(`added      ${d.rel}  ${glob}\n`);
    return 0;
  }
  if (!listed) {
    out.out(`unchanged  ${d.rel}  ${glob} (not listed)\n`);
    return 0;
  }
  if (!has(current.join("\n"), glob)) throw die(failed);
  if (!fmListSetAt(ctx, d.rel, "paths", current.filter((g) => g !== glob), out)) throw die(failed);
  out.out(`removed    ${d.rel}  ${glob}\n`);
  return 0;
}
