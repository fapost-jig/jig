// `jig config`: the command line of it (cmd_config, _config_main, _config_set, _config_unset, _config_show and _config_keys
// in scripts/lib/config.sh). The words are read here, in bash's order: `set` and `unset` read and check ALL their arguments
// before they ask for a repository, `show` reads its words, wants `--local`, then asks, `keys` takes no word and asks for an
// initialised project. `get`, which bash never had, reads its one key and asks as `keys` does. What they ask for is core/config/.
//
// `--json` is this command's own business, not the dispatcher's: only `set`, `unset` and `keys` answer it, and only they run
// as the producer of `json_run` (the envelope). `show --json` and `get --json` are an unknown argument in plain text. In JSON mode the
// producer's stderr still reaches stderr, the `jig: error:` line and the warnings among it, beside the envelope.

import { checkJigNow, nowUtc, systemClock } from "../core/clock.ts";
import type { Clock, Env } from "../core/clock.ts";
import { recordCheckout } from "../core/checkout/record.ts";
import { jsonQuote } from "../core/json.ts";
import { KEY_LISTS } from "../core/config/registry.ts";
import {
  SET_USAGE,
  UNSET_USAGE,
  checkPairs,
  getText,
  helpText,
  keysData,
  keysText,
  refuseProject,
  setLocal,
  showLocal,
  unsetLocal,
} from "../core/config/command.ts";
import type { Pair } from "../core/config/command.ts";
import type { JigCtx, Output } from "../core/context.ts";
import { JigError, die } from "../core/errors.ts";
import type { ExecFn } from "../core/exec.ts";
import { isInitialised, projectRoot } from "../core/storage/project.ts";
import { revisionRead } from "../core/storage/revision.ts";

export interface ConfigRun {
  /** The words after `config`. */
  readonly args: readonly string[];
  readonly env: Env;
  readonly cwd: string;
  readonly exec: ExecFn;
  readonly io: Output;
}

/** `_config_check_revision`: a `--revision` given must be a revision (`jig_revision_valid`). */
function checkRevision(cmd: string, given: boolean, value: string): void {
  if (given && value === "") throw new JigError("usage", `config ${cmd}: --revision is empty`);
  if (value !== "" && !/^(0|[1-9][0-9]*)$/.test(value)) throw new JigError("usage", `config ${cmd}: --revision is not a revision: ${value}`);
}

interface Flags {
  local: boolean;
  dry: boolean;
  revGiven: boolean;
  rev: string;
  words: string[];
}

/** The flags `set` and `unset` share; anything else beginning `--` is refused, every other word is kept in order. */
function parseFlags(cmd: "set" | "unset", args: readonly string[], usage: string): Flags {
  const f: Flags = { local: false, dry: false, revGiven: false, rev: "", words: [] };
  for (let i = 0; i < args.length; ) {
    const a = args[i] as string;
    if (a === "--local") {
      f.local = true;
      i += 1;
    } else if (a === "--dry-run") {
      f.dry = true;
      i += 1;
    } else if (a === "--revision") {
      if (args.length - i < 2) throw new JigError("usage", `config ${cmd}: --revision needs a value`);
      f.rev = args[i + 1] as string;
      f.revGiven = true;
      i += 2;
    } else if (a.startsWith("--")) {
      throw new JigError("usage", `config ${cmd}: unknown flag: ${a} (usage: ${usage})`);
    } else {
      f.words.push(a);
      i += 1;
    }
  }
  return f;
}

const SUBCOMMANDS: readonly string[] = ["set", "unset", "show", "get", "keys"];

/** Whether the words are a subcommand and, right after it, a request for its usage. */
const asksHelp = (sub: string, args: readonly string[]): boolean => SUBCOMMANDS.includes(sub) && (args[0] === "-h" || args[0] === "--help");

/** `_config_main`: the subcommand. `json` says the command runs as a JSON producer (its `--json` already taken off). */
async function main(r: ConfigRun, root: string | undefined, clock: Clock, sub: string, args: readonly string[], json: boolean, out: Output): Promise<void> {
  const repo = (): JigCtx => {
    if (root === undefined) throw new JigError("not-a-repository", "not inside a git repository");
    return { root, exec: r.exec, clock, env: r.env, keys: KEY_LISTS, lib: undefined };
  };
  const initialised = (): JigCtx => {
    const ctx = repo();
    if (!isInitialised(ctx.root)) throw new JigError("not-initialised", "project is not initialised; run: jig init");
    return ctx;
  };
  if (asksHelp(sub, args)) {
    out.out(helpText());
    return;
  }
  switch (sub) {
    case "set": {
      const f = parseFlags("set", args, SET_USAGE);
      if (!f.local) throw refuseProject("set");
      if (f.words.length === 0 || f.words.length % 2 !== 0) {
        throw new JigError("usage", `config set: expected <key> <value> pairs (usage: ${SET_USAGE})`);
      }
      checkRevision("set", f.revGiven, f.rev);
      if (json && f.dry) {
        throw new JigError("usage", "config set: --dry-run cannot be combined with --json: a dry run writes nothing, and the answer is the state after a write");
      }
      const pairs: Pair[] = [];
      for (let i = 0; i < f.words.length; i += 2) pairs.push({ key: f.words[i] as string, value: f.words[i + 1] as string });
      // Every pair is checked before anything is written: one bad value leaves the file as it was.
      checkPairs(pairs);
      const data = await setLocal(repo(), { pairs, dry: f.dry, revision: f.rev === "" ? undefined : f.rev, json }, out);
      if (data !== undefined) out.out(`${data}\n`);
      return;
    }
    case "unset": {
      const f = parseFlags("unset", args, UNSET_USAGE);
      if (!f.local) throw refuseProject("unset");
      if (f.words.length === 0) throw new JigError("usage", `config unset: missing key (usage: ${UNSET_USAGE})`);
      checkRevision("unset", f.revGiven, f.rev);
      if (json && f.dry) {
        throw new JigError("usage", "config unset: --dry-run cannot be combined with --json: a dry run writes nothing, and the answer is the state after a write");
      }
      // A key is a name the file's own grammar allows; anything else could never be in the file.
      for (const k of f.words) {
        if (k === "" || /[^A-Za-z0-9_.-]/.test(k)) throw new JigError("usage", `config unset: not a key name: '${k}' (letters, digits, '.', '_' and '-')`);
      }
      const data = unsetLocal(repo(), { keys: f.words, dry: f.dry, revision: f.rev === "" ? undefined : f.rev, json }, out);
      if (data !== undefined) out.out(`${data}\n`);
      return;
    }
    case "show": {
      let local = false;
      for (const a of args) {
        if (a !== "--local") throw die(`config show: unknown argument: ${a} (usage: jig config show --local)`);
        local = true;
      }
      if (!local) throw refuseProject("show");
      showLocal(repo(), out);
      return;
    }
    case "get": {
      const usage = "(usage: jig config get <key>)";
      if (args.length === 0) throw new JigError("usage", `config get: missing key ${usage}`);
      if (args.length > 1) throw new JigError("usage", `config get: unknown argument: ${args[1] as string} ${usage}`);
      const answer = getText(initialised(), args[0] as string);
      out.out(answer.out);
      if (answer.warning !== undefined) out.err(`jig: warning: ${answer.warning}\n`);
      return;
    }
    case "keys": {
      if (args.length > 0) throw new JigError("usage", `config keys: unknown argument: ${args[0] as string} (usage: jig config keys [--json])`);
      // jig_require_init, not jig_require_repo: the last column is what this project's .ai/config.yaml mentions.
      const ctx = initialised();
      out.out(json ? `${keysData(ctx)}\n` : keysText(ctx));
      return;
    }
    case "help":
    case "-h":
    case "--help":
      out.out(helpText());
      return;
    case "":
      throw die("config: missing subcommand (usage: jig config set|unset|show|get|keys ...)");
    default:
      throw die(`config: unknown subcommand: ${sub} (usage: jig config set|unset|show|get|keys ...)`);
  }
}

/** A clock for a malformed JIG_NOW, which only a `--json` call reaches: the real one (its refusal is the envelope's). */
function clockFor(env: Env): Clock {
  try {
    return systemClock(env);
  } catch {
    return systemClock({});
  }
}

/** `jig config <args>`; returns the exit status. */
export async function runConfig(r: ConfigRun): Promise<number> {
  const { io, env } = r;
  const sub = r.args[0] ?? "";
  const rest = r.args.slice(1);
  const asJson = (sub === "set" || sub === "unset" || sub === "keys") && rest.includes("--json") && !asksHelp(sub, rest);
  const clock = clockFor(env);
  // The dispatcher's prelude is first: refuse a malformed JIG_NOW (a `--json` call refuses it in its envelope), then the
  // checkout recorder, quiet outside a repository and in a project not initialised.
  let root: string | undefined;
  try {
    if (!` config ${r.args.join(" ")} `.includes(" --json ")) checkJigNow(env);
    root = await projectRoot({ exec: r.exec }, r.cwd);
    if (root !== undefined && isInitialised(root)) {
      await recordCheckout({ root, exec: r.exec, clock, env, keys: KEY_LISTS, lib: undefined }, ["config", ...r.args]);
    }
    if (!asJson) {
      await main(r, root, clock, sub, rest, false, io);
      return 0;
    }
  } catch (e) {
    const err = e instanceof JigError ? e : new JigError("failed", e instanceof Error ? e.message : String(e));
    io.err(`jig: error: ${err.message}\n`);
    return 1;
  }
  return jsonRun(r, root, clock, sub, rest.filter((a) => a !== "--json"));
}

/** `json_run`: one envelope on stdout, the producer's stderr on stderr. The revision and the time are taken before the producer runs. */
async function jsonRun(r: ConfigRun, root: string | undefined, clock: Clock, sub: string, args: readonly string[]): Promise<number> {
  let at: string;
  try {
    checkJigNow(r.env);
    at = nowUtc(clock);
  } catch {
    at = nowUtc(systemClock({}));
  }
  const revision = root === undefined ? 0 : revisionRead(root);
  let data = "";
  const out: Output = {
    out: (t) => {
      data += t;
    },
    err: (t) => r.io.err(t),
  };
  let failure: { code: string; message: string } | undefined;
  try {
    checkJigNow(r.env);
    await main(r, root, clock, sub, args, true, out);
  } catch (e) {
    const err = e instanceof JigError ? e : new JigError("failed", e instanceof Error ? e.message : String(e));
    r.io.err(`jig: error: ${err.message}\n`);
    // The message is what `jig: error:` said, with the trailing newlines `$(...)` takes off; none at all is a bare status.
    const message = err.message.replace(/\n+$/, "");
    failure = message === "" ? { code: "failed", message: "exited with status 1" } : { code: err.code, message };
  }
  const head = `{"schema":1,"revision":${revision},"generated_at":"${at}",`;
  if (failure === undefined) {
    const body = data.replace(/\n+$/, "");
    if (body !== "") {
      r.io.out(`${head}"data":${body}}\n`);
      return 0;
    }
    failure = { code: "failed", message: "printed no data" };
  }
  r.io.out(`${head}"error":{"code":"${failure.code}","message":${jsonQuote(failure.message)}}}\n`);
  return 1;
}
