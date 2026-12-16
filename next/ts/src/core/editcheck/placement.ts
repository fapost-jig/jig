// Where the project's checks run, as the edit hook needs to know it: the answer of `jig verify` itself (core/verify/runenv.ts
// `resolveRunEnv`), so that the hook never runs a host tool where verify would run it elsewhere or refuse. That answer may ask
// docker, which an edit cannot pay for every time, so it is kept for ten minutes in `.ai/runtime/check-on-edit-env`, one line:
// `<seconds since the epoch>\t<key>\t<silent: 0|1>\t<directory to put first on PATH>`. The key is the project's root and the
// values of `run.exec` and `run.path`, so that a change of either is asked again at once. The environment's prefix is never
// started from here: the resolver starts it only to probe an environment it has already chosen, and any environment is silence
// for the hook whatever the probe would say, while a prefix that is a wrapper script could outlive any time limit put on it.
// docker's own questions are cut off after PLACEMENT_ASK_SECONDS, and an answer a cut-off question went into is silence, kept
// like any other: a hung docker daemon costs one edit a few seconds, not every edit the runtime's hook timeout.

import type { JigCtx } from "../context.ts";
import { paths } from "../os/paths.ts";
import { cfg } from "../storage/config.ts";
import { runtimeDir } from "../storage/checkout.ts";
import * as vfs from "../storage/verify-files.ts";
import { realRunEnvIo, resolveRunEnv } from "../verify/runenv.ts";
import type { RunEnv, RunEnvIo } from "../verify/runenv.ts";

/** How long an answer of the resolver is reused. */
export const PLACEMENT_TTL_SECONDS = 600;

/** What the hook does about where the checks run: nothing at all (silent), or on this machine with `path` first on PATH. */
export interface Placement {
  readonly silent: boolean;
  /** A directory to put first on PATH for every tool the hook starts (`run.path`, Herd); "" for none. */
  readonly path: string;
}

/** How long one question of the resolver to the machine may take. */
export const PLACEMENT_ASK_SECONDS = 5;

/** The resolver's seam: `resolveRunEnv` through `io`, or a test's. */
export type Resolver = (ctx: JigCtx, io: RunEnvIo) => Promise<RunEnv>;

/** `io` with docker's questions bounded at `seconds` and the environment's prefix never started, and whether a question was cut off. */
export function boundedIo(io: RunEnvIo, seconds: number): { readonly io: RunEnvIo; readonly cut: () => boolean } {
  let cut = false;
  const timeoutMs = seconds * 1000;
  return {
    io: {
      exec: async (cmd, args, opts = {}) => {
        const r = await io.exec(cmd, args, { ...opts, timeoutMs });
        if (r.timedOut === true) cut = true;
        return r;
      },
      // Never started: an environment is silence however its probe would answer (see the header).
      environment: async () => ({ code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }),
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

/**
 * Where the checks run: from the kept answer when it is under ten minutes old and has this key, else from the resolver, which
 * is then kept. Silent when verify would run the checks in an environment (a prefix) or refuse; a path to put first on PATH when
 * verify would. A resolver that fails is silence; so is an answer to which a question cut off at `askSeconds` led.
 */
export async function placementOf(ctx: JigCtx, now: number, resolve: Resolver = resolveRunEnv, io: RunEnvIo = realRunEnvIo(ctx), askSeconds: number = PLACEMENT_ASK_SECONDS): Promise<Placement> {
  const key = keyOf(ctx);
  const file = placementFile(ctx);
  for (const line of (vfs.readText(file) ?? "").split("\n")) {
    const f = line.split("\t");
    const at = Number(f[0]);
    if (f.length === 4 && f[1] === key && Number.isInteger(at) && now - at >= 0 && now - at < PLACEMENT_TTL_SECONDS) {
      return { silent: f[2] === "1", path: f[3] ?? "" };
    }
  }
  let answer: Placement;
  try {
    const bounded = boundedIo(io, askSeconds);
    const env = await resolve(ctx, bounded.io);
    const silent = bounded.cut() || env.refusal !== "" || env.exec !== "";
    answer = { silent, path: silent ? "" : env.path };
  } catch {
    return { silent: true, path: "" };
  }
  vfs.makeDirs(runtimeDir(ctx));
  vfs.writeText(file, `${now}\t${key}\t${answer.silent ? "1" : "0"}\t${answer.path.replaceAll("\t", " ").replaceAll("\n", " ")}\n`);
  return answer;
}
