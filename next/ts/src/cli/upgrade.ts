// `jig upgrade`: the command line of it (cmd_upgrade in scripts/lib/upgrade.sh). What it does is
// core/install/upgrade.ts, and core/install/upgrade-land.ts for `--land`, which a newer global jig is handed first
// (core/install/handoff.ts), as bash does, before the arguments are read; a run handed to another jig answers with its
// exit status and prints nothing more, since that jig wrote the envelope of `--json` itself. The checkout recorder runs first and is quiet where the project is not initialised; the
// arguments are checked before the project is asked for, as bash does. `--json` is `json_run` over the run: its text on
// stderr, its data object in the envelope on stdout, a refusal the envelope's error with its code.
//
// A run that Jig 0.51.2 handed over under its own `--json` (`_upgrade_handoff`: `JIG_UPGRADE_JSON_DATA=1` and
// `_JIG_JSON_CODES=1`, our stdout on its fd 3) keeps 0.51.2's contract: 0.51.2's `json_run` has the envelope open, so
// stdout gets the data object alone, and a refusal puts its code on stderr on the line before its message, behind a unit
// separator (`\037jig: code: <code>`), where 0.51.2 reads it (adr-20261211-the-bash-jig-is-deleted).

import { nowUtc, systemClock } from "../core/clock.ts";
import type { JigCtx } from "../core/context.ts";
import { JigError } from "../core/errors.ts";
import { logicalCwd } from "../core/install/init.ts";
import { landHandoff } from "../core/install/handoff.ts";
import { cmdUpgrade, parseUpgradeFlags } from "../core/install/upgrade.ts";
import { cmdUpgradeBranches, parseBranchesFlags } from "../core/install/upgrade-branches.ts";
import { cmdUpgradeLand, parseLandFlags } from "../core/install/upgrade-land.ts";
import { jsonQuote } from "../core/json.ts";
import type { Env } from "../core/clock.ts";
import type { Io } from "./run.ts";

/** `jig upgrade <args>`; `project` gives the initialised project (or refuses). Returns the exit status. */
export async function runUpgrade(
  args: readonly string[],
  revision: number,
  env: Env,
  cwd: string,
  project: () => Promise<JigCtx>,
  io: Io,
  stdoutTerminal = false,
  lib: string | undefined = undefined,
): Promise<number> {
  const json = args.includes("--json");
  const rest = args.filter((a) => a !== "--json");
  const dataOnly = json && (env["JIG_UPGRADE_JSON_DATA"] ?? "") !== "";
  const codes = dataOnly && (env["_JIG_JSON_CODES"] ?? "") !== "";
  const at = nowUtc(systemClock(env));
  const head = `{"schema":1,"revision":${revision},"generated_at":"${at}",`;
  try {
    const out = json ? (t: string) => io.err(t) : (t: string) => io.out(t);
    let data: string;
    if (rest.includes("--branches")) {
      if (rest.includes("--land")) throw new JigError("usage", "upgrade: --branches cannot be combined with --land");
      const bf = parseBranchesFlags(rest);
      const ctx = await project();
      data = await cmdUpgradeBranches(ctx, { out, err: (t) => io.err(t) }, bf);
    } else if (rest.includes("--land")) {
      const handed = await landHandoff(args, env, logicalCwd(env, cwd), lib, (t) => io.err(t));
      if (handed !== undefined) return handed;
      const lf = parseLandFlags(rest);
      const ctx = await project();
      data = await cmdUpgradeLand(ctx, { out, err: (t) => io.err(t) }, lf.quiet);
    } else {
      const f = parseUpgradeFlags(rest);
      const ctx = await project();
      const r = await cmdUpgrade({ ctx, args: rest, cwd: logicalCwd(env, cwd), io: { out, err: (t) => io.err(t) }, json, terminal: !json && stdoutTerminal }, f);
      if (typeof r !== "string") return r.handedOff;
      data = r;
    }
    if (dataOnly) io.out(`${data}\n`);
    else if (json) io.out(`${head}"data":${data}}\n`);
    return 0;
  } catch (e) {
    const err = e instanceof JigError ? e : new JigError("failed", e instanceof Error ? e.message : String(e));
    if (codes) io.err(`\x1fjig: code: ${err.code}\n`);
    io.err(`jig: error: ${err.message}\n`);
    if (json && !dataOnly) {
      const message = err.message.replace(/\n+$/, "");
      io.out(`${head}"error":{"code":"${err.code}","message":${jsonQuote(message)}}}\n`);
    }
    return 1;
  }
}
