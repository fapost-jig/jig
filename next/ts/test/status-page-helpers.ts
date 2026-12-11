// Shared by the status-page-*.test.ts files (task bash-tests-to-ts-5, block ST2: the status page, the Base column, the live status page,
// the flags a disk disproves and route depth of v0.51.2 tests/status.t.sh): the page a test reads back, one of its sections, the
// housekeeping log the cards are borrowed from, and a project that sits one level below its test's directory so a worktree stays inside it.

import fs from "node:fs";
import path from "node:path";
import { prototype } from "./fixture-helpers.ts";
import { installed, status } from "./status-head-helpers.ts";
import { tmpDir } from "./helpers.ts";
import { PINNED_NOW, ok, readFile, writeFile } from "./task-helpers.ts";
import type { JigOpts, TestCtx } from "./task-helpers.ts";

/** The page `jig status --html` writes, under the project. */
export const PAGE = ".ai/runtime/status.html";

/** `jig status --html` that must succeed (`run jig status --html`; `assert_eq 0 "$RC"`): the page it wrote. */
export async function draw(dir: string, o: JigOpts = {}, args: readonly string[] = ["--html"]): Promise<string> {
  const r = await status(dir, args, o);
  if (r.code !== 0) throw new Error(`jig status ${args.join(" ")} exited ${r.code}: ${r.err}${r.out}`);
  return readFile(dir, PAGE);
}

/** `status_page_section <page> <id>`: one `<section>` of the page, from its opening line to the closing `</section>` line. */
export function section(page: string, id: string): string {
  const out: string[] = [];
  let on = false;
  for (const line of page.split("\n")) {
    if (line.startsWith(`<section id="${id}">`)) on = true;
    if (on) out.push(line);
    if (on && line === "</section>") break;
  }
  return out.join("\n");
}

/** `status_stop_ages_masked`: each stop's age replaced by `<age>`: the age is derived from the clock, so a test checks where it stands. */
export const maskAges = (s: string): string => s.replace(/stopped (just now|[0-9]+ min ago):/g, "stopped <age>:");

/** The moment the in-process runs are pinned to, as a UTC stamp: what a housekeeping run written "now" carries. */
export const NOW_ISO = new Date(Number(PINNED_NOW) * 1000).toISOString().replace(/\.\d+Z$/, "Z");

/** `--- run <now> forge=<forge>`: the line that opens a housekeeping run in the log. */
export const runLine = (forge = "github", at = NOW_ISO): string => `--- run ${at} forge=${forge}`;

/** `.ai/runtime/housekeeping.log` as the bash tests wrote it by hand. */
export function hkLog(dir: string, lines: readonly string[]): void {
  writeFile(dir, ".ai/runtime/housekeeping.log", lines.join("\n") + "\n");
}

/** The stand-in `<flag>`-card line a housekeeping run leaves for a task. */
export const hkLine = (task: string, rest: string, at = "2026-09-25T12:00:00Z"): string => `${at} task=${task} ${rest}`;

/** The page's text with HTML escaping undone for the five characters `h()` escapes: what a reader sees. */
export const unescapeHtml = (s: string): string => s.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&amp;", "&");

/** The installed project the shared source made, copied into `<tmp>/repo`, so the default `../repo.worktrees` lands inside the test's directory. */
export async function installedNested(t: TestCtx): Promise<string> {
  const src = await installedProto();
  const base = tmpDir(t);
  const dir = path.join(base, "repo");
  fs.cpSync(src, dir, { recursive: true });
  return dir;
}

const installedProto = (): Promise<string> =>
  prototype("status-page-installed", async (t) => {
    // One more copy of the shared install, so this file's own prototype is never the one a test of another file changes.
    const dir = await installed(t);
    return dir;
  });

/**
 * `jig task new <id> <args>` and `jig task start <id>` in a checkout where another task was started already. Each jig run leaves a
 * record that work is going on here, which refuses a second start in the same checkout while it is fresh; the bash tests' separate
 * runs never met it, so the record of the work that ended is dropped before the start.
 */
export async function startedTask(dir: string, id: string, ...newArgs: string[]): Promise<void> {
  await ok(dir, ["task", "new", id, ...newArgs]);
  fs.rmSync(path.join(dir, ".ai", "runtime", "working"), { recursive: true, force: true });
  await ok(dir, ["task", "start", id]);
}
