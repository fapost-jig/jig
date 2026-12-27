// `jig writes`, `jig refresh` and `jig checkout`: the commands on the writes in Jig's own tree (core/owntree). Each answers `--json`
// anywhere among its words with bash's `json_run` envelope: the revision read before the command runs, the producer's
// stderr passed through, and a refusal's code in the envelope.

import { nowUtc, systemClock } from "../core/clock.ts";
import type { Env } from "../core/clock.ts";
import type { JigCtx } from "../core/context.ts";
import { JigError } from "../core/errors.ts";
import { jsonQuote } from "../core/json.ts";
import { checkoutBase } from "../core/checkout/base.ts";
import { checkoutTask } from "../core/checkout/task.ts";
import { refresh } from "../core/owntree/refresh.ts";
import { WRITES_USAGE, writesList, writesShip } from "../core/owntree/writes.ts";

export interface OwnTreeIo {
  out(text: string): void;
  err(text: string): void;
}

/** `_writes_main`: list (the default), ship, help. */
async function writesMain(project: () => Promise<JigCtx>, args: readonly string[], json: boolean, io: OwnTreeIo): Promise<string> {
  const words = args.filter((a) => a !== "--json");
  const sub = words[0] ?? "list";
  const rest = words.slice(1);
  const err = (t: string): void => io.err(t);
  switch (sub) {
    case "list":
      return writesList(project, rest, json, err);
    case "ship":
      return writesShip(project, rest, json, err);
    case "help":
    case "-h":
    case "--help":
      return `${WRITES_USAGE}\n`;
    default:
      throw new JigError("usage", `writes: unknown subcommand: ${sub}; ${WRITES_USAGE}`);
  }
}

const CHECKOUT_USAGE = "usage: jig checkout base [--from <branch>] [--json]\n       jig checkout task <id>";

/** `jig checkout base|task`. Only `base` answers `--json`: to `task` it is an argument like any other, and refused. */
async function checkoutMain(project: () => Promise<JigCtx>, args: readonly string[], json: boolean, io: OwnTreeIo): Promise<string> {
  const words = args.filter((a) => a !== "--json");
  const err = (t: string): void => io.err(t);
  switch (words[0]) {
    case "base":
      return checkoutBase(project, args, json, err);
    case "task":
      return checkoutTask(project, [...words.slice(1), ...(json ? ["--json"] : [])], err);
    case "help":
    case "-h":
    case "--help":
      return `${CHECKOUT_USAGE}\n`;
    default:
      throw new JigError("usage", words[0] === undefined ? CHECKOUT_USAGE : `checkout: unknown subcommand: ${words[0]}; ${CHECKOUT_USAGE}`);
  }
}

/** Runs `jig writes …` or `jig refresh …`; returns the exit status. */
export async function runOwnTree(cmd: "writes" | "refresh" | "checkout", args: readonly string[], revision: number, env: Env, project: () => Promise<JigCtx>, io: OwnTreeIo): Promise<number> {
  const json = args.includes("--json");
  const produce = (): Promise<string> =>
    cmd === "writes" ? writesMain(project, args, json, io) : cmd === "checkout" ? checkoutMain(project, args, json, io) : refresh(project, args, json, (t) => io.err(t));
  if (!json) {
    io.out(await produce());
    return 0;
  }
  const at = nowUtc(systemClock(env));
  const head = `{"schema":1,"revision":${revision},"generated_at":"${at}",`;
  let failure: { code: string; message: string } | undefined;
  let data = "";
  try {
    data = (await produce()).replace(/\n+$/, "");
  } catch (e) {
    const err = e instanceof JigError ? e : new JigError("failed", e instanceof Error ? e.message : String(e));
    io.err(`jig: error: ${err.message}\n`);
    const message = err.message.replace(/\n+$/, "");
    failure = message === "" ? { code: "failed", message: "exited with status 1" } : { code: err.code, message };
  }
  if (failure === undefined) {
    if (data !== "") {
      io.out(`${head}"data":${data}}\n`);
      return 0;
    }
    failure = { code: "failed", message: "printed no data" };
  }
  io.out(`${head}"error":{"code":"${failure.code}","message":${jsonQuote(failure.message)}}}\n`);
  return 1;
}
