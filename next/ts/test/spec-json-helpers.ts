// Shared by the spec-json-*, spec-item-cmd-* and spec-read-cmd tests (moved from v0.51.2
// tests/spec.t.sh, task bash-tests-to-ts-4): the `--json` envelope of a read as the tests normalise it, a recording
// runner, and the project of the roadmap writes in Jig's own tree (`own_tree_repo` of the bash tests): a roadmap on
// main, a bare `origin` holding main and `agent.git` at the level the test names.

import fs from "node:fs";
import path from "node:path";
import { addOrigin, commitAll, copyProject, prototype } from "./fixture-helpers.ts";
import { showAt } from "./owntree-fixture-helpers.ts";
import { specProject } from "./spec-cmd-helpers.ts";
import { fixtureTask } from "./spec-epic-helpers.ts";
import { git, jig, writeFile } from "./task-helpers.ts";
import type { Result, TestCtx } from "./task-helpers.ts";

/** A read's envelope: the JSON with the revision and the time pulled out (`_sl_json` / `_sr_json` of the bash tests). */
export interface Envelope {
  readonly r: Result;
  readonly revision: number;
  /** The text of stdout with the time and the revision replaced by `T` and `R`. */
  readonly out: string;
}

/** The envelope of `argv` run in `dir`, its form checked: one line, a UTC time, an integer revision. */
export async function envelope(dir: string, argv: readonly string[]): Promise<Envelope> {
  const r = await jig(dir, argv);
  const m = /^\{"schema":1,"revision":([0-9]+),"generated_at":"([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z)",/.exec(r.out);
  if (m === null) throw new Error(`not an envelope with an integer revision and a UTC time: ${r.out}`);
  const out = r.out.replace(/"generated_at":"[^"]*"/, '"generated_at":"T"').replace(/^\{"schema":1,"revision":[0-9]+,/, '{"schema":1,"revision":"R",');
  return { r, revision: Number(m[1]), out };
}

/** The parts of an envelope's data a test looks through. */
interface JsonItem {
  id: string;
  text: string;
}
interface JsonSpec {
  id: string;
  phases: Array<{ items: JsonItem[] }>;
  waiting: { phases: Array<{ items: JsonItem[] }> } | null;
}

/**
 * `_si_id <text>`: the handle of the item with that text as `jig spec list --json` gives it to a program; the roadmap on
 * the write branch (`waiting`) wins over the one on main, as it came last in the line.
 */
export async function handleOf(dir: string, text: string): Promise<string> {
  const r = await jig(dir, ["spec", "list", "--json"]);
  const data = (JSON.parse(r.out) as { data: { specs: JsonSpec[] } }).data;
  let found = "";
  for (const s of data.specs) {
    for (const ph of [...s.phases, ...(s.waiting?.phases ?? [])]) for (const it of ph.items) if (it.text === text) found = it.id;
  }
  return found;
}

/** `own_tree_rev`: the clone's revision as a read reports it. */
export async function revisionOf(dir: string): Promise<number> {
  return (await envelope(dir, ["spec", "list", "--json"])).revision;
}

/** `jig <argv>` run in-process with every program it starts recorded: the git calls and the forge's. */
export async function jigRecording(cwd: string, argv: readonly string[]): Promise<Result & { calls: string[] }> {
  const calls: string[] = [];
  const r = await jig(cwd, argv, {
    wrapExec: (inner) => (cmd, args, opts) => {
      calls.push(`${cmd} ${args.join(" ")}`);
      return inner(cmd, args, opts);
    },
  });
  return { ...r, calls };
}

/** The roadmap `own_tree_repo` commits. */
export const OWN_ROADMAP = [
  "# Roadmap: Idea X",
  "",
  "## Phase 1 — One",
  "",
  "Why this phase.",
  "",
  "- [ ] Alpha item",
  "  continued here",
  "- [x] Beta item",
  "- [ ] fog: gamma area — why",
  "",
  "## Phase 2 — Two",
  "",
  "## Waves",
  "",
  "1. Alpha item",
  "",
].join("\n");

/**
 * `own_tree_repo <level>`: an initialised project at that `agent.git`, everything committed, with the roadmap of the spec
 * idea-x on main and a bare `origin` holding main. The bare repository is excluded from git's view. Built once per test
 * process; each call is a copy of it with its own origin.
 */
export function ownTree(t: TestCtx, level: string): string {
  const proto = prototype("ownTree", (pt) => {
    const dir = specProject(pt);
    writeFile(dir, ".ai/specs/idea-x/spec.md", "# Idea X\n");
    writeFile(dir, ".ai/specs/idea-x/roadmap.md", OWN_ROADMAP);
    commitAll(dir, "a roadmap");
    fs.appendFileSync(path.join(dir, ".git", "info", "exclude"), "origin.git/\n");
    addOrigin(dir);
    return dir;
  });
  const dir = copyProject(t, proto);
  setLevel(dir, level);
  return dir;
}

/** `own_tree_level <level>`: `agent.git` in this clone's own settings. */
export function setLevel(dir: string, level: string): void {
  writeFile(dir, ".ai/config.local.yaml", `agent.git: ${level}\n`);
}

/** `_si_roadmap [<branch>]`: the roadmap as committed on the write branch. */
export const writtenRoadmap = (dir: string, branch = "spec/idea-x"): string => showAt(dir, branch, ".ai/specs/idea-x/roadmap.md");

/** The roadmap's item lines and their continuations (`grep -E '^(- \[|  continued)'`). */
export const itemLines = (text: string): string =>
  text
    .split("\n")
    .filter((l) => /^(- \[|  continued)/.test(l))
    .join("\n");

/** `git rev-list --count main..spec/idea-x`, 0 when the branch is not there. */
export function aheadOfMain(dir: string): number {
  try {
    return Number(git(dir, "rev-list", "--count", "main..spec/idea-x").trim());
  } catch {
    return 0;
  }
}

/** `jig <argv>` with standard output kept as the bytes the command wrote (a text read prints a file as it is). */
export async function jigBytes(cwd: string, argv: readonly string[], env: Record<string, string> = {}): Promise<{ code: number; out: Buffer; err: string }> {
  const chunks: Buffer[] = [];
  const r = await jig(cwd, argv, { env, outBytes: chunks });
  return { code: r.code, out: Buffer.concat(chunks), err: r.err };
}

/** `fixture_task <id> "" <status>` of the bash tests: a workspace with no branch line, its task.md a heading. */
export function workspaceOf(dir: string, id: string, status: string, extra: Record<string, string> = {}, branch = ""): void {
  fixtureTask(dir, id, branch, status, extra);
  if (branch !== "") return;
  const file = path.join(dir, ".ai", "workspace", "tasks", id, "state");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^branch:.*\n/m, ""));
}

/**
 * `_ic_repo [<level>]`: `ownTree` whose roadmap names tasks: t-1 closed (merged), t-2 active, t-3 merged and purged by
 * housekeeping, one item with no task, and one checked.
 */
export function checkTree(t: TestCtx, level = "commit"): string {
  const dir = ownTree(t, level);
  writeFile(
    dir,
    ".ai/specs/idea-x/roadmap.md",
    [
      "# Roadmap: Idea X",
      "",
      "## Phase 1 — One",
      "",
      "- [ ] `t-1` — Closed item",
      "  continued here",
      "- [ ] `t-2` — Active item",
      "- [ ] `t-3` — Purged item",
      "- [ ] Plain item",
      "- [x] `t-4` — Checked item",
      "",
    ].join("\n"),
  );
  commitAll(dir, "tasks");
  git(dir, "push", "-q", "origin", "HEAD:main");
  fixtureTask(dir, "t-1", "task/t-1", "consolidated");
  fixtureTask(dir, "t-2", "task/t-2", "active");
  writeFile(
    dir,
    ".ai/runtime/housekeeping.log",
    "2026-11-18T14:40:30Z task=t-3 status=consolidated remote=merged via=forge action=purge dest=x class=T3 created=2026-11-17 consolidated=true\n",
  );
  return dir;
}

/** `_si_epic`: idea-x declares an open epic, on main and on origin, with the epic cut and pushed. */
export function declareEpic(dir: string): void {
  const file = path.join(dir, ".ai", "specs", "idea-x", "roadmap.md");
  const lines = fs.readFileSync(file, "utf8").split("\n");
  lines.splice(1, 0, "", "Epic: epic/idea-x");
  fs.writeFileSync(file, lines.join("\n"));
  commitAll(dir, "epic");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "branch", "epic/idea-x");
  git(dir, "push", "-q", "origin", "epic/idea-x");
  git(dir, "fetch", "-q", "origin");
}

/**
 * `_sd_repo <level>`: an initialised project at that `agent.git` whose roadmap on main has an open item naming the task t-1,
 * abandoned and linked to the spec.
 */
export function dropTree(t: TestCtx, level: string): string {
  const dir = ownTree(t, level);
  const file = path.join(dir, ".ai", "specs", "idea-x", "roadmap.md");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("- [x] Beta item\n", "- [x] Beta item\n- [ ] `t-1` — the thing\n"));
  commitAll(dir, "an item for t-1");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "fetch", "-q", "origin");
  workspaceOf(dir, "t-1", "abandoned", { abandoned_at: "2026-11-01", abandoned_reason: "superseded" });
  fs.appendFileSync(path.join(dir, ".ai", "workspace", "tasks", "t-1", "task.md"), "Spec: .ai/specs/idea-x/ — Phase 1\n");
  return dir;
}
