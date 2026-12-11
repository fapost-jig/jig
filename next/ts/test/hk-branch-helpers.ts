// Shared by the hk-branch-*.test.ts files (task bash-tests-to-ts-5, block HK4: superseded upgrade branches, what a housekeeping
// run sweeps from origin, the bounded log and the staging flow, moved from tests/housekeeping.t.sh): what the bash tests'
// `hk_upgrade_setup`, `hk_upgrade_branch`, `hk_upgrade_base`, `hk_upgrade_commit_on`, `hk_upgrade_origin`, `hk_stub_gh_close`,
// `hk_stub_glab_close`, `hk_seed_runs`, `hk_purge_line` and `hk_record` did, written for the port run in-process with the real git
// and a fake forge. The project builders and `fixtureTask` are hk-policy-helpers.ts.

import fs from "node:fs";
import path from "node:path";
import type { JigCtx } from "../src/core/context.ts";
import { exec } from "../src/core/exec.ts";
import { hkPlainProject } from "./hk-policy-helpers.ts";
import { Clock } from "./hk-run-helpers.ts";
import { jigInstalled, withPrograms } from "./hk-tree-helpers.ts";
import { forge, git } from "./task-helpers.ts";
import type { Forge, ForgeAnswer, JigOpts, TestCtx } from "./task-helpers.ts";
import { setConfig } from "./config-helpers.ts";

/** A core context over the project, as the unit tests of the port's own functions need it. */
export function ctxOf(root: string): JigCtx {
  return { root, exec, clock: { epoch: () => 0 }, env: {}, keys: { local: new Set(), localOnly: new Set() }, lib: undefined };
}

/** `hk_cfg_local <key> <value>`: set one key of `.ai/config.local.yaml`, replacing its line when it is there. */
export function setLocal(dir: string, key: string, value: string): void {
  const file = path.join(dir, ".ai", "config.local.yaml");
  const lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter((l) => l !== "") : [];
  const at = lines.findIndex((l) => l.startsWith(`${key}:`));
  if (at >= 0) lines[at] = `${key}: ${value}`;
  else lines.push(`${key}: ${value}`);
  fs.writeFileSync(file, `${lines.join("\n")}\n`);
}

/** `hk_set_version <version>`: the manifest records Jig <version>. */
export function setVersion(dir: string, version: string): void {
  const file = path.join(dir, ".ai", "manifest");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^jig\.version:.*$/m, `jig.version: ${version}`));
}

/**
 * `hk_upgrade_setup [level]`: main records Jig 1.0.0, committed. With a level: GitHub as the forge, fetch on, this person's agent at
 * <level>.
 */
export function upgradeProject(t: TestCtx, level?: string): string {
  const dir = hkPlainProject(t);
  jigInstalled(dir);
  if (level !== undefined) {
    setConfig(dir, "forge", "github");
    setConfig(dir, "housekeeping.fetch", "true");
    setLocal(dir, "agent.git", level);
  }
  setVersion(dir, "1.0.0");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "jig init snapshot");
  return dir;
}

/**
 * `hk_tick`: git's clock moves ten seconds on before a commit of an upgrade branch or of the base. Without it a branch and the base,
 * cut from one commit with one manifest change and one subject, are the same commit within a second, and the branch would read as merged.
 */
const clock = new Clock();

/** `hk_upgrade_branch <name> <version>`: a branch cut from main with the one commit `jig upgrade` writes. Stays on main. */
export function upgradeBranch(dir: string, name: string, version: string): void {
  clock.tick();
  clock.git(dir, "checkout", "-q", "-b", name, "main");
  setVersion(dir, version);
  clock.git(dir, "add", ".ai/manifest");
  clock.git(dir, "commit", "-q", "-m", `Upgrade Jig 1.0.0 -> ${version}`);
  clock.git(dir, "checkout", "-q", "main");
}

/** `hk_upgrade_base <version>`: main moves on to Jig <version> by a commit of its own, so no upgrade branch is merged into it. */
export function upgradeBase(dir: string, version: string): void {
  clock.tick();
  setVersion(dir, version);
  clock.git(dir, "commit", "-q", "-am", `Upgrade Jig 1.0.0 -> ${version}`);
}

/** `hk_upgrade_commit_on <branch> <file>`: a commit of a person's on <branch>. */
export function commitOn(dir: string, branch: string, file: string): void {
  clock.tick();
  clock.git(dir, "checkout", "-q", branch);
  fs.writeFileSync(path.join(dir, file), "mine\n");
  clock.git(dir, "add", file);
  clock.git(dir, "commit", "-q", "-m", "my own work");
  clock.git(dir, "checkout", "-q", "main");
}

/** `hk_upgrade_origin`: a bare origin holding main and the upgrade branch jig/upgrade-1.5.0 (pushed with an upstream). Its path. */
export function upgradeOrigin(dir: string): string {
  const remote = path.join(dir, "hk-origin.git");
  fs.appendFileSync(path.join(dir, ".git", "info", "exclude"), "hk-origin.git/\n");
  git(dir, "init", "-q", "--bare", remote);
  git(dir, "remote", "add", "origin", remote);
  git(dir, "push", "-q", "origin", "main");
  git(dir, "push", "-q", "-u", "origin", "jig/upgrade-1.5.0");
  return remote;
}

export const TAB = "\t";

/** One row of the fake forge's list: `<head> TAB <base> TAB <STATE> TAB <sha> TAB <url>`. */
export const prRow = (head: string, base: string, state: string, sha: string, url: string): string => [head, base, state, sha, url].join(TAB);

export interface CloseForge {
  readonly f: Forge;
  readonly o: JigOpts;
  /** The `pr close` / `mr note` / `mr close` calls the run made. */
  closes(): string[];
}

/**
 * `hk_stub_gh_close <rows> [<close-exit-code>]`: GitHub, signed in; a list of one branch's open pull requests (`--head` / `--base`) prints
 * the open rows of that branch as `<head> <base> <sha> <url>`, the run's own list prints `all` (the rows when not given), and `pr close`
 * exits with the code. With `failing` every call but `auth` fails.
 */
export function ghClose(t: TestCtx, rows: string[], opts: { all?: string[]; closeCode?: number; failing?: boolean } = {}): CloseForge {
  const lines = (rs: string[]): string => rs.map((r) => `${r}\n`).join("");
  const answer = (args: readonly string[]): ForgeAnswer => {
    if (args[0] === "auth") return { code: 0 };
    if (opts.failing === true) return { code: 1 };
    if (args[0] !== "pr") return { code: 0 };
    if (args[1] === "close") return { code: opts.closeCode ?? 0 };
    if (args[1] !== "list") return { code: 0 };
    const line = args.join(" ");
    if (args[2] === "--head" || args[2] === "--base") {
      const col = args[2] === "--head" ? 0 : 1;
      const picked = rows.map((r) => r.split(TAB)).filter((c) => c[col] === args[3] && c[2] === "OPEN");
      return { code: 0, stdout: lines(picked.map((c) => [c[0], c[1], c[3], c[4]].join(TAB))) };
    }
    // The open pull requests' checks (the forge cache) are not what these tests are about.
    if (line.includes("--state open")) return { code: 0 };
    return { code: 0, stdout: lines(opts.all ?? rows) };
  };
  const f = forge([{ cmd: "gh", match: /^/, answer }]);
  return { f, o: { forge: f, env: withPrograms(t) }, closes: () => f.calls.filter((c) => c.startsWith("gh pr close")) };
}

/**
 * `hk_stub_glab_close <rows>`: a glab for the GitLab path of the same sweep. A row is `<source> TAB <target> TAB <sha> TAB <url>`, an
 * open merge request; `mr list --source-branch/--target-branch <b>` prints the JSON array of those from or onto <b>, any other list
 * (the run's `--all`) prints them all.
 */
export function glabClose(t: TestCtx, rows: string[]): CloseForge {
  const answer = (args: readonly string[]): ForgeAnswer => {
    if (args[0] === "auth") return { code: 0 };
    if (args[0] !== "mr" || args[1] !== "list") return { code: 0 };
    const col = args[2] === "--source-branch" ? 0 : args[2] === "--target-branch" ? 1 : -1;
    const picked = rows.map((r) => r.split(TAB)).filter((c) => col < 0 || c[col] === args[3]);
    const objs = picked.map((c) => `{"iid":9,"source_branch":"${c[0]}","target_branch":"${c[1]}","state":"opened","sha":"${c[2]}","web_url":"${c[3]}"}`);
    return { code: 0, stdout: `[${objs.join(",")}]\n` };
  };
  const f = forge([{ cmd: "glab", match: /^/, answer }]);
  return { f, o: { forge: f, env: withPrograms(t) }, closes: () => f.calls.filter((c) => c.startsWith("glab mr note") || c.startsWith("glab mr close")) };
}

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
