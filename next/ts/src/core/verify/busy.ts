// One run per clone, and one per shared environment (scripts/lib/verify.sh "one run per clone", common.sh jig_verify_busy_*). A
// `jig verify` holds a record in the clone's main checkout (`.ai/runtime/verify/busy/run`) while it runs, and waits while a live
// run of another checkout holds it: eight full sets at once on one machine took forty minutes each, serially they take six. When
// the checks run in a container other clones can share (a `docker exec` prefix), the container's record in the machine's cache
// directory is held too, always after the clone's. Nothing here fails `jig verify`: a record that cannot be taken is a missed
// serialisation, and the run goes on.
//
// One kind of run goes beside a run of another checkout instead of waiting: one that names only test files, where the person turned
// `verify.test_files_skip_wait` on. It takes no record of the clone and marks its step (core/runsteps.ts) instead; a run that takes
// the record waits until no marked run is left in its own checkout. Each side writes its claim before it reads the other's, so two
// runs in one folder cannot miss each other.
//
// The record is the one bash writes and reads (`checkout:`, `pid:`, `ttl:`, `since:` lines; `tests:` lines from
// counts.ts and `by:` from tests/run.sh may follow; the exclusive create of `busy/run` is the claim,
// adr-20261023-a-claim-is-an-exclusive-create), so a bash run and a TypeScript run queue on each other, and `jig upgrade` reads it. A
// run keeps its record fresh while it lives (busyKeep): a reader judges a record by its mtime against the ttl, and a run
// of twenty hours must not lose the clone after thirty minutes. The timer lives in this process, so it dies with it.

import type { JigCtx } from "../context.ts";
import { ownPid, pidAlive, waitSeconds } from "../exec.ts";
import { physicalDir } from "../storage/owntree.ts";
import { cloneRoot } from "../storage/revision.ts";
import { cfg } from "../storage/config.ts";
import * as vfs from "../storage/verify-files.ts";

/** `jig_duration_seconds` as `jig_verify_busy_ttl` uses it: `7d`, `12h`, `30m`, `20s`, a bare number is days; 1800 for anything else. */
export function busyTtl(raw: string): number {
  const m = /^([0-9]+)([dhms]?)$/.exec(raw);
  if (m === null) return 1800;
  const n = Number(m[1]);
  const unit = m[2] as string;
  return unit === "h" ? n * 3600 : unit === "m" ? n * 60 : unit === "s" ? n : n * 86400;
}

/** `jig_checkout_ago`: `42s`, `5m`, `2h`. */
export function ago(s: number): string {
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h`;
}

/** `_jig_verify_busy_value`: the first `<key>: <value>` line of a record; undefined when there is none. */
export function busyValue(file: string, key: string): string | undefined {
  const t = vfs.readText(file);
  if (t === undefined) return undefined;
  for (const raw of t.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (line.startsWith(`${key}: `)) return line.slice(key.length + 2);
  }
  return undefined;
}

/** What the run reads the clock, a pid and the waiting through: real by default, pinned in tests. */
export interface BusyIo {
  /** Seconds since the epoch, by the real clock: a record's age is measured against a file's mtime. */
  readonly now: () => number;
  readonly pid: number;
  readonly alive: (pid: number) => boolean;
  readonly sleep: (seconds: number) => Promise<void>;
  /** Call `fn` every `seconds` until the answer is called; the timer never keeps the process alive. */
  readonly every: (seconds: number, fn: () => void) => () => void;
}

export const realBusyIo: BusyIo = {
  now: () => Math.floor(Date.now() / 1000),
  pid: ownPid(),
  alive: pidAlive,
  sleep: waitSeconds,
  every: (s, fn) => {
    const t = setInterval(fn, s * 1000);
    t.unref();
    return () => clearInterval(t);
  },
};

/**
 * `jig_verify_busy_holder`: [age in seconds, checkout] when a live run holds the record; undefined when none does. Live is judged by
 * the mtime against the ttl, which the holder refreshes, and by its pid; the age said is from the record's `since:` when it has one.
 */
export function busyHolder(io: BusyIo, dir: string, ttl0: number): readonly [number, string] | undefined {
  const file = `${dir}/busy/run`;
  if (!vfs.isFile(file)) return undefined;
  const ms = vfs.mtimeMs(file);
  if (ms === undefined) return undefined;
  const mtime = Math.floor(ms / 1000);
  const now = io.now();
  const age = now < mtime ? 0 : now - mtime;
  let ttl = ttl0;
  const own = busyValue(file, "ttl");
  if (own !== undefined && /^[0-9]+$/.test(own)) ttl = Number(own);
  if (age > ttl) return undefined;
  const pid = busyValue(file, "pid");
  if (pid !== undefined && /^[0-9]+$/.test(pid)) {
    if (Number(pid) === io.pid) return undefined;
    if (!io.alive(Number(pid))) return undefined;
  }
  const since = busyValue(file, "since");
  const started = since !== undefined && /^[0-9]+$/.test(since) && Number(since) <= now ? now - Number(since) : age;
  const checkout = busyValue(file, "checkout") ?? "";
  return [started, checkout === "" ? "another checkout" : checkout];
}

/** `_verify_busy_claim`: take the record, or fail. */
export function busyClaim(io: BusyIo, root: string, dir: string, ttl: number): boolean {
  if (!vfs.makeDirs(`${dir}/busy`)) return false;
  const file = `${dir}/busy/run`;
  if (!vfs.createExclusive(file)) return false;
  if (!vfs.writeText(file, `checkout: ${root}\npid: ${io.pid}\nttl: ${ttl}\nsince: ${io.now()}\n`)) {
    vfs.removeFile(file);
    vfs.removeEmptyDir(`${dir}/busy`);
    return false;
  }
  return true;
}

/** `_verify_busy_refresh`: set the record's mtime to now, only while its pid is this run's; a record another run took is not ours. */
export function busyRefresh(io: BusyIo, dir: string): void {
  if (dir === "") return;
  const file = `${dir}/busy/run`;
  if (busyValue(file, "pid") !== String(io.pid)) return;
  vfs.touchExisting(file);
}

/** How often a holder refreshes: three times within its ttl, and at least once a minute. */
export function keepInterval(ttl: number): number {
  return Math.max(1, Math.min(60, Math.floor(ttl / 3)));
}

/** `jig_machine_cache_dir`: `$XDG_CACHE_HOME`, else `$HOME/.cache`; undefined without a home. */
function cacheDir(ctx: JigCtx): string | undefined {
  const xdg = ctx.env["XDG_CACHE_HOME"] ?? "";
  if (xdg !== "") return xdg;
  const home = ctx.env["HOME"] ?? "";
  return home === "" ? undefined : `${home}/.cache`;
}

/** `_verify_env_dir`: where the record of a shared environment lives; undefined without a cache directory. */
export function envDir(ctx: JigCtx, key: string): string | undefined {
  const base = cacheDir(ctx);
  if (base === undefined) return undefined;
  const safe = key.replace(/[^A-Za-z0-9._-]/g, "_");
  if (safe === "" || safe === "." || safe === "..") return undefined;
  return `${base}/jig/verify-env/${safe}`;
}

/** `_verify_env_dir_is`: exactly what envDir builds. */
function isEnvDir(ctx: JigCtx, dir: string): boolean {
  const base = cacheDir(ctx);
  if (base === undefined) return false;
  const prefix = `${base}/jig/verify-env/`;
  if (!dir.startsWith(prefix)) return false;
  const key = dir.slice(prefix.length);
  return !(key === "" || key === "." || key === ".." || key.includes("/") || /[^A-Za-z0-9._-]/.test(key));
}

/**
 * `_verify_busy_release`: give the record back. With `own` (a run's release at exit) only when its pid is this run's. One named
 * file removed, then the directory if it is empty; the path is checked to be the one this code builds before anything goes.
 */
export function busyRelease(io: BusyIo, ctx: JigCtx, dir: string, own: boolean): void {
  if (dir === "") return;
  if (!dir.endsWith("/.ai/runtime/verify") && !isEnvDir(ctx, dir)) return;
  if (own && busyValue(`${dir}/busy/run`, "pid") !== String(io.pid)) return;
  vfs.removeFile(`${dir}/busy/run`);
  vfs.removeEmptyDir(`${dir}/busy`);
}

/** How a run shows itself among the marked runs of its checkout (core/runsteps.ts). */
export interface Marks {
  /** Marks this run as one that did not wait, false where that cannot be written; undefined for a run that may not skip. */
  readonly mark: (() => boolean) | undefined;
  readonly unmark: () => void;
  /** Whether a marked run of another process goes on in this checkout, believed for `ttl` seconds. */
  readonly otherHere: (ttl: number) => boolean;
}

/** Whether the person's own settings let a run of test files alone skip the wait; only the word `true` does. */
export function skipKeyOn(ctx: JigCtx): boolean {
  return cfg(ctx, ctx.keys, "verify.test_files_skip_wait", "false") === "true";
}

/** Whether the holder's `checkout` is named and is another folder than this run's: only such a run may be gone beside. */
function elsewhere(ctx: JigCtx, checkout: string): boolean {
  return checkout !== "another checkout" && (physicalDir(checkout) ?? checkout) !== (physicalDir(ctx.root) ?? ctx.root);
}

/** Marks the run, then looks again: true when it still may go beside the holder; else the mark is taken back. */
function skipBeside(io: BusyIo, ctx: JigCtx, dir: string, ttl: number, checkout: string, marks: Marks): boolean {
  if (marks.mark === undefined || !elsewhere(ctx, checkout) || marks.otherHere(ttl) || !marks.mark()) return false;
  const again = busyHolder(io, dir, ttl);
  if (again !== undefined && elsewhere(ctx, again[1]) && !marks.otherHere(ttl)) return true;
  marks.unmark();
  return false;
}

/** With the clone's record taken, waits until no marked run is left in this checkout. */
async function waitForMarks(io: BusyIo, ctx: JigCtx, out: BusyOut, dir: string, ttl: number, marks: Marks): Promise<void> {
  let waited = 0;
  while (marks.otherHere(ttl)) {
    out.onWait?.(ctx.root);
    if (waited === 0) out.info("verify: a run that skipped the queue still goes on in this checkout; waiting for it");
    else if (waited % 60 === 0) out.info(`verify: still waiting (${ago(waited)})`);
    await io.sleep(2);
    waited += 2;
    busyRefresh(io, dir);
  }
  if (waited > 0) out.say(`verify: waited ${ago(waited)} for the run in ${ctx.root}`);
}

/** Where a run's report line and its notes go: the report to stdout, the waiting to stderr. */
export interface BusyOut {
  readonly say: (line: string) => void;
  readonly info: (line: string) => void;
  /** The run waits for the one in `checkout`. */
  readonly onWait?: ((checkout: string) => void) | undefined;
}

/**
 * `_verify_busy_wait`: take the record in `dir`, waiting while a live run holds it. `label` is "" for the clone's own record and
 * the key for the environment's. True when the record is ours, false when it could not be taken and the run goes on without it.
 * With `marks` that can be set, "skipped" when the run goes beside a holder of another checkout instead.
 */
export async function busyWait(io: BusyIo, ctx: JigCtx, out: BusyOut, dir: string, ttl: number, label: string, marks?: Marks): Promise<boolean | "skipped"> {
  let waited = 0;
  let announced = false;
  let said = 0;
  let futile = 0;
  let checkout = "";
  for (;;) {
    if (busyClaim(io, ctx.root, dir, ttl)) {
      if (waited > 0) {
        out.say(label !== "" ? `verify: waited ${ago(waited)} for the run in ${checkout} (environment ${label})` : `verify: waited ${ago(waited)} for the run in ${checkout}`);
      }
      return true;
    }
    const holder = busyHolder(io, dir, ttl);
    if (holder === undefined) {
      busyRelease(io, ctx, dir, false);
      futile++;
      if (futile >= 5) {
        out.info(`verify: cannot take the run record in ${dir}; running without it`);
        return false;
      }
      continue;
    }
    futile = 0;
    checkout = holder[1];
    if (marks !== undefined && skipBeside(io, ctx, dir, ttl, checkout, marks)) {
      out.say(`verify: only test files are named, so this run does not wait for the one in ${checkout} (verify.test_files_skip_wait)`);
      return "skipped";
    }
    out.onWait?.(checkout);
    if (!announced) {
      announced = true;
      out.info(
        label !== ""
          ? `verify: another run holds the environment ${label} (in ${checkout}, started ${ago(holder[0])} ago); waiting for it`
          : `verify: another run holds this clone (in ${checkout}, started ${ago(holder[0])} ago); waiting for it`,
      );
      out.info("  two sets at once make both slower than running them in turn; set verify.busy_ttl: 0 in .ai/config.local.yaml never to wait");
    } else if (waited - said >= 60) {
      said = waited;
      out.info(`verify: still waiting (${ago(waited)})`);
    }
    await io.sleep(2);
    waited += 2;
  }
}

/** The records a run holds, to give back at its end; and what its children are told it holds. */
export interface Held {
  clone: string;
  env: string;
  /** Stops refreshing the records held; set while a refresh runs. */
  keep?: (() => void) | undefined;
  /** The run went beside the one that holds the clone. */
  skipped?: boolean | undefined;
}

/**
 * `_verify_busy_acquire`: hold the clone for this run, waiting while another has it, then the environment the checks run in when
 * other clones share it (`key`, runenv's sharedKey; "" for none). Off under CI and with `verify.busy_ttl: 0`. `held` gets what is
 * now this run's; the variables it returns are what every process this run starts inherits, so a run nested in it does not wait
 * for itself. What is held is refreshed from here on, until `held.keep` is called (the run's release).
 */
export async function busyAcquire(io: BusyIo, ctx: JigCtx, out: BusyOut, key: string, held: Held, marks?: Marks): Promise<Record<string, string>> {
  const exported = await acquire(io, ctx, out, key, held, marks);
  if (held.keep === undefined && (held.clone !== "" || held.env !== "")) {
    const ttl = busyTtl(cfg(ctx, ctx.keys, "verify.busy_ttl", "30m"));
    held.keep = io.every(keepInterval(ttl), () => {
      busyRefresh(io, held.clone);
      busyRefresh(io, held.env);
    });
  }
  return exported;
}

async function acquire(io: BusyIo, ctx: JigCtx, out: BusyOut, key: string, held: Held, marks: Marks | undefined): Promise<Record<string, string>> {
  const exported: Record<string, string> = {};
  if ((ctx.env["CI"] ?? "") !== "") return exported;
  const ttl = busyTtl(cfg(ctx, ctx.keys, "verify.busy_ttl", "30m"));
  if (ttl <= 0) return exported;
  const dir = `${cloneRoot(ctx.root)}/.ai/runtime/verify`;
  if (ctx.env["JIG_VERIFY_BUSY_HELD"] !== dir) {
    if (vfs.makeDirs(dir)) {
      const got = await busyWait(io, ctx, out, dir, ttl, "", marks);
      if (got === "skipped") {
        // The run above answers for the clone's record, as far as what this one starts is concerned.
        held.skipped = true;
        exported["JIG_VERIFY_BUSY_HELD"] = dir;
      } else if (got) {
        held.clone = dir;
        exported["JIG_VERIFY_BUSY_HELD"] = dir;
        // Before the container's record, which the marked run may be waiting for; refreshed here, as `held.keep` is not yet.
        if (marks !== undefined) await waitForMarks(io, ctx, out, dir, ttl, marks);
      }
    }
  }
  if (key === "") return exported;
  const edir = envDir(ctx, key);
  if (edir === undefined) return exported;
  if (ctx.env["JIG_VERIFY_ENV_HELD"] === edir) return exported;
  if (!vfs.makeDirs(edir)) return exported;
  if ((await busyWait(io, ctx, out, edir, ttl, key)) === true) {
    held.env = edir;
    exported["JIG_VERIFY_ENV_HELD"] = edir;
  }
  return exported;
}
