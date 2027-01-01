// The validator of `jig config`: which values each key takes and what it says of the others, written out. The rows and the two key
// lists of the registry are held by config-keys-registry.test.ts and by the rollback proof (rollback/rollback.test.ts), which
// compares `config keys --json` with 0.51.2's.

import assert from "node:assert/strict";
import { test } from "node:test";
import { KEY_ROWS, LOCAL_KEYS, isKnownKey, isLocalKey, isLocalOnlyKey } from "../src/core/config/registry.ts";
import { configValueProblem } from "../src/core/config/validate.ts";

const long = (c: string, n: number): string => c.repeat(n);

const VALUES: readonly string[] = [
  "", " ", "a", "a b", "a\nb", "a\rb", "#", "a#b", " x", "x ", "\tx", "x\t", "x\vy ", "x\f", "\vx",
  "0", "1", "00", "01", "016", "16", "17", "010", "9999", "10000", "12345678", "123456789", "1234567890",
  "1d", "d", "dd", "12h", "5m", "90s", "1x", "1dd", "12345678d", "123456789d", "123456789s", "-1", "1.5",
  "true", "false", "yes", "True", "none", "commit", "push", "pr", "merge", "full", "lean", "agent", "human",
  "claude", "codex", "auto", "host", "docker compose exec -T app", 'a"b', "a'b", "a`b", "a$b", "a\\b",
  "/abs/path", "/a b/c", "C:\\x", "C:/x", "c:x", "Z:", "rel/path", "../x", '"quoted"', "'q'", "~/x",
  "-x", "x-", "a--b", "a-b", "user_name", "-", "é", "aé", long("1", 40), long("a", 39), long("a", 40), long("a", 41),
  "@name", "@", "@a-b", "@é", "-123", "-1a", "123", "12a", "12345678901234567890",
];

/** What is wrong with a value for every key alike, whatever the key takes. */
const NO_KEY_TAKES: ReadonlyMap<string, string> = new Map([
  ["", "an empty value; leave the key out to use the default"],
  ["a\nb", "a line break"],
  ["a\rb", "a line break"],
  ["#", "a '#', which the file reads as the start of a comment"],
  ["a#b", "a '#', which the file reads as the start of a comment"],
  ...[" ", " x", "x ", "\tx", "x\t", "x\vy ", "x\f", "\vx"].map((v): [string, string] => [v, "leading or trailing blanks"]),
]);

const ANY = VALUES.filter((v) => !NO_KEY_TAKES.has(v));
const except = (...refused: string[]): string[] => ANY.filter((v) => !refused.includes(v));
const NUMBERS = ["0", "1", "00", "01", "016", "16", "17", "010", "9999", "123"];

/** For each key: which of VALUES it takes, and what it says of every other one. The answers are 0.51.2's. */
const ANSWERS: ReadonlyArray<{ readonly keys: readonly string[]; readonly takes: readonly string[]; readonly says: string }> = [
  { keys: ["housekeeping.cadence"], takes: [...NUMBERS, "10000", "12345678", "1d", "12345678d"], says: "not a whole number of days (e.g. 1d, 3d)" },
  {
    keys: [
      "housekeeping.trash_ttl", "housekeeping.extract_ttl", "housekeeping.abandoned_ttl", "housekeeping.stale_after", "checkout.busy_ttl",
      "verify.busy_ttl", "worktree.setup_timeout", "git.staging_stale_after", "hooks.timeout",
    ],
    takes: [...NUMBERS, "10000", "12345678", "1d", "12h", "5m", "90s", "12345678d"],
    says: "not a duration (e.g. 7d, 12h, 30m, 90s)",
  },
  {
    keys: ["housekeeping.fetch", "git.delete_merged_branches", "autopilot.unattended", "notify.autopilot", "notify.interactive", "verify.test_files_skip_wait"],
    takes: ["true", "false"],
    says: "not true or false",
  },
  {
    keys: ["agent.git", "autopilot.git", "agent.git_staging"],
    takes: ["none", "commit", "push", "pr", "merge"],
    says: "not a level: none, commit, push, pr or merge",
  },
  { keys: ["agent.ci_timeout"], takes: NUMBERS, says: "not a whole number of minutes (0 to 9999)" },
  { keys: ["monitor.steps"], takes: ["1", "01", "016", "16", "17", "010"], says: "not a whole number of steps (1 to 50)" },
  { keys: ["autopilot.parallel"], takes: ["1", "01", "16"], says: "not a whole number of tasks (1 to 16)" },
  { keys: ["autopilot.runner"], takes: [], says: "not a runner: subagent or session" },
  { keys: ["route.depth"], takes: ["full", "lean"], says: "not a depth: full or lean" },
  { keys: ["release.merge", "upgrade.merge"], takes: ["agent", "human"], says: "not agent or human" },
  {
    keys: ["run.exec"],
    takes: except('a"b', "a'b", "a`b", "a$b", "a\\b", "C:\\x", '"quoted"', "'q'"),
    says: "a quote, $, backtick or backslash; write the command prefix as plain words (e.g. docker compose exec -T app)",
  },
  { keys: ["run.path"], takes: ["auto", "/abs/path", "/a b/c", "C:\\x", "C:/x"], says: "not auto or an absolute path of a folder" },
  { keys: ["git.worktree_root"], takes: except('"quoted"', "'q'"), says: "quoted; write the path without quotes" },
  { keys: ["executor.implement_runtime", "executor.review_runtime"], takes: ["claude", "codex"], says: "not a runtime: claude or codex" },
  {
    keys: ["claude.implement_model", "claude.review_model", "codex.implement_model", "codex.review_model", "executor.implement_model", "executor.review_model"],
    takes: ANY,
    says: "",
  },
  {
    keys: ["github.account"],
    takes: [
      ...NUMBERS, "a", "10000", "12345678", "123456789", "1234567890", "1d", "d", "dd", "12h", "5m", "90s", "1x", "1dd", "12345678d", "123456789d",
      "123456789s", "true", "false", "yes", "True", "none", "commit", "push", "pr", "merge", "full", "lean", "agent", "human", "claude", "codex",
      "auto", "host", "a-b", "user_name", long("a", 39), "12a", "12345678901234567890",
    ],
    says: "not a GitHub login: letters, digits and single hyphens, as gh auth status names it",
  },
  {
    keys: ["notify.telegram.chat_id"],
    takes: [...NUMBERS, "10000", "12345678", "123456789", "1234567890", "-1", long("1", 40), "@name", "-123", "12345678901234567890"],
    says: "not a chat id: digits (a group starts with -), or @name",
  },
  {
    keys: ["notify.telegram.token"],
    takes: [],
    says: "a bot token is never set on a command line, where ps, the shell history and the transcript keep it; run .ai/scripts/jig notify setup in your own terminal, or write the line notify.telegram.token: <token> into .ai/config.local.yaml yourself",
  },
];

test("the validator answers each value for each key as it is written here, and only a key it knows takes one", () => {
  const written = ANSWERS.flatMap((a) => a.keys);
  assert.deepEqual(LOCAL_KEYS.filter((k) => !written.includes(k)), [], "a local key with no answers here");
  assert.deepEqual(written.filter((k) => !LOCAL_KEYS.includes(k)), ["worktree.setup_timeout", "git.staging_stale_after", "hooks.timeout"], "answers here for a key the local file no longer takes");
  const others = [...KEY_ROWS.map((r) => r.key).filter((k) => !written.includes(k)), "not.a.key", ""];
  for (const { keys, takes, says } of [...ANSWERS, { keys: others, takes: [], says: "not a local key" }]) {
    assert.deepEqual(takes.filter((v) => !ANY.includes(v)), [], `${keys[0]}: a value outside the table`);
    for (const key of keys) {
      for (const value of VALUES) {
        const want = NO_KEY_TAKES.get(value) ?? (takes.includes(value) ? undefined : says);
        assert.equal(configValueProblem(key, value), want, `${JSON.stringify(key)} = ${JSON.stringify(value)}`);
      }
    }
  }
});

test("housekeeping.extract_ttl is a local duration of 180d that the validator reads as it reads housekeeping.trash_ttl", () => {
  const row = KEY_ROWS.find((k) => k.key === "housekeeping.extract_ttl");
  assert.deepEqual([row?.default, row?.kind, row?.allowed], ["180d", "duration", []]);
  assert.ok(isKnownKey("housekeeping.extract_ttl") && isLocalKey("housekeeping.extract_ttl") && !isLocalOnlyKey("housekeeping.extract_ttl"));
  for (const v of VALUES) {
    assert.equal(configValueProblem("housekeeping.extract_ttl", v), configValueProblem("housekeeping.trash_ttl", v), JSON.stringify(v));
  }
});
