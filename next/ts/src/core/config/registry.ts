// The key registry of `jig config`: one row per key Jig reads, and the two lists that say which file answers for it.
//
// A copy of `jig_config_key_rows`, `JIG_CFG_LOCAL_KEYS` and `JIG_CFG_LOCAL_ONLY_KEYS` in scripts/lib/config.sh, in the same
// order (the order `jig config keys` lists them in). The registry is where the port gets the lists: no file is read for
// them. The rollback proof (rollback/rollback.test.ts) compares what `config keys --json` prints of them with 0.51.2's answer.

export interface KeyRow {
  readonly key: string;
  /** The default as a person writes it in the file; empty for a key that is off until set. */
  readonly default: string;
  /** `boolean`, `choice`, `duration`, `number`, `text` or `list`. */
  readonly kind: string;
  /** The values of a boolean or a choice; empty otherwise. */
  readonly allowed: readonly string[];
  readonly description: string;
}

function row(key: string, def: string, kind: string, allowed: string, description: string): KeyRow {
  return { key, default: def, kind, allowed: allowed === "" ? [] : allowed.split(","), description };
}

/** Where a run of a set can go: the values of `autopilot.runner`; the first is the default. */
export const RUNNERS = ["subagent", "session"] as const;

export type Runner = (typeof RUNNERS)[number];

/** The runner of a setting that is unset. */
export const DEFAULT_RUNNER: Runner = RUNNERS[0];

export const KEY_ROWS: readonly KeyRow[] = [
  row("profiles", "[generic]", "list", "", "Which profiles are active; generic is always included."),
  row("adapters", "[claude, codex]", "list", "", "Which runtimes get Jig's skills installed."),
  row("git.base_branch", "main", "text", "", "The branch tasks merge into."),
  row("git.branch_per_task", "true", "boolean", "true,false", "Whether starting a task creates and checks out a branch."),
  row("git.branch_template", "task/{id}", "text", "", "The name of a task's branch; {id} is the task id."),
  row("git.worktree_root", "../<project>.worktrees", "text", "", "Where task worktrees are made."),
  row("git.delete_merged_branches", "true", "boolean", "true,false", "Whether a branch Jig made is deleted once its work has landed."),
  row("git.flow", "direct", "choice", "direct,staging", "How a task travels: straight to the base branch, or through a staging branch first."),
  row("git.staging_branch", "", "text", "", "The branch a task lands on before the base branch, in the staging flow."),
  row("git.staging_land", "pr", "choice", "pr,external", "How a task lands on the staging branch: a pull request, or merged by CI."),
  row("git.staging_review", "ask", "choice", "ask,require,none", "Whether an approval is needed before a task lands on the staging branch."),
  row("git.promote_merge", "human", "choice", "human,auto", "Who merges the pull request into the base branch that prepare for prod opens."),
  row("git.staging_stale_after", "14d", "duration", "", "How long a task may wait on the staging branch with no promotion before jig status names it."),
  row("worktree.carry", "[]", "list", "", "Extra paths copied into a new task worktree."),
  row("worktree.share", "[]", "list", "", "Directories a new task worktree shares with this checkout."),
  row("worktree.setup", "", "text", "", "A command run in a new task worktree after it is made."),
  row("worktree.setup_timeout", "10m", "duration", "", "How long worktree.setup may run; 0 waits for ever."),
  row("forge", "auto", "choice", "auto,github,gitlab,none", "Which code forge pull requests and CI are read from."),
  row("task.issue_pattern", "", "text", "", "A regular expression for the tracker issue at the start of a task id."),
  row("hooks.ready", "[]", "list", "", "The project's scripts run when a task is marked ready; a non-zero exit refuses it."),
  row("hooks.consolidate", "[]", "list", "", "The project's scripts run when a task's knowledge decision is recorded; a non-zero exit refuses it."),
  row("hooks.ship", "[]", "list", "", "The project's scripts run when a task is shipped; a non-zero exit refuses it."),
  row("hooks.timeout", "5m", "duration", "", "How long each gate hook may run before it is stopped and refuses the gate; 0 waits for ever."),
  row("housekeeping.cadence", "1d", "duration", "", "How often the session hook runs housekeeping, in whole days."),
  row("housekeeping.fetch", "true", "boolean", "true,false", "Whether housekeeping may run git fetch."),
  row("housekeeping.trash_ttl", "7d", "duration", "", "How long trashed workspaces and specs are kept."),
  row("housekeeping.extract_ttl", "180d", "duration", "", "How long the metrics store (.ai/runtime/jig.db) keeps what jig metrics reads, by the age of each row."),
  row("housekeeping.abandoned_ttl", "14d", "duration", "", "How long an abandoned task stays before it is archived."),
  row("housekeeping.stale_after", "60d", "duration", "", "How long an untouched active task stays before it is archived or flagged."),
  row("checkout.busy_ttl", "12h", "duration", "", "How long a checkout's record of work in progress counts as a live session."),
  row("agent.git", "none", "choice", "none,commit,push,pr,merge", "How far your agent takes a finished task with git."),
  row("autopilot.git", "", "choice", "none,commit,push,pr,merge", "The git level of an autopilot run; when unset, agent.git answers."),
  row("agent.git_staging", "", "choice", "none,commit,push,pr,merge", "The git level for a task whose pull request goes into the staging branch: at merge a ship lands it there, at pr your agent lands it when you ask; when unset, agent.git answers."),
  row("agent.ci_timeout", "30", "number", "", "Minutes a merge waits for the pull request's checks; 0 looks once."),
  row("autopilot.unattended", "false", "boolean", "true,false", "Whether an autopilot run asks nothing and decides each stop itself."),
  row("autopilot.parallel", "2", "number", "", "How many tasks autopilot builds at once, 1 to 16; a run stopped for a person holds none."),
  row("autopilot.runner", DEFAULT_RUNNER, "choice", RUNNERS.join(","), "Where the coordinator of an autopilot set runs each task: a subagent, or a session of its own where the runtime can open one."),
  row("route.depth", "full", "choice", "full,lean", "How much of its route a task runs."),
  row("release.merge", "agent", "choice", "agent,human", "Who merges a release in an unattended run."),
  row("upgrade.merge", "agent", "choice", "agent,human", "Whether jig upgrade merges its own pull request on green CI, whatever agent.git says."),
  row("knowledge.require_frontmatter", "true", "boolean", "true,false", "Whether jig knowledge check fails on a document without frontmatter."),
  row("verify.full_run", "local", "choice", "local,ci", "Whether a plain jig verify runs everything or only what changed."),
  row("verify.busy_ttl", "30m", "duration", "", "How long a verify run counts as live; 0 never waits."),
  row("verify.test_files_skip_wait", "false", "boolean", "true,false", "Whether jig verify --files of test files only goes beside a run of another checkout instead of waiting."),
  row("monitor.steps", "10", "number", "", "How many of a task's last steps jig monitor shows; a low window shows fewer."),
  row("run.exec", "auto", "text", "", "Where this machine runs the project's checks: auto, host or a command prefix."),
  row("run.path", "auto", "text", "", "A directory put first on PATH for the checks, or auto."),
  row("claude.implement_model", "", "text", "", "The model Claude Code hands the implement stage to as a subagent."),
  row("claude.review_model", "", "text", "", "The model Claude Code hands each review stage to as a subagent."),
  row("codex.implement_model", "", "text", "", "The model a Codex subagent uses for implementation."),
  row("codex.review_model", "", "text", "", "The model a Codex subagent uses for review."),
  row("executor.implement_runtime", "", "choice", "claude,codex", "The runtime that owns the implement stage; empty keeps the current session."),
  row("executor.review_runtime", "", "choice", "claude,codex", "The runtime that owns each review stage; empty keeps the current session."),
  row("executor.implement_model", "", "text", "", "The model for an external implementation process."),
  row("executor.review_model", "", "text", "", "The model for an external review process."),
  row("github.account", "", "text", "", "The gh account GitHub is asked as from this clone; unset, Jig finds it."),
  row("notify.telegram.token", "", "text", "", "The Telegram bot token messages are sent with; never shown."),
  row("notify.telegram.chat_id", "", "text", "", "The Telegram chat messages go to: digits or @name."),
  row("notify.autopilot", "true", "boolean", "true,false", "Whether autopilot runs send Telegram messages."),
  row("notify.interactive", "false", "boolean", "true,false", "Whether a session waiting for you sends a Telegram message too."),
];

/** `JIG_CFG_LOCAL_KEYS`: keys the local file may answer for. */
export const LOCAL_KEYS: readonly string[] = [
  "housekeeping.cadence",
  "housekeeping.fetch",
  "housekeeping.trash_ttl",
  "housekeeping.extract_ttl",
  "housekeeping.abandoned_ttl",
  "housekeeping.stale_after",
  "checkout.busy_ttl",
  "verify.busy_ttl",
  "verify.test_files_skip_wait",
  "monitor.steps",
  "git.worktree_root",
  "git.delete_merged_branches",
  "agent.git",
  "autopilot.git",
  "agent.git_staging",
  "agent.ci_timeout",
  "autopilot.unattended",
  "autopilot.parallel",
  "autopilot.runner",
  "route.depth",
  "release.merge",
  "upgrade.merge",
  "run.exec",
  "run.path",
  "claude.implement_model",
  "claude.review_model",
  "codex.implement_model",
  "codex.review_model",
  "executor.implement_runtime",
  "executor.review_runtime",
  "executor.implement_model",
  "executor.review_model",
  "notify.telegram.token",
  "notify.telegram.chat_id",
  "notify.autopilot",
  "notify.interactive",
  "github.account"
];

/** Whether `value` is one of `RUNNERS`. */
export function isRunner(value: string | undefined): value is Runner {
  return value !== undefined && (RUNNERS as readonly string[]).includes(value);
}

/** `JIG_CFG_LOCAL_ONLY_KEYS`: keys that answer only from the local file and the default. */
export const LOCAL_ONLY_KEYS: readonly string[] = [
  "agent.git",
  "autopilot.git",
  "agent.git_staging",
  "agent.ci_timeout",
  "autopilot.unattended",
  "verify.test_files_skip_wait",
  "autopilot.parallel",
  "autopilot.runner",
  "route.depth",
  "release.merge",
  "upgrade.merge",
  "run.exec",
  "run.path",
  "claude.implement_model",
  "claude.review_model",
  "codex.implement_model",
  "codex.review_model",
  "executor.implement_runtime",
  "executor.review_runtime",
  "executor.implement_model",
  "executor.review_model",
  "notify.telegram.token",
  "notify.telegram.chat_id",
  "notify.autopilot",
  "notify.interactive",
  "github.account"
];

/** `JIG_CFG_LOCAL_KEYS` as bash prints it in a message. */
export const LOCAL_KEYS_LINE: string = LOCAL_KEYS.join(" ");

/** The two lists as the readers of storage/config.ts take them. */
export const KEY_LISTS = {
  local: new Set(LOCAL_KEYS),
  localOnly: new Set(LOCAL_ONLY_KEYS),
} as const;

/**
 * `case " $LIST " in *" $key "*)`: a word of the list. Bash's substring test also took a "key" with a blank inside it that
 * spells two neighbouring words of the list (`agent.git autopilot.git`) for one; the port compares the whole key, so it is none.
 */
function inList(list: readonly string[], key: string): boolean {
  return list.includes(key);
}

/** `jig_config_local_key`. */
export function isLocalKey(key: string): boolean {
  return inList(LOCAL_KEYS, key);
}

/** `jig_config_local_only_key`. */
export function isLocalOnlyKey(key: string): boolean {
  return inList(LOCAL_ONLY_KEYS, key);
}

/** `jig_config_key_known`: a row of the registry's key column; a key with a line break that spans two rows is none (bash's `jig_has_line` took it for one). */
export function isKnownKey(key: string): boolean {
  return KEY_ROWS.some((r) => r.key === key);
}

/** `jig_config_key_scope`. */
export function keyScope(key: string): "local only" | "local" | "project" {
  if (isLocalOnlyKey(key)) return "local only";
  if (isLocalKey(key)) return "local";
  return "project";
}

/** `_cfg_secret_key`: a key whose value no command prints. */
export function isSecretKey(key: string): boolean {
  return key === "notify.telegram.token";
}

/** The mask that stands for a secret (`JIG_CFG_MASK`). */
export const MASK = "********";

/** The first row of the registry for `key` (what `_config_entries_json` looks up), or undefined. */
export function keyRow(key: string): KeyRow | undefined {
  return KEY_ROWS.find((r) => r.key === key);
}
