// `jig verify`: run the active profiles' checks (cmd_verify in scripts/lib/verify.sh; ADR-0013 scope protocol, ADR-0041 CI-backed
// projects and the project map). The arguments and their refusals, the mode and its header, the stack and the layers' lint, the
// covers, then the profile loop and its summary and exit code.
//
// The clone's run record and the environment's (busy.ts), where the checks run and the processes a run leaves there (runenv.ts),
// and the host runtime warnings of a plan (hostruntime.ts) are ported, and so is the gate that refuses a stale install
// (`upgradePending`, the dry run of core/install/upgrade.ts).

import type { JigCtx, Output } from "../context.ts";
import { die } from "../errors.ts";
import { git, onStop, pidAlive, runProfile, text } from "../exec.ts";
import type { ProfileScriptFn } from "../exec.ts";
import { cfg } from "../storage/config.ts";
import { trim } from "../storage/flat.ts";
import * as vfs from "../storage/verify-files.ts";
import { allDropped, coveredWords, covers, handedMaps, overrideLines, profileMaps } from "./covers.ts";
import { mapApply, mapCheck } from "./map.ts";
import { runProfileOf } from "./profile-run.ts";
import type { CompatRun, ProfileInput } from "./profile-run.ts";
import { onlyTestFiles } from "./test-files.ts";
import { Profiles, hasModule, validName } from "./profiles.ts";
import type { Edge, MergedRow } from "./profiles.ts";
import { beginStep, stepMarks } from "../runsteps.ts";
import type { RunStep } from "../runsteps.ts";
import { busyAcquire, busyRelease, realBusyIo, skipKeyOn } from "./busy.ts";
import { COUNTS_ENV, startCounts } from "./counts.ts";
import type { BusyIo, Held } from "./busy.ts";
import type { Counting, Counts } from "./counts.ts";
import { hostRuntimeReport } from "./hostruntime.ts";
import { upgradePending } from "../install/upgrade.ts";
import type { Pending } from "../install/upgrade.ts";
import { realRunEnvIo, resolveRunEnv, runHost, runToken, sharedKey, Sweeper } from "./runenv.ts";
import type { RunEnvIo } from "./runenv.ts";
import { classifyInert } from "./inert.ts";
import type { PlanPass } from "./inert.ts";
import { changedFiles, changedFilesAll, namedFiles, refLabel, shortRev, taskMergeBase } from "./scope.ts";
import { carriedFrom, carryLine, dropRecord, hashFiles, parseRecord, recordPath, snapshotTree, writeRecord } from "./carry.ts";
import { bashTempDir, paths } from "../os/paths.ts";
import { loadedVersion } from "../storage/framework.ts";

export interface VerifyRun {
  readonly ctx: JigCtx;
  /** The words after `verify`. */
  readonly args: readonly string[];
  /** Everything on standard input, for `--files -`. */
  readonly stdin: () => Promise<string>;
  readonly out: Output;
  /** How a profile's script is run; the real one when absent. */
  readonly runScript?: ProfileScriptFn | undefined;
  /** How the environment is reached (docker, the prefix); the real one when absent. */
  readonly runEnvIo?: RunEnvIo | undefined;
  /** The clock, pid and waiting of the run record; the real ones when absent. */
  readonly busyIo?: BusyIo | undefined;
  /** What `jig upgrade` would still place (the staleness gate); the real dry run when absent. */
  readonly pending?: (() => Promise<Pending>) | undefined;
  /** Told once the run may start its checks, with how many seconds that took and whether it went beside the run that holds the clone instead of
   *  taking it; never told for a plan, a carried run, an inert pass or a refusal. */
  readonly onClone?: ((waitedSeconds: number, skipped: boolean) => void) | undefined;
  /** Told of a `--files` run whether it names only test files. */
  readonly onNamed?: ((testFilesOnly: boolean) => void) | undefined;
  /** Told at the end of a run whose test programs count for Jig (counts.ts), with the totals; never told for any other. */
  readonly onTests?: ((tests: Counts) => void) | undefined;
}

/** `_verify_skip_lines_all_scoped`: at least one `<check>: skip (...)` line, and every one of them says `scope:`. */
export function skipLinesAllScoped(output: string): boolean {
  let any = false;
  for (const line of output.split("\n")) {
    if (!line.includes(": skip (")) continue;
    any = true;
    if (!line.includes(": skip (scope:")) return false;
  }
  return any;
}

/** `_verify_count_left_to_ci`: the check lines that say a narrowed run left the full set to CI. */
export function countLeftToCi(output: string): number {
  let n = 0;
  for (const line of output.split("\n")) {
    if (line.startsWith("RESULT ")) continue;
    if (/^[\s\S]*: [\s\S]* \([\s\S]*, full set left to CI\)$/.test(line)) n++;
  }
  return n;
}

function stripNewlines(s: string): string {
  return s.replace(/\n+$/, "");
}

/** The blank-and-newline trim bash's `$( )` and `sed` give a line. */
function words(s: string): string[] {
  return s.split("\n");
}

export async function cmdVerify(r: VerifyRun): Promise<number> {
  const { ctx, out } = r;
  const say = (t: string): void => out.out(`${t}\n`);
  const p = new Profiles(ctx, (m) => out.err(`jig: warning: ${m}\n`));
  const args = r.args;

  let listOnly = false;
  let explain = false;
  let profileGiven = false;
  let profilesWords: string[] = [];
  let filesGiven = false;
  let filesStdin = false;
  let filesArg = "";
  let scope = false;
  let explicit = false;
  let full = false;
  let rerun = false;
  let base = "";
  for (let i = 0; i < args.length; ) {
    const a = args[i] as string;
    switch (a) {
      case "--changed":
        scope = true;
        explicit = true;
        i++;
        break;
      case "--full":
        full = true;
        i++;
        break;
      case "--rerun":
        rerun = true;
        i++;
        break;
      case "--base":
        if (i + 1 >= args.length) throw die("verify: --base requires a value");
        base = args[i + 1] as string;
        i += 2;
        break;
      case "--profile": {
        if (i + 1 >= args.length) throw die("verify: --profile requires a value");
        profileGiven = true;
        const raw = args[i + 1] as string;
        if (raw === "") throw die(`invalid profile name: ${raw}`);
        for (const piece of words(`${raw.replaceAll(",", "\n")}\n`).slice(0, -1)) {
          const tok = trim(piece);
          if (!validName(tok)) throw die(`invalid profile name: ${tok}`);
          if (!profilesWords.includes(tok)) profilesWords.push(tok);
        }
        i += 2;
        break;
      }
      case "--files":
        if (i + 1 >= args.length) throw die("verify: --files requires a value");
        filesGiven = true;
        if (args[i + 1] === "-") {
          filesStdin = true;
          filesArg = "";
        } else {
          filesStdin = false;
          filesArg = args[i + 1] as string;
        }
        i += 2;
        break;
      case "--list":
        listOnly = true;
        i++;
        break;
      case "--explain":
        explain = true;
        i++;
        break;
      default:
        throw die(`verify: unknown argument: ${a}`);
    }
  }

  if (listOnly && explain) throw die("verify: --list cannot be combined with --explain");

  if (!profileGiven) profilesWords = p.active();

  const installed = p.installedDir();

  // The stack: the names asked for and every base they extend, a layer before its base. One that does not resolve is refused
  // below, after the staleness gate; here the names stay as they were asked.
  const plain = profilesWords;
  let stackErr = "";
  let stackLayer = "";
  let stackEdges: readonly Edge[] = [];
  const resolved = p.stack(plain);
  if ("error" in resolved) {
    stackErr = resolved.error;
    stackLayer = resolved.layer;
  } else {
    profilesWords = resolved.names;
    stackEdges = resolved.edges;
  }

  if (listOnly) {
    for (const name of profilesWords) {
      const pdir = p.dir(installed, name);
      if (vfs.isDir(pdir)) {
        let over = "";
        const under: string[] = [];
        for (const [e, b] of stackEdges) {
          if (e === name) over = b;
          if (b === name) under.push(e);
        }
        let note = "";
        if (over !== "") note = `layer over ${over}`;
        if (under.length > 0) note = `${note !== "" ? `${note}; ` : ""}base of ${under.join(", ")}`;
        say(`${name}: installed${note !== "" ? ` (${note})` : ""}`);
      } else {
        say(`${name}: not installed`);
      }
    }
    if (stackErr !== "") {
      say(`FAIL ${stackErr}`);
      return 1;
    }
    return 0;
  }

  // --- mode -------------------------------------------------------------------
  const fullRun = cfg(ctx, ctx.keys, "verify.full_run", "local");
  if (fullRun !== "local" && fullRun !== "ci") throw die(`verify: invalid verify.full_run: ${fullRun} (expected local or ci)`);

  // --files names the files itself: a full set is never started under it, so profiles are always told the project's CI runs it.
  let profileFullRun = fullRun;
  let named: string[] = [];
  let testFilesOnly = false;
  if (filesGiven) {
    if (full) throw die("verify: --files cannot be combined with --full");
    if (scope) throw die("verify: --files cannot be combined with --changed");
    if (base !== "") throw die("verify: --files cannot be combined with --base");
    const raw = filesStdin ? stripNewlines(await r.stdin()) : stripNewlines(filesArg.replaceAll(",", "\n"));
    named = namedFiles(ctx, raw);
    // Told before any refusal below, so that the record of a refused run does not say it named other files.
    const maps = profilesWords.flatMap((n) => profileMaps(p, ctx.root, installed, n, stackEdges)).map((m) => vfs.readText(`${ctx.root}/${m}`) ?? "");
    testFilesOnly = onlyTestFiles(ctx.root, named, maps);
    r.onNamed?.(testFilesOnly);
    scope = true;
    explicit = true;
    profileFullRun = "ci";
  }

  if (full && (scope || base !== "")) throw die("verify: --full cannot be combined with --changed or --base");
  if (base !== "" && !scope) {
    if (fullRun !== "ci") throw die("verify: --base requires --changed");
    explicit = true;
  }

  const ci = (ctx.env["CI"] ?? "") !== "";
  // The task's base a flag-less run under `ci` measured from, handed to the probe of an inert change so it is resolved once.
  let ciBase: Awaited<ReturnType<typeof taskMergeBase>> | undefined;
  let header = "";
  if (fullRun === "ci" && !scope && !explicit) {
    // Explicit narrowing (--changed, --base) wins over CI; CI and --full win over the configured default.
    if (full) {
      header = "verify: full run (--full)";
    } else if (ci) {
      header = "verify: full run (CI is set)";
    } else {
      scope = true;
      const tm = await taskMergeBase(ctx);
      ciBase = tm;
      if (tm.mb !== "") {
        base = tm.mb;
        header = `verify: scope changed since ${refLabel(tm.ref)}@${await shortRev(ctx, tm.mb)} (${tm.note}verify.full_run: ci, full set runs in CI)`;
      } else {
        header = `verify: scope changed in the working tree only, no merge base with ${tm.branch} (verify.full_run: ci, full set runs in CI)`;
      }
    }
  } else if (fullRun === "ci" && !scope && base !== "") {
    scope = true;
    header = `verify: scope changed since ${base} (--base)`;
  }

  // The staleness gate: a pass from a stale install is meaningless, so a project the current config would still need `jig
  // upgrade` for (a framework-owned file added to the source but never placed) is refused before any profile runs. A pending
  // state that cannot be read (no source checkout on this machine) lets the run go on.
  const pending = await (r.pending ?? (() => upgradePending(ctx)))();
  if (pending.code === 0 && pending.lines.length > 0) {
    for (const line of pending.lines) say(line);
    const n = pending.lines.length;
    say(`FAIL framework: ${n} framework ${n === 1 ? "file" : "files"} not installed (run jig upgrade)`);
    return 1;
  }

  // A stack that does not resolve, or a layer whose check table is wrong, is refused before any profile starts.
  if (stackErr !== "") {
    if (explain) say(`PLAN ${stackLayer}: error (${stackErr.startsWith(`${stackLayer}: `) ? stackErr.slice(stackLayer.length + 2) : stackErr})`);
    else say(`FAIL ${stackErr}`);
    return 1;
  }
  let layerRefused = false;
  for (const [layer, n, reason] of p.checkLayers(installed, stackEdges, profilesWords)) {
    layerRefused = true;
    if (explain) say(`PLAN ${layer}: error (profile.yaml:${n}: ${reason})`);
    else say(`FAIL ${layer}: profile.yaml:${n}: ${reason}`);
  }
  if (layerRefused) return 1;

  let scopeFiles: string[] = [];
  if (scope) {
    if (filesGiven) {
      scopeFiles = named;
      // The named list is the whole scope; the base only tells a profile what to diff inside a file, and is empty when nothing resolves.
      base = (await taskMergeBase(ctx)).mb;
    } else {
      scopeFiles = await changedFiles(ctx, base);
    }
    if (filesGiven) {
      header = `verify: scope named files (--files, ${scopeFiles.length} files); a full set is never started here — run jig verify before declaring done`;
    }
  }
  const nfiles = scopeFiles.length;

  // The mode's header is said once, before anything else the run prints: a refusal, the carry line or the first words of the run.
  // An inert pass (below) prints one line and no header, so the header waits until the run is known to go on.
  let headerSaid = false;
  const sayHeader = (): void => {
    if (headerSaid) return;
    headerSaid = true;
    if (header !== "") say(header);
  };

  // Where the project's commands run, decided once for every profile. A refusal means nothing was checked: exit 3, before anyone
  // waits for the clone.
  const envIo = r.runEnvIo ?? realRunEnvIo(ctx);
  const env = await resolveRunEnv(ctx, envIo);
  if (env.refusal !== "") {
    sayHeader();
    say(`verify: refused: ${env.refusal}`);
    return explain ? 1 : 3;
  }
  // Where the checks run, and on the host the runtime the project does not get: said once, after the header, as the run goes on.
  let whereSaid = false;
  const sayWhere = async (): Promise<void> => {
    sayHeader();
    if (whereSaid) return;
    whereSaid = true;
    if (explain || env.exec !== "" || env.path !== "") say(`verify: checks run in ${env.where}`);
    if (explain && env.exec === "") {
      for (const [state, rt, t] of await hostRuntimeReport(ctx, env.path)) {
        if (state === "mismatch" || state === "unknown") say(`verify: warning: host ${rt}: ${t}`);
      }
    }
  };

  // The green run this one may carry (carry.ts): a plain or narrowed run, never a plan, a run of named files or one in CI. The
  // tree is taken before anything runs, so the record names what was checked.
  const tmpDir = bashTempDir(ctx.env);
  const carrying = !explain && !filesGiven && !ci;
  let tree = "";
  let key: string[] = [];
  if (carrying) {
    tree = await snapshotTree(ctx, tmpDir);
    if (tree !== "") {
      key = await carryKey(ctx, p, installed, args.filter((a) => a !== "--rerun"), fullRun, profilesWords, scope ? base : "", env.where);
      const record = rerun ? undefined : parseRecord(vfs.readText(recordPath(ctx)) ?? "");
      const carried = record === undefined ? undefined : await carriedFrom(ctx, record, key, tree);
      if (record !== undefined && carried !== undefined) {
        await sayWhere();
        say(carryLine(record.at, carried));
        return 0;
      }
    }
  }

  // A change no check reads is passed here, before the clone is taken: it waits for no other run and starts nothing.
  // Only a plain run: any argument that narrows, names files or profiles, or asks for the full set or a plan keeps the run its own.
  if (!explain && !ci && !full && !filesGiven && !explicit && !profileGiven) {
    const known = ciBase !== undefined ? { tm: ciBase, files: scopeFiles } : undefined;
    const line = await inertLine(r, { installed, profilesWords, stackEdges, env, known });
    if (line !== "") {
      say(line);
      return 0;
    }
  }
  await sayWhere();

  // Taken here, after every refusal above has had its chance: nobody should wait for the clone only to be told their arguments
  // were wrong. Given back on every way out, a stop included; a run stopped before its profiles ended also ends what it started
  // in the environment.
  const busyIo = r.busyIo ?? realBusyIo;
  const held: Held = { clone: "", env: "" };
  let inherited: Record<string, string> = {};
  let counting: Counting | undefined;
  let token = "";
  let loopDone = false;
  const sweeper = env.exec !== "" ? new Sweeper(envIo, ctx, env, say) : undefined;
  let step: RunStep | undefined;
  const release = async (): Promise<void> => {
    step?.end();
    held.keep?.();
    held.keep = undefined;
    const tests = counting?.end();
    counting = undefined;
    if (tests !== undefined) r.onTests?.(tests);
    busyRelease(busyIo, ctx, held.clone, true);
    held.clone = "";
    busyRelease(busyIo, ctx, held.env, true);
    held.env = "";
    if (token !== "" && !loopDone && sweeper !== undefined) {
      const tok = token;
      token = "";
      const n = (await sweeper.end(tok)) ?? 0;
      if (n > 0) say(`verify: ended ${n} processes this run left in ${env.where}`);
    }
    token = "";
  };
  // A plan holds nothing to give back, but is stopped the same way: the profiles it asks run in process groups of their own,
  // which a Ctrl-C at the terminal no longer reaches but through this.
  // Of a run that somebody else cut off, and not the person at its terminal, the record of its step stays and says so.
  const undoStop = onStop(explain ? async () => {} : release, (signal) => {
    if (signal !== SIGINT) step?.leave();
  });
  try {
    if (!explain) {
      const info = (m: string): void => {
        if ((ctx.env["JIG_QUIET"] ?? "") === "") out.err(`jig: ${m}\n`);
      };
      const asked = ctx.clock.epoch();
      step = beginStep(ctx, "jig verify", "", busyIo);
      const marks = stepMarks(ctx, step, testFilesOnly && skipKeyOn(ctx), busyIo);
      inherited = await busyAcquire(busyIo, ctx, { say, info, onWait: (checkout) => step?.step("", checkout) }, sharedKey(env.exec), held, marks);
      step.step("");
      r.onClone?.(ctx.clock.epoch() - asked, held.skipped === true);
      // The test programs that count for Jig are told where; the clone's record then says how far the run is.
      counting = startCounts(busyIo, held.clone);
      if (counting !== undefined) inherited = { ...inherited, [COUNTS_ENV]: counting.file };
      // The wait for the clone may have been long: the record names the tree as it is when the checks start.
      if (carrying && tree !== "") {
        tree = await snapshotTree(ctx, tmpDir);
        key = await carryKey(ctx, p, installed, args.filter((a) => a !== "--rerun"), fullRun, profilesWords, scope ? base : "", env.where);
      }
      // The run's token, and the leftovers of runs that died: only once the records are ours, so a live run of another clone is
      // never mistaken for a dead one while it is being waited for.
      if (sweeper !== undefined) {
        const host = runHost(ctx);
        token = runToken(ctx, busyIo.pid);
        for (const tok of (await sweeper.list()) ?? []) {
          if (tok === "" || tok === token) continue;
          if (tok.split("-")[0] !== host) continue;
          const pid = tok.slice(tok.indexOf("-") + 1).split("-")[0] ?? "";
          if (!/^[0-9]+$/.test(pid)) continue;
          if (pidAlive(Number(pid))) continue;
          const n = (await sweeper.end(tok)) ?? 0;
          if (n > 0) say(`verify: ended ${n} processes a dead run (pid ${pid}) left in ${env.where}`);
        }
      }
    } else {
      say("verify: plan only — no checks have run");
    }
    const { code, green } = await profileLoop(r, p, {
      explain, scope, filesGiven, installed, profilesWords, stackEdges, scopeFiles, base, profileFullRun, env, token, inherited,
      onCheck: (label) => step?.step(label.replace(/ \(.*$/, "")),
    });
    loopDone = true;
    if (carrying) {
      if (green && tree !== "") writeRecord(ctx, { tree, at: isoSeconds(ctx.clock.epoch()), key });
      else dropRecord(ctx);
    }
    return code;
  } finally {
    await release();
    undoStop();
  }
}

/** The number of the signal Ctrl-C sends. */
const SIGINT = 2;

interface LoopIn {
  readonly explain: boolean;
  readonly scope: boolean;
  readonly filesGiven: boolean;
  readonly installed: string;
  readonly profilesWords: readonly string[];
  readonly stackEdges: readonly Edge[];
  readonly scopeFiles: readonly string[];
  readonly base: string;
  readonly profileFullRun: string;
  readonly env: Awaited<ReturnType<typeof resolveRunEnv>>;
  readonly token: string;
  readonly inherited: Readonly<Record<string, string>>;
  /** Told of each check that starts, by its label. */
  readonly onCheck?: (label: string) => void;
}

/** A path that decides what a run checks: `.ai/config.yaml`, an installed profile, a project map. */
export function governsChecks(path: string): boolean {
  return path === ".ai/config.yaml" || path.startsWith(".ai/profiles/") || path.startsWith(".ai/verify/");
}

/** What the probe of an inert change needs of the run: the stack and where the checks would run. */
interface ProbeIn {
  readonly installed: string;
  readonly profilesWords: readonly string[];
  readonly stackEdges: readonly Edge[];
  readonly env: Awaited<ReturnType<typeof resolveRunEnv>>;
  /** The base and changed files a flag-less run under `ci` already measured, when it did. */
  readonly known?: { readonly tm: Awaited<ReturnType<typeof taskMergeBase>>; readonly files: readonly string[] } | undefined;
}

/**
 * The one line of a pass for a change no check reads (adr-20261213-verify-passes-a-change-no-check-reads), or "" when the run goes on.
 * The change is what differs from the base of the task (as a narrowed run measures it); it is inert when the explain plan of the
 * profiles, narrowed to it, skips checks a full plan would start and starts none (inert.ts). Both plans are the profiles' own,
 * run in explain mode with their output kept here, so nothing is printed and no tool of the project starts. The probe says
 * nothing it cannot prove: no merge base, no changed path, or a profile that cannot narrow or explain is a full run, as is a
 * plan that failed or did not say.
 */
async function inertLine(r: VerifyRun, l: ProbeIn): Promise<string> {
  const { ctx } = r;
  // Its own reader of the profiles, whose warnings go nowhere: the run that follows says them once.
  const p = new Profiles(ctx, () => {});
  const tm = l.known?.tm ?? (await taskMergeBase(ctx));
  if (tm.mb === "") return "";
  const files = l.known !== undefined ? [...l.known.files] : await changedFiles(ctx, tm.mb);
  if (files.length === 0) return "";
  // What decides the checks themselves is never inert: the project's config (its profiles, where they run), an installed profile
  // and the project maps. No check reads them, yet a change to one changes what a run would check.
  if (files.some(governsChecks)) return "";

  // Every profile the run would start and that says something about the code must narrow and explain; a layer runs in its bases.
  for (const name of l.profilesWords) {
    const pdir = p.dir(l.installed, name);
    if (!vfs.isDir(pdir)) return "";
    const runs = vfs.isFile(`${pdir}/verify.sh`) || (hasModule(name) && vfs.isDir(pdir));
    if (!runs) {
      if (vfs.isFile(`${pdir}/profile.yaml`) && p.get(pdir, "extends") !== "") continue;
      return "";
    }
    if (p.isFallback(pdir)) continue;
    if (!p.supports(pdir, "changed") || !p.supports(pdir, "explain")) return "";
  }

  // The two plans. The probe's full set is always the local one: under `ci` a plan leaves the full set of a change to CI, which
  // would make a change to shared code look skipped by the scope, the opposite of what it is.
  const plan = async (narrow: boolean): Promise<PlanPass> => {
    let output = "";
    const sink = { out: (t: string): void => void (output += t), err: (t: string): void => void (output += t) };
    const code = await profileLoopCode(
      { ...r, out: sink },
      p,
      {
        explain: true,
        scope: narrow,
        filesGiven: false,
        installed: l.installed,
        profilesWords: l.profilesWords,
        stackEdges: l.stackEdges,
        scopeFiles: narrow ? files : [],
        base: narrow ? tm.mb : "",
        profileFullRun: "local",
        env: l.env,
        token: "",
        inherited: {},
      },
      { pass: 0, failn: 0, incomplete: 0 },
    );
    return { code, output };
  };
  const narrowed = await plan(true);
  const whole = await plan(false);
  if (!classifyInert(narrowed, whole).inert) return "";

  const note = tm.note.replace(/;\s*$/, "");
  const since = `${refLabel(tm.ref)}@${await shortRev(ctx, tm.mb)}`;
  return `verify: no check reads what changed since ${since}${note !== "" ? ` (${note})` : ""}: ${files.join(", ")} (jig verify --full runs the checks)`;
}

/** `2026-12-08T04:10:00Z`. */
function isoSeconds(epoch: number): string {
  return new Date(epoch * 1000).toISOString().replace(/\.\d+Z$/, "Z");
}

/**
 * The key of a green run: everything its verdict depended on that the tree does not hold. The arguments, the profiles and the
 * base of a narrowed run, where the checks ran, the jig that ran them, the clone's own settings (`.ai/config.local.yaml` is
 * outside the tree) and the files of each profile (an installed profile may be a link out of the tree).
 */
async function carryKey(
  ctx: JigCtx,
  p: Profiles,
  installed: string,
  args: readonly string[],
  fullRun: string,
  profiles: readonly string[],
  base: string,
  where: string,
): Promise<string[]> {
  const version = ctx.lib !== undefined ? (loadedVersion(paths.dirname(ctx.lib)) ?? "") : "";
  const local = `${ctx.root}/.ai/config.local.yaml`;
  const [localId = ""] = vfs.isFile(local) ? await hashFiles(ctx, [local]) : [""];
  // A base is named by the commit it is now: a branch name that moved is another scope.
  let baseId = base;
  if (base !== "") {
    const r = await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", `${base}^{commit}`]);
    baseId = r.code === 0 ? text(r.stdout).trim() : base;
  }
  const key = [
    `version ${version}`,
    `args ${JSON.stringify(args)}`,
    `full_run ${fullRun}`,
    `profiles ${profiles.join(",")}`,
    `base ${baseId}`,
    `where ${where}`,
    `config.local ${localId}`,
  ];
  for (const name of profiles) {
    const dir = p.dir(installed, name);
    const files = vfs.isDir(dir) ? vfs.filesUnder(dir) : [];
    const ids = await hashFiles(ctx, files.map((f) => `${dir}/${f}`));
    key.push(`profile ${name} ${files.map((f, i) => `${f}=${ids[i] ?? ""}`).join(" ")}`);
  }
  return key;
}

/** The profile loop and the summary: what every profile answered, the run's exit code, and whether it was a real pass. */
async function profileLoop(r: VerifyRun, p: Profiles, l: LoopIn): Promise<{ code: number; green: boolean }> {
  const tally = { pass: 0, failn: 0, incomplete: 0 };
  const code = await profileLoopCode(r, p, l, tally);
  return { code, green: code === 0 && tally.pass > 0 && tally.failn === 0 && tally.incomplete === 0 };
}

async function profileLoopCode(r: VerifyRun, p: Profiles, l: LoopIn, tally: { pass: number; failn: number; incomplete: number }): Promise<number> {
  const { ctx, out } = r;
  const say = (t: string): void => out.out(`${t}\n`);
  const { explain, scope, filesGiven, installed, profilesWords, stackEdges, scopeFiles, base, profileFullRun, env } = l;
  const nfiles = scopeFiles.length;

  p.checkRequires();

  const tmpDir = bashTempDir(ctx.env);
  const compatOf = (runExec: string, live: boolean): CompatRun => ({
    ctx,
    pathFirst: env.path,
    runScript: r.runScript ?? runProfile,
    tmpDir,
    runExec,
    token: l.token,
    inherited: l.inherited,
    onOutput: live ? (t: string) => out.out(t) : undefined,
    onLive: { out: (t: string) => out.out(t), err: (t: string) => out.err(t) },
    onCheck: l.onCheck,
  });

  // The profiles this run will actually start, and the covers that hold between them. A profile the loop will not start covers
  // nothing: no checks to run, no `explain` in a preview, no `environment` under one. A profile has checks to run when it has a
  // verify.sh or a module of its name (the stock profiles, which the source ships without a script).
  const runnable = (name: string, pdir: string): boolean => vfs.isFile(`${pdir}/verify.sh`) || (hasModule(name) && vfs.isDir(pdir));
  const runProfiles: string[] = [];
  for (const name of profilesWords) {
    const pdir = p.dir(installed, name);
    if (!runnable(name, pdir)) continue;
    if (explain && !p.supports(pdir, "explain")) continue;
    if (env.exec !== "" && !p.supports(pdir, "environment")) continue;
    if (filesGiven && !p.supports(pdir, "changed")) continue;
    runProfiles.push(name);
  }
  const held = covers(p, ctx.root, installed, runProfiles, scope, stackEdges, (m) => out.err(`jig: warning: ${m}\n`), (m) => out.err(`${m}\n`));

  let total = 0;
  let pass = 0;
  let failn = 0;
  let skip = 0;
  let incomplete = 0;
  let coveredAny = false;
  let explained = 0;
  let unknown = 0;
  let coveredNeedsInstall = 0;
  let droppedNeeds = 0;
  let droppedMsg = "";
  let ciLeft = 0;
  let filesLeft = 0;

  for (const name of profilesWords) {
    const pdir = p.dir(installed, name);

    // A pure layer — it extends a profile and has no checks of its own (no verify.sh, no module) — runs nothing and says where its checks run.
    if (vfs.isFile(`${pdir}/profile.yaml`) && !runnable(name, pdir)) {
      const ext = p.get(pdir, "extends");
      if (ext !== "") {
        say(`verify: ${name} is a layer over ${ext}; its checks run in its bases`);
        continue;
      }
    }

    total++;

    if (!vfs.isDir(pdir)) {
      if (explain) {
        say(`PLAN ${name}: unknown (not installed; run jig upgrade)`);
        unknown++;
      } else {
        say(`FAIL ${name}: not installed (run jig upgrade)`);
        failn++;
      }
      continue;
    }

    // Did anything here have something to check? A fallback says nothing either way.
    const isFallback = p.isFallback(pdir);
    if (!isFallback) coveredAny = true;

    if (!runnable(name, pdir)) {
      // A stock profile that became a layer while the installed profile.yaml was kept: without `extends` it is not a layer.
      let staleWhy = "";
      let ext = "";
      if (vfs.isFile(`${pdir}/profile.yaml`)) ext = p.get(pdir, "extends");
      if (vfs.isFile(`${pdir}/profile.yaml`) && ext === "") {
        const stockSrc = p.sourceDir();
        if (stockSrc !== "" && vfs.isFile(`${stockSrc}/${name}/profile.yaml`)) {
          const staleBase = p.get(`${stockSrc}/${name}`, "extends");
          if (staleBase !== "") {
            staleWhy = `profile.yaml has no extends, but the stock ${name} now extends ${staleBase} and ships no verify.sh; jig upgrade kept your edited profile.yaml — carry your edits onto the new one`;
          }
        }
        if (staleWhy === "" && stockSrc === "") {
          if (p.trackedProfiles().has(name)) {
            staleWhy = `a profile jig installed, with neither a verify.sh nor an extends, so its checks run nowhere; if jig upgrade kept your edited profile.yaml, the stock ${name} may now be a layer over another profile — carry your edits onto the new one, else run jig upgrade`;
          }
        }
      }
      if (staleWhy !== "") {
        failn++;
        if (explain) say(`PLAN ${name}: error (${staleWhy})`);
        else say(`FAIL ${name}: ${staleWhy}`);
        continue;
      }
      if (explain) {
        say(`PLAN ${name}: unknown (no verify.sh)`);
        unknown++;
      } else {
        say(`SKIP ${name}: no verify.sh`);
        skip++;
        // A missing verify.sh is a broken install, never scope narrowing.
        if (!isFallback) coveredNeedsInstall++;
      }
      continue;
    }

    if (explain && !p.supports(pdir, "explain")) {
      say(`PLAN ${name}: unknown (profile does not support explain)`);
      unknown++;
      continue;
    }

    // Under an environment, a profile that never declared it can reach it would run its checks on the host: it is not run at
    // all, and says so.
    const adapted = env.exec !== "" && p.supports(pdir, "environment");
    if (env.exec !== "" && !adapted) {
      if (explain) {
        say(`PLAN ${name}: unknown (not adapted to run in ${env.where})`);
        unknown++;
      } else {
        say(`RESULT ${name}: skip (not adapted to run in ${env.where}; its checks were not run on the host)`);
        skip++;
        if (!isFallback) coveredNeedsInstall++;
      }
      continue;
    }

    const coveredWordsOf = coveredWords(held, name);

    // The profile's check table, linted once and handed down as a file of rows.
    const baseRoles = stackEdges.length > 0 ? p.baseRoles(name, installed, stackEdges) : [];
    const tableErr = p.checkTable(pdir, baseRoles);
    if (tableErr !== undefined) {
      failn++;
      if (explain) say(`PLAN ${name}: error (profile.yaml:${tableErr})`);
      else say(`RESULT ${name}: fail (profile.yaml:${tableErr})`);
      continue;
    }
    const tableOverrides = p.overrides(pdir, stackEdges);
    const tableRows: MergedRow[] = p.merged(pdir, stackEdges);
    const pDropped = allDropped(tableRows);

    let note = "";
    let scopeOk = false;
    if (scope) {
      if (p.supports(pdir, "changed")) {
        scopeOk = true;
        note = ` (scope: changed, ${nfiles} files)`;
      } else {
        note = " (scope ignored: profile declares no scope support, ran full set)";
      }
    }

    // A profile that cannot narrow would start its full set, which --files never does.
    if (filesGiven && !scopeOk) {
      filesLeft++;
      if (explain) {
        explained++;
        say(`PLAN ${name}: skip (scope: --files, profile cannot narrow; full set left to the task's jig verify)`);
      } else {
        skip++;
        say(`RESULT ${name}: skip (scope: --files, profile cannot narrow; full set left to the task's jig verify)`);
      }
      continue;
    }

    if (scopeOk && nfiles === 0 && !explain) {
      skip++;
      say(`RESULT ${name}: skip (scope: changed, no changed files)`);
      continue;
    }

    // The project map (ADR-0041): parsed here, once, so every profile reads the same decisions.
    let mapped: ProfileInput["mapped"];
    if (scopeOk && nfiles > 0 && p.supports(pdir, "map")) {
      // The maps of the pure layers whose tests this profile runs, then the profile's own, then the map of every profile whose
      // tests it covers, each behind the maps of its own layers: the decisions follow the tests, nearest lines first.
      const maps = profileMaps(p, ctx.root, installed, name, stackEdges);
      for (const b of handedMaps(p, installed, held, name)) maps.push(...profileMaps(p, ctx.root, installed, b, stackEdges));
      let bad = false;
      for (const map of maps) {
        const err = mapCheck(vfs.readText(`${ctx.root}/${map}`) ?? "");
        if (err !== undefined) {
          failn++;
          if (explain) say(`PLAN ${name}: error (map ${map}:${err})`);
          else say(`RESULT ${name}: fail (map ${map}:${err})`);
          bad = true;
          break;
        }
      }
      if (bad) continue;
      if (maps.length > 0) {
        // One file of rules, each map ended by a newline of its own.
        const src = maps.map((m) => `${vfs.readText(`${ctx.root}/${m}`) ?? ""}\n`).join("");
        mapped = {
          changed: mapApply(src, scopeFiles),
          all: mapApply(src, await changedFilesAll(ctx)),
        };
        note = ` (scope: changed, ${nfiles} files, map ${maps.join(", ")})`;
      }
    }

    // Whose argument a check runs with: said before the base's own lines, in a preview and in a run alike.
    if (tableOverrides.length > 0) for (const l of overrideLines(p, name, tableOverrides, held, stackEdges)) say(l);

    const input: ProfileInput = {
      name,
      dir: pdir,
      explain,
      scope: scopeOk ? { files: scopeFiles, base, fullRun: profileFullRun } : undefined,
      mapped,
      covered: coveredWordsOf,
      checks: tableRows,
      // A narrowed run is shown as it comes, both streams in one; an unscoped one keeps them apart, and a plan's stderr passes through.
      streams: explain ? "separate" : scopeOk ? "merged" : "live",
    };
    const result = await runProfileOf(compatOf(adapted ? env.exec : "", input.streams === "merged"), input);
    const rc = result.code;
    let runOutput = "";

    if (explain) {
      if (result.errors !== "") out.err(result.errors);
      const planOutput = stripNewlines(result.output);
      const prefix = new RegExp(`^PLAN ${name}: [^\\n]+: (full|filtered|skip|conditional) \\([^\\n]+\\)$`);
      const bad = stripNewlines(
        planOutput
          .concat("\n")
          .split("\n")
          .slice(0, -1)
          .filter((l) => !prefix.test(l))
          .join("\n"),
      );
      if (rc !== 0 || planOutput === "" || bad !== "") {
        say(`PLAN ${name}: error (profile explain contract failed)`);
        failn++;
      } else {
        say(planOutput);
        explained++;
      }
      continue;
    }
    if (input.streams === "merged") {
      // Shown as it came when the script ran; a module's output is printed here.
      if (result.shown !== true) out.out(result.output);
      runOutput = stripNewlines(result.output);
    } else {
      // A module's output is printed here; a script run live has printed its own.
      if (result.output !== "") out.out(result.output);
      if (result.errors !== "") out.err(result.errors);
    }

    // A check whose full set a narrowed run left to CI is counted, so the summary can say the full set ran nowhere here.
    ciLeft += countLeftToCi(runOutput);

    // A run that died is neither a pass nor a fail. Exit code 3 is a profile saying so; 128+N is the profile itself killed by a signal.
    switch (rc) {
      case 0:
        pass++;
        say(`RESULT ${name}: pass${note}`);
        break;
      case 2:
        skip++;
        // A profile that skipped every check of its own either had nothing in scope or hit a real gap, and only the second is a person's to fix.
        if (!isFallback && !skipLinesAllScoped(runOutput)) {
          coveredNeedsInstall++;
          if (pDropped !== "") droppedNeeds++;
        }
        if (pDropped !== "") droppedMsg = `${droppedMsg !== "" ? `${droppedMsg}; ` : ""}every check of ${name} was dropped by ${pDropped}`;
        say(`RESULT ${name}: skip${note}`);
        break;
      case 3:
        incomplete++;
        say(`RESULT ${name}: incomplete${note}`);
        break;
      default:
        if (rc >= 128) {
          incomplete++;
          say(`RESULT ${name}: incomplete (killed by signal ${rc - 128})${note}`);
        } else {
          failn++;
          say(`RESULT ${name}: fail${note}`);
        }
    }
  }

  tally.pass = pass;
  tally.failn = failn;
  tally.incomplete = incomplete;
  if (explain) {
    say(`verify: ${explained} profiles explained, ${unknown} unknown, ${failn} error; no checks ran`);
    if (failn > 0 || total === 0) return 1;
    if (unknown > 0) return 2;
    return 0;
  }

  say(`verify: ${total} profiles, ${pass} pass, ${failn} fail, ${skip} skip, ${incomplete} incomplete`);
  if (ciLeft > 0 && filesGiven) {
    say(`verify: ${ciLeft} check(s) left their full set to the task's jig verify (--files)`);
  } else if (ciLeft > 0) {
    say(`verify: ${ciLeft} check(s) left their full set to CI (verify.full_run: ci); jig verify --full runs it here`);
  }
  // A layer that dropped every check of its base is said on every run where it is true, but inside the nothing-checked ending.
  const nothingChecked = incomplete === 0 && pass === 0 && failn === 0 && total > 0 && coveredAny && coveredNeedsInstall > 0 && coveredNeedsInstall === droppedNeeds;
  if (droppedMsg !== "" && !nothingChecked) say(`verify: ${droppedMsg}; nothing verified it`);
  // Incomplete outranks fail: a run something was killed in is not evidence. Exit 3 means "run it again", never "it is broken".
  if (incomplete > 0) {
    say("verify: the run did not finish, so it neither passed nor failed — run it again");
    return 3;
  }
  // A run in which nothing passed and nothing failed checked nothing, and the exit code has to say so — unless nothing here
  // needed checking, or the only reason was narrowing.
  if (pass === 0 && failn === 0 && total > 0) {
    if (coveredAny && coveredNeedsInstall > 0 && coveredNeedsInstall === droppedNeeds) {
      say(`verify: nothing was checked, so this is not a pass — ${droppedMsg}; nothing verified it`);
      return 3;
    }
    if (coveredAny && coveredNeedsInstall > 0) {
      say("verify: nothing was checked, so this is not a pass — install the project's tools so its profile can run");
      return 3;
    }
    if (coveredAny && filesGiven && ciLeft + filesLeft > 0) {
      say("verify: every check in scope skipped or left its full set to the task's jig verify, so this run verified nothing here");
      return 0;
    }
    if (coveredAny && ciLeft > 0) {
      say("verify: every check in scope skipped or left its full set to CI, so this run verified nothing here");
      return 0;
    }
    if (coveredAny) {
      say("verify: every check in scope skipped — this change touches nothing any profile covers, so this run verified nothing");
      return 0;
    }
    say("verify: nothing here checks this project — no profile covers it, so this run verified nothing");
    return 0;
  }
  return failn === 0 ? 0 : 1;
}
