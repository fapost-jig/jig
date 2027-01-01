// What the tests of housekeeping's sweep of superseded upgrade branches share (hk-upgrade-*.test.ts; convention-test-layers,
// layer 2): the tiny project of upgrade-kit.ts with upgrade branches written by one `git fast-import` and the base moved on
// to a newer Jig, a run of `branchSweep` (or of the forge's part of it) over a copy, and the fake `gh` or `glab` that answers
// for a list of open pull requests. It imports only kit.ts, upgrade-kit.ts, promote-kit.ts and src/core/.

import path from "node:path";
import { Forge as CoreForge } from "../src/core/forge/forge.ts";
import { branchSweep } from "../src/core/housekeeping/branches.ts";
import type { Sweep } from "../src/core/housekeeping/branches.ts";
import { paths } from "../src/core/os/paths.ts";
import fs from "node:fs";
import { Hist, localSet } from "./promote-kit.ts";
import { FROM, manifestText, programsEnv, tiny, upgradeCommit } from "./upgrade-kit.ts";
import { coreCtx, forge, git, repoOnce } from "./kit.ts";
import type { CoreCtx, Forge, ForgeRule, TestCtx } from "./kit.ts";

export const URL = "https://github.com/example/example/pull/9";

/** `jig/upgrade-<v>`. */
export const upgradeName = (v: string): string => `jig/upgrade-${v}`;

/** A history over the tiny project: main is origin's, the branches the test adds are cut from it. */
export const history = (): Hist => new Hist("none").exists("main");

/** Jig's own upgrade commit on `branch`, cut from `from`, recording `version`. */
export function upgradeOn(h: Hist, branch: string, version: string, from: string | undefined = "main"): Hist {
  const up = upgradeCommit(version);
  return h.commit(branch, up.message, up.files, from === undefined ? {} : { from });
}

/** Main moves on to Jig `version` by a commit of its own, so no upgrade branch is merged into it. */
export function baseAt(h: Hist, version: string): Hist {
  return h.commit("main", `Upgrade Jig ${FROM} -> ${version}`, { ".ai/manifest": manifestText(version) });
}

/** A repository built once per file: the tiny project with the history `build` writes, and this person's agent at `level`. */
export function scene(key: string, level: "push" | "pr", build: (h: Hist, dir: string) => void, after?: (dir: string) => void, kind: "github" | "gitlab" = "github"): (t: TestCtx) => string {
  return repoOnce(`hk-upgrade-${key}`, (bt) => {
    const dir = tiny(kind)(bt);
    const h = history();
    build(h, dir);
    h.apply(dir);
    localSet(dir, "agent.git", level);
    after?.(dir);
    return dir;
  });
}

/** An open pull request as the forge lists it: head, base, the commit its head is at, and its address. */
export type Row = readonly [head: string, base: string, sha: string, url: string];

export interface FakeAnswers {
  readonly rows?: readonly Row[];
  /** What `pr close` exits with. */
  readonly closeCode?: number;
  /** The forge answers no list: none at all, or none for this head or base branch. */
  readonly failing?: boolean | string;
}

/** `gh`: the open pull requests of one head or base branch, and `pr close`. */
export function ghRules(a: FakeAnswers = {}): ForgeRule[] {
  return [
    { cmd: "gh", match: /^auth /, answer: { code: 0 } },
    {
      cmd: "gh",
      match: /^pr list --(head|base) /,
      answer: (args) => {
        if (a.failing === true || a.failing === args[3]) return { code: 1 };
        const col = args[2] === "--head" ? 0 : 1;
        return { code: 0, stdout: (a.rows ?? []).filter((r) => r[col] === args[3]).map((r) => `${r.join("\t")}\n`).join("") };
      },
    },
    { cmd: "gh", match: /^pr close /, answer: { code: a.closeCode ?? 0 } },
  ];
}

/** `glab`: the open merge requests of one source or target branch, `mr note` and `mr close`. */
export function glabRules(a: FakeAnswers = {}): ForgeRule[] {
  return [
    {
      cmd: "glab",
      match: /^mr list --(source|target)-branch /,
      answer: (args) => {
        if (a.failing === true || a.failing === args[3]) return { code: 1 };
        const col = args[2] === "--source-branch" ? 0 : 1;
        const picked = (a.rows ?? []).filter((r) => r[col] === args[3]);
        return { code: 0, stdout: `[${picked.map((r) => `{"iid":9,"source_branch":"${r[0]}","target_branch":"${r[1]}","state":"opened","sha":"${r[2]}","web_url":"${r[3]}"}`).join(",")}]\n` };
      },
    },
    { cmd: "glab", match: /^mr (note|close) /, answer: { code: a.closeCode ?? 0 } },
  ];
}

/** One run of the sweep's world over `dir`: what it said, the forge it asked and the git it started. */
export interface Swept {
  readonly s: Sweep;
  readonly ctx: CoreCtx;
  out(): string;
  /** `pr close`, or `mr note` and `mr close`. */
  closes(): string[];
  /** The `git push` calls. */
  pushes(): string[];
  log(): string;
}

export function sweeping(dir: string, o: { kind?: "github" | "gitlab" | "none"; dry?: boolean; rules?: ForgeRule[] } = {}): Swept {
  const f: Forge = forge(o.rules ?? ghRules());
  const ctx = coreCtx(paths.fromOs(dir), { forge: f, env: programsEnv() });
  let out = "";
  const s: Sweep = {
    ctx,
    dry: o.dry === true,
    forge: new CoreForge(ctx, { at: undefined }, (line) => void (out += line)),
    forgeKind: o.kind ?? "github",
    prs: [],
    defaultBase: "main",
    out: (line) => void (out += line),
  };
  const logFile = path.join(dir, ".ai/runtime/housekeeping.log");
  return {
    s,
    ctx,
    out: () => out,
    closes: () => f.calls.filter((c) => /^(gh pr close|glab mr note|glab mr close) /.test(c)),
    pushes: () => ctx.gitCalls.filter((c) => /(^| )push /.test(c)),
    log: () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8") : ""),
  };
}

/** One run of `branchSweep` over `dir`. */
export async function sweep(dir: string, o: Parameters<typeof sweeping>[1] = {}): Promise<Swept> {
  const r = sweeping(dir, o);
  await branchSweep(r.s, new Set());
  return r;
}

/** The full sha of a ref, and whether the repository has the branch. */
export const shaOf = (dir: string, ref: string): string => git(dir, "rev-parse", ref).trim();
export const branches = (dir: string): string[] => git(dir, "for-each-ref", "--format=%(refname:strip=2)", "refs/heads/").split("\n").filter((x) => x !== "");
