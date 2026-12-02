// What `jig verify` hands a profile, and how a profile is run (ADR-0013's scope protocol, schemas/profile.md).
//
// The contract is typed here: a profile is given its scope, the files, the base, what a run's CI answer is, the map's decisions,
// the checks another profile covers and the merged check table, and answers a status (0 pass, 1 fail, 2 skip, 3 incomplete, 128+N
// killed) and what it printed. Today every profile answers through the compatibility path: its `verify.sh` is run by `bash`,
// with the same `JIG_VERIFY_*` variables bash `jig verify` sets and unsets (the env contract) and the same files behind them.
// `profileModule(name)` is where a profile ported to TypeScript will register: it replaces only an unmodified stock profile —
// the project's copy of a profile it changed, or a profile of its own, is a `verify.sh` and always runs as one.

import type { JigCtx } from "../context.ts";
import { runProfile as realRunProfile } from "../exec.ts";
import type { ProfileScriptFn } from "../exec.ts";
import { GIT_LOCATION_ENV } from "../exec.ts";
import { paths } from "../os/paths.ts";
import * as vfs from "../storage/verify-files.ts";
import type { MergedRow } from "./profiles.ts";

/** The input of one profile: today's env contract, typed. */
export interface ProfileInput {
  readonly name: string;
  /** The profile's installed directory (`.ai/profiles/<name>`). */
  readonly dir: string;
  /** A plan: say what would run (`PLAN <profile>: <check>: ...`), run nothing. */
  readonly explain: boolean;
  /** A narrowed run: the files (repository-relative), the base the changes are measured from, and the run's answer for `verify.full_run`. */
  readonly scope: { readonly files: readonly string[]; readonly base: string; readonly fullRun: string } | undefined;
  /** The project map's decisions, `<path><TAB><decision>`: for the changed files, and for every file that could call a changed function. */
  readonly mapped: { readonly changed: readonly string[]; readonly all: readonly string[] } | undefined;
  /** `JIG_VERIFY_COVERED`: the checks another profile runs, `<check>=<profile>` words. */
  readonly covered: string;
  /** The merged check table; none for a profile without table rows. */
  readonly checks: readonly MergedRow[];
  /**
   * How its output reaches the caller: `merged` (both streams as one, in the order written: a narrowed run's), `separate` (kept
   * apart: a plan's stdout is the plan, its stderr passes through) or `live` (written as it is written, nothing kept: an unscoped run's).
   */
  readonly streams: "merged" | "separate" | "live";
}

/** The output of one profile: its status, what it wrote to stdout (both streams, merged, when the input said so) and to stderr. */
export interface ProfileResult {
  readonly code: number;
  readonly output: string;
  readonly errors: string;
  /** The output was handed over as it was written (`onOutput`), so the caller does not print it again. */
  readonly shown?: boolean;
}

export type ProfileModule = (input: ProfileInput) => Promise<ProfileResult>;

/**
 * The module of a profile written in TypeScript, or undefined. None is yet: all thirteen stock profiles (dart, dotnet, generic,
 * go, jvm, laravel, node, php, python, ruby, rust, shell, swift) fall through to the compatibility path. A module is looked up by
 * the profile's name and is used only for the stock profile as jig ships it — never for a project's own profile of that name
 * (the stack refuses one) and never for one the project edited, which the caller tells apart before asking.
 */
export function profileModule(_name: string): ProfileModule | undefined {
  return undefined;
}

export interface CompatRun {
  readonly ctx: JigCtx;
  /** The directory a `PATH` entry of `run.path` or Herd goes first in; "" for none. */
  readonly pathFirst: string;
  readonly runScript: ProfileScriptFn;
  /** Where the temporary files of a run are made (`TMPDIR`). */
  readonly tmpDir: string;
  /** The environment's prefix (`JIG_RUN_EXEC`), "" on the host; handed only to a profile that declares `environment`. */
  readonly runExec: string;
  /** The run's token (`JIG_VERIFY_RUN_TOKEN`), beside the prefix and nowhere else. */
  readonly token: string;
  /** What every process the run starts inherits: the records it holds (`JIG_VERIFY_BUSY_HELD`, `JIG_VERIFY_ENV_HELD`). */
  readonly inherited: Readonly<Record<string, string>>;
  /** A narrowed run's output, handed over as it is written. */
  readonly onOutput?: ((text: string) => void) | undefined;
}

function tab(rows: readonly MergedRow[]): string {
  return rows.map((r) => `${r.role}\t${r.field}\t${r.value}\n`).join("");
}

/**
 * The compatibility path: `bash <profile>/verify.sh` in the project root, with the variables the branch of the run sets and the
 * ones it clears, the files behind them made for this profile only and removed after it.
 */
export async function runCompat(run: CompatRun, input: ProfileInput): Promise<ProfileResult> {
  const { ctx } = run;
  const made: string[] = [];
  const make = (prefix: string, text: string): string => {
    const file = vfs.makeTempFile(run.tmpDir, prefix);
    if (file === undefined || !vfs.writeText(file, text)) throw new Error("verify: cannot create temporary file");
    made.push(file);
    return file;
  };
  try {
    // What every branch gives and takes away: the dispatcher's own exports, the run's, and no repository location from the caller.
    const env: Record<string, string | undefined> = {
      JIG_PROJECT: ctx.root,
      JIG_AI_DIR: ".ai",
      JIG_RUN_EXEC: run.runExec === "" ? undefined : run.runExec,
      JIG_VERIFY_RUN_TOKEN: run.runExec === "" || run.token === "" ? undefined : run.token,
      JIG_VERIFY_COVERED: input.covered === "" ? undefined : input.covered,
      JIG_VERIFY_CHECKS: undefined,
    };
    if (ctx.lib !== undefined) {
      env["JIG_LIB"] = ctx.lib;
      env["JIG_SELF"] = `${ctx.lib}/../jig`;
    }
    for (const name of GIT_LOCATION_ENV) env[name] = undefined;
    if (input.checks.length > 0) env["JIG_VERIFY_CHECKS"] = make("jig-verify-checks", tab(input.checks));
    const scoped = input.scope !== undefined;
    env["JIG_VERIFY_EXPLAIN"] = input.explain ? "1" : undefined;
    if (input.scope !== undefined) {
      env["JIG_VERIFY_SCOPE"] = "changed";
      env["JIG_VERIFY_FILES"] = make("jig-verify-files", input.scope.files.map((f) => `${f}\n`).join(""));
      env["JIG_VERIFY_BASE"] = input.scope.base;
      env["JIG_VERIFY_FULL_RUN"] = input.scope.fullRun;
    } else {
      for (const n of ["JIG_VERIFY_SCOPE", "JIG_VERIFY_FILES", "JIG_VERIFY_BASE", "JIG_VERIFY_FULL_RUN"]) env[n] = undefined;
    }
    if (input.mapped !== undefined && scoped) {
      env["JIG_VERIFY_MAPPED"] = make("jig-verify-map", input.mapped.changed.map((l) => `${l}\n`).join(""));
      env["JIG_VERIFY_MAPPED_ALL"] = make("jig-verify-mapall", input.mapped.all.map((l) => `${l}\n`).join(""));
    } else {
      env["JIG_VERIFY_MAPPED"] = undefined;
      env["JIG_VERIFY_MAPPED_ALL"] = undefined;
    }
    const base: Record<string, string | undefined> = { ...ctx.env, ...run.inherited };
    if (run.pathFirst !== "") base["PATH"] = `${run.pathFirst}${paths.delimiter}${ctx.env["PATH"] ?? ""}`;
    const mode = input.streams === "merged" ? "merge" : input.streams === "separate" ? "separate" : "live";
    const tee = mode === "merge" && run.onOutput !== undefined ? teeOf(run.onOutput) : undefined;
    const r = await run.runScript(`${input.dir}/verify.sh`, { cwd: ctx.root, baseEnv: base, env, mode, tmpDir: run.tmpDir, onOutput: tee?.chunk });
    tee?.end();
    return { code: r.code, output: r.stdout.toString("utf8"), errors: r.stderr.toString("utf8"), ...(tee !== undefined ? { shown: true } : {}) };
  } finally {
    for (const f of made) vfs.removeFile(f);
  }
}

/** Bytes as they come, handed on as text: a character cut between two reads waits for its other half. */
function teeOf(say: (text: string) => void): { chunk: (b: Buffer) => void; end: () => void } {
  let held = Buffer.alloc(0);
  return {
    chunk: (b) => {
      const all = held.length === 0 ? b : Buffer.concat([held, b]);
      let cut = all.length;
      // Back up over the bytes of a character not yet complete (at most three).
      for (let i = 1; i <= Math.min(3, all.length); i++) {
        const c = all[all.length - i] as number;
        if ((c & 0xc0) === 0x80) continue;
        const need = c >= 0xf0 ? 4 : c >= 0xe0 ? 3 : c >= 0xc0 ? 2 : 1;
        if (need > i) cut = all.length - i;
        break;
      }
      held = Buffer.from(all.subarray(cut));
      if (cut > 0) say(all.subarray(0, cut).toString("utf8"));
    },
    end: () => {
      if (held.length > 0) say(held.toString("utf8"));
      held = Buffer.alloc(0);
    },
  };
}

/** Run a profile: its module when it has one, else its `verify.sh`. */
export async function runProfileOf(run: CompatRun, input: ProfileInput): Promise<ProfileResult> {
  const module = profileModule(input.name);
  if (module !== undefined) return module(input);
  return runCompat(run, input);
}

export { realRunProfile };
