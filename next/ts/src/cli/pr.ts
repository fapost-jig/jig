// `jig pr <subcommand>` (cmd_pr in scripts/lib/pr.sh): somebody else's pull request, read in the person's own clone
// (adr-20261109-a-pull-request-is-read-in-a-detached-tree-of-the-clone; the `jig-pr-review` skill). `reviewers` reads
// this clone's own forge and runs its checks itself; every other subcommand needs a repository and refuses to run in a
// review tree.

import type { LooseProject, Output } from "../core/context.ts";
import { JigError } from "../core/errors.ts";
import { PR_USAGE, refuseInsideReviewTree } from "../core/pr/common.ts";
import type { PrEnv } from "../core/pr/common.ts";
import { prCleanup, prList } from "../core/pr/cleanup.ts";
import { prComments } from "../core/pr/comments.ts";
import { prDraft } from "../core/pr/draft.ts";
import { prFetch } from "../core/pr/fetch.ts";
import { prFollowup } from "../core/pr/followup.ts";
import { prReviewers } from "../core/pr/reviewers.ts";

export async function runPr(args: readonly string[], project: LooseProject, io: Output): Promise<number> {
  const [sub = "", ...rest] = args;
  if (sub === "reviewers") return prReviewers(project, rest, io);
  if (project.root === undefined) throw new JigError("not-a-repository", "not inside a git repository");
  const p: PrEnv = {
    base: { ...project.base, root: project.root },
    keys: project.keys,
    lib: project.lib,
    deadline: { at: undefined },
    out: (t) => io.out(t),
    err: (t) => io.err(t),
  };
  refuseInsideReviewTree(p);
  switch (sub) {
    case "fetch":
      return prFetch(p, rest);
    case "followup":
      return prFollowup(p, rest);
    case "draft":
      return prDraft(p, rest);
    case "comments":
      return prComments(p, rest);
    case "list":
      return prList(p, rest);
    case "cleanup":
      return prCleanup(p, rest);
    case "help":
    case "-h":
    case "--help":
      io.out(`${PR_USAGE}\n`);
      return 0;
    case "":
      throw new JigError("usage", `pr: a subcommand is required; ${PR_USAGE}`);
    default:
      throw new JigError("usage", `pr: unknown subcommand: ${sub}; ${PR_USAGE}`);
  }
}
