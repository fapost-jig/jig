// `-h` and `--help` right after a command or its subcommand (core/help.ts), layer 1: words in, text out. A command of
// `jig help` answers here or is listed as answering by itself, so a new one cannot arrive without help.

import assert from "node:assert/strict";
import { test } from "node:test";
import { commandHelp } from "../src/core/help.ts";
import { KM_USAGE } from "../src/core/knowledge/usage.ts";
import { CHECKOUT_USAGE, CTX_USAGE, QUEUE_USAGE, SPEC_USAGE, USAGE_BODY } from "../src/core/usage.ts";

const help = (words: string): string | undefined => commandHelp(words.split(" "));

/** The commands whose own parser answers `--help`; gh's words are gh's. */
const BY_THEMSELVES = ["task", "config", "spec", "queue", "writes", "refresh", "checkout", "staging", "notify", "gh"];

const COMMANDS = [...new Set([...USAGE_BODY.matchAll(/^ {2}(\S+)/gm)].map((m) => m[1] as string))];

test("every command of jig help answers --help and -h, or is one of those that answer by themselves", () => {
  assert.ok(COMMANDS.length > 20, COMMANDS.join(" "));
  for (const cmd of COMMANDS) {
    if (BY_THEMSELVES.includes(cmd)) continue;
    const text = help(`${cmd} --help`);
    assert.ok(text !== undefined, `${cmd} --help`);
    assert.match(text, new RegExp(`jig ${cmd}\\b`), cmd);
    assert.ok(text.startsWith("usage:") && text.endsWith("\n"), text);
    assert.equal(help(`${cmd} -h`), text, cmd);
  }
});

test("every subcommand that had no help answers it", () => {
  for (const words of [
    "context resolve", "context pending", "context guard", "context acknowledge",
    "knowledge check", "knowledge new", "knowledge paths", "knowledge paths add", "knowledge paths remove", "knowledge exemplars",
    "knowledge exemplars add", "knowledge stages remove", "knowledge summary", "knowledge supersede", "knowledge proposed",
    "knowledge accept", "knowledge reject", "knowledge decide", "knowledge inventory", "knowledge stale", "knowledge reviewed",
    "knowledge sources", "knowledge read", "knowledge changed", "knowledge adr-convention",
    "queue list", "queue next", "queue set", "queue move", "queue depend", "queue undepend", "queue remove", "queue request", "queue cancel", "queue prune",
    "spec new", "spec resume", "spec list", "spec read", "spec draft", "spec draft write", "spec plan", "spec stop", "spec done", "spec drop",
    "spec link", "spec item", "spec item add", "spec close", "spec remove", "spec epic", "spec ship",
    "checkout base", "checkout task",
    "pr", "pr fetch", "pr reviewers", "pr followup", "pr draft", "pr comments", "pr comments check", "pr comments post", "pr list", "pr cleanup",
    "notify test", "notify setup", "writes list", "writes ship",
  ]) {
    assert.match(help(`${words} --help`) ?? "no help", /^usage: .*jig /, words);
    assert.equal(help(`${words} -h`), help(`${words} --help`), words);
  }
});

test("the text is that subcommand's", () => {
  assert.equal(help("context guard --help"), `usage: jig context guard     [selectors]\n\n${CTX_USAGE.split("\n").at(-1) as string}\n`);
  assert.equal(help("context acknowledge --help"), "usage: jig context acknowledge --task <id> [--stage <stage> | --revoke] --files <list>|-\n");
  assert.equal(help("context --help"), `${CTX_USAGE}\n`);
  assert.equal(help("knowledge --help"), `${KM_USAGE}\n`);
  assert.equal(help("knowledge summary --help"), "usage: jig knowledge summary <id> <text>\n");
  assert.equal(help("knowledge paths add --help"), "usage: jig knowledge paths add|remove <id> <glob>\n");
  assert.equal(help("queue next --help"), `${QUEUE_USAGE}\n`);
  assert.equal(help("spec drop --help"), `${SPEC_USAGE}\n`);
  assert.equal(help("checkout task --help"), `${CHECKOUT_USAGE}\n`);
  assert.match(help("verify --help") as string, /--files <list>\|-/);
  assert.doesNotMatch(help("upgrade --help") as string, /jig (status|init) /);
  assert.match(help("upgrade --help") as string, /--branches/);
});

test("--help anywhere else is the word it was: a value, gh's, or a command that answers by itself", () => {
  for (const words of [
    "knowledge summary id --help", "knowledge new adr --help", "spec stop id --phase 1 --reason --help", "context guard --files --help",
    "verify --files --help", "status --json --help", "gh pr --help", "gh --help", "task show --help", "task --help", "config set --help",
    "staging ack --help", "spec --help", "queue --help", "writes --help", "refresh --help", "checkout --help", "notify --help",
    "help --help", "--help", "frobnicate --help", "knowledge frobnicate --help", "context frobnicate --help", "queue frobnicate --help",
  ]) {
    assert.equal(help(words), undefined, words);
  }
  assert.equal(commandHelp([]), undefined);
});

test("--help wins over --json: the usage as plain text, never inside the envelope", () => {
  assert.equal(help("metrics --help --json"), help("metrics --help"));
  assert.equal(help("queue next --help --json"), `${QUEUE_USAGE}\n`);
  assert.equal(help("queue --help --json"), `${QUEUE_USAGE}\n`);
  assert.equal(help("checkout --help --json"), `${CHECKOUT_USAGE}\n`);
  assert.match(help("writes --help --json") as string, /^usage: jig writes/);
  assert.match(help("refresh --help --json") as string, /^usage: jig refresh/);
});

test("jig help names the task commands an agent looks for", () => {
  for (const line of [/^ {2}task show <id> /m, /^ {2}task list\|current\|route/m, /^ {2}task red <id> /m, /^ {2}task findings <id> /m]) {
    assert.match(USAGE_BODY, line);
  }
});
