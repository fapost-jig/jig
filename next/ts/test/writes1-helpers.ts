// Shared by the writes-*.test.ts files of unit writes1 (moved from tests/writes.t.sh, task bash-tests-to-ts-7): a write in
// Jig's own tree driven through `jig spec item add` against a clone with a bare origin (`own_tree_repo`, from
// spec-json-helpers.ts), a fake `gh` that keeps the state the bash `own_tree_stub_gh` kept in files, and the races the bash
// tests made with a fake `git` and a fake `stat` (`own_tree_in_the_window`, `_w_after_the_judgement`): here a wrapper of the
// run's process runner, and a mock of the file system call at the instant the race is about.

import fs from "node:fs";
import path from "node:path";
import { commitAll } from "./fixture-helpers.ts";
import { tmpDir } from "./helpers.ts";
import { forge, git, jig } from "./task-helpers.ts";
import type { Forge, ForgeAnswer, JigOpts, Result, TestCtx } from "./task-helpers.ts";
import { useGithubForge } from "./owntree-fixture-helpers.ts";
import type { ExecFn } from "../src/core/exec.ts";

/** The pull request the fake opens. */
export const PR_URL = "https://github.com/example/example/pull/42";

/** `own_tree_stub_gh`'s fake `gh`, with what its files held as fields, and a hook that runs while the forge merges. */
export class WGh {
  /** stub-gh/url: the open pull request, set when `pr create` ran. */
  url: string | undefined;
  /** stub-gh/state: what `pr view --json state` says. */
  state = "OPEN";
  /** stub-gh/checks. */
  checks = "pass";
  /** stub-gh/head: the ref whose commit `pr view --json isDraft,headRefOid` says the pull request holds. */
  head = "spec/idea-x";
  /** stub-gh/warn: `pr create` warns on stderr, as gh does when its checkout is dirty. */
  warn = false;
  /** stub-gh/create.argv: the arguments of each `pr create`. */
  readonly creates: string[][] = [];
  /** stub-gh/merged: the arguments of `pr merge`, when it ran. */
  merged: string | undefined;
  /** stub-gh/on-merge: run while the forge merges, with no lock held by `writes ship`. */
  onMerge: (() => void) | undefined;
  /** Every call, as the arguments joined. */
  readonly calls: string[] = [];
  /** The account `gh api user` answers. */
  login = "me";
  private readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  answer(args: readonly string[]): ForgeAnswer {
    const line = args.join(" ");
    this.calls.push(line);
    switch (`${args[0] ?? ""} ${args[1] ?? ""}`) {
      case "auth status":
        return { code: 0 };
      case "api user":
        return { code: 0, stdout: `${this.login}\n` };
      case "pr list":
        if (line.includes("baseRefName")) {
          const wanted = args[args.indexOf("--state") + 1];
          if (this.url !== undefined && ((wanted === "open" && this.state === "OPEN") || (wanted === "merged" && this.state === "MERGED"))) {
            return { code: 0, stdout: `main\t${this.url}\t${wanted === "merged" ? "2026-11-27T14:00:00Z" : ""}\n` };
          }
          return { code: 0, stdout: "" };
        }
        return { code: 0, stdout: `${this.url ?? "null"}\n` };
      case "pr create":
        this.creates.push(args.slice(2) as string[]);
        this.url = PR_URL;
        return { code: 0, stdout: `${PR_URL}\n`, ...(this.warn ? { stderr: "Warning: 1 uncommitted change\n" } : {}) };
      case "pr view":
        if (line.includes("isDraft,headRefOid")) return { code: 0, stdout: `false ${git(this.dir, "rev-parse", this.head).trim()}\n` };
        return { code: 0, stdout: `${this.state}\n` };
      case "pr checks":
        return { code: 0, stdout: `${this.checks}\n` };
      case "pr merge":
        this.merged = line;
        this.onMerge?.();
        return { code: 0 };
      case "repo view":
        return { code: 0, stdout: "true false false\n" };
      default:
        return { code: 1, stderr: `gh stub: unexpected call: ${line}\n` };
    }
  }

  toForge(): Forge {
    return forge([{ cmd: "gh", match: /^/, answer: (a) => this.answer(a) }]);
  }

  /** The bases the pull requests were opened into, one per `pr create`. */
  get bases(): number {
    return this.creates.flat().filter((a) => a === "--base").length;
  }
}

/** One clone to write in: the directory, and the fake forge it runs against when it has one. */
export interface Rig {
  readonly dir: string;
  readonly gh: WGh | undefined;
  readonly f: Forge | undefined;
}

/** `own_tree_stub_gh` on a clone: GitHub as its forge, committed and pushed, and the fake `gh` that answers. */
export function withGh(dir: string): Rig {
  useGithubForge(dir);
  const gh = new WGh(dir);
  return { dir, gh, f: gh.toForge() };
}

/** A clone with no forge. */
export const bare = (dir: string): Rig => ({ dir, gh: undefined, f: undefined });

/** `jig <argv>` in the clone, against its fake forge; `o` adds to what it is given. */
export function run(rig: Rig, argv: readonly string[], o: JigOpts = {}): Promise<Result> {
  return jig(rig.dir, argv, { ...(rig.f === undefined ? {} : { forge: rig.f }), ...o });
}

/** `_w_add <text>`: a roadmap item written in Jig's own tree, as JSON. */
export function add(rig: Rig, text: string, o: JigOpts = {}): Promise<Result> {
  return run(rig, ["spec", "item", "add", "idea-x", "--phase", "2", "--text", text, "--json"], o);
}

/** The `write` of a write's answer in JSON. */
export interface WriteAnswer {
  target: string;
  branch: string;
  base: string;
  commit: string | null;
  commits: number;
  pushed: boolean;
  pr: string | null;
  merged: boolean;
  committed: boolean;
  level: string;
  note?: string;
}

export function writeOf(r: Result): WriteAnswer {
  const data = (JSON.parse(r.out) as { data?: { write?: WriteAnswer } }).data;
  if (data?.write === undefined) throw new Error(`no write in: ${r.out}${r.err}`);
  return data.write;
}

/** The JSON error code of a refused call. */
export function codeOf(r: Result): string {
  return (JSON.parse(r.out) as { error?: { code?: string } }).error?.code ?? `no error in: ${r.out}${r.err}`;
}

/** `git rev-parse --verify --quiet refs/heads/<name>`. */
export function hasBranch(dir: string, name: string, bareDir = false): boolean {
  try {
    git(dir, "rev-parse", "--verify", "--quiet", bareDir ? name : `refs/heads/${name}`);
    return true;
  } catch {
    return false;
  }
}

/** `git --git-dir=origin.git rev-parse <ref>`. */
export const originRev = (dir: string, ref: string): string => git(path.join(dir, "origin.git"), "rev-parse", ref).trim();

export const rev = (dir: string, ref: string): string => git(dir, "rev-parse", ref).trim();

/** The record of a write (`.ai/runtime/writes/spec-idea-x`). */
export const recordOf = (dir: string): string => fs.readFileSync(path.join(dir, ".ai/runtime/writes/spec-idea-x"), "utf8");

export const lockRun = (dir: string): string => path.join(dir, ".ai", "runtime", "writes", "lock", "busy", "run");

/**
 * `printf 'checkout: elsewhere\npid: <pid>\n' > .../lock/busy/run`: a lock record. The pid of the process that started the
 * test is alive and is not the one that runs `jig` here: what `$$` of the bash tests stood for.
 */
export function holdLock(dir: string, pid: number | string = process.ppid): void {
  fs.mkdirSync(path.dirname(lockRun(dir)), { recursive: true });
  fs.writeFileSync(lockRun(dir), `checkout: elsewhere\npid: ${pid}\n`);
}

/** A process id that is gone: what `( : ) & dead=$!; wait` gave in bash. */
export const DEAD_PID = 999999999;

/**
 * `own_tree_in_the_window <script>`: a wrapper of the run's process runner that calls `fire` once, the first time a write
 * asks origin about its branches (`git ls-remote`): after the write has looked for a holder and before it has done anything
 * on what it saw. `state.fired` says whether it did.
 */
export function inTheWindow(fire: () => void): { wrapExec: (inner: ExecFn) => ExecFn; state: { fired: boolean } } {
  const state = { fired: false };
  return {
    state,
    wrapExec: (inner) => (cmd, args, opts) => {
      if (cmd === "git" && args.includes("ls-remote") && !state.fired) {
        state.fired = true;
        fire();
      }
      return inner(cmd, args, opts);
    },
  };
}

/** `git hooks`: a hook of the project's own hooks directory, which a tree runs like any checkout. */
export function hook(dir: string, name: string, body: string): string {
  const file = path.join(dir, ".git", "hooks", name);
  fs.writeFileSync(file, `#!/bin/sh\n${body}`);
  fs.chmodSync(file, 0o755);
  return file;
}

/** The common git directory's tree path of a write. */
export const treePath = (dir: string): string => path.join(dir, ".git", "jig", "tree");

/** A second clone of origin to push from, in a directory of its own (`git clone -q origin.git "$PWD.other"`). */
export function otherClone(t: TestCtx, dir: string): string {
  const other = path.join(tmpDir(t), "other");
  git(dir, "clone", "-q", path.join(dir, "origin.git"), other);
  return other;
}

/** A path beside the test's own, removed with it (`"$PWD.elsewhere"`). */
export function sibling(t: TestCtx, name: string): string {
  return path.join(tmpDir(t), name);
}

/** `_w_merged_and_moved_on`: a write, merged, and the base gone on past it, so that only a fast-forward puts the next commit on the base's tip. */
export async function mergedAndMovedOn(rig: Rig): Promise<void> {
  const { dir } = rig;
  await add(rig, "First");
  git(dir, "push", "-q", "origin", `${rev(dir, "spec/idea-x")}:refs/heads/main`);
  git(dir, "fetch", "-q", "origin");
  git(dir, "merge", "-q", "--ff-only", "origin/main");
  fs.writeFileSync(path.join(dir, "later.txt"), "later\n");
  commitAll(dir, "later on main");
  git(dir, "push", "-q", "origin", "main");
}

/**
 * `_w_after_the_judgement <script> <n>`: call `fire` once, at the <n>th `stat` of the lock's record (the first three belong
 * to a writer judging the holder gone and reading the record for its take-back, the fourth is its look again under its
 * claim), before that call is answered: a race made deterministic. `state.fired` says whether it came. The mock goes with the test.
 */
export function atRecordStat(t: { mock: { method: (obj: object, name: string, impl: (...a: unknown[]) => unknown) => unknown } }, n: number, fire: () => void): { fired: boolean } {
  const state = { fired: false };
  const original = fs.statSync as (...a: unknown[]) => unknown;
  let seen = 0;
  t.mock.method(fs, "statSync", (...a: unknown[]) => {
    if (String(a[0]).replaceAll("\\", "/").endsWith("/busy/run")) {
      seen += 1;
      if (seen === n && !state.fired) {
        state.fired = true;
        fire();
      }
    }
    return original.apply(fs, a);
  });
  return state;
}
