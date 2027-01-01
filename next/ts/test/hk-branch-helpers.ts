// Shared by the hk-branch-*.test.ts files of the old kind (task bash-tests-to-ts-5, block HK4: what a housekeeping run sweeps
// from origin, the bounded log and the staging flow, moved from tests/housekeeping.t.sh): what the bash tests' `hk_seed_runs`,
// `hk_purge_line` and `hk_record` did, written for the port run in-process.

import fs from "node:fs";
import path from "node:path";
import type { JigCtx } from "../src/core/context.ts";
import { exec } from "../src/core/exec.ts";
import { setLocal } from "./spec-ship-helpers.ts";

/** A core context over the project, as the unit tests of the port's own functions need it. */
export function ctxOf(root: string): JigCtx {
  return { root, exec, clock: { epoch: () => 0 }, env: {}, keys: { local: new Set(), localOnly: new Set() }, lib: undefined };
}

// `hk_cfg_local <key> <value>`: set one key of `.ai/config.local.yaml`, replacing its line when it is there.
export { setLocal };

// --- the log ------------------------------------------------------------------------------------------------------------------

/** `hk_purge_line <id>`: a purge line as housekeeping writes it. */
export const purgeLine = (id: string): string =>
  `2026-09-11T10:00:00Z task=${id} status=consolidated remote=merged via=ancestry action=purge dest=.ai/runtime/trash/2026-09-11/${id} class=T2 created=2026-09-01 consolidated=true\n`;

/** `hk_seed_runs <n>`: the text of <n> old runs: run k holds its marker and one record line naming task r<k>. */
export function seededRuns(n: number): string {
  let out = "";
  for (let k = 1; k <= n; k++) {
    const ts = `2026-09-11T10:00:${String(k).padStart(2, "0")}Z`;
    out += `--- run ${ts} forge=none\n${ts} task=r${k} status=active remote=unknown via=none action=preserve\n`;
  }
  return out;
}

/** The housekeeping log of a project: its path, and its text ("" when there is none). */
export const logPath = (dir: string): string => path.join(dir, ".ai", "runtime", "housekeeping.log");
export const logText = (dir: string): string => (fs.existsSync(logPath(dir)) ? fs.readFileSync(logPath(dir), "utf8") : "");

/** `hk_record <dir> <branch> [where]`: a task `state` naming <branch>, in the workspace (default) or in trash under a date. */
export function recordBranch(root: string, id: string, branch: string, where: "workspace" | "trash" = "workspace"): void {
  const d = where === "trash" ? path.join(root, ".ai", "runtime", "trash", "2026-01-01", id) : path.join(root, ".ai", "workspace", "tasks", id);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, "state"), `task_id: ${id}\nbranch: ${branch}\nstatus: consolidated\n`);
}
