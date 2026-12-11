// Shared by the context-*.test.ts files of the bash-tests-to-ts-7 move (tests/context.t.sh, first half): a project in
// a real git repository with the three global documents committed, driven by the real `jig task` and `jig context`
// in-process (task-helpers.ts), and the raw frontmatter documents the bash tests wrote by heredoc.

import fs from "node:fs";
import path from "node:path";
import { git, jig, taskProject } from "./task-helpers.ts";
import type { Result, TestCtx } from "./task-helpers.ts";

export { git, jig };

/** `fixture_jig_repo`: a repository on `main`, its config, ignore rules and global documents committed, so the tree is clean. */
export function jigRepo(t: TestCtx, config = "git.base_branch: main\n"): string {
  const dir = taskProject(t, config);
  for (const g of ["GLOSSARY.md", "ARCHITECTURE.md", "RULES.md"]) put(dir, `.ai/knowledge/${g}`, `# ${g}\n`);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "knowledge");
  return dir;
}

/** Writes `text` at `rel` in `dir`, making the directories. */
export function put(dir: string, rel: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
}

/** A knowledge document written as the bash tests did: the frontmatter lines exactly as given (flow lists included). */
export function rawDoc(dir: string, rel: string, ...front: string[]): void {
  put(dir, `.ai/knowledge/${rel}`, `---\n${front.join("\n")}\n---\n`);
}

/** `jig context <args>` in-process in `dir`, real git. */
export const context = (dir: string, args: readonly string[], o: { stdin?: string } = {}): Promise<Result> => jig(dir, ["context", ...args], o);

/** The lines of `out` that start with `label:` (`workspace`, `matched`, ...). */
export const labelled = (out: string, label: string): string[] => out.split("\n").filter((l) => l.startsWith(`${label}:`));
