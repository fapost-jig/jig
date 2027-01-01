// What a value may be for a local key: `jig_config_value_problem` and the checks it shares with the readers
// (`_cfg_agent_git_level`, `_cfg_minutes`, `_cfg_parallel`, `_cfg_route_depth`, `_cfg_release_merge`,
// `_cfg_upgrade_merge`, `_cfg_chat_id`) in scripts/lib/config.sh. Each `case` pattern is ported as it is written there, so a
// value `jig config set` takes is one bash accepts too: the number of `?` in a pattern is a length, `${value%d}` takes off
// ONE trailing character, and `[[:space:]]` is the six blanks of the C locale.

import { RUNNERS, isRunner } from "./registry.ts";

const BLANK = " \t\n\v\f\r";
const isDigits = (s: string): boolean => /^[0-9]*$/.test(s);

const hasBlankEnd = (s: string): boolean => s !== "" && (BLANK.includes(s[0] as string) || BLANK.includes(s[s.length - 1] as string));

/** `_cfg_agent_git_level`. */
export function agentGitLevel(v: string): boolean {
  return v === "none" || v === "commit" || v === "push" || v === "pr" || v === "merge";
}

/** `_cfg_minutes`: digits only, at most four of them. */
export function minutes(v: string): boolean {
  return v !== "" && isDigits(v) && v.length < 5;
}

/** `_cfg_parallel`: digits only, 1 to 16 (at most two characters, so `010` is refused). */
export function parallel(v: string): boolean {
  if (v === "" || !isDigits(v) || v.length >= 3) return false;
  const n = Number(v);
  return n >= 1 && n <= 16;
}

/** The most last steps `jig monitor` is asked for: its screen does not scroll, and no usual window holds more. */
export const MOST_STEPS = 50;

/** `monitor.steps` and `jig monitor --steps`: digits only, 1 to `MOST_STEPS`. */
export function steps(v: string): boolean {
  return minutes(v) && Number(v) >= 1 && Number(v) <= MOST_STEPS;
}

/** `_cfg_chat_id`: digits (a leading `-` for a group), or `@name`. */
export function chatId(v: string): boolean {
  if (v.startsWith("@")) {
    const rest = v.slice(1);
    return rest !== "" && /^[A-Za-z0-9_]*$/.test(rest);
  }
  if (v.startsWith("-")) {
    const rest = v.slice(1);
    return rest !== "" && isDigits(rest);
  }
  return v !== "" && isDigits(v);
}

/** `${value%[dhms]}`: one trailing d, h, m or s taken off. */
function stripUnit(v: string): string {
  return /[dhms]$/.test(v) ? v.slice(0, -1) : v;
}

/** The test every duration shares: `'' | *[!0-9]* | ?????????*` is a refusal (nine characters or more). */
function wholeNumber(n: string): boolean {
  return n !== "" && isDigits(n) && n.length < 9;
}

/**
 * `jig_config_value_problem <key> <value>`: why `value` cannot be set for the local key `key`, or undefined when it can.
 * `aiDir` is `JIG_AI_DIR` (`.ai`), named in the refusal of a Telegram token.
 */
export function configValueProblem(key: string, value: string, aiDir = ".ai"): string | undefined {
  if (value === "") return "an empty value; leave the key out to use the default";
  if (value.includes("\n") || value.includes("\r")) return "a line break";
  if (value.includes("#")) return "a '#', which the file reads as the start of a comment";
  if (hasBlankEnd(value)) return "leading or trailing blanks";
  switch (key) {
    case "housekeeping.cadence":
      return wholeNumber(value.endsWith("d") ? value.slice(0, -1) : value) ? undefined : "not a whole number of days (e.g. 1d, 3d)";
    case "housekeeping.trash_ttl":
    case "housekeeping.extract_ttl":
    case "housekeeping.abandoned_ttl":
    case "housekeeping.stale_after":
    case "git.staging_stale_after":
    case "checkout.busy_ttl":
    case "verify.busy_ttl":
    case "worktree.setup_timeout":
    case "hooks.timeout":
      return wholeNumber(stripUnit(value)) ? undefined : "not a duration (e.g. 7d, 12h, 30m, 90s)";
    case "housekeeping.fetch":
    case "git.delete_merged_branches":
    case "autopilot.unattended":
    case "verify.test_files_skip_wait":
    case "notify.autopilot":
    case "notify.interactive":
      return value === "true" || value === "false" ? undefined : "not true or false";
    case "agent.git":
    case "autopilot.git":
    case "agent.git_staging":
      return agentGitLevel(value) ? undefined : "not a level: none, commit, push, pr or merge";
    case "agent.ci_timeout":
      return minutes(value) ? undefined : "not a whole number of minutes (0 to 9999)";
    case "monitor.steps":
      return steps(value) ? undefined : `not a whole number of steps (1 to ${MOST_STEPS})`;
    case "autopilot.parallel":
      return parallel(value) ? undefined : "not a whole number of tasks (1 to 16)";
    case "autopilot.runner":
      return isRunner(value) ? undefined : `not a runner: ${RUNNERS.join(" or ")}`;
    case "route.depth":
      return value === "full" || value === "lean" ? undefined : "not a depth: full or lean";
    case "release.merge":
    case "upgrade.merge":
      return value === "agent" || value === "human" ? undefined : "not agent or human";
    case "run.exec":
      return /["'`$\\]/.test(value)
        ? "a quote, $, backtick or backslash; write the command prefix as plain words (e.g. docker compose exec -T app)"
        : undefined;
    case "run.path":
      return value === "auto" || value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value) ? undefined : "not auto or an absolute path of a folder";
    case "git.worktree_root":
      return value.startsWith('"') || value.startsWith("'") ? "quoted; write the path without quotes" : undefined;
    case "executor.implement_runtime":
    case "executor.review_runtime":
      return value === "claude" || value === "codex" ? undefined : "not a runtime: claude or codex";
    case "claude.implement_model":
    case "claude.review_model":
    case "codex.implement_model":
    case "codex.review_model":
    case "executor.implement_model":
    case "executor.review_model":
      return undefined;
    case "github.account":
      return value.startsWith("-") || value.endsWith("-") || value.includes("--") || /[^A-Za-z0-9_-]/.test(value) || value.length >= 40
        ? "not a GitHub login: letters, digits and single hyphens, as gh auth status names it"
        : undefined;
    case "notify.telegram.chat_id":
      return chatId(value) ? undefined : "not a chat id: digits (a group starts with -), or @name";
    case "notify.telegram.token":
      return `a bot token is never set on a command line, where ps, the shell history and the transcript keep it; run ${aiDir}/scripts/jig notify setup in your own terminal, or write the line notify.telegram.token: <token> into ${aiDir}/config.local.yaml yourself`;
    default:
      return "not a local key";
  }
}
