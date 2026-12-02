// `jig verify`: run the active profiles' checks (cmd_verify in scripts/lib/verify.sh; ADR-0013 scope protocol, ADR-0041 CI-backed
// projects and the project map). The arguments and their refusals, the mode and its header, the stack and the layers' lint, the
// covers, then the profile loop and its summary and exit code.
//
// Not ported (the bash jig does them; the tests of them stay in tests/verify.t.sh): the clone's run record and the run tokens that
// end what a run leaves in a container (_verify_busy_*, _verify_end_*), every environment but the host (runenv.ts), the warnings
// about the host's runtime under `--explain` (hostruntime.sh), the output of a profile shown as it comes (it is shown when the
// profile ends), and the gate that refuses a stale install (`upgrade_pending` is the whole of `jig upgrade --dry-run`).

import type { JigCtx, Output } from "../context.ts";
import { die } from "../errors.ts";
import { runProfile } from "../exec.ts";
import type { ProfileScriptFn } from "../exec.ts";
import { cfg } from "../storage/config.ts";
import { cloneRoot } from "../storage/revision.ts";
import { trim } from "../storage/flat.ts";
import * as vfs from "../storage/verify-files.ts";
import { allDropped, coveredWords, covers, handedMaps, overrideLines, profileMaps } from "./covers.ts";
import { mapApply, mapCheck } from "./map.ts";
import { runProfileOf } from "./profile-run.ts";
import type { ProfileInput } from "./profile-run.ts";
import { Profiles, validName } from "./profiles.ts";
import type { Edge, MergedRow } from "./profiles.ts";
import { resolveRunEnv } from "./runenv.ts";
import { changedFiles, changedFilesAll, namedFiles, refLabel, shortRev, taskMergeBase } from "./scope.ts";

export interface VerifyRun {
  readonly ctx: JigCtx;
  /** The words after `verify`. */
  readonly args: readonly string[];
  /** Everything on standard input, for `--files -`. */
  readonly stdin: () => Promise<string>;
  readonly out: Output;
  /** How a profile's script is run; the real one when absent. */
  readonly runScript?: ProfileScriptFn | undefined;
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

/** `jig_duration_seconds` as `jig_verify_busy_ttl` uses it: `7d`, `12h`, `30m`, `20s`, a bare number is days; 1800 for anything else. */
export function busyTtl(raw: string): number {
  const m = /^([0-9]+)([dhms]?)$/.exec(raw);
  if (m === null) return 1800;
  const n = Number(m[1]);
  const unit = m[2] as string;
  return unit === "h" ? n * 3600 : unit === "m" ? n * 60 : unit === "s" ? n : n * 86400;
}

/**
 * What the clone's run record leaves behind where it is taken: the directory `.ai/runtime/verify` of the clone's main checkout,
 * which `_verify_busy_acquire` makes (`mkdir -p`) and the release leaves in place (it gives back only `busy/`). The record itself
 * is not taken: the port does not wait for another run of the clone, and does not hold the clone against one.
 */
function touchRunRecordDir(ctx: JigCtx): void {
  if ((ctx.env["CI"] ?? "") !== "") return;
  if (busyTtl(cfg(ctx, ctx.keys, "verify.busy_ttl", "30m")) <= 0) return;
  const dir = `${cloneRoot(ctx.root)}/.ai/runtime/verify`;
  if (ctx.env["JIG_VERIFY_BUSY_HELD"] === dir) return;
  vfs.makeDirs(dir);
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
  if (filesGiven) {
    if (full) throw die("verify: --files cannot be combined with --full");
    if (scope) throw die("verify: --files cannot be combined with --changed");
    if (base !== "") throw die("verify: --files cannot be combined with --base");
    const raw = filesStdin ? stripNewlines(await r.stdin()) : stripNewlines(filesArg.replaceAll(",", "\n"));
    named = namedFiles(ctx, raw);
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

  if (header !== "") say(header);

  // Where the project's commands run, decided once for every profile. A refusal means nothing was checked: exit 3.
  const env = resolveRunEnv(ctx);
  if (env.refusal !== "") {
    say(`verify: refused: ${env.refusal}`);
    return explain ? 1 : 3;
  }
  if (explain || env.path !== "") say(`verify: checks run in ${env.where}`);

  if (!explain) {
    touchRunRecordDir(ctx);
  } else {
    say("verify: plan only — no checks have run");
  }

  p.checkRequires();

  const tmpDir = ctx.env["TMPDIR"] !== undefined && ctx.env["TMPDIR"] !== "" ? (ctx.env["TMPDIR"] as string) : "/tmp";
  const compat = { ctx, pathFirst: env.path, runScript: r.runScript ?? runProfile, tmpDir, live: out };

  // The profiles this run will actually start, and the covers that hold between them.
  const runProfiles: string[] = [];
  for (const name of profilesWords) {
    const pdir = p.dir(installed, name);
    if (!vfs.isFile(`${pdir}/verify.sh`)) continue;
    if (explain && !p.supports(pdir, "explain")) continue;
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

    // A pure layer — it extends a profile and has no verify.sh of its own — runs nothing and says where its checks run.
    if (vfs.isFile(`${pdir}/profile.yaml`) && !vfs.isFile(`${pdir}/verify.sh`)) {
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

    if (!vfs.isFile(`${pdir}/verify.sh`)) {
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
    const result = await runProfileOf(compat, input);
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
      out.out(result.output);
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
