// The registry and the validator of `jig config`, pinned to the bash they were copied from (the baseline's scripts/lib, helpers.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import { KEY_ROWS, LOCAL_KEYS, LOCAL_ONLY_KEYS, isKnownKey, isLocalKey, isLocalOnlyKey, isSecretKey, keyScope } from "../src/core/config/registry.ts";
import { configValueProblem } from "../src/core/config/validate.ts";
import { jsonQuote, jsonStrOrNull } from "../src/core/json.ts";
import { bashLib, bashTwinOnly, tmpDir } from "./helpers.ts";

/** Keys added after the bash baseline (v0.51.2): the baseline does not know them, so the parity tests below leave them out. */
const AFTER_BASELINE: readonly string[] = ["housekeeping.extract_ttl", "autopilot.runner"];
/** Keys described otherwise since the baseline, with the words bash has. */
const REWORDED: Readonly<Record<string, string>> = { "agent.git_staging": "The git level for a task whose pull request goes into the staging branch; when unset, agent.git answers." };
const BASELINE_ROWS = KEY_ROWS.filter((k) => !AFTER_BASELINE.includes(k.key)).map((k) => ({ ...k, description: REWORDED[k.key] ?? k.description }));

test("the TypeScript registry rows are bash's jig_config_key_rows, byte for byte", (t) => {
  const r = bashLib(tmpDir(t), "jig_config_key_rows");
  assert.equal(r.code, 0, r.stderr);
  const ts = BASELINE_ROWS.map((k) => `${k.key}|${k.default}|${k.kind}|${k.allowed.join(",")}|${k.description}\n`).join("");
  assert.equal(ts, r.stdout);
});

test("the two key lists are bash's, in bash's order", (t) => {
  const r = bashLib(tmpDir(t), 'printf "%s\\n%s\\n" "$JIG_CFG_LOCAL_KEYS" "$JIG_CFG_LOCAL_ONLY_KEYS"');
  assert.equal(r.code, 0, r.stderr);
  assert.equal(`${LOCAL_KEYS.filter((k) => !AFTER_BASELINE.includes(k)).join(" ")}\n${LOCAL_ONLY_KEYS.filter((k) => !AFTER_BASELINE.includes(k)).join(" ")}\n`, r.stdout);
});

const KEYS_AS_ASKED = [
  ...BASELINE_ROWS.map((r) => r.key),
  "",
  "nope",
  "agent.git autopilot.git",
  "profiles\nadapters",
  "agent.git\n",
  "notify.telegram.token",
  "notify_telegram_token",
];

test("scope, known, local and secret answer as bash does, for odd keys too", bashTwinOnly, (t) => {
  const r = bashLib(
    tmpDir(t),
    `for k in "$@"; do
  s=$(jig_config_key_scope "$k")
  if jig_config_key_known "$k"; then kn=1; else kn=0; fi
  if jig_config_local_key "$k"; then lo=1; else lo=0; fi
  if jig_config_local_only_key "$k"; then oo=1; else oo=0; fi
  if _cfg_secret_key "$k"; then se=1; else se=0; fi
  printf '%s\\0%s\\0%s\\0%s\\0%s\\0' "$s" "$kn" "$lo" "$oo" "$se"
done`,
    KEYS_AS_ASKED,
  );
  assert.equal(r.code, 0, r.stderr);
  const parts = r.stdout.split("\0");
  KEYS_AS_ASKED.forEach((k, i) => {
    const [s, kn, lo, oo, se] = parts.slice(i * 5, i * 5 + 5);
    const label = JSON.stringify(k);
    // Bash took a key with a blank inside it that spells neighbouring words of a list for one; the port compares the whole key.
    if (/\s/.test(k) && k !== "agent.git\n") {
      assert.deepEqual([keyScope(k), isKnownKey(k), isLocalKey(k), isLocalOnlyKey(k), isSecretKey(k)], ["project", false, false, false, false], `odd key ${label}`);
      return;
    }
    assert.equal(keyScope(k), s, `scope of ${label}`);
    assert.equal(isKnownKey(k) ? "1" : "0", kn, `known ${label}`);
    assert.equal(isLocalKey(k) ? "1" : "0", lo, `local ${label}`);
    assert.equal(isLocalOnlyKey(k) ? "1" : "0", oo, `local only ${label}`);
    assert.equal(isSecretKey(k) ? "1" : "0", se, `secret ${label}`);
  });
});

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

test("the validator agrees with bash's jig_config_value_problem over every key and a table of values", bashTwinOnly, (t) => {
  // One key of each branch of the validator takes the whole table; every other key a few values.
  const branches = [
    "housekeeping.cadence", "housekeeping.trash_ttl", "verify.busy_ttl", "hooks.timeout", "housekeeping.fetch", "notify.autopilot",
    "agent.git", "autopilot.git", "agent.ci_timeout", "autopilot.parallel", "route.depth", "release.merge", "upgrade.merge",
    "run.exec", "run.path", "git.worktree_root", "executor.implement_runtime", "claude.review_model", "github.account",
    "notify.telegram.chat_id", "notify.telegram.token", "git.base_branch", "not.a.key", "",
  ];
  const others = [...BASELINE_ROWS.map((r) => r.key), "worktree.setup_timeout", "git.staging_stale_after"].filter((k) => !branches.includes(k));
  const few = ["", "a", "5", "true", "none", "1d", "x y", "a\nb"];
  const pairs: string[] = [];
  for (const k of branches) for (const v of VALUES) pairs.push(k, v);
  for (const k of others) for (const v of few) pairs.push(k, v);
  const r = bashLib(
    tmpDir(t),
    `while [ $# -gt 0 ]; do
  rc=0
  p=$(jig_config_value_problem "$1" "$2") || rc=$?
  printf '%s\\0%s\\0' "$rc" "$p"
  shift 2
done`,
    pairs,
  );
  assert.equal(r.code, 0, r.stderr);
  const parts = r.stdout.split("\0");
  let n = 0;
  for (let i = 0; i < pairs.length; i += 2) {
    const key = pairs[i] as string;
    const value = pairs[i + 1] as string;
    const rc = parts[n++];
    const msg = parts[n++];
    const problem = configValueProblem(key, value);
    const want = rc === "0" ? undefined : msg;
    assert.equal(problem, want, `${JSON.stringify(key)} = ${JSON.stringify(value)}`);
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

test("jsonQuote is bash's json_quote: control bytes as \\u00xx in lower case, never \\b or \\f", (t) => {
  const samples = ['a"b\\c', "tab\tnl\ncr\r", "\x01\x08\x0b\x0c\x0e\x1f", "/slash", "\x7f", "ünï — ключ 💡", "x\u2028y"];
  const r = bashLib(
    tmpDir(t),
    `. "$JIG_LIB/json.sh"
for s in "$@"; do json_quote "$s"; printf '%s\\0' "$_JSON"; json_str_or_null "$s"; printf '%s\\0' "$_JSON"; done`,
    samples,
  );
  assert.equal(r.code, 0, r.stderr);
  // the sourced libraries are the baseline's; json.sh is part of them
  const parts = r.stdout.split("\0");
  samples.forEach((s, i) => {
    assert.equal(jsonQuote(s), parts[i * 2], JSON.stringify(s));
    assert.equal(jsonStrOrNull(s), parts[i * 2 + 1]);
  });
  assert.equal(jsonStrOrNull(""), "null");
});
