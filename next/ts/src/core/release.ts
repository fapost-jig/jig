// The newest release jig knows of, kept in a record file (scripts/lib/common.sh: `jig_release_check_record`,
// `jig_machine_latest`, `jig_version_json`): the one writer of the record, for housekeeping's per-project file
// (.ai/runtime/latest-release) and for the machine's (`jig version --json`).

import type { Env } from "./clock.ts";
import { nowUtc } from "./clock.ts";
import type { Ctx } from "./context.ts";
import { ownPid, text } from "./exec.ts";
import { batchSsh } from "./git/ssh.ts";
import { jsonQuote, jsonStrOrNull } from "./json.ts";
import { paths } from "./os/paths.ts";
import { globalSource } from "./storage/adapters.ts";
import { createExclusive, isFile, mkdirsOk, move, mtimeMs, readText, removeQuiet, writeOk } from "./storage/housekeeping.ts";
import { releaseVersion } from "./version.ts";

/** `_JIG_RELEASE_CHECK_TIMEOUT`: how long the newest-release check waits for origin, in seconds. */
export const RELEASE_CHECK_TIMEOUT = 5;

/** `jig_newest_release`: the newest release tag among `git ls-remote --tags` lines, the first of equals. */
export function newestRelease(lsRemote: string): string | undefined {
  let best: string | undefined;
  let bestV = "";
  for (const line of lsRemote.split("\n")) {
    if (line === "") continue;
    let tag = line.slice(line.lastIndexOf("refs/tags/") < 0 ? 0 : line.lastIndexOf("refs/tags/") + "refs/tags/".length);
    if (tag.endsWith("^{}")) tag = tag.slice(0, -3);
    const v = releaseVersion(tag);
    if (v === undefined) continue;
    if (best === undefined || newer(v, bestV)) {
      best = tag;
      bestV = v;
    }
  }
  return best;
}

/** `jig_version_newer` on two release numbers. */
function newer(a: string, b: string): boolean {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] as number) !== (pb[i] as number)) return (pa[i] as number) > (pb[i] as number);
  }
  return false;
}

/**
 * `jig_check_newest_release <root>`: the newest release tag at the checkout's origin, or why there is no answer — 1 no
 * origin remote, 2 `git ls-remote` failed, 3 origin did not answer in time, 4 no release tag.
 */
export async function checkNewestRelease(ctx: Pick<Ctx, "exec" | "env">, root: string): Promise<{ code: 0 | 1 | 2 | 3 | 4; tag: string }> {
  try {
    const origin = await ctx.exec("git", ["-C", root, "remote", "get-url", "origin"]);
    if (origin.code !== 0) return { code: 1, tag: "" };
  } catch {
    return { code: 1, tag: "" };
  }
  const ssh = await batchSsh(ctx, root);
  let r;
  try {
    r = await ctx.exec("git", ["-C", root, "ls-remote", "--tags", "origin"], {
      env: { GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: ssh },
      timeoutMs: RELEASE_CHECK_TIMEOUT * 1000,
    });
  } catch {
    return { code: 2, tag: "" };
  }
  if (r.timedOut === true) return { code: 3, tag: "" };
  if (r.code !== 0) return { code: 2, tag: "" };
  const best = newestRelease(text(r.stdout));
  return best === undefined ? { code: 4, tag: "" } : { code: 0, tag: best };
}

/** `_JIG_LATEST_FRESH_MIN`: how long an answer is kept, in minutes. */
const FRESH_MINUTES = 360;
/** `_JIG_LATEST_RETRY_MIN`: how long a failed check is kept, in minutes. */
const RETRY_MINUTES = 60;

/**
 * `jig_release_check_record <file>`: ask the global framework checkout's origin for the newest release and record the
 * answer in `file`: `latest=<X.Y.Z>` and `checked_at=<UTC time>`, or `failed` and `checked_at=` when the network did
 * not answer. False, writing nothing, only when there is no global framework checkout to ask or `file` cannot be
 * written; a failed check is a recorded answer, not a failure. The temporary file is created exclusively and removed only
 * when this call created it: a file already at that name is somebody else's and is neither overwritten nor deleted.
 */
export async function recordNewestRelease(ctx: Pick<Ctx, "exec" | "env" | "clock">, file: string): Promise<boolean> {
  const tmp = `${file}.tmp.${ownPid()}`;
  const root = globalSource(ctx.env);
  if (root === undefined) return false;
  const a = await checkNewestRelease(ctx, root);
  const now = nowUtc(ctx.clock);
  const body = a.code === 0 ? `latest=${a.tag.replace(/^v/, "")}\nchecked_at=${now}\n` : `failed\nchecked_at=${now}\n`;
  if (!createExclusive(tmp)) return false;
  if (!writeOk(tmp, body)) {
    removeQuiet(tmp);
    return false;
  }
  try {
    move(tmp, file);
  } catch {
    removeQuiet(tmp);
    return false;
  }
  return true;
}

/** `jig_machine_latest_file`: `<cache dir>/jig/latest-release`, the cache dir being $XDG_CACHE_HOME, else $HOME/.cache; none without a home. */
function machineLatestFile(env: Env): string | undefined {
  const xdg = env["XDG_CACHE_HOME"] ?? "";
  if (xdg !== "") return paths.join(paths.fromOs(xdg), "jig", "latest-release");
  const home = env["HOME"] ?? "";
  if (home !== "") return paths.join(paths.fromOs(home), ".cache", "jig", "latest-release");
  return undefined;
}

/** `grep -q '^latest='` over the record. */
function hasLatest(text: string): boolean {
  return text.split("\n").some((l) => l.startsWith("latest="));
}

/**
 * `jig_machine_latest`: the newest release (`X.Y.Z`) and when it was asked (UTC), from the machine's record, asking the
 * network first when the record is missing or older than it may be (by the file's age on the real clock, never a parsed
 * time). Both empty when nothing is known: no cache dir, no global checkout, or the last check failed. Never fails.
 */
export async function machineLatest(ctx: Pick<Ctx, "exec" | "env" | "clock">): Promise<{ latest: string; at: string }> {
  const none = { latest: "", at: "" };
  const file = machineLatestFile(ctx.env);
  if (file === undefined) return none;
  let stale = true;
  if (isFile(file)) {
    const minutes = hasLatest(readText(file) ?? "") ? FRESH_MINUTES : RETRY_MINUTES;
    const m = mtimeMs(file);
    if (m !== undefined && Date.now() - m < minutes * 60_000) stale = false;
  }
  if (stale) {
    if (!mkdirsOk(paths.dirname(file))) return none;
    await recordNewestRelease(ctx, file);
  }
  if (!isFile(file)) return none;
  let latest = "";
  let at = "";
  const body = readText(file) ?? "";
  for (const line of body.split("\n")) {
    if (line.startsWith("latest=")) latest = line.slice(7);
    else if (line.startsWith("checked_at=")) at = line.slice(11);
  }
  if (releaseVersion(`v${latest}`) === undefined) latest = "";
  return { latest, at };
}

/** `jig_version_json <installed>`: `{"installed", "latest", "checked_at"}` (schemas/json.md). */
export async function versionJson(ctx: Pick<Ctx, "exec" | "env" | "clock">, installed: string): Promise<string> {
  const { latest, at } = await machineLatest(ctx);
  return `{"installed":${jsonQuote(installed)},"latest":${jsonStrOrNull(latest)},"checked_at":${jsonStrOrNull(at)}}\n`;
}
