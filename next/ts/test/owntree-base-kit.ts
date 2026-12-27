// A clone in which one knowledge decision waits on the branch `knowledge/decisions` while origin's base moves on, for the
// owntree-base-*.test.ts files. Each state is built once per file and copied for each test: the project with its bare origin, the
// decision that waits, the proposal that reached the base after it. A test's decision is core/knowledge/decide.ts through a core
// context; the one that waits already is committed by hand, with the record a decision leaves, for a tenth of its git processes. That
// a decision's own record is what the next one reads is held where a test makes two.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { JigError } from "../src/core/errors.ts";
import { knowledgeAccept, knowledgeReject } from "../src/core/knowledge/decisions.ts";
import { knowledgeDecide, parseDecide } from "../src/core/knowledge/decide.ts";
import { knowledgeNew } from "../src/core/knowledge/new.ts";
import { putRecord, recordFile } from "../src/core/owntree/record.ts";
import { commitAll, copyProject, coreCtx, forge, git, prototype, readFile, writeFile } from "./kit.ts";
import type { CoreCtx, CoreCtxOpts, Forge, TestCtx } from "./kit.ts";
import { programsEnv } from "./land-kit.ts";
import { tmpDir } from "./helpers.ts";

export const BRANCH = "knowledge/decisions";
export const feature = (name: string): string => `.ai/knowledge/features/${name}.md`;
const PR = "https://github.com/example/example/pull/42";

/** How far a decision goes (`agent.git`); at `pr` the project's forge is GitHub, answered by the test. */
export type Level = "commit" | "push" | "pr";
/**
 * What the clone holds, each stage on top of the one before: nothing decided, feature-alpha accepted on the branch, feature-gamma
 * proposed on origin's base since, and feature-gamma rejected on the branch, which took the base in.
 */
export type Stage = "fresh" | "waiting" | "moved" | "taken";
const BEFORE = { waiting: "fresh", moved: "waiting", taken: "moved" } as const;

const quiet = { out: (): void => {}, err: (): void => {} };
const said = async (what: Promise<number>): Promise<void> => assert.equal(await what, 0);

/** A document proposed in the working tree, as `jig knowledge new … --proposed` writes it. */
export const propose = (dir: string, ...args: string[]): Promise<void> => said(knowledgeNew(coreCtx(dir), [...args, "--proposed"], quiet));

/** Everything changed committed on main and pushed: origin's base has it, and this clone's ref of it. */
export function publish(dir: string, message: string): void {
  commitAll(dir, message);
  git(dir, "push", "-q", "origin", "main");
}

export interface Answer {
  /** The refusal's code, "" when the decision was made. */
  readonly code: string;
  /** The refusal's message, or the write as `--json` answers it. */
  readonly message: string;
  readonly write: { branch: string; pushed: boolean; pr: string | null; commit: string | null };
}

/** A GitHub on which `open` is the open pull request, "null" for none; it opens one and finds it again. */
function github(open: string): Forge {
  let url = open;
  return forge([
    { cmd: "gh", match: /^auth status/, answer: {} },
    { cmd: "gh", match: /^api user/, answer: { stdout: "me\n" } },
    { cmd: "gh", match: /^repo view/, answer: { stdout: "true false false\n" } },
    { cmd: "gh", match: /^pr list/, answer: () => ({ stdout: `${url}\n` }) },
    { cmd: "gh", match: /^pr create/, answer: () => ({ stdout: `${(url = PR)}\n` }) },
    { cmd: "gh", match: /^pr view/, answer: (a) => ({ stdout: a.join(" ").includes("isDraft") ? `false ${"0".repeat(40)}\n` : "OPEN\n" }) },
  ]);
}

export class Clone {
  readonly dir: string;
  readonly forge: Forge;
  /** What stands between the core and git in the decisions that follow (`coreCtx`). */
  wrapExec: CoreCtxOpts["wrapExec"];
  constructor(dir: string, f: Forge) {
    this.dir = dir;
    this.forge = f;
  }

  ctx(): CoreCtx {
    return coreCtx(this.dir, { forge: this.forge, env: programsEnv(), ...(this.wrapExec === undefined ? {} : { wrapExec: this.wrapExec }) });
  }

  /** `jig knowledge <sub> <args> --json`. */
  async decide(sub: "accept" | "reject" | "reviewed" | "decide", ...args: string[]): Promise<Answer> {
    try {
      const text = await knowledgeDecide(this.ctx(), sub, parseDecide(sub, args), true, () => {});
      return { code: "", message: text, write: (JSON.parse(text) as Answer).write };
    } catch (e) {
      if (!(e instanceof JigError)) throw e;
      return { code: e.code, message: e.message, write: { branch: "", pushed: false, pr: null, commit: null } };
    }
  }

  /** A decision that is made; what it wrote. */
  async decided(...args: Parameters<Clone["decide"]>): Promise<Answer["write"]> {
    const r = await this.decide(...args);
    assert.equal(r.code, "", r.message);
    return r.write;
  }

  git(...args: string[]): string {
    return git(this.dir, ...args).trim();
  }

  tip(ref = BRANCH): string {
    return this.git("rev-parse", ref);
  }

  parents(ref = BRANCH): string[] {
    return this.git("log", "-1", "--format=%P", ref).split(" ");
  }

  /** The status of a document as committed at a ref. */
  status(name: string, ref = BRANCH): string {
    return /^status: (.*)$/m.exec(this.git("show", `${ref}:${feature(name)}`))?.[1] ?? "";
  }

  /** A write leaves no tree and no lock behind. */
  gone(): void {
    assert.equal(fs.existsSync(path.join(this.dir, ".git", "jig", "tree")), false, "the tree outlives the write");
    assert.equal(fs.existsSync(path.join(this.dir, ".ai", "runtime", "writes", "lock", "busy", "run")), false, "the lock outlives the write");
    assert.deepEqual(fs.existsSync(path.join(this.dir, ".git", "worktrees")) ? fs.readdirSync(path.join(this.dir, ".git", "worktrees")) : [], []);
  }

  /** A pre-commit hook of the clone. */
  hook(body: string): void {
    const file = path.join(this.dir, ".git", "hooks", "pre-commit");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `#!/bin/sh\n${body}\n`);
    fs.chmodSync(file, 0o755);
  }

  /** A pre-commit hook that writes the branch the committing tree holds, nothing when it is detached; `held` reads it. */
  recordHead(): void {
    // Forward slashes: sh reads a Windows path's backslashes as escapes.
    const file = `${this.dir.replaceAll("\\", "/")}/held.txt`;
    this.hook(`git symbolic-ref -q HEAD > "${file}" || : > "${file}"`);
  }
  held(): string {
    return readFile(this.dir, "held.txt").trim();
  }
}

/** Two proposals and an accepted stub of docs/x.md on main, pushed to a bare origin. */
async function fresh(t: TestCtx, level: Level): Promise<string> {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", `git.base_branch: main\n${level === "pr" ? "forge: github\n" : ""}`);
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n.ai/config.local.yaml\norigin.git/\nheld.txt\n");
  writeFile(dir, ".ai/config.local.yaml", `agent.git: ${level}\n`);
  writeFile(dir, "docs/x.md", "first text\n");
  commitAll(dir, "docs");
  await propose(dir, "feature", "alpha");
  await propose(dir, "feature", "beta");
  await propose(dir, "convention", "stub", "--source", "docs/x.md");
  await said(knowledgeAccept(coreCtx(dir), ["convention-stub"], quiet));
  git(dir, "init", "-q", "--bare", "origin.git");
  git(dir, "remote", "add", "origin", path.join(dir, "origin.git"));
  publish(dir, "knowledge");
  return dir;
}

/** A decision committed by hand on the branch, which is checked out, and its record; main is checked out again. */
export async function waits(dir: string, level: Level, sub: "accept" | "reject", id: string): Promise<void> {
  await said((sub === "accept" ? knowledgeAccept : knowledgeReject)(coreCtx(dir), [id], quiet));
  commitAll(dir, "decided");
  const commit = git(dir, "rev-parse", "HEAD").trim();
  if (level !== "commit") git(dir, "push", "-q", "origin", BRANCH);
  git(dir, "checkout", "-q", "main");
  const sent = level === "commit" ? "" : commit;
  putRecord(recordFile(dir, "knowledge") ?? "", { branch: BRANCH, base: "main", commit, pushed: sent === "" ? "0" : "1", pr: level === "pr" ? PR : "", merged: "0", ended: "", sent }, process.pid);
}

function built(level: Level, stage: Stage): Promise<string> {
  return prototype(`owntree-base-${level}-${stage}`, async (t) => {
    if (stage === "fresh") return fresh(t, level);
    const dir = copyProject(t, await built(level, BEFORE[stage]));
    if (stage === "waiting") {
      git(dir, "checkout", "-q", "-b", BRANCH);
      await waits(dir, level, "accept", "feature-alpha");
    } else if (stage === "taken") {
      git(dir, "checkout", "-q", BRANCH);
      git(dir, "merge", "-q", "--no-commit", "--no-ff", "origin/main");
      await waits(dir, level, "reject", "feature-gamma");
    } else {
      await propose(dir, "feature", "gamma");
      publish(dir, "gamma");
    }
    return dir;
  });
}

/** The test's own clone at `stage`; at `pr` the pull request of the decision that waits is open. */
export async function clone(t: TestCtx, stage: Stage, level: Level = "commit"): Promise<Clone> {
  return new Clone(copyProject(t, await built(level, stage)), github(level === "pr" && stage !== "fresh" ? PR : "null"));
}
