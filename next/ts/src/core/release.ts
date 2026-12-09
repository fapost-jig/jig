// The newest release jig knows of, kept in a record file (scripts/lib/common.sh: `jig_release_check_record`,
// `jig_machine_latest`, `jig_version_json`): the one writer of the record, for housekeeping's per-project file
// (.ai/runtime/latest-release) and for the machine's (`jig version --json`).

import type { Env } from "./clock.ts";
import { nowUtc } from "./clock.ts";
import type { Ctx } from "./context.ts";
import { checkNewestRelease } from "./doctor/doctor.ts";
import { ownPid } from "./exec.ts";
import { jsonQuote, jsonStrOrNull } from "./json.ts";
import { paths } from "./os/paths.ts";
import { globalSource } from "./storage/adapters.ts";
import { isFile, mkdirsOk, move, mtimeMs, readText, removeQuiet, writeOk } from "./storage/housekeeping.ts";
import { releaseVersion } from "./version.ts";

/** `_JIG_LATEST_FRESH_MIN`: how long an answer is kept, in minutes. */
const FRESH_MINUTES = 360;
/** `_JIG_LATEST_RETRY_MIN`: how long a failed check is kept, in minutes. */
const RETRY_MINUTES = 60;

/**
 * `jig_release_check_record <file>`: ask the global framework checkout's origin for the newest release and record the
 * answer in `file`: `latest=<X.Y.Z>` and `checked_at=<UTC time>`, or `failed` and `checked_at=` when the network did
 * not answer. False, writing nothing, only when there is no global framework checkout to ask or `file` cannot be
 * written; a failed check is a recorded answer, not a failure.
 */
export async function recordNewestRelease(ctx: Pick<Ctx, "exec" | "env" | "clock">, file: string): Promise<boolean> {
  const tmp = `${file}.tmp.${ownPid()}`;
  const root = globalSource(ctx.env);
  if (root === undefined) return false;
  const a = await checkNewestRelease(ctx, root);
  const now = nowUtc(ctx.clock);
  const body = a.code === 0 ? `latest=${a.tag.replace(/^v/, "")}\nchecked_at=${now}\n` : `failed\nchecked_at=${now}\n`;
  if (!writeOk(tmp, body)) return false;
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
