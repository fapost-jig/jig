// `jig knowledge`: the command line of it (cmd_knowledge in scripts/lib/knowledge.sh). Every subcommand that only
// reads is ported, `--json` forms included, and every write to the working tree (`new`, `paths add|remove`,
// `summary`, `stages`, `supersede`, and `accept`, `reject` and `reviewed` in their text form). The writes that commit
// in Jig's own tree (`decide`, and `accept|reject|reviewed` with `--json` or `--revision`) are core/knowledge/decide.ts',
// dispatched by cli/run.ts before these.

import type { JigCtx, Output } from "../core/context.ts";
import { JigError, die } from "../core/errors.ts";
import { knowledgeAdrConvention } from "../core/knowledge/adr-convention.ts";
import { knowledgeChanged } from "../core/knowledge/changed.ts";
import { knowledgeAccept, knowledgePathsEdit, knowledgeReject, knowledgeReviewed, knowledgeSupersede } from "../core/knowledge/decisions.ts";
import { knowledgeNew } from "../core/knowledge/new.ts";
import { knowledgeCheck } from "../core/knowledge/check.ts";
import { knowledgeInventory } from "../core/knowledge/inventory.ts";
import { knowledgePaths } from "../core/knowledge/paths.ts";
import { knowledgeProposed, proposedJson } from "../core/knowledge/proposed.ts";
import { readJson } from "../core/knowledge/read.ts";
import { knowledgeSources, sourcesDiffJson, sourcesJson } from "../core/knowledge/sources.ts";
import { knowledgeStages } from "../core/knowledge/stages.ts";
import { knowledgeStale } from "../core/knowledge/stale.ts";
import { knowledgeSummary } from "../core/knowledge/summary.ts";
import { KM_USAGE } from "../core/knowledge/usage.ts";
import type { PathsOptions } from "../core/knowledge/paths.ts";
import { pageTouchLater } from "../core/status/status.ts";

/** Every subcommand `cmd_knowledge` knows; any other word is a usage error. */
const KNOWN = [
  "check",
  "new",
  "paths",
  "stale",
  "reviewed",
  "accept",
  "reject",
  "decide",
  "proposed",
  "inventory",
  "summary",
  "stages",
  "supersede",
  "changed",
  "sources",
  "read",
  "adr-convention",
];

const PORTED = [
  "decide",
  "check",
  "new",
  "stale",
  "summary",
  "proposed",
  "paths",
  "stages",
  "inventory",
  "changed",
  "sources",
  "adr-convention",
  "reviewed",
  "accept",
  "reject",
  "supersede",
];

/** The writes that answer `--json` (as `json_run` over `_km_decide_main`). */
export const KNOWLEDGE_JSON_WRITES: readonly string[] = ["accept", "reject", "reviewed", "decide"];

/** The reads that answer `--json` anywhere among their words, before anything else runs. */
export function isKnowledgeJson(args: readonly string[]): boolean {
  const sub = args[0] ?? "";
  return (sub === "proposed" || sub === "sources" || sub === "read") && args.slice(1).includes("--json");
}

/**
 * The words before the project is asked anything: an unknown subcommand is refused with the usage, as bash does before
 * `jig_require_init`; a subcommand not ported yet is refused by name.
 */
export function checkKnowledgeWords(args: readonly string[]): void {
  const sub = args[0] ?? "";
  if (!KNOWN.includes(sub)) throw die(KM_USAGE);
  if (sub === "read") throw die("usage: jig knowledge read <id> --json");
  if (!PORTED.includes(sub)) {
    throw die(`knowledge ${sub}: not available in the TypeScript skeleton`);
  }
}

function parsePaths(args: readonly string[]): PathsOptions {
  let task = "";
  let filesArg = "";
  let haveFiles = false;
  for (let i = 0; i < args.length; ) {
    const a = args[i] as string;
    if (a === "--task") {
      if (args.length - i < 2) throw die("knowledge paths: --task requires a value");
      task = args[i + 1] as string;
      i += 2;
    } else if (a === "--files") {
      if (args.length - i < 2) throw die("knowledge paths: --files requires a value");
      filesArg = args[i + 1] as string;
      haveFiles = true;
      i += 2;
    } else {
      throw die(KM_USAGE);
    }
  }
  return { task, filesArg, haveFiles, filesStdin: haveFiles && filesArg === "-" };
}

/** The status page's recount and redraw after a write that went through, asked for; `rc` passed on. */
function fullTouch(rc: number): number {
  if (rc === 0) pageTouchLater(true);
  return rc;
}

/** `cmd_knowledge`, after the project is known to be initialised. Returns the exit status. */
export async function runKnowledge(ctx: JigCtx, args: readonly string[], stdin: () => Promise<string>, out: Output): Promise<number> {
  checkKnowledgeWords(args);
  const sub = args[0] as string;
  const rest = args.slice(1);
  switch (sub) {
    case "check":
      return knowledgeCheck(ctx, rest, out);
    // A write that changes what the status page counts recounts and redraws it (`jig_status_page_touch --full`).
    case "new":
      return fullTouch(await knowledgeNew(ctx, rest, out));
    case "paths":
      if (rest[0] === "add" || rest[0] === "remove") return fullTouch(await knowledgePathsEdit(ctx, rest[0], rest.slice(1), out));
      return knowledgePaths(ctx, parsePaths(rest), stdin, out);
    case "reviewed":
      return fullTouch(await knowledgeReviewed(ctx, rest, out));
    case "accept":
      return fullTouch(await knowledgeAccept(ctx, rest, out));
    case "reject":
      return fullTouch(await knowledgeReject(ctx, rest, out));
    case "supersede":
      return fullTouch(await knowledgeSupersede(ctx, rest, out));
    case "stale": {
      let strict = false;
      for (const a of rest) {
        if (a === "--strict") strict = true;
        else throw die("usage: jig knowledge stale [--strict]");
      }
      return knowledgeStale(ctx, strict, out);
    }
    case "proposed":
      if (rest.length > 0) throw die("usage: jig knowledge proposed");
      return knowledgeProposed(ctx, out);
    case "stages":
      return knowledgeStages(ctx, rest, out);
    case "inventory":
      return knowledgeInventory(ctx, rest, out);
    case "changed":
      return knowledgeChanged(ctx, rest, out);
    case "sources":
      return knowledgeSources(ctx, rest, out);
    case "adr-convention":
      return knowledgeAdrConvention(ctx, rest, out);
    default:
      return knowledgeSummary(ctx, rest, out);
  }
}

/** `_km_json_main`: the producer of `knowledge proposed|sources|read --json`, its one value on `out`. */
export async function runKnowledgeJson(ctx: JigCtx, args: readonly string[], out: Output): Promise<void> {
  const sub = args[0] as string;
  const rest = args.slice(1).filter((a) => a !== "--json");
  switch (sub) {
    case "proposed":
      if (rest.length > 0) throw new JigError("usage", "usage: jig knowledge proposed [--json]");
      out.out(`${await proposedJson(ctx)}\n`);
      return;
    case "sources":
      if (rest.length === 0) out.out(`${await sourcesJson(ctx)}\n`);
      else if (rest[0] === "--diff" && rest.length === 2) out.out(`${await sourcesDiffJson(ctx, rest[1] as string)}\n`);
      else throw new JigError("usage", "usage: jig knowledge sources [--diff <id>] [--json]");
      return;
    default: {
      const id = rest[0] ?? "";
      if (rest.length !== 1 || id === "" || id.startsWith("-")) throw new JigError("usage", "usage: jig knowledge read <id> --json");
      out.out(`${await readJson(ctx, id)}\n`);
    }
  }
}
