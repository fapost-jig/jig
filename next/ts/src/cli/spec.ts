// `jig spec`: the command line of it (cmd_spec in scripts/lib/spec.sh) for every subcommand: new, resume, list, read,
// draft, plan, stop, done, link, close, item, drop, remove, epic and ship. What they do is core/spec/. `item file --new` and `remove --abandon-unstarted` file or
// abandon a task with the port's own `jig task new` and `jig task abandon`, in this process.
//
// `--json` is this command's own business, as in bash: `list`, `read`, `item` and `drop` answer it anywhere among their
// words and run as the producer of `json_run` (the envelope). After a write the status page is redrawn where it exists, as bash's
// jig_status_page_touch and jig_status_page_flush did: `touched` below, and a draft's write, rename and drop mark it dirty.

import { checkJigNow, nowUtc, systemClock } from "../core/clock.ts";
import type { Clock, Env } from "../core/clock.ts";
import { recordCheckout } from "../core/checkout/record.ts";
import { KEY_LISTS } from "../core/config/registry.ts";
import type { JigCtx } from "../core/context.ts";
import { JigError, die } from "../core/errors.ts";
import type { ExecFn } from "../core/exec.ts";
import { jsonQuote } from "../core/json.ts";
import { specClose } from "../core/spec/close.ts";
import { specDone } from "../core/spec/done.ts";
import { specDrop } from "../core/spec/drop.ts";
import { specEpic } from "../core/spec/epic.ts";
import { draft } from "../core/spec/draft.ts";
import { specItem } from "../core/spec/item.ts";
import { specLink } from "../core/spec/link.ts";
import { listJson, listText, read } from "../core/spec/list.ts";
import type { SpecOut } from "../core/spec/out.ts";
import { SpecExit, bytesOf } from "../core/spec/out.ts";
import { specPlan } from "../core/spec/plan.ts";
import { specRemove } from "../core/spec/remove.ts";
import { specShip } from "../core/spec/ship.ts";
import { specNew, specResume } from "../core/spec/start.ts";
import { specStop } from "../core/spec/stop.ts";
import { findScriptsLib } from "../core/storage/framework.ts";
import { isInitialised, projectRoot } from "../core/storage/project.ts";
import { revisionRead } from "../core/storage/revision.ts";
import { pageFlushLater, pageTouchLater } from "../core/status/status.ts";
import { epicFinishRefusal, finishingDeferral } from "../core/task/epic-audit.ts";
import { issueFromId } from "../core/task/new.ts";

export const SPEC_USAGE =
  "usage: jig spec new <id> | jig spec resume <id> | jig spec list [--json] | jig spec read <id> spec|roadmap [--json] | jig spec draft write <id> --from <file>|- | jig spec draft rename <id> <new-id> | jig spec draft list | jig spec draft drop <id> | jig spec plan <id> --phase <n> [--format text|tsv] | jig spec stop <id> --phase <n> --reason <text> | jig spec done <task-id> | jig spec drop <task-id> [--revision <n>] [--json] | jig spec link <spec-id> <task-id> | jig spec item add <id> --phase <n> --text <t> [--after <item> | --top | --bottom] | jig spec item move <id> <item> [--phase <n>] [--after <item> | --top | --bottom] | jig spec item check <id> <item> | --merged | jig spec item file <id> <item> --task <task-id> | --new <task-id> [--goal <text>] (each [--revision <n>] [--json]; <item>: its task id, its name before the dash, its whole text or its handle i-…) | jig spec close <id> [--leftovers-handled] | jig spec remove <id> [--dry-run] [--abandon-unstarted] | jig spec epic <id> [--release patch|minor|major | --finish [--leftovers-handled] | --reopen] | jig spec ship <id> [--message-file <file>] [--title <t>] [--body-file <file>]";

export interface SpecIo {
  /** Bytes for standard output. */
  outBytes(bytes: Uint8Array): void;
  err(text: string): void;
}

export interface SpecRun {
  /** The words after `spec`. */
  readonly args: readonly string[];
  readonly env: Env;
  readonly cwd: string;
  readonly entryDir: string;
  readonly exec: ExecFn;
  readonly stdin: () => Promise<Buffer>;
  readonly io: SpecIo;
}

/** A clock for a malformed JIG_NOW, which only a `--json` call reaches: the real one (its refusal is the envelope's). */
function clockFor(env: Env): Clock {
  try {
    return systemClock(env);
  } catch {
    return systemClock({});
  }
}

function asJigError(e: unknown): JigError {
  return e instanceof JigError ? e : new JigError("failed", e instanceof Error ? e.message : String(e));
}

interface Project {
  readonly root: string | undefined;
  readonly repo: () => Promise<JigCtx>;
  readonly init: () => Promise<JigCtx>;
}

function project(r: SpecRun, root: string | undefined, clock: Clock): Project {
  const lib = findScriptsLib(r.entryDir);
  const repo = (): Promise<JigCtx> => {
    if (root === undefined) return Promise.reject(new JigError("not-a-repository", "not inside a git repository"));
    return Promise.resolve({ root, exec: r.exec, clock, env: r.env, keys: KEY_LISTS, lib });
  };
  const init = async (): Promise<JigCtx> => {
    const ctx = await repo();
    if (!isInitialised(ctx.root)) throw new JigError("not-initialised", "project is not initialised; run: jig init");
    return ctx;
  };
  return { root, repo, init };
}

/** The status page's redraw after a spec command that went through, asked for. */
async function touched(run: Promise<void>): Promise<void> {
  await run;
  pageTouchLater();
}

/** `cmd_spec` in text mode, and the producers `json_run` runs. */
async function main(r: SpecRun, p: Project, clock: Clock, sub: string, args: readonly string[], json: boolean, out: SpecOut): Promise<void> {
  switch (sub) {
    // A command that changes a spec redraws the status page (`jig_status_page_touch`); `draft` redraws only when it
    // wrote (`jig_status_page_flush`).
    case "new":
      return touched(specNew(p.init, args, out));
    case "resume":
      return touched(specResume(p.init, args, out));
    case "list":
      if (json) {
        for (const a of args) if (a !== "--json") throw new JigError("usage", `spec list: unexpected argument: ${a}`);
        return listJson(await p.repo(), out);
      }
      if (args.length > 0) throw new JigError("usage", `spec list: unexpected argument: ${args[0] as string}`);
      return listText(await p.repo(), out);
    case "read":
      return read(p.repo, json ? args.filter((a) => a !== "--json") : args, json, out);
    case "draft":
      await draft({ repo: p.repo, init: p.init, cwd: r.cwd, stdin: r.stdin, clock, out }, args);
      pageFlushLater();
      return;
    case "plan":
      return specPlan(p.init, args, out);
    case "stop":
      return specStop(p.init, args, out);
    case "done":
      return touched(specDone(p.init, args, out));
    case "link":
      return specLink(p.init, args, out, issueFromId);
    case "close":
      return touched(specClose(p.init, args, out, (r.env["JIG_QUIET"] ?? "") !== ""));
    case "item":
      return touched(specItem(p.init, args, json, out, SPEC_USAGE, issueFromId));
    case "drop":
      return touched(specDrop(p.init, args, json, out));
    case "remove":
      return touched(specRemove(p.init, args, out));
    case "epic":
      return touched(specEpic(p.init, args, out, epicFinishRefusal));
    // Ships through git only; a ship that committed a declaration moved the spec's draft to trash, and the page shows
    // the count of drafts.
    case "ship":
      await specShip(p.init, args, r.cwd, out, issueFromId, epicFinishRefusal, finishingDeferral);
      pageFlushLater();
      return;
    default:
      throw die(`spec: unknown subcommand: ${sub} (${SPEC_USAGE})`);
  }
}

/** `jig spec <args>`; returns the exit status. */
export async function runSpec(r: SpecRun): Promise<number> {
  const { io, env } = r;
  const sub = r.args[0] ?? "";
  const rest = r.args.slice(1);
  const asJson = (sub === "list" || sub === "read" || sub === "item" || sub === "drop") && rest.includes("--json");
  const clock = clockFor(env);
  const out: SpecOut = { out: (b) => io.outBytes(Buffer.from(b, "latin1")), err: (t) => io.err(t) };
  let p: Project;
  try {
    if (!` spec ${r.args.join(" ")} `.includes(" --json ")) checkJigNow(env);
    const root = await projectRoot({ exec: r.exec }, r.cwd);
    p = project(r, root, clock);
    if (root !== undefined && isInitialised(root)) await recordCheckout(await p.repo(), ["spec", ...r.args]);
    if (sub === "help" || sub === "-h" || sub === "--help") {
      io.err(`${SPEC_USAGE}\n`);
      return 0;
    }
    if (sub === "") {
      io.err(`${SPEC_USAGE}\n`);
      return 1;
    }
    if (!asJson) {
      await main(r, p, clock, sub, rest, false, out);
      return 0;
    }
  } catch (e) {
    // A command that said why itself ends with its own status (`spec drop`'s exit 3).
    if (e instanceof SpecExit) return e.status;
    io.err(`jig: error: ${asJigError(e).message}\n`);
    return 1;
  }
  return jsonRun(r, p, clock, sub, rest);
}

/** `json_run`: one envelope on stdout, the producer's stderr on stderr. The revision and the time are taken before the producer runs. */
async function jsonRun(r: SpecRun, p: Project, clock: Clock, sub: string, args: readonly string[]): Promise<number> {
  let at: string;
  try {
    checkJigNow(r.env);
    at = nowUtc(clock);
  } catch {
    at = nowUtc(systemClock({}));
  }
  const revision = p.root === undefined ? 0 : revisionRead(p.root);
  let data = "";
  const out: SpecOut = {
    out: (b) => {
      data += b;
    },
    err: (t) => r.io.err(t),
  };
  let failure: { code: string; message: string } | undefined;
  try {
    checkJigNow(r.env);
    await main(r, p, clock, sub, args, true, out);
  } catch (e) {
    const err = asJigError(e);
    r.io.err(`jig: error: ${err.message}\n`);
    const message = err.message.replace(/\n+$/, "");
    failure = message === "" ? { code: "failed", message: "exited with status 1" } : { code: err.code, message };
  }
  const head = `{"schema":1,"revision":${revision},"generated_at":"${at}",`;
  if (failure === undefined) {
    const body = data.replace(/\n+$/, "");
    if (body !== "") {
      r.io.outBytes(Buffer.from(`${head}"data":${body}}\n`, "latin1"));
      return 0;
    }
    failure = { code: "failed", message: "printed no data" };
  }
  r.io.outBytes(Buffer.from(`${head}"error":{"code":"${failure.code}","message":${bytesOf(jsonQuote(failure.message))}}}\n`, "latin1"));
  return 1;
}
