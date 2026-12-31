// What the tests of an epic of the new kind share (convention-test-layers; epic-staging-*.test.ts, epic-gaps-*.test.ts): the
// history of an epic on the staging flow, written on `Hist` over the base project of promote-kit.ts, the workspaces of its
// tasks, and the core's `spec epic`, `spec ship` and `task ship` run whole over a copy. It imports only the kits, helpers.ts
// and src/core/, so a test file that imports it stays out of the dispatcher.

import fs from "node:fs";
import path from "node:path";
import { JigError } from "../src/core/errors.ts";
import { specEpic } from "../src/core/spec/epic.ts";
import { specShip } from "../src/core/spec/ship.ts";
import { epicFinishRefusal, finishingDeferral } from "../src/core/task/epic-audit.ts";
import { issueFromId } from "../src/core/task/new.ts";
import { taskReceipt } from "../src/core/task/receipt.ts";
import { taskShip } from "../src/core/task/ship.ts";
import { taskStart } from "../src/core/task/start.ts";
import type { Stub } from "./forge-stub.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import type { CoreCtx } from "./kit.ts";
import { programsEnv, stubRules } from "./land-kit.ts";
import { Hist, rev } from "./promote-kit.ts";

/** The roadmap of the spec <id>, its epic declared and its items done. */
export const roadmap = (id = "x"): string => `# Roadmap: ${id}\n\nDestination: ${id} works.\n\nEpic: epic/${id}\n\n## Phase 1 — all\n\n- [x] \`T-2\` — first\n- [x] \`T-3\` — second\n`;
export const roadmapPath = (id = "x"): string => `.ai/specs/${id}/roadmap.md`;

/** main with T-1 and the specs <ids>, and the epic of each cut there; <config> is the project's config where it is not the base's. */
export function cutEpics(ids: readonly string[] = ["x"], config?: string): Hist {
  const files = Object.fromEntries(ids.map((id) => [roadmapPath(id), roadmap(id)]));
  const h = new Hist().mergeIn("main", "task/T-1", "Merge T-1").commit("main", "Declare the epics", config === undefined ? files : { ...files, ".ai/config.yaml": config });
  for (const id of ids) h.branch(`epic/${id}`, "main");
  return h;
}

/** epic/x with T-2 (a merge commit, its branch gone) and T-3 (a squash, its branch kept) in it. */
export const builtEpic = (): Hist =>
  cutEpics()
    .task("T-2", "T-2.txt", "work of T-2", "epic/x")
    .mergeIn("epic/x", "task/T-2", "Merge T-2 into the epic")
    .drop("task/T-2")
    .task("T-3", "T-3.txt", "work of T-3", "epic/x")
    .commit("epic/x", "T-3 into the epic (#9)", { "T-3.txt": "work of T-3\n" });

/** FIN, the task that finishes the epic of <id>: cut from it, the spec removed. */
export const finish = (h: Hist, id = "x", task = "FIN"): Hist => h.commit(`task/${task}`, `Finish epic ${id}`, { [roadmapPath(id)]: null }, { from: `epic/${id}` });

/** The built epic with its finishing task landed on staging. */
export const landedEpic = (): Hist => finish(builtEpic()).land("FIN");

/** The config of a project on the direct flow, for `cutEpics`. */
export const DIRECT = "git.base_branch: main\nforge: github\ngit.branch_template: task/{id}\n";

/** The workspace of <id> as its commands left it: a state of these lines, and a task.md that names the spec. */
export function workspace(dir: string, id: string, state: Record<string, string>, spec = "x"): void {
  const lines: Record<string, string> = { task_id: id, branch: `task/${id}`, status: "active", ...state };
  writeFile(dir, `.ai/workspace/tasks/${id}/state`, `${Object.entries(lines).map(([k, v]) => `${k}: ${v}`).join("\n")}\n`);
  writeFile(dir, `.ai/workspace/tasks/${id}/task.md`, `# ${id}\n\nSpec: .ai/specs/${spec}/\n\n## Goal\n\nDo ${id}.\n`);
}

/** What a command of the epic said and ended with: exit 1 is a refusal, whose message is on `err`. */
export interface Said {
  readonly rc: number;
  readonly out: string;
  readonly err: string;
  readonly all: string;
}

async function said(run: (out: (s: string) => void, err: (s: string) => void) => Promise<unknown>): Promise<Said> {
  let out = "";
  let err = "";
  let rc = 0;
  try {
    const r = await run((s) => (out += s), (s) => (err += s));
    if (typeof r === "number") rc = r;
  } catch (e) {
    if (!(e instanceof JigError)) throw e;
    err += `${e.message}\n`;
    rc = 1;
  }
  return { rc, out, err, all: out + err };
}

/** A context whose `gh` is <stub>, or that has no forge. */
const ctxOf = (dir: string, stub?: Stub): CoreCtx => coreCtx(dir, stub === undefined ? {} : { forge: { rules: stubRules(stub), calls: [] }, env: programsEnv() });

/** `jig spec epic <argv>`, whole. */
export const specEpicRun = (dir: string, ...argv: string[]): Promise<Said> => said((out, err) => specEpic(async () => ctxOf(dir), argv, { out, err }, epicFinishRefusal));

/** `jig spec ship <id> --message-file msg.txt [<args>]`, whole, over the forge <stub>. */
export const specShipRun = (dir: string, stub: Stub, id = "x", ...args: string[]): Promise<Said> =>
  said((out, err) => specShip(async () => ctxOf(dir, stub), [id, "--message-file", "msg.txt", ...args], dir, { out, err }, issueFromId, epicFinishRefusal, finishingDeferral));

/** `jig task ship <id> --message-file msg.txt`, whole, over the forge <stub>. */
export const taskShipRun = (dir: string, stub: Stub, id = "FIN"): Promise<Said> => said((out, err) => taskShip(ctxOf(dir, stub), [id, "--message-file", "msg.txt"], dir, out, err));

/** `jig task start <id> --finish-epic`. */
export const startFinishing = (dir: string, id = "FIN"): Promise<Said> => said((_out, err) => taskStart(coreCtx(dir), [id, "--finish-epic"], err));

/** `jig task receipt <id> --stage review`: what the review read is pinned as it stands. */
export async function reviewed(dir: string, id = "FIN"): Promise<void> {
  const r = await said((out, err) => taskReceipt(coreCtx(dir), [id, "--stage", "review"], (b) => out(String(b)), err));
  if (r.rc !== 0) throw new Error(r.all);
}

/** The message a ship commits with, which git does not track. */
export function message(dir: string): void {
  writeFile(dir, "msg.txt", "Finish epic x\n\nAll of it.\n");
  fs.appendFileSync(path.join(dir, ".git", "info", "exclude"), "msg.txt\n");
}

/** <id>, the task that finishes the epic of <spec>, on its branch, verified and its knowledge decided: what is left is the ship. */
export function readyFin(dir: string, cls: string, id = "FIN", spec = "x"): void {
  git(dir, "checkout", "-q", `task/${id}`);
  const fork = rev(dir, `origin/epic/${spec}`);
  workspace(dir, id, { class: cls, status: "ready", base_branch: "main", base_commit: fork, finishes_epic: `epic/${spec}`, knowledge_consolidated: "true" }, spec);
  message(dir);
}

/** A review receipt of <id>, of the stages <stages>; with <tree>, the tree it read. */
export const receipt = (dir: string, id: string, stages = "review", tree = ""): void =>
  writeFile(dir, `.ai/workspace/tasks/${id}/receipt`, `stage: review\nstages: ${stages}\n${tree === "" ? "" : `tree: ${tree}\n`}`);

/** The spec's removal staged as `jig spec epic --finish` leaves it, without its audit: a finish that went around it. */
export function removalStaged(dir: string, id = "x"): void {
  git(dir, "rm", "-rq", `.ai/specs/${id}`);
  message(dir);
}

/** `git push` fails until the hook is removed. */
export function pushFails(dir: string): () => void {
  const hook = path.join(dir, ".git", "hooks", "pre-push");
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  return () => fs.rmSync(hook);
}

/** A line of a task's ledger of findings. */
export const finding = (id: string, severity: string, status: string, summary: string): string => `${id}\t${severity}\t${status}\t-\t${summary}\t2026-11-27\t\t\t\n`;
