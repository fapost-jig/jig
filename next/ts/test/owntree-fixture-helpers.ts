// Shared by spec-json-helpers.ts, knowledge-owntree-helpers.ts and the spec-item-cmd-add, -check, -epic and spec-json-drop
// tests (task bash-tests-to-ts-4): what the bash tests' `own_tree_show`, `own_tree_snapshot`, `own_tree_gone` and
// `own_tree_stub_gh` did for a write in Jig's own tree, the one a command makes on its own branch while a person's
// checkout stays as it was.

import fs from "node:fs";
import path from "node:path";
import { commitAll } from "./fixture-helpers.ts";
import { forge, git } from "./task-helpers.ts";
import type { Forge, ForgeAnswer } from "./task-helpers.ts";

/** `own_tree_show <ref> <path>`: the file as committed at the ref. */
export function showAt(dir: string, ref: string, rel: string): string {
  return git(dir, "show", `${git(dir, "rev-parse", "--verify", `${ref}^{commit}`).trim()}:${rel}`);
}

/** `own_tree_snapshot`: what a person's checkout must still be after a write: its HEAD, the commit there, the index and every change. */
export function snapshot(dir: string): string[] {
  return [
    git(dir, "symbolic-ref", "--short", "HEAD"),
    git(dir, "rev-parse", "HEAD"),
    git(dir, "diff", "--cached"),
    git(dir, "status", "--porcelain"),
    git(dir, "diff"),
  ];
}

/** `own_tree_gone`: whether the write left a tree and a lock behind, and how many worktrees the clone has. */
export function treeGone(dir: string): { tree: boolean; lock: boolean; worktrees: number } {
  return {
    tree: fs.existsSync(path.join(dir, ".git", "jig", "tree")),
    lock: fs.existsSync(path.join(dir, ".ai", "runtime", "writes", "lock", "busy", "run")),
    worktrees: git(dir, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).length,
  };
}

/** The answers of the fake `gh` of `own_tree_stub_gh`: one pull request at a time, `pr create` opens it, `pr list` finds it. */
export class FakeGh {
  url: string | undefined;
  /** Each `pr create`, as the argument lines the bash stub logged. */
  readonly creates: string[][] = [];

  answer(args: readonly string[]): ForgeAnswer {
    const two = `${args[0] ?? ""} ${args[1] ?? ""}`;
    switch (two) {
      case "auth status":
        return { code: 0 };
      case "api user":
        return { code: 0, stdout: "me\n" };
      case "pr list":
        return { code: 0, stdout: `${this.url ?? "null"}\n` };
      case "pr create":
        this.creates.push(args.slice(2) as string[]);
        this.url = "https://github.com/example/example/pull/42";
        return { code: 0, stdout: `${this.url}\n` };
      case "pr view":
        return { code: 0, stdout: args.join(" ").includes("isDraft") ? "false 0000000000000000000000000000000000000000\n" : "OPEN\n" };
      case "pr checks":
        return { code: 0, stdout: "pass\n" };
      case "repo view":
        return { code: 0, stdout: "true false false\n" };
      default:
        return { code: 1, stderr: `gh stub: unexpected call: ${args.join(" ")}\n` };
    }
  }

  /** The forge a run is given: every `gh` call answered here. */
  toForge(): Forge {
    return forge([{ cmd: "gh", match: /^/, answer: (a) => this.answer(a) }]);
  }

  /** `grep -c '^--base$' stub-gh/create.argv`. */
  get bases(): number {
    return this.creates.flat().filter((a) => a === "--base").length;
  }
}

/** `own_tree_stub_gh`, its first half: GitHub as the project's forge, committed on main and pushed to origin. */
export function useGithubForge(dir: string): void {
  const config = path.join(dir, ".ai", "config.yaml");
  fs.writeFileSync(config, `${fs.readFileSync(config, "utf8").replace(/^forge:.*\n/m, "")}forge: github\n`);
  commitAll(dir, "forge");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "fetch", "-q", "origin");
}

/** `own_tree_stub_gh`: `useGithubForge` and the fake `gh` that answers its calls; the pull requests it was asked to open are `gh.creates`. */
export function githubForge(dir: string): { f: Forge; gh: FakeGh } {
  useGithubForge(dir);
  const gh = new FakeGh();
  return { f: gh.toForge(), gh };
}
