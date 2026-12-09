// `jig status` (`cmd_status`, `_status_page` and `_status_html` of scripts/lib/status.sh) and the redraw of the status
// page the writers ask for (`jig_status_page_touch`, `jig_status_page_dirty`, `jig_status_page_flush` of
// scripts/lib/common.sh). Bash redraws by running the main checkout's own `jig status --refresh|--html`; the port
// draws the main checkout's page in this process, which never records a checkout (JIG_INTERNAL_REDRAW's purpose).

import type { JigCtx } from "../context.ts";
import { JigError } from "../errors.ts";
import { paths } from "../os/paths.ts";
import { isFile, makeDirs, writeViaTemp } from "../storage/status.ts";
import { cloneRoot } from "../storage/revision.ts";
import { loadedVersion } from "../storage/framework.ts";
import { attention } from "./attention.ts";
import { computeCounts, readCounts, saveCounts } from "./counts.ts";
import type { Counts } from "./counts.ts";
import { pageHtml } from "./page.ts";
import { nextLine, reportLines } from "./report.ts";
import { NO_STAGING, stagingView } from "./staging.ts";
import { terminalReport } from "./terminal.ts";
import { Out } from "../output.ts";
import type { Facts } from "./report.ts";
import { PartialReport, collectLive, currentTaskLine } from "./world.ts";
import { redraw } from "./dirty.ts";
import { checkoutNotice, recordCheckout } from "../checkout/record.ts";

function initialised(root: string): boolean {
  return isFile(paths.join(root, ".ai", "config.yaml"));
}

/** `$JIG_VERSION`: what the framework's version.sh assigns, as bash's sourced copy leaves it, else its scripts/VERSION. */
async function version(ctx: JigCtx): Promise<string> {
  const v = ctx.lib === undefined ? undefined : loadedVersion(paths.dirname(ctx.lib));
  if (v === undefined) throw new JigError("failed", "cannot tell the version: the framework's scripts/VERSION was not found");
  return Promise.resolve(v);
}

async function facts(ctx: JigCtx, counts: Counts, page: boolean): Promise<Facts> {
  const live = await collectLive(ctx, page);
  const staging = await stagingView(ctx, live);
  return { version: await version(ctx), initialised: true, counts, live, next: await nextLine(ctx), current: await currentTaskLine(ctx), staging };
}

/**
 * `jig status` (the plain form, or at a terminal the terminal form: terminal.ts): the report, then the page's counts
 * refreshed where the page lives. The form is decided here and nowhere below: the page and every redraw get the plain
 * report.
 */
export async function statusText(ctx: JigCtx, warn: (text: string) => void, stdoutTerminal = false): Promise<string> {
  const out = new Out(ctx.env, stdoutTerminal);
  if (!initialised(ctx.root)) {
    const lines = [`jig ${await version(ctx)}`, "initialised: no", "hint: run `jig init` to bootstrap this project"];
    return out.terminal ? terminalReport(ctx, lines, NO_STAGING, out) : `${lines.join("\n")}\n`;
  }
  const counts = await computeCounts(ctx);
  const f = await facts(ctx, counts, false);
  let lines: string[];
  try {
    lines = await reportLines(ctx, f);
  } catch (e) {
    // The terminal form collects the report first: nothing of it is printed before a refusal.
    if (e instanceof PartialReport && out.terminal) throw new PartialReport(e.message, [], e.said);
    throw e;
  }
  const text = out.terminal ? await terminalReport(ctx, lines, f.staging, out) : `${lines.join("\n")}\n`;
  if (isFile(paths.join(ctx.root, ".ai", "runtime", "status.html")) && counts.at !== "" && cloneRoot(ctx.root) === ctx.root) {
    const w = saveCounts(ctx, counts);
    if (w !== undefined) warn(w);
  }
  return text;
}

/**
 * `_status_html`: write the page and answer its path. `partialPage` is whether a refusal of the report still draws the
 * page: `--html` runs `_status_html` inside `path=$(…)`, which errexit does not reach, while `--refresh` runs it in the
 * main shell under `set -e`, which ends before the page is moved into place.
 */
async function writePage(ctx: JigCtx, counts: Counts, err: (text: string) => void, partialPage: boolean): Promise<string> {
  const f = await facts(ctx, counts, true);
  const items = await attention(ctx, f.live, counts, f.staging);
  let report: string;
  try {
    report = (await reportLines(ctx, f)).join("\n");
  } catch (e) {
    // `report=$(set -e; _status_report)`: the refusal ends the subshell that collects the report, not the page, which is
    // drawn from the lines before it; the refusal is on standard error, and the command succeeds.
    if (!(e instanceof PartialReport) || !partialPage) throw e;
    err(`${e.said}jig: error: ${e.message}\n`);
    report = e.partial.join("\n");
  }
  const html = await pageHtml(ctx, f, items, report);
  const dir = paths.join(ctx.root, ".ai", "runtime");
  const out = paths.join(dir, "status.html");
  try {
    makeDirs(dir);
  } catch {
    throw new JigError("failed", `status --html: cannot create ${dir}`);
  }
  if (!writeViaTemp(out, html)) throw new JigError("failed", `status --html: cannot write ${out}`);
  return out;
}

/** The context of the clone's main checkout, which owns the page. */
function mainCtx(ctx: JigCtx): JigCtx {
  const root = cloneRoot(ctx.root);
  return root === ctx.root ? ctx : { ...ctx, root };
}

/**
 * `_status_page html|refresh`: write the page. `refresh` is the redraw a writer runs: nothing at all without a page or an
 * initialised project, and from the cached counts. Run in a worktree, the main checkout's page is drawn.
 */
export async function statusPage(ctx: JigCtx, asked: "html" | "open" | "refresh", warn: (text: string) => void, err: (text: string) => void = () => undefined): Promise<string> {
  // `--open` writes the page as `--html` does; only its refusals name it, and the caller opens the page.
  const mode = asked === "open" ? "html" : asked;
  const m = mainCtx(ctx);
  if (m !== ctx && isFile(paths.join(m.root, ".ai", "scripts", "jig")) && (ctx.env["JIG_INTERNAL_REDRAW"] ?? "") === "") {
    // Bash hands `--refresh`, or `--html` for both page modes, to the main checkout's own jig, whose prelude records that
    // checkout and tells its session.
    if (initialised(m.root)) {
      await recordCheckout(m, ["status", `--${mode}`]);
      await checkoutNotice(m, ["status", `--${mode}`], err);
    }
  } else if (m !== ctx) {
    if (mode === "refresh") return "";
    throw new JigError("failed", `status --${asked}: the main checkout has no jig to write its page: ${m.root}`);
  }
  if (!initialised(m.root)) {
    if (mode === "refresh") return "";
    throw new JigError("failed", `status --${m !== ctx ? "html" : asked}: project is not initialised; run: jig init`);
  }
  if (mode === "refresh") {
    if (!isFile(paths.join(m.root, ".ai", "runtime", "status.html"))) return "";
    let counts = readCounts(m);
    if (counts === undefined) {
      counts = await computeCounts(m);
      const w = saveCounts(m, counts);
      if (w !== undefined) warn(w);
    }
    await writePage(m, counts, err, false);
    return "";
  }
  const counts = await computeCounts(m);
  const w = saveCounts(m, counts);
  if (w !== undefined) warn(w);
  return `${await writePage(m, counts, err, true)}\n`;
}

// --- the redraw the writers ask for --------------------------------------------------------------------------------
//
// Bash marks the page dirty with every record write (`jig_record_changed`) and redraws it at fixed points: a
// `jig_status_page_touch` after a spec or knowledge write and after `jig refresh`, a `jig_status_page_flush` after a
// queue write, a spec draft or a ship, and on every `jig_die`. The port notes the same requests while the command runs
// and draws once the command ended (`pageEnd`), before the process exits: what the command printed is not changed by it.

export { pageDirty, pageFlushLater, pageTouchLater } from "./dirty.ts";

/**
 * One redraw of the clone's page, if it exists, from the cached counts or recounting them (`full`). Prints nothing and
 * never fails: a world the port cannot draw leaves the page as it is.
 */
export async function pageTouch(ctx: JigCtx, full = false): Promise<void> {
  try {
    const m = mainCtx(ctx);
    if (!isFile(paths.join(m.root, ".ai", "runtime", "status.html"))) return;
    if (!isFile(paths.join(m.root, ".ai", "scripts", "jig"))) return;
    await statusPage(m, full ? "html" : "refresh", () => undefined);
  } catch {
    // A failed redraw never changes the output or the exit code of the command that asked for it.
  }
}

/**
 * The redraws a command asked for, once it ended: each touch in turn, then the flush — asked for, or the one
 * `jig_die` does when the command failed — when something changed. `project` gives the repository the command ran
 * in, asked only when there is something to draw.
 */
export async function pageEnd(project: () => Promise<JigCtx | undefined>, failed: boolean): Promise<void> {
  const asked = [...redraw.touches];
  const flush = (redraw.flush || failed) && redraw.dirty;
  redraw.touches.length = 0;
  redraw.flush = false;
  redraw.dirty = false;
  if (asked.length === 0 && !flush) return;
  const ctx = await project();
  if (ctx === undefined) return;
  for (const full of asked) await pageTouch(ctx, full);
  if (flush) await pageTouch(ctx, false);
}
