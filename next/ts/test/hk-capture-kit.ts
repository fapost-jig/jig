// A clone with one closed task and its pull request, for the tests of what housekeeping and `jig metrics` keep of it: one small
// repository for a file, a task workspace written into the copy, a capture (core/housekeeping/ci-runs.ts, external-review.ts)
// called through a core context with the fake forge, a whole housekeeping run for the joins, and what the store then answers.

import fs from "node:fs";
import path from "node:path";
import { Forge as CoreForge } from "../src/core/forge/forge.ts";
import type { ForgeWorld } from "../src/core/housekeeping/forgefacts.ts";
import { housekeeping } from "../src/core/housekeeping/housekeeping.ts";
import { metricsData } from "../src/core/metrics/report.ts";
import { readStageLines, readTaskLines } from "../src/core/metrics/store.ts";
import { commitAll, coreCtx, forge, git, repoOnce, writeFile } from "./kit.ts";
import type { CoreCtx, CoreCtxOpts, Forge, ForgeRule, TestCtx } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

export const GH_PR = "https://github.com/example/example/pull/7";
export const GL_MR = "https://gitlab.com/example/example/-/merge_requests/7";
export const ID = "landed";
export const WS = `.ai/workspace/tasks/${ID}`;
export const day = (hms: string): string => `2026-12-01T${hms}Z`;

const CONFIG = "forge: github\nhousekeeping.fetch: false\n";

/** `main` with the config committed and the branch `ff-merged` fast-forwarded into it: the branch of the closed task. */
export const project = repoOnce("hk-capture", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", CONFIG);
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  commitAll(dir, "config");
  git(dir, "checkout", "-q", "-b", "ff-merged");
  writeFile(dir, "ff.txt", "ff\n");
  commitAll(dir, "ff work");
  git(dir, "checkout", "-q", "main");
  git(dir, "merge", "-q", "--ff-only", "ff-merged");
  return dir;
});

/** A task's workspace: a consolidated T3 task (unless `over` says otherwise) with `prUrl` recorded, none when it is null. */
export function workspace(dir: string, id: string, prUrl: string | null, over: Record<string, string> = {}): void {
  const state: Record<string, string> = {
    task_id: id,
    branch: "ff-merged",
    class: "T3",
    status: "consolidated",
    knowledge_consolidated: "true",
    created_at: "2026-11-26",
    updated_at: "2026-11-26",
    ...(prUrl === null ? {} : { pr_url: prUrl }),
    ...over,
  };
  writeFile(dir, `.ai/workspace/tasks/${id}/state`, Object.entries(state).map(([k, v]) => `${k}: ${v}\n`).join(""));
  writeFile(dir, `.ai/workspace/tasks/${id}/task.md`, `# ${id}\n`);
}

/** A copy of the project with the closed task `landed` in it. */
export function landed(t: TestCtx, prUrl: string | null = GH_PR): string {
  const dir = project(t);
  workspace(dir, ID, prUrl);
  return dir;
}

/** A forge world as `forgeInit` leaves it: the kind that answered, or "none" with `failed` when its list call failed. */
export const world = (kind: string, failed?: string): ForgeWorld => ({ kind, token: kind, prs: [], stale: false, ...(failed === undefined ? {} : { failed }) });

/** One capture through a fresh run's context: the run's warnings go nowhere. */
export async function capture(
  dir: string,
  what: (ctx: CoreCtx, f: CoreForge, fw: ForgeWorld, tid: string) => Promise<void>,
  f: Forge,
  fw: ForgeWorld = world("github"),
  opts: CoreCtxOpts = {},
): Promise<CoreCtx> {
  const ctx = coreCtx(dir, { forge: f, env: { PATH: "" }, ...opts });
  await what(ctx, new CoreForge(ctx, { at: undefined }, () => undefined), fw, ID);
  return ctx;
}

/** A GitHub rule of the fake forge for the REST path `suffix` under the repository (a regular expression's source). */
export const rest = (suffix: string, answer: ForgeRule["answer"]): ForgeRule => ({ cmd: "gh", match: new RegExp(`^api repos/example/example/${suffix}$`), answer });
export const ok = (body: unknown): { code: number; stdout: string } => ({ code: 0, stdout: typeof body === "string" ? body : JSON.stringify(body) });

/**
 * The copy made a GitHub project for a whole run, and the fake `gh` rules beside `rules` that the run needs: it is signed in
 * and lists the pull request of `ff-merged` as merged. Any other call fails the run's capture, and the file says so.
 */
export function onGithub(dir: string, rules: readonly ForgeRule[]): Forge {
  git(dir, "remote", "add", "origin", "https://github.com/example/example.git");
  return forge([
    { cmd: "gh", match: /^auth status/, answer: { code: 0 } },
    { cmd: "gh", match: /^pr list --state all/, answer: ok(`ff-merged\tmain\tMERGED\tabc\t${GH_PR}\n`) },
    { cmd: "gh", match: /^pr list --state open/, answer: ok("") },
    ...rules,
  ]);
}

/** `jig housekeeping <args>` through the core: the exit status and what it printed. */
export async function hk(dir: string, f: Forge, args: readonly string[] = []): Promise<{ code: number; text: string; ctx: CoreCtx }> {
  const ctx = coreCtx(dir, { forge: f });
  let text = "";
  const code = await housekeeping(ctx, args, { out: (s) => (text += s), err: (s) => (text += s) });
  return { code, text, ctx };
}

/** The task's row in the metrics store. */
export function taskRow(dir: string, id = ID): Record<string, unknown> {
  const ctx = { root: dir, clock: { epoch: () => 0 } };
  const row = readTaskLines(ctx).get(id);
  if (row === undefined) throw new Error(`no row for ${id}; stages: ${readStageLines(ctx).size}`);
  return row;
}

/** What `jig metrics` answers for one task, by a run that may ask the forge nothing: the data and the task's entry. */
export async function metricsOf(dir: string, id = ID): Promise<{ data: Record<string, unknown>; task: Record<string, unknown> }> {
  const silent = forge();
  const data = await metricsData(coreCtx(dir, { forge: silent }), { task: id });
  if (silent.calls.length > 0) throw new Error(`jig metrics asked the forge: ${silent.calls.join(", ")}`);
  return { data, task: (data["tasks"] as Array<Record<string, unknown>>)[0] as Record<string, unknown> };
}

export const missingOf = (task: Record<string, unknown>): Record<string, string> => task["missing"] as Record<string, string>;
export const exists = (dir: string, rel: string): boolean => fs.existsSync(path.join(dir, rel));

/** A git that cannot be started when asked for the origin's address: something a capture does not expect to throw. */
export const brokenOrigin: CoreCtxOpts = {
  wrapExec: (inner) => (cmd, args, o) => (cmd === "git" && args.includes("get-url") ? Promise.reject(new Error("git: cannot start\nmore")) : inner(cmd, args, o)),
};
