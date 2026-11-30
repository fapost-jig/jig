// `jig knowledge`: the command line of it (cmd_knowledge in scripts/lib/knowledge.sh). The subcommands that only read
// are ported, and `summary`, the one write that is a single frontmatter line; the rest is refused by name.

import type { JigCtx, Output } from "../core/context.ts";
import { die } from "../core/errors.ts";
import { knowledgeCheck } from "../core/knowledge/check.ts";
import { knowledgePaths } from "../core/knowledge/paths.ts";
import { knowledgeProposed } from "../core/knowledge/proposed.ts";
import { knowledgeStale } from "../core/knowledge/stale.ts";
import { knowledgeSummary } from "../core/knowledge/summary.ts";
import { KM_USAGE } from "../core/knowledge/usage.ts";
import type { PathsOptions } from "../core/knowledge/paths.ts";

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

const PORTED = ["check", "stale", "summary", "proposed", "paths"];

/**
 * The words before the project is asked anything: an unknown subcommand is refused with the usage, as bash does before
 * `jig_require_init`; a subcommand not ported yet is refused by name.
 */
export function checkKnowledgeWords(args: readonly string[]): void {
  const sub = args[0] ?? "";
  if (!KNOWN.includes(sub)) throw die(KM_USAGE);
  if (sub === "read") throw die("usage: jig knowledge read <id> --json");
  if (!PORTED.includes(sub) || (sub === "paths" && (args[1] === "add" || args[1] === "remove"))) {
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

/** `cmd_knowledge`, after the project is known to be initialised. Returns the exit status. */
export async function runKnowledge(ctx: JigCtx, args: readonly string[], stdin: () => Promise<string>, out: Output): Promise<number> {
  checkKnowledgeWords(args);
  const sub = args[0] as string;
  const rest = args.slice(1);
  switch (sub) {
    case "check":
      return knowledgeCheck(ctx, rest, out);
    case "paths":
      return knowledgePaths(ctx, parsePaths(rest), stdin, out);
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
    default:
      return knowledgeSummary(ctx, rest, out);
  }
}
