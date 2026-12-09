// `jig status`: the command line of it (cmd_status in scripts/lib/status.sh). What it reads and draws is
// core/status/. `--json` anywhere asks for the data (statusJson), which run.ts puts in the envelope. `--open` writes the
// page and opens it with the system's opener (`_status_open`). At a terminal the report is drawn in sections (terminal.ts).

import type { JigCtx, LooseProject } from "../core/context.ts";
import { JigError } from "../core/errors.ts";
import { statusJson } from "../core/status/json.ts";
import { statusPage, statusText } from "../core/status/status.ts";
import { PartialReport } from "../core/status/world.ts";
import type { Io } from "./run.ts";
import { openInBrowser } from "../core/exec.ts";

/** `jig status <args>` in the repository `project` holds. Returns the exit status; refusals are thrown. */
export async function runStatus(args: readonly string[], project: LooseProject, io: Io, stdoutTerminal = false): Promise<number> {
  let mode: "text" | "html" | "open" | "refresh" = "text";
  for (const a of args) {
    if (a === "--html") {
      if (mode !== "open") mode = "html";
    } else if (a === "--open") mode = "open";
    else if (a === "--refresh") mode = "refresh";
    else throw new JigError("usage", `status: unknown argument: ${a} (usage: jig status [--html | --open | --json])`);
  }
  if (project.root === undefined) throw new JigError("not-a-repository", "not inside a git repository");
  const ctx: JigCtx = { ...project.base, root: project.root, keys: project.keys, lib: project.lib };
  const warn = (t: string): void => io.err(`jig: warning: ${t}\n`);
  if (mode === "text") {
    try {
      io.out(await statusText(ctx, warn, stdoutTerminal));
    } catch (e) {
      // The plain report is printed as it is drawn: what came before the refusal is on standard output, the refusal after it.
      if (e instanceof PartialReport) {
        if (e.partial.length > 0) io.out(`${e.partial.join("\n")}\n`);
        io.err(e.said);
        throw new JigError(e.code, e.message);
      }
      throw e;
    }
    return 0;
  }
  let page: string;
  try {
    page = await statusPage(ctx, mode, warn, (t) => io.err(t));
  } catch (e) {
    // `--refresh` draws no page when the report refuses (core/status/status.ts, writePage): git's word, then the refusal.
    if (e instanceof PartialReport) {
      io.err(e.said);
      throw new JigError(e.code, e.message);
    }
    throw e;
  }
  io.out(page);
  if (mode === "open") {
    const path = page.replace(/\n$/, "");
    if (!(await openInBrowser(path, ctx.env))) io.err(`status --open: could not open a browser here; open this file in your browser: ${path}\n`);
  }
  return 0;
}

/** `jig status --json` (`_status_json`): the envelope's data. Every word but `--json` is refused. */
export async function runStatusJson(args: readonly string[], project: LooseProject): Promise<string> {
  for (const a of args) if (a !== "--json") throw new JigError("usage", `status --json: unknown argument: ${a} (usage: jig status --json)`);
  if (project.root === undefined) throw new JigError("not-a-repository", "not inside a git repository");
  return statusJson({ ...project.base, root: project.root, keys: project.keys, lib: project.lib });
}
