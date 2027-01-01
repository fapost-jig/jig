// What the tests of a write in Jig's own tree share when the write is a roadmap item of the spec `idea-x` (writes-judge*,
// writes-names, writes-base, writes-window and writes-whole*.test.ts; convention-test-layers, layer 2): a project with a
// bare origin on GitHub built once per file, a write branch that already waits (made by `git fast-import`, with the record a
// write leaves), the fake `gh` with one pull request, and the core's `OwnTree` and `jig spec item add` run over a copy.
// It imports only kit.ts, promote-kit.ts, land-kit.ts, helpers.ts and src/core/.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { JigError } from "../src/core/errors.ts";
import { OwnTree } from "../src/core/owntree/owntree.ts";
import { putRecord, readRecord, recordFile } from "../src/core/owntree/record.ts";
import type { WriteRecord } from "../src/core/owntree/record.ts";
import { paths } from "../src/core/os/paths.ts";
import { specItem } from "../src/core/spec/item.ts";
import { issueFromId } from "../src/core/task/new.ts";
import { Hist, localSet } from "./promote-kit.ts";
import { programsEnv } from "./land-kit.ts";
import { commitAll, coreCtx, forge, git, repoOnce, writeFile } from "./kit.ts";
import type { CoreCtx, CoreCtxOpts, Forge, TestCtx } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

export const BRANCH = "spec/idea-x";
export const TARGET = "spec:idea-x";
export const PR = "https://github.com/example/example/pull/42";
export const ROADMAP = ".ai/specs/idea-x/roadmap.md";
const ROADMAP_TEXT = "# Roadmap: Idea X\n\n## Phase 1 — One\n\n## Phase 2 — Two\n";
/** The roadmap with `items` under phase 2, and the `Epic:` line when asked. */
export const roadmap = (items: readonly string[], epic = false): string => `${epic ? "Epic: epic/idea-x\n\n" : ""}${ROADMAP_TEXT}${items.map((i) => `\n- [ ] ${i}\n`).join("")}`;

const built = repoOnce("writes", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "git.base_branch: main\nforge: github\n");
  writeFile(dir, ".gitignore", ".ai/runtime/\n.ai/config.local.yaml\norigin.git/\n");
  writeFile(dir, ".ai/specs/idea-x/spec.md", "# Idea X\n");
  writeFile(dir, ROADMAP, roadmap([]));
  commitAll(dir, "a spec");
  git(dir, "init", "-q", "--bare", "origin.git");
  git(dir, "remote", "add", "origin", path.join(dir, "origin.git"));
  git(dir, "push", "-q", "origin", "main");
  writeFile(dir, ".ai/config.local.yaml", "agent.git: pr\n");
  return dir;
});

/** The fake `gh`: one pull request, none at first, and what was asked of it. */
export class Gh {
  /** The open pull request, "" when none is listed. */
  url = "";
  /** What `pr view` says its state is. */
  state = "OPEN";
  /** The arguments of each `pr create`. */
  readonly creates: string[][] = [];
  readonly forge: Forge;

  constructor() {
    this.forge = forge([
      { cmd: "gh", match: /^auth status/, answer: {} },
      { cmd: "gh", match: /^api user/, answer: { stdout: "me\n" } },
      { cmd: "gh", match: /^repo view/, answer: { stdout: "true false false\n" } },
      { cmd: "gh", match: /^pr list .*--head /, answer: () => ({ stdout: `${this.url === "" ? "null" : this.url}\n` }) },
      {
        cmd: "gh",
        match: /^pr create /,
        answer: (a) => {
          this.creates.push(a.slice(2));
          this.url = PR;
          this.state = "OPEN";
          return { stdout: `${PR}\n` };
        },
      },
      { cmd: "gh", match: /^pr view \S+ --json state/, answer: () => ({ stdout: `${this.state}\n` }) },
    ]);
  }

  /** The forge says the pull request is over, and lists it no more. */
  over(state: "MERGED" | "CLOSED"): void {
    this.state = state;
    this.url = "";
  }
}

export class Clone {
  readonly dir: string;
  readonly gh = new Gh();
  constructor(dir: string) {
    this.dir = dir;
  }

  ctx(wrapExec?: CoreCtxOpts["wrapExec"]): CoreCtx {
    return coreCtx(paths.fromOs(this.dir), { forge: this.gh.forge, env: programsEnv(), ...(wrapExec === undefined ? {} : { wrapExec }) });
  }

  git(...args: string[]): string {
    return git(this.dir, ...args).trim();
  }

  rev(ref: string): string {
    return this.git("rev-parse", ref);
  }

  originRev(ref: string): string {
    return git(path.join(this.dir, "origin.git"), "rev-parse", ref).trim();
  }

  /** The branches here, by name. */
  branches(): string[] {
    return this.git("for-each-ref", "--format=%(refname:strip=2)", "refs/heads/").split("\n");
  }

  record(): WriteRecord {
    return readRecord(this.dir, TARGET).rec;
  }

  /** A write that happened before: `fields` over what a pushed write with an open pull request records. */
  putRecord(fields: Partial<WriteRecord> & { commit: string }): void {
    const file = recordFile(this.dir, TARGET);
    assert.ok(file !== undefined);
    putRecord(file, { branch: BRANCH, base: "main", pushed: "1", pr: PR, merged: "0", ended: "", sent: fields.pushed === "0" ? "" : fields.commit, ...fields }, process.pid);
  }

  level(v: "commit" | "push" | "pr"): void {
    localSet(this.dir, "agent.git", v);
  }

  /** A write of the branch `name` from `from` that added `items`, one commit each; pushed unless `local`. The tips, oldest first. */
  written(items: readonly string[], o: { name?: string; local?: boolean; from?: string; epic?: boolean } = {}): string[] {
    const name = o.name ?? BRANCH;
    const h = new Hist("none").exists("main");
    items.forEach((_, i) => h.commit(name, `Roadmap: add ${items[i] as string}`, { [ROADMAP]: roadmap(items.slice(0, i + 1), o.epic) }, i === 0 ? { from: o.from ?? "main" } : {}));
    if (o.local === true) h.unpushed(name);
    h.apply(this.dir);
    return this.git("rev-parse", ...items.map((_, i) => `${name}~${items.length - 1 - i}`)).split("\n");
  }

  /** The base on origin gets `files` as one commit `message`, and this clone's main and its ref of origin move with it. */
  baseGets(files: Record<string, string>, message = "the base moves"): void {
    const h = new Hist("none").exists("main");
    h.commit("main", message, files);
    h.apply(this.dir);
  }

  /** The spec gets an open epic: main's roadmap says so, and the epic is cut from there, both on origin. */
  openEpic(): void {
    new Hist("none").exists("main").commit("main", "an epic", { [ROADMAP]: roadmap([], true) }).branch("epic/idea-x", "main").apply(this.dir);
  }

  /** A run of `OwnTree` for the write of idea-x, closed after `use`. */
  async tree<T>(use: (ot: OwnTree) => Promise<T>, o: { target?: string; wrapExec?: CoreCtxOpts["wrapExec"]; revision?: string } = {}): Promise<T> {
    const ot = new OwnTree(this.ctx(o.wrapExec), () => {});
    try {
      await ot.begin("spec item add", o.target ?? TARGET, o.revision ?? "");
      return await use(ot);
    } finally {
      await ot.close();
    }
  }

  /** `OwnTree.open` for a write into `base`: where the write would go and what the tree stands on, or its refusal. Nothing is committed. */
  opened(base = "main", o: { target?: string; wrapExec?: CoreCtxOpts["wrapExec"]; revision?: string } = {}): Promise<{ branch: string; isNew: boolean; head: string; code: string; message: string }> {
    return this.tree(async (ot) => {
      try {
        await ot.fetch(base);
        await ot.open(o.target === undefined ? BRANCH : `spec/${o.target.slice(5)}`, base);
        ot.claim();
      } catch (e) {
        if (!(e instanceof JigError)) throw e;
        return { branch: "", isNew: false, head: "", code: e.code, message: e.message };
      }
      return { branch: ot.branch, isNew: ot.isNewBranch, head: git(ot.tree, "rev-parse", "HEAD").trim(), code: "", message: "" };
    }, o);
  }

  /** What `judge` finds on the branch the record names, for a write into `base`: its answer, its reason, or its refusal. */
  judged(base = "main", branch = BRANCH): Promise<{ j: string; why: string; tip: string; local: string; code: string; message: string }> {
    return this.tree(async (ot) => {
      await ot.fetch(base);
      ot.recordRead(TARGET);
      try {
        await ot.judge(branch, base);
      } catch (e) {
        if (!(e instanceof JigError)) throw e;
        return { j: "", why: "", tip: "", local: "", code: e.code, message: e.message };
      }
      return { j: ot.j, why: ot.jWhy, tip: ot.jTip, local: ot.jLocal, code: "", message: "" };
    });
  }

  /** `jig spec item add idea-x --phase <phase> --text <text> --json`, through the core: the write it answers, or its refusal. */
  async add(text: string, o: { spec?: string; phase?: string; revision?: string; wrapExec?: CoreCtxOpts["wrapExec"] } = {}): Promise<Added> {
    const args = ["add", o.spec ?? "idea-x", "--phase", o.phase ?? "2", "--text", text, ...(o.revision === undefined ? [] : ["--revision", o.revision])];
    let out = "";
    const ctx = this.ctx(o.wrapExec);
    try {
      await specItem(async () => ctx, args, true, { out: (b) => (out += b), err: () => {} }, "usage", issueFromId);
    } catch (e) {
      if (!(e instanceof JigError)) throw e;
      return { code: e.code, message: e.message, write: NO_WRITE };
    }
    return { code: "", message: "", write: (JSON.parse(out) as { write: Written }).write };
  }

  /** A write that is made; what it answers. */
  async added(text: string, o: Parameters<Clone["add"]>[1] = {}): Promise<Written> {
    const r = await this.add(text, o);
    assert.equal(r.code, "", r.message);
    return r.write;
  }

  /** The roadmap a ref holds. */
  roadmapAt(ref: string): string {
    return this.git("show", `${ref}:${ROADMAP}`);
  }

  /** A write leaves no tree and no lock behind. */
  gone(): void {
    assert.deepEqual(this.git("worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).length, 1, "a tree outlives the write");
    assert.equal(fs.existsSync(path.join(this.dir, ".ai/runtime/writes/lock/busy/run")), false, "the lock outlives the write");
  }
}

export interface Written {
  readonly branch: string;
  readonly base: string;
  readonly commit: string | null;
  readonly commits: number;
  readonly pushed: boolean;
  readonly pr: string | null;
}
const NO_WRITE: Written = { branch: "", base: "", commit: null, commits: 0, pushed: false, pr: null };

export interface Added {
  /** The refusal's code, "" when the write was made. */
  readonly code: string;
  readonly message: string;
  readonly write: Written;
}

/** A write of one edit that is pushed, with its record and its open pull request. */
export function waiting(c: Clone, item = "First"): string {
  const [tip] = c.written([item]) as [string];
  c.putRecord({ commit: tip });
  c.gh.url = PR;
  return tip;
}

/** That write merged into main by a fast-forward, and main gone on past it: only a fast-forward puts the next commit on main. */
export function mergedAndMovedOn(c: Clone, extra: Record<string, string> = { "later.txt": "later\n" }): string {
  const tip = waiting(c);
  c.git("push", "-q", "origin", `${tip}:refs/heads/main`);
  c.git("merge", "-q", "--ff-only", "origin/main");
  c.baseGets(extra, "later on main");
  c.gh.over("MERGED");
  return tip;
}

/** Two edits of which only the first reached origin, whose pull request then merged into main: the second still waits here. */
export function mergedWithoutTheTip(c: Clone): { first: string; second: string } {
  const [first, second] = c.written(["First", "Second"], { local: true }) as [string, string];
  c.git("push", "-q", "origin", `${first}:refs/heads/${BRANCH}`, `${first}:refs/heads/main`);
  c.putRecord({ commit: second, pushed: "0", sent: first });
  c.gh.over("MERGED");
  return { first, second };
}

/** Origin drops the branch, as a forge's button does. */
export const dropOnOrigin = (c: Clone, branch = BRANCH): void => void git(path.join(c.dir, "origin.git"), "update-ref", "-d", `refs/heads/${branch}`);

/** The test's own copy of the project. */
export const clone = (t: TestCtx): Clone => new Clone(built(t));
