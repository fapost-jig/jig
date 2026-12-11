// Shared by the context-*.test.ts files of the bash-tests-to-ts-7 move (tests/context.t.sh, second half): the accepted
// source stub of the bash `ctx_source_stub_accept`, the hash of a file as git gives it, and the staged documents of the
// bash `sdd_stage_setup`. The projects are built on the helpers of the first half (context-project-helpers.ts, context-helpers.ts).

import { git, jigRepo, put } from "./context-project-helpers.ts";
import { doc, knowledgeProject, task } from "./context-helpers.ts";
import { ok } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";

/** The stub the source-stub tests share: its file in the knowledge tree, its source and its id. */
export const STUB = ".ai/knowledge/sources/style.md";
export const SOURCE = "docs/style.md";

/** `ctx_source_stub_setup`: a repository with docs/style.md committed and a proposed stub `convention-style` of it (domain `stubdomain`). */
export async function proposedStub(t: TestCtx): Promise<string> {
  const dir = jigRepo(t);
  put(dir, SOURCE, "# style\n");
  git(dir, "add", SOURCE);
  git(dir, "commit", "-q", "-m", "add docs/style.md");
  await ok(dir, ["knowledge", "new", "convention", "style", "--source", SOURCE, "--proposed", "--domains", "stubdomain"]);
  return dir;
}

/** `ctx_source_stub_accept`: the proposed stub, accepted the way `jig-accept` does it. */
export async function acceptedStub(t: TestCtx): Promise<string> {
  const dir = await proposedStub(t);
  await ok(dir, ["knowledge", "accept", "convention-style"]);
  return dir;
}

/** The blob hash git gives the file at `rel` in `dir`. */
export const blobHash = (dir: string, rel: string): string => git(dir, "hash-object", rel).trim();

/**
 * `sdd_stage_setup` on the fake git: the task `stage-task` (domain payments) and two documents, `feature-staged` (domain
 * payments, stage implement, requires the other) and `feature-dependency` (domain other).
 */
export function stageProject(t: TestCtx): string {
  const dir = knowledgeProject(t);
  task(dir, "stage-task", { status: "active", branch: "elsewhere", class: "T3", domains: "payments" });
  doc(dir, "features/staged.md", {
    id: "feature-staged",
    type: "feature",
    status: "active",
    domains: "[payments]",
    load: "matched",
    stages: "[implement]",
    summary: "Implementation guidance.",
    requires: "[feature-dependency]",
  });
  doc(dir, "features/dependency.md", { id: "feature-dependency", type: "feature", status: "active", domains: "[other]", summary: "Dependency." });
  return dir;
}
