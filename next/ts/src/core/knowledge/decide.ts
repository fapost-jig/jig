// The decisions on knowledge committed in Jig's own tree (_km_decide_main in scripts/lib/knowledge.sh;
// adr-20261104-a-write-goes-in-jigs-own-tree): `decide [--accept <id>]... [--reject <id>]... [--reviewed <id>]...`, and
// `accept|reject|reviewed <id>...` with `--json` or `--revision`. Judged by the documents on the branch `knowledge/decisions`
// and not those of any checkout; one claim, one commit, one push. The working-tree writes themselves are decisions.ts',
// run with the tree as the project for exactly the span bash points JIG_PROJECT at it.

import type { JigCtx, Output } from "../context.ts";
import { JigError } from "../errors.ts";
import { jsonQuote } from "../json.ts";
import { OwnTree } from "../owntree/owntree.ts";
import { cfg } from "../storage/config.ts";
import { writeText } from "../storage/owntree.ts";
import { refHolds } from "./decidable.ts";
import type { HoldRow } from "./decidable.ts";
import { acceptCheck, knowledgeAccept, knowledgeReject, knowledgeReviewed, requireRejectable, reviewedCheck, sourceState } from "./decisions.ts";
import { allDocs, docSource, fmGet } from "./doc.ts";
import type { Doc } from "./doc.ts";
import { statusResolvable } from "./match.ts";
import { docById } from "./summary.ts";

type Kind = "accept" | "reject" | "reviewed";
const KINDS: readonly Kind[] = ["accept", "reject", "reviewed"];

interface Decision {
  readonly kind: Kind;
  readonly id: string;
}

/** What this checkout shows of an id (_km_here_facts): its path, source, recorded hash and source state. */
interface Here {
  readonly id: string;
  readonly path: string;
  readonly src: string;
  readonly hash: string;
  readonly state: string;
}

/** `jig_revision_valid`. */
function revisionValid(v: string): boolean {
  return v === "0" || /^[1-9][0-9]*$/.test(v);
}

/** `km_doc_find <id>`: the document declaring it, or undefined. */
function docFind(ctx: JigCtx, id: string): Doc | undefined {
  for (const d of allDocs(ctx)) if (d.has && fmGet(d, "id") === id) return d;
  return undefined;
}

/** `_km_ref_name <ref>`. */
function refName(ref: string): string {
  if (ref.startsWith("refs/remotes/")) return ref.slice("refs/remotes/".length);
  if (ref.startsWith("refs/heads/")) return ref.slice("refs/heads/".length);
  return ref;
}

/** `sed '$!s/$/,/' | tr '\n' ' ' | sed 's/ $//'`: ids joined by `, `. */
function joined(ids: readonly string[]): string {
  return ids.join(", ");
}

class Decisions {
  readonly list: Decision[] = [];
  readonly sub: string;
  constructor(sub: string) {
    this.sub = sub;
  }

  /** `_km_decide_add <kind> <id>`. */
  add(kind: Kind, id: string): void {
    if (this.list.some((d) => d.id === id)) {
      if (this.sub === "decide") throw new JigError("usage", `knowledge decide: ${id} is given twice; decide each document once`);
      return;
    }
    this.list.push({ kind, id });
  }

  has(kind: Kind): boolean {
    return this.list.some((d) => d.kind === kind);
  }

  idsOf(kind: Kind): string[] {
    return this.list.filter((d) => d.kind === kind).map((d) => d.id);
  }

  kindOf(id: string): string {
    return this.list.find((d) => d.id === id)?.kind ?? "";
  }

  /** `_km_decide_message`. */
  message(): string {
    const kinds = KINDS.filter((k) => this.has(k));
    if (kinds.length === 1) {
      const only = kinds[0] as Kind;
      const ids = joined(this.idsOf(only));
      if (only === "accept") return `Accept knowledge: ${ids}\n`;
      if (only === "reject") return `Reject knowledge: ${ids}\n`;
      return `Mark knowledge reviewed: ${ids}\n`;
    }
    let t = `Decide knowledge: ${this.list.length} decisions\n\n`;
    for (const k of KINDS) {
      const ids = joined(this.idsOf(k));
      if (ids !== "") t += `${k}: ${ids}\n`;
    }
    return t;
  }
}

interface Parsed {
  readonly decisions: Decisions;
  readonly date: string;
  readonly rev: string;
}

/** The argument checks of `_km_decide_main`, before the project is asked anything. */
export function parseDecide(sub: string, args: readonly string[]): Parsed {
  const decisions = new Decisions(sub);
  let date = "";
  let rev = "";
  let revGiven = false;
  for (let i = 0; i < args.length; ) {
    const a = args[i] as string;
    const left = args.length - i;
    if (a === "--json") {
      i++;
    } else if (a === "--revision") {
      if (left < 2) throw new JigError("usage", `knowledge ${sub}: --revision requires a value`);
      rev = args[i + 1] as string;
      revGiven = true;
      i += 2;
    } else if (a === "--date") {
      if (sub !== "reviewed" && sub !== "decide") throw new JigError("usage", `knowledge ${sub}: unexpected argument: ${a}`);
      if (left < 2) throw new JigError("usage", `knowledge ${sub}: --date requires a value`);
      date = args[i + 1] as string;
      i += 2;
    } else if (a === "--accept" || a === "--reject" || a === "--reviewed") {
      if (sub !== "decide") throw new JigError("usage", `knowledge ${sub}: unexpected argument: ${a}`);
      const v = args[i + 1];
      if (left < 2 || v === undefined || v === "" || v.startsWith("-")) throw new JigError("usage", `knowledge decide: ${a} requires a document id`);
      decisions.add(a.slice(2) as Kind, v);
      i += 2;
    } else if (a.startsWith("-")) {
      throw new JigError("usage", `knowledge ${sub}: unexpected argument: ${a}`);
    } else {
      if (sub === "decide") throw new JigError("usage", `knowledge decide: unexpected argument: ${a} (name each id with --accept, --reject or --reviewed)`);
      decisions.add(sub as Kind, a);
      i++;
    }
  }
  if (decisions.list.length < 1) {
    if (sub === "decide") throw new JigError("usage", "knowledge decide: give at least one --accept, --reject or --reviewed <id>");
    throw new JigError("usage", `knowledge ${sub}: give at least one document id`);
  }
  if (sub === "decide" && date !== "" && !decisions.has("reviewed")) {
    throw new JigError("usage", "knowledge decide: --date dates a --reviewed decision, and none was given");
  }
  if (revGiven && rev === "") throw new JigError("usage", `knowledge ${sub}: --revision is empty`);
  if (rev !== "" && !revisionValid(rev)) throw new JigError("usage", `knowledge ${sub}: --revision is not a revision: ${rev}`);
  if (date !== "" && !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date)) {
    throw new JigError("usage", `knowledge ${sub}: invalid date '${date}' (expected YYYY-MM-DD)`);
  }
  return { decisions, date, rev };
}

/** `_km_here_facts <id>...`. */
async function hereFacts(ctx: JigCtx, decisions: Decisions): Promise<Here[]> {
  const out: Here[] = [];
  for (const id of [...new Set(decisions.list.map((d) => d.id))]) {
    if (id === "") continue;
    const d = docFind(ctx, id);
    if (d === undefined) {
      out.push({ id, path: "", src: "", hash: "", state: "" });
      continue;
    }
    const src = docSource(d);
    const state = src !== "" && statusResolvable(fmGet(d, "status")) ? await sourceState(ctx, d) : "";
    out.push({ id, path: d.rel, src, hash: fmGet(d, "source_hash"), state });
  }
  return out;
}

/**
 * `_km_refuse_what_is_only_here <sub>`: refuse a decision on what this checkout shows and the tree does not carry; take
 * the base in when the base has it and the waiting branch does not. Returns the ids taken in (_KM_TOOK_IN_IDS).
 */
async function refuseWhatIsOnlyHere(tree: JigCtx, ot: OwnTree, sub: string, decisions: Decisions, here: readonly Here[]): Promise<string> {
  const rows: HoldRow[] = [];
  const ids: string[] = [];
  for (const h of here) {
    if (h.path === "") continue;
    const k = `${decisions.kindOf(h.id)}:${h.state}`;
    if (k === "reject:changed" || k === "reject:missing") rows.push({ path: h.path, src: h.src, hash: h.hash });
    else rows.push({ path: h.path, src: "", hash: "" });
    ids.push(h.id);
  }
  if (rows.length === 0) return "";
  const atTree = await refHolds(tree, ot.readTip, rows);
  const atBase = await refHolds(tree, ot.baseRef, rows);
  let refused = "";
  const behind: string[] = [];
  ids.forEach((id, i) => {
    if (atTree[i] === true) return;
    if (atBase[i] === true) behind.push(id);
    else if (refused === "") refused = id;
  });
  if (refused !== "") {
    throw new JigError(
      "not-on-base",
      `knowledge ${sub}: ${refused}, as this checkout has it, is not on ${ot.base} as ${refName(ot.baseRef)} has it, and the decision is judged there; commit and push it, then decide`,
    );
  }
  if (behind.length === 0) return "";
  if (!(await ot.takeInBase())) {
    const files = joined(ot.conflicts.split("\n"));
    throw new JigError(
      "not-on-branch",
      `knowledge ${sub}: ${behind.join(", ")}, as this checkout has it, reached ${ot.base} after ${ot.branch} was cut, and taking ${ot.base} in conflicts on ${files}; merge or close the decisions waiting there, then decide`,
    );
  }
  return behind.join(", ");
}

/** `_km_decide_in_tree <sub> <date>`: validate, claim, apply, with the tree as the project. Returns the JSON rows. */
async function decideInTree(tree: JigCtx, ot: OwnTree, sub: string, p: Parsed, here: readonly Here[], err: (t: string) => void): Promise<{ rows: string; tookIn: string }> {
  const tookIn = await refuseWhatIsOnlyHere(tree, ot, sub, p.decisions, here);
  const acc = p.decisions.idsOf("accept");
  const rej = p.decisions.idsOf("reject");
  const rev = p.decisions.idsOf("reviewed");
  if (acc.length > 0) await acceptCheck(tree, acc);
  if (rej.length > 0) for (const id of [...new Set(rej)]) await requireRejectable(tree, id);
  if (rev.length > 0) reviewedCheck(tree, rev);
  const rows: string[] = [];
  for (const d of p.decisions.list) {
    const word = d.kind === "accept" ? "accepted" : d.kind === "reject" ? "rejected" : "reviewed";
    const doc = docById(tree, d.id);
    rows.push(`{"id":${jsonQuote(d.id)},"decision":"${word}","path":${jsonQuote(doc.rel)}}`);
  }
  ot.claim();
  // Their lines on stdout are dropped (`>/dev/null`), what they warn reaches stderr.
  const quiet: Output = { out: () => {}, err };
  if (acc.length > 0) await knowledgeAccept(tree, acc, quiet);
  if (rej.length > 0) await knowledgeReject(tree, rej, quiet);
  if (rev.length > 0) await knowledgeReviewed(tree, p.date !== "" ? [...rev, "--date", p.date] : rev, quiet);
  return { rows: rows.join(","), tookIn };
}

/**
 * `_km_decide_main <sub> <args>...` after the argument checks and `jig_require_init`: the answer, `{"decisions":…,"write":…}`
 * with `json`, else the text a person reads.
 */
export async function knowledgeDecide(ctx: JigCtx, sub: string, p: Parsed, json: boolean, err: (t: string) => void): Promise<string> {
  const here = await hereFacts(ctx, p.decisions);
  const ot = new OwnTree(ctx, err);
  try {
    await ot.begin(`knowledge ${sub}`, "knowledge", p.rev);
    const def = cfg(ctx, ctx.keys, "git.base_branch", "main");
    await ot.fetch(def);
    await ot.open("knowledge/decisions", def);
    const msg = ot.tempFile("jig-knowledge-msg");
    const tree: JigCtx = { ...ctx, root: ot.tree };
    const { rows, tookIn } = await decideInTree(tree, ot, sub, p, here, err);
    let text = p.decisions.message();
    if (ot.tookIn !== "") {
      text += `\nTakes in ${refName(ot.baseRef)} at ${ot.tookIn}: ${tookIn} reached it after ${ot.branch} was cut.\n`;
    }
    writeText(msg, text);
    await ot.commitPaths(msg, [".ai/knowledge"]);
    await ot.ship(
      "Knowledge decisions",
      "Decisions on knowledge, made through Jig on a branch of its own: nobody's checkout moved. Each commit is one call's decisions, and further decisions land here.",
    );
    if (json) return `{"decisions":[${rows}],"write":${ot.answerJson()}}\n`;
    let arg: string;
    if (sub === "decide") {
      const parts: string[] = [];
      for (const k of KINDS) {
        const ids = joined(p.decisions.idsOf(k));
        if (ids !== "") parts.push(`${k} ${ids}`);
      }
      arg = parts.join("; ");
    } else {
      arg = joined(p.decisions.idsOf(sub as Kind));
    }
    return `knowledge ${sub}: ${arg}\n${ot.answerText()}`;
  } finally {
    await ot.close();
  }
}

/** A word that sends `accept|reject|reviewed` to Jig's own tree, or `decide` itself (cmd_knowledge). */
export function decidesInOwnTree(args: readonly string[]): boolean {
  const sub = args[0] ?? "";
  if (sub === "decide") return true;
  if (sub !== "accept" && sub !== "reject" && sub !== "reviewed") return false;
  return args.slice(1).some((a) => a === "--json" || a === "--revision");
}
