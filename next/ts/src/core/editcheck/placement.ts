// Where the project's checks run, as the edit hook needs to know it: the answer of `jig verify` itself (core/verify/runenv.ts
// `resolveRunEnv`), so that the hook never runs a host tool where verify would run it elsewhere or refuse. That answer may ask
// docker, which an edit cannot pay for every time, so it is kept for ten minutes in `.ai/runtime/check-on-edit-env`, one line:
// `<seconds since the epoch>\t<key>\t<silent: 0|1>\t<directory to put first on PATH>\t<prefix of the environment>`. The key
// is the project's root and the values of `run.exec` and `run.path`, so that a change of either is asked again at once.
// An edit never starts an environment: the prefix is started (verify's probe: it answers and sees this checkout) only when
// its shape can start nothing (core/editcheck/container.ts `startsNothing`); any other environment is silence, whatever its
// probe would say. Every question, the probe included, is cut off after PLACEMENT_ASK_SECONDS, the probe asked with the
// hook's own PATH, and an answer a cut-off question went into is silence, kept like any other: a hung docker daemon costs
// one edit a few seconds, not every edit the runtime's hook timeout.

import type { JigCtx } from "../context.ts";
import { paths } from "../os/paths.ts";
import { cfg } from "../storage/config.ts";
import { runtimeDir } from "../storage/checkout.ts";
import * as vfs from "../storage/verify-files.ts";
import { prefixWords, realRunEnvIo, resolveRunEnv } from "../verify/runenv.ts";
import { startsNothing } from "./container.ts";
import type { RunEnv, RunEnvIo } from "../verify/runenv.ts";

/** How long an answer of the resolver is reused. */
export const PLACEMENT_TTL_SECONDS = 600;

/** What the hook does about where the checks run: nothing at all (silent), or in `exec`, or on this machine with `path` first on PATH. */
export interface Placement {
  readonly silent: boolean;
  /** A directory to put first on PATH for every tool the hook starts (`run.path`, Herd); "" for none. */
  readonly path: string;
  /** The prefix of the environment the checks run in; absent on this machine. */
  readonly exec?: string;
}

/** How long one question of the resolver to the machine may take. */
export const PLACEMENT_ASK_SECONDS = 5;

/** The resolver's seam: `resolveRunEnv` through `io`, or a test's. */
export type Resolver = (ctx: JigCtx, io: RunEnvIo) => Promise<RunEnv>;

/**
 * `io` with its questions bounded at `seconds`, and whether one was cut off. The environment's prefix is started only where
 * it can start nothing, with `path` as its PATH; any other is answered without being started.
 */
export function boundedIo(io: RunEnvIo, seconds: number, path?: string): { readonly io: RunEnvIo; readonly cut: () => boolean } {
  let cut = false;
  const timeoutMs = seconds * 1000;
  const env = path === undefined ? {} : { PATH: path };
  return {
    io: {
      exec: async (cmd, args, opts = {}) => {
        const r = await io.exec(cmd, args, { ...opts, timeoutMs });
        if (r.timedOut === true) cut = true;
        return r;
      },
      environment: async (prefix, args, opts = {}) => {
        // Never started: such an environment is silence however its probe would answer (see the header).
        if (!startsNothing(prefix)) return { code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
        const r = await io.environment(prefix, args, { ...opts, env: { ...opts.env, ...env }, timeoutMs });
        if (r.timedOut === true) cut = true;
        return r;
      },
      onPath: io.onPath,
    },
    cut: () => cut,
  };
}

/** The file the answer is kept in. */
export function placementFile(ctx: Pick<JigCtx, "root">): string {
  return paths.join(runtimeDir(ctx), "check-on-edit-env");
}

/** The key of the answer: the root and the two settings that decide it. */
function keyOf(ctx: JigCtx): string {
  return [ctx.root, cfg(ctx, ctx.keys, "run.exec", "auto"), cfg(ctx, ctx.keys, "run.path", "auto")].join("|").replaceAll("\t", " ").replaceAll("\n", " ");
}

/** A value as one field of the kept line. */
function field(value: string): string {
  return value.replaceAll("\t", " ").replaceAll("\n", " ");
}

function keep(ctx: JigCtx, now: number, answer: Placement): void {
  vfs.makeDirs(runtimeDir(ctx));
  vfs.writeText(placementFile(ctx), `${now}\t${keyOf(ctx)}\t${answer.silent ? "1" : "0"}\t${field(answer.path)}\t${field(answer.exec ?? "")}\n`);
}

/** Keep silence from `now`: the environment did not answer a check. */
export function silencePlacement(ctx: JigCtx, now: number): void {
  keep(ctx, now, { silent: true, path: "" });
}

/**
 * Where the checks run: from the kept answer when it is under ten minutes old and has this key, else from the resolver, which
 * is then kept. Silent when verify would refuse, or would run them in an environment the hook does not start; the prefix of
 * one it does, or a path to put first on PATH, when verify would use them. A resolver that fails is silence; so is an answer
 * to which a question cut off at `askSeconds` led.
 */
export async function placementOf(ctx: JigCtx, now: number, resolve: Resolver = resolveRunEnv, io: RunEnvIo = realRunEnvIo(ctx), askSeconds: number = PLACEMENT_ASK_SECONDS): Promise<Placement> {
  const key = keyOf(ctx);
  for (const line of (vfs.readText(placementFile(ctx)) ?? "").split("\n")) {
    const f = line.split("\t");
    const at = Number(f[0]);
    if (f.length === 5 && f[1] === key && Number.isInteger(at) && now - at >= 0 && now - at < PLACEMENT_TTL_SECONDS) {
      const exec = f[4] ?? "";
      if (exec === "") return { silent: f[2] === "1", path: f[3] ?? "" };
      return startsNothing(prefixWords(exec)) ? { silent: false, path: "", exec } : { silent: true, path: "" };
    }
  }
  let answer: Placement;
  try {
    const bounded = boundedIo(io, askSeconds, ctx.env["PATH"]);
    const env = await resolve(ctx, bounded.io);
    const silent = bounded.cut() || env.refusal !== "" || (env.exec !== "" && !startsNothing(prefixWords(env.exec)));
    answer = silent ? { silent, path: "" } : env.exec === "" ? { silent, path: env.path } : { silent, path: "", exec: env.exec };
  } catch {
    return { silent: true, path: "" };
  }
  keep(ctx, now, answer);
  return answer;
}
