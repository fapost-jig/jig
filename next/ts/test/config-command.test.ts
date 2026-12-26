// `jig config` in-process, on a real repository: what each subcommand prints, writes and refuses. The differential tests at the
// end run the same lines through the bash jig on a twin project and compare everything it printed.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { revisionDir, revisionRead } from "../src/core/storage/revision.ts";
import { KEYS_AFTER_BASELINE } from "./baseline-keys.ts";
import { bashConfig, configProject, jigConfig, local, tmpLeftovers } from "./config-helpers.ts";
import type { Result } from "./config-helpers.ts";
import { bashTwinOnly, cleanEnv, makeProject, portPath, proc, tmpDir } from "./helpers.ts";

const HEADER = "# Your own Jig settings for this clone: gitignored, never committed.\n# Only local keys are read from here (jig config set --local).\n";

function envelope(r: Result): Record<string, unknown> {
  assert.equal(r.out.endsWith("\n"), true, "one line");
  assert.equal(r.out.split("\n").length, 2, "exactly one line");
  return JSON.parse(r.out) as Record<string, unknown>;
}

test("set creates the file with its header, reports each pair, and leaves the project's file and no temporary behind", async (t) => {
  const dir = configProject(t);
  const project = fs.readFileSync(path.join(dir, ".ai/config.yaml"), "utf8");
  const r = await jigConfig(dir, ["set", "agent.git", "pr", "autopilot.unattended", "true", "--local"]);
  assert.deepEqual(r, { code: 0, out: "config: agent.git: pr (.ai/config.local.yaml)\nconfig: autopilot.unattended: true (.ai/config.local.yaml)\n", err: "" });
  assert.equal(local(dir), `${HEADER}agent.git: pr\nautopilot.unattended: true\n`);
  assert.equal(fs.readFileSync(path.join(dir, ".ai/config.yaml"), "utf8"), project);
  assert.deepEqual(tmpLeftovers(dir), []);
});

test("set warns, after the report, when git does not ignore the local file", async (t) => {
  const dir = configProject(t, false);
  const r = await jigConfig(dir, ["set", "housekeeping.cadence", "3d", "--local"]);
  assert.equal(r.code, 0);
  assert.equal(r.out, "config: housekeeping.cadence: 3d (.ai/config.local.yaml)\n");
  assert.equal(r.err, "jig: warning: config: .ai/config.local.yaml is not ignored by git and can be committed (fix: jig init)\n");
});

test("set replaces the first line of the key, keeps the others, and ends the file with a newline", async (t) => {
  const dir = configProject(t);
  fs.writeFileSync(path.join(dir, ".ai/config.local.yaml"), "# c\nagent.git: commit\r\nagent.git: merge\nagent_git: x\nother: v");
  await jigConfig(dir, ["set", "agent.git", "pr", "--local"]);
  assert.equal(local(dir), "# c\nagent.git: pr\nagent.git: merge\nagent_git: x\nother: v\n");
  // a `\r` stays a part of its line: this key's line is not `agent.git:` ... but it begins with it
  fs.writeFileSync(path.join(dir, ".ai/config.local.yaml"), "x: 1\r\nroute.depth: full\r\n");
  await jigConfig(dir, ["set", "route.depth", "lean", "--local"]);
  assert.equal(local(dir), "x: 1\r\nroute.depth: lean\n");
});

test("set --dry-run prints the would-be file on stdout, the notice on stderr, and writes nothing", async (t) => {
  const dir = configProject(t);
  const r = await jigConfig(dir, ["set", "housekeeping.cadence", "9d", "--local", "--dry-run"]);
  assert.equal(r.out, `${HEADER}housekeeping.cadence: 9d\n`);
  assert.equal(r.err, "config: dry run, nothing written to .ai/config.local.yaml\n");
  assert.equal(local(dir), undefined);
  assert.deepEqual(tmpLeftovers(dir), []);
  const ignoredNot = await jigConfig(configProject(t, false), ["set", "route.depth", "lean", "--local", "--dry-run"]);
  assert.match(ignoredNot.err, /^config: dry run, nothing written to \.ai\/config\.local\.yaml\njig: warning: config: \.ai\/config\.local\.yaml is not ignored/);
});

test("a dry run masks the Telegram token, on its own line and wherever its value appears", async (t) => {
  const dir = configProject(t);
  fs.writeFileSync(path.join(dir, ".ai/config.local.yaml"), "notify.telegram.token: SECRET123\nnotify_telegram_token: SECRET123\nagent.git: pr # SECRET123\nnote: aSECRET123bSECRET123\n");
  const r = await jigConfig(dir, ["set", "route.depth", "lean", "--local", "--dry-run"]);
  assert.equal(r.out, "notify.telegram.token: ********\nnotify_telegram_token: ********\nagent.git: pr # ********\nnote: a********b********\nroute.depth: lean\n");
  const shown = await jigConfig(dir, ["show", "--local"]);
  assert.doesNotMatch(shown.out, /SECRET123/);
});

test("set refuses before it asks for a repository, with the codes of schemas/json.md", async (t) => {
  const outside = tmpDir(t);
  const cases: Array<[string[], string, string]> = [
    [["set", "agent.git", "pr"], "usage", "config set: only --local is supported"],
    [["set", "--local"], "usage", "config set: expected <key> <value> pairs"],
    [["set", "agent.git", "--local"], "usage", "config set: expected <key> <value> pairs"],
    [["set", "agent.git", "pr", "--local", "--bogus"], "usage", "config set: unknown flag: --bogus (usage: jig config set <key>"],
    [["set", "agent.git", "pr", "--local", "--revision"], "usage", "config set: --revision needs a value"],
    [["set", "agent.git", "pr", "--local", "--revision", ""], "usage", "config set: --revision is empty"],
    [["set", "agent.git", "pr", "--local", "--revision", "08"], "usage", "config set: --revision is not a revision: 08"],
    [["set", "no.such.key", "x", "--local"], "unknown-key", "config set: no.such.key is not a local key; the local file answers only for: housekeeping.cadence "],
    [["set", "git.base_branch", "dev", "--local"], "not-local", "config set: git.base_branch is not a local key"],
    [["set", "agent.git", "yes", "--local"], "invalid-value", "config set: agent.git: invalid value 'yes': not a level: none, commit, push, pr or merge"],
    [["set", "notify.telegram.token", "abc", "--local"], "secret-key", "config set: notify.telegram.token: refused: a bot token is never set on a command line"],
  ];
  for (const [args, , message] of cases) {
    const r = await jigConfig(outside, args);
    assert.equal(r.code, 1, args.join(" "));
    assert.equal(r.out, "");
    assert.ok(r.err.startsWith(`jig: error: ${message}`), `${args.join(" ")}: ${r.err}`);
    const j = await jigConfig(outside, [...args, "--json"]);
    const env = envelope(j);
    assert.equal((env["error"] as { code: string }).code, cases.find((c) => c[0] === args)?.[1], args.join(" "));
    assert.ok(j.err.startsWith("jig: error: "), "stderr carries the message beside the envelope");
  }
  // all of them before the repository is asked: the same call with --local and a good pair is where it stops
  const r = await jigConfig(outside, ["set", "agent.git", "pr", "--local"]);
  assert.equal(r.err, "jig: error: not inside a git repository\n");
});

test("one bad pair spoils the call: nothing is written", async (t) => {
  const dir = configProject(t);
  fs.writeFileSync(path.join(dir, ".ai/config.local.yaml"), "agent.git: commit\n");
  const r = await jigConfig(dir, ["set", "route.depth", "lean", "agent.git", "nope", "--local"]);
  assert.equal(r.code, 1);
  assert.equal(local(dir), "agent.git: commit\n");
  assert.deepEqual(tmpLeftovers(dir), []);
});

test("set dies when the clone's main checkout has no .ai directory", async (t) => {
  const dir = tmpDir(t);
  proc("git", ["init", "-q", "-b", "main", "."], { cwd: dir, env: cleanEnv({ HOME: dir }) });
  const r = await jigConfig(dir, ["set", "agent.git", "pr", "--local"]);
  assert.equal(r.err, `jig: error: config set: no .ai/ directory at ${portPath(dir)}; run jig init there first\n`);
});

test("show: no file, the file with the secret masked, and the keys no reader answers from", async (t) => {
  const dir = configProject(t);
  assert.equal((await jigConfig(dir, ["show", "--local"])).out, "no local settings: .ai/config.local.yaml does not exist\n");
  fs.writeFileSync(path.join(dir, ".ai/config.local.yaml"), "# comment\nagent.git: pr\nother: 1\nhousekeeping.cadense: 2d\nempty:\nnotify.telegram.token: tok\nodd: a\tb\n");
  const r = await jigConfig(dir, ["show", "--local"]);
  assert.equal(r.code, 0);
  assert.equal(
    r.out,
    "# comment\nagent.git: pr\nother: 1\nhousekeeping.cadense: 2d\nempty:\nnotify.telegram.token: ********\nodd: a\tb\n" +
      "ignored: other (not a local key; jig config unset other --local)\n" +
      "ignored: housekeeping.cadense (not a local key; jig config unset housekeeping.cadense --local)\n",
    "an empty value is no entry; a value with a tab moves the kind out of awk's third field, as in bash",
  );
});

test("show wants --local, takes no other word, and has no --json", async (t) => {
  const dir = configProject(t);
  assert.match((await jigConfig(dir, ["show"])).err, /^jig: error: config show: only --local is supported/);
  assert.equal((await jigConfig(dir, ["show", "--json"])).err, "jig: error: config show: unknown argument: --json (usage: jig config show --local)\n");
  assert.equal((await jigConfig(dir, ["show", "--json"])).out, "", "no envelope");
  assert.equal((await jigConfig(dir, ["--json"])).err, "jig: error: config: unknown subcommand: --json (usage: jig config set|unset|show|get|keys ...)\n");
  assert.equal((await jigConfig(dir, [])).err, "jig: error: config: missing subcommand (usage: jig config set|unset|show|get|keys ...)\n");
});

test("help needs no repository and lists the local keys", async (t) => {
  const r = await jigConfig(tmpDir(t), ["help"]);
  assert.equal(r.code, 0);
  assert.match(r.out, /^usage: jig config set <key> <value> \[<key> <value>\.\.\.\] --local \[--dry-run \| --revision <n>\] \[--json\]\n/);
  assert.match(r.out, /\nlocal keys: housekeeping\.cadence housekeeping\.fetch .* github\.account\n$/);
  assert.deepEqual(await jigConfig(tmpDir(t), ["--help"]), r);
});

test("keys: the table, a note for what the project file does not mention, and the footer", async (t) => {
  const dir = configProject(t);
  fs.writeFileSync(path.join(dir, ".ai/config.yaml"), "git.base_branch: main\n# verify.full_run: local\n  #housekeeping.cadence: 2d\nprofiles: [generic]\n");
  const r = await jigConfig(dir, ["keys"]);
  assert.equal(r.code, 0);
  const lines = r.out.split("\n");
  assert.equal(lines[0], `${"key".padEnd(31)}${"value".padEnd(25)}${"source".padEnd(9)}scope`);
  assert.ok(lines.includes(`${"profiles".padEnd(31)}${"[generic]".padEnd(25)}${"project".padEnd(9)}project`), "a mentioned key has no note, and no trailing blanks");
  assert.ok(lines.includes(`${"adapters".padEnd(31)}${"[claude, codex]".padEnd(25)}${"default".padEnd(9)}${"project".padEnd(13)}not mentioned in .ai/config.yaml`));
  assert.ok(lines.includes(`${"verify.full_run".padEnd(31)}${"local".padEnd(25)}${"default".padEnd(9)}project`), "a commented mention counts");
  assert.ok(lines.includes(`${"housekeeping.cadence".padEnd(31)}${"1d".padEnd(25)}${"default".padEnd(9)}local`));
  assert.ok(lines.includes(`${"agent.git".padEnd(31)}${"none".padEnd(25)}${"default".padEnd(9)}local only`), "a local-only key is never noted");
  assert.ok(lines.includes(`${"git.staging_branch".padEnd(31)}${"-".padEnd(25)}${"default".padEnd(9)}${"project".padEnd(13)}not mentioned in .ai/config.yaml`), "no value and no default is -");
  assert.equal(
    lines.slice(-8).join("\n"),
    "\nvalue: what this clone gets now; source: who gives it - .ai/config.local.yaml (local),\n.ai/config.yaml (project) or Jig itself (default)\n" +
      "scope local: may be set in .ai/config.local.yaml, which wins for it\nscope local only: read from .ai/config.local.yaml and never from config.yaml\n" +
      "a key nothing mentions is answering on its default; nothing is wrong, and\nnothing but a person edits .ai/config.yaml (ADR-0024)\n",
  );
  assert.equal((await jigConfig(dir, ["keys", "x"])).err, "jig: error: config keys: unknown argument: x (usage: jig config keys [--json])\n");
});

test("keys needs an initialised project; json carries the code", async (t) => {
  const dir = tmpDir(t);
  proc("git", ["init", "-q", "-b", "main", "."], { cwd: dir, env: cleanEnv({ HOME: dir }) });
  const r = await jigConfig(dir, ["keys", "--json"]);
  assert.equal(r.code, 1);
  assert.equal(r.err, "jig: error: project is not initialised; run: jig init\n");
  assert.deepEqual(envelope(r), {
    schema: 1,
    revision: 0,
    generated_at: "2026-11-27T14:03:00Z",
    error: { code: "not-initialised", message: "project is not initialised; run: jig init" },
  });
  const outside = await jigConfig(tmpDir(t), ["keys", "--json"]);
  assert.equal((envelope(outside)["error"] as { code: string }).code, "not-a-repository");
});

test("keys --json: every key of the registry in order, the layer that answered, and never a secret's value", async (t) => {
  const dir = configProject(t);
  fs.writeFileSync(path.join(dir, ".ai/config.yaml"), "git.base_branch: develop\nhousekeeping.cadence: 5d\n");
  fs.writeFileSync(path.join(dir, ".ai/config.local.yaml"), "housekeeping.cadence: 3d\nnotify.telegram.token: SECRET\nagent.git: pr\nrun.exec: a\\b\n");
  const r = await jigConfig(dir, ["keys", "--json"]);
  assert.equal(r.err, "");
  const data = (envelope(r)["data"] as { keys: Array<Record<string, unknown>> }).keys;
  const by = (k: string): Record<string, unknown> => data.find((e) => e["key"] === k) as Record<string, unknown>;
  assert.deepEqual(by("housekeeping.cadence"), {
    key: "housekeeping.cadence", value: "3d", set: true, source: "local", scope: "local", kind: "duration", allowed: null, default: "1d",
    description: "How often the session hook runs housekeeping, in whole days.", secret: false,
  });
  assert.equal(by("git.base_branch")["source"], "project");
  assert.equal(by("git.base_branch")["value"], "develop");
  assert.equal(by("profiles")["source"], "default");
  assert.equal(by("git.staging_branch")["value"], null);
  assert.equal(by("git.staging_branch")["default"], null);
  assert.deepEqual(by("agent.git")["allowed"], ["none", "commit", "push", "pr", "merge"]);
  assert.equal(by("run.exec")["value"], "a\\b");
  assert.deepEqual([by("notify.telegram.token")["value"], by("notify.telegram.token")["set"], by("notify.telegram.token")["secret"]], [null, true, true]);
  assert.doesNotMatch(r.out, /SECRET/);
});

test("set --json answers with the state of each key, and warns on stderr beside it", async (t) => {
  const dir = configProject(t, false);
  const r = await jigConfig(dir, ["set", "route.depth", "lean", "git.worktree_root", 'a "q" \\ ü', "--json", "--local"]);
  assert.equal(r.code, 0);
  assert.equal(r.err, "jig: warning: config: .ai/config.local.yaml is not ignored by git and can be committed (fix: jig init)\n");
  const e = envelope(r);
  assert.equal(e["revision"], 0, "the revision is read before the write");
  const keys = (e["data"] as { keys: Array<Record<string, unknown>> }).keys;
  assert.deepEqual(keys.map((k) => [k["key"], k["value"], k["set"], k["source"]]), [
    ["route.depth", "lean", true, "local"],
    ["git.worktree_root", 'a "q" \\ ü', true, "local"],
  ]);
  assert.match(r.out, /"value":"a \\"q\\" \\\\ ü"/);
  assert.equal(revisionRead(dir) > 0, true, "the write raised the revision");
});

test("json refusals are envelopes with the code, and the message on stderr beside them", async (t) => {
  const dir = configProject(t);
  const r = await jigConfig(dir, ["set", "git.base_branch", "dev", "--local", "--json"]);
  assert.equal(r.code, 1);
  assert.equal(r.err, `jig: error: config set: git.base_branch is not a local key; the local file answers only for: ${(await jigConfig(dir, ["help"])).out.split("local keys: ")[1]?.trim()} (anything else belongs to the team's .ai/config.yaml, edited by hand)\n`);
  const e = envelope(r);
  assert.equal((e["error"] as { code: string }).code, "not-local");
  assert.equal(e["schema"], 1);
  const bad = await jigConfig(dir, ["unset", "a b", "--local", "--json"], { JIG_NOW: "x" });
  assert.equal((envelope(bad)["error"] as { code: string }).code, "usage");
  assert.match(bad.err, /^jig: error: JIG_NOW must be seconds since the epoch/);
  assert.match(bad.out, /^\{"schema":1,"revision":0,"generated_at":"\d{4}-/);
});

test("--revision: stale-revision names the revision and leaves the file", async (t) => {
  const dir = configProject(t);
  const first = await jigConfig(dir, ["set", "route.depth", "lean", "--local", "--json"]);
  assert.equal(first.code, 0, first.err);
  const rev = revisionRead(dir);
  assert.ok(rev > 0);
  const ok = await jigConfig(dir, ["set", "route.depth", "full", "--local", "--revision", String(rev)]);
  assert.equal(ok.code, 0, ok.err);
  assert.equal(local(dir)?.endsWith("route.depth: full\n"), true);
  assert.equal(revisionRead(dir) >= rev + 2, true, "the claim and the bump each raised it");
  const stale = await jigConfig(dir, ["set", "route.depth", "lean", "--local", "--revision", String(rev)]);
  assert.equal(stale.err, `jig: error: config: the clone changed since revision ${rev}; read the settings again and retry\n`);
  assert.equal(local(dir)?.endsWith("route.depth: full\n"), true);
  assert.deepEqual(tmpLeftovers(dir), []);
  const j = await jigConfig(dir, ["unset", "route.depth", "--local", "--revision", String(rev), "--json"]);
  assert.equal((envelope(j)["error"] as { code: string }).code, "stale-revision");
});

test("unset removes every line of a key, reports what happened, and an unset that removes nothing touches nothing", async (t) => {
  const dir = configProject(t);
  const file = path.join(dir, ".ai/config.local.yaml");
  fs.writeFileSync(file, "# c\nagent.git: pr\nother: 1\nagent.git: merge\nroute.depth: lean\n");
  const r = await jigConfig(dir, ["unset", "agent.git", "other", "zzz", "--local"]);
  assert.equal(r.out, "config: unset agent.git (.ai/config.local.yaml)\nconfig: unset other (.ai/config.local.yaml)\nconfig: zzz is not set (.ai/config.local.yaml)\n");
  assert.equal(local(dir), "# c\nroute.depth: lean\n");
  const old = new Date(2020, 1, 1);
  fs.utimesSync(file, old, old);
  const before = revisionRead(dir);
  const none = await jigConfig(dir, ["unset", "zzz", "--local"]);
  assert.equal(none.out, "config: zzz is not set (.ai/config.local.yaml)\n");
  assert.equal(fs.statSync(file).mtimeMs, old.getTime(), "mtime untouched");
  assert.equal(revisionRead(dir), before, "no bump");
  assert.deepEqual(tmpLeftovers(dir), []);
  const nofile = await jigConfig(configProject(t), ["unset", "zzz", "--local"]);
  assert.equal(nofile.out, "no local settings: .ai/config.local.yaml does not exist\n");
});

test("unset --dry-run: the file on stdout, `would unset` and the notice on stderr, nothing written", async (t) => {
  const dir = configProject(t);
  fs.writeFileSync(path.join(dir, ".ai/config.local.yaml"), "agent.git: pr\nnotify.telegram.token: tok\n");
  const r = await jigConfig(dir, ["unset", "agent.git", "zzz", "--local", "--dry-run"]);
  assert.equal(r.out, "notify.telegram.token: ********\n");
  assert.equal(r.err, "config: would unset agent.git (.ai/config.local.yaml)\nconfig: zzz is not set (.ai/config.local.yaml)\nconfig: dry run, nothing written to .ai/config.local.yaml\n");
  assert.equal(local(dir), "agent.git: pr\nnotify.telegram.token: tok\n");
});

test("unset refuses what it cannot read, with a code", async (t) => {
  const dir = configProject(t);
  const cases: Array<[string[], string]> = [
    [["unset", "agent.git"], "config unset: only --local is supported"],
    [["unset", "--local"], "config unset: missing key (usage: jig config unset <key>"],
    [["unset", "a b", "--local"], "config unset: not a key name: 'a b' (letters, digits, '.', '_' and '-')"],
    [["unset", "", "--local"], "config unset: not a key name: ''"],
    [["unset", "a", "--local", "--bogus"], "config unset: unknown flag: --bogus"],
    [["unset", "a", "--local", "--dry-run", "--json"], "config unset: --dry-run cannot be combined with --json"],
  ];
  for (const [args, message] of cases) {
    const r = await jigConfig(dir, args);
    assert.equal(r.code, 1);
    assert.ok(r.err.startsWith(`jig: error: ${message}`), `${args.join(" ")}: ${r.err}`);
  }
});

test("unset --json: the registry's keys as they stand now, and what was removed", async (t) => {
  const dir = configProject(t);
  fs.writeFileSync(path.join(dir, ".ai/config.local.yaml"), "agent.git: pr\nother: 1\n");
  const r = await jigConfig(dir, ["unset", "agent.git", "other", "agent.git", "--local", "--json"]);
  const data = envelope(r)["data"] as { keys: Array<Record<string, unknown>>; removed: string[] };
  assert.deepEqual(data.removed, ["agent.git", "other"]);
  assert.deepEqual(data.keys.map((k) => [k["key"], k["set"], k["source"]]), [["agent.git", false, "default"], ["agent.git", false, "default"]]);
  const none = await jigConfig(configProject(t), ["unset", "agent.git", "--local", "--json"]);
  assert.deepEqual((envelope(none)["data"] as { removed: string[] }).removed, []);
});

test("in a worktree the local file is the main checkout's, and its path is shown absolute", async (t) => {
  const dir = configProject(t);
  proc("git", ["add", "-A"], { cwd: dir, env: cleanEnv({ HOME: dir }) });
  proc("git", ["commit", "-q", "-m", "files"], { cwd: dir, env: cleanEnv({ HOME: dir }) });
  const wt = path.join(tmpDir(t), "wt");
  const added = proc("git", ["worktree", "add", "-q", wt, "-b", "b"], { cwd: dir, env: cleanEnv({ HOME: dir }) });
  assert.equal(added.code, 0, added.stderr);
  const r = await jigConfig(wt, ["set", "housekeeping.cadence", "9d", "--local"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, `config: housekeeping.cadence: 9d (${portPath(dir)}/.ai/config.local.yaml)\n`);
  assert.equal(local(dir), `${HEADER}housekeeping.cadence: 9d\n`);
  assert.equal(fs.existsSync(path.join(wt, ".ai/config.local.yaml")), false);
  assert.equal((await jigConfig(wt, ["show", "--local"])).out, `${HEADER}housekeeping.cadence: 9d\n`);
  assert.equal(fs.existsSync(revisionDir(dir)), true);
});

test("a call leaves the checkout's record, as the dispatcher's prelude does", async (t) => {
  const dir = configProject(t);
  await jigConfig(dir, ["show", "--local"]);
  assert.equal(fs.readFileSync(path.join(dir, ".ai/runtime/checkout"), "utf8"), "command: config show --local\n");
  await jigConfig(dir, ["keys", "--json"]);
  assert.equal(fs.readFileSync(path.join(dir, ".ai/runtime/checkout"), "utf8"), "command: config keys --json\n");
  const bare = makeProject(tmpDir(t));
  fs.rmSync(path.join(bare, ".ai/config.yaml"));
  await jigConfig(bare, ["help"]);
  assert.equal(fs.existsSync(path.join(bare, ".ai/runtime")), false, "quiet in a project not initialised");
});

// --- the bash jig on a twin project -----------------------------------------------------------------

type Step = string[] | { file: string };

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** What the port says of `config get`, which the bash jig does not have: each with the words bash has in its place. */
const WITHOUT_GET: ReadonlyArray<readonly [string, string]> = [
  ["       jig config get <key>\n", ""],
  ["(usage: jig config set|unset|show|get|keys ...)", "(usage: jig config set|unset|show|keys ...)"],
];

/**
 * The rows of the `config keys` table without the port's `source` column. The two tables differ on purpose: bash's has the default
 * where the port's has the value in force. In a project where every key answers its default the rest of each row must agree.
 */
function rows(out: string, sourceAt?: number): string[] {
  const table = out.split("\n\n")[0] as string;
  return table.split("\n").slice(1).map((l) => (sourceAt === undefined ? l : l.slice(0, sourceAt) + l.slice(sourceAt + 9)));
}

/** Everything a step printed, with the project's path made a name, so two projects can be compared. */
function normal(r: Result, dir: string): Result {
  // The bash jig does not know the keys added since, so they are taken out of what the port printed.
  const withoutNewKey = (s: string): string => {
    let out = s;
    for (const key of KEYS_AFTER_BASELINE) {
      out = out
        .split(` ${key}`)
        .join("")
        .replace(new RegExp(`\\{"key":"${escapeRe(key)}"[^{}]*\\},`, "g"), "")
        .split("\n")
        .filter((l) => !l.includes(key))
        .join("\n");
    }
    return out;
  };
  const fix = (s: string): string => withoutNewKey(s.split(dir).join("<P>"));
  return { code: r.code, out: fix(r.out), err: fix(r.err) };
}

function withoutGet(r: Result): Result {
  const fix = (s: string): string => WITHOUT_GET.reduce((text, [ours, bash]) => text.split(ours).join(bash), s);
  return { ...r, out: fix(r.out), err: fix(r.err) };
}

async function twins(t: { after(fn: () => void): void }, steps: readonly Step[], ignored = true): Promise<void> {
  const a = configProject(t, ignored);
  const b = configProject(t, ignored);
  for (const step of steps) {
    if (!Array.isArray(step)) {
      for (const d of [a, b]) fs.writeFileSync(path.join(d, ".ai/config.local.yaml"), step.file);
      continue;
    }
    const ts = withoutGet(normal(await jigConfig(a, step), a));
    const bash = normal(bashConfig(b, step), b);
    if (step.join(" ") === "keys") assert.deepEqual({ ...ts, out: rows(ts.out, 56) }, { ...bash, out: rows(bash.out) }, "jig config keys, row by row");
    else assert.deepEqual(ts, bash, `jig config ${JSON.stringify(step)}`);
    assert.equal(local(a), local(b), `the local file after ${JSON.stringify(step)}`);
    assert.equal(revisionRead(a), revisionRead(b), `the revision after ${JSON.stringify(step)}`);
  }
}

test("the bash jig and the port print the same, step by step: set, unset, show, keys", bashTwinOnly, async (t) => {
  await twins(t, [
    ["help"], ["-h"], ["help", "--json"], [], [""], ["--json"], ["bogus"], ["keys"], ["keys", "--json"], ["keys", "x"], ["keys", "x", "--json"],
    ["show"], ["show", "--local"], ["show", "--local", "--json"], ["show", "x", "--local"],
    ["set", "agent.git", "pr", "--local"],
    ["show", "--local"],
    ["set", "route.depth", "lean", "run.exec", "docker compose exec -T app", "github.account", "me-1", "--local"],
    ["set", "run.path", "/opt/herd/bin", "notify.telegram.chat_id", "-100123", "--local", "--json"],
    ["set", "agent.git", "merge", "--local", "--revision", "1795788183"],
    ["set", "agent.git", "commit", "--local", "--revision", "1"],
    ["set", "agent.git", "commit", "--local", "--revision", "1", "--json"],
    ["set", "agent.git", "commit", "--local", "--revision", "08"],
    ["set", "route.depth", "full", "--local", "--dry-run"],
    ["set", "route.depth", "full", "--local", "--dry-run", "--json"],
    ["set", "agent.git", "nope", "--local", "--json"],
    ["set", "notify.telegram.token", "x", "--local", "--json"],
    ["set", "git.base_branch", "x", "--local"],
    ["set", "zzz", "x", "--local", "--json"],
    ["keys", "--json"],
    { file: "# c\nagent.git: pr\nnotify.telegram.token: SEKRET\nnote: SEKRET # SEKRET\nother: 1\nodd: a\tb\r\nagent_git: x\nagent.git: merge" },
    ["show", "--local"],
    ["keys", "--json"],
    ["set", "housekeeping.cadence", "3d", "--local", "--dry-run"],
    ["unset", "agent.git", "other", "zzz", "--local", "--dry-run"],
    ["unset", "agent.git", "other", "zzz", "--local"],
    ["show", "--local"],
    ["unset", "zzz", "--local", "--json"],
    ["unset", "notify.telegram.token", "agent_git", "--local", "--json"],
    ["unset", "nothing", "--local"],
    ["unset", "agent.git", "--local", "--revision", "5"],
    ["unset", "a b", "--local", "--json"],
    ["unset", "--local", "--json"],
    ["unset", "a", "--json"],
    { file: "" },
    ["set", "agent.git", "pr", "--local"],
    ["unset", "agent.git", "--local", "--json"],
  ]);
});

test("the bash jig and the port print the same where the clone is not a repository, not initialised, or a worktree", bashTwinOnly, async (t) => {
  const plain = tmpDir(t);
  const bare = tmpDir(t);
  const bare2 = tmpDir(t);
  for (const d of [bare, bare2]) proc("git", ["init", "-q", "-b", "main", "."], { cwd: d, env: cleanEnv({ HOME: d }) });
  const same = async (x: string, y: string, args: string[]): Promise<void> => {
    assert.deepEqual(withoutGet(normal(await jigConfig(x, args), x)), normal(bashConfig(y, args), y), `jig config ${args.join(" ")}`);
  };
  for (const args of [["help"], ["show", "--local"], ["keys"], ["keys", "--json"], ["set", "agent.git", "pr", "--local"], ["set", "agent.git", "pr", "--local", "--json"], ["unset", "a", "--local"], ["unset", "a", "--local", "--json"], ["show"]]) {
    await same(plain, plain, args);
    await same(bare, bare2, args);
  }
  assert.equal(local(bare), undefined);
});
