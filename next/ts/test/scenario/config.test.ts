// `jig config` through the whole CLI (convention-test-layers, layer 3): the words of `config get`, and `--help` after a subcommand.
// What a value and its source are is test/config-get.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { tmpDir } from "../helpers.ts";
import { git, repoOnce, writeFile } from "../kit.ts";
import { jig } from "../task-helpers.ts";

const project = repoOnce("scenario-config", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "git.base_branch: main\n");
  writeFile(dir, ".gitignore", ".ai/config.local.yaml\n.ai/runtime/\n");
  return dir;
});

test("config get prints one key, and refuses no key, a second one, a flag, an unknown key and a project not initialised", async (t) => {
  const dir = project(t);
  writeFile(dir, ".ai/config.local.yaml", "agent.git: yes\n");
  assert.deepEqual(await jig(dir, ["config", "get", "git.base_branch"]), { code: 0, out: "git.base_branch: main (project: .ai/config.yaml)\n", err: "" });
  const odd = await jig(dir, ["config", "get", "agent.git"]);
  assert.equal(odd.code, 0);
  assert.match(odd.err, /^jig: warning: config: agent\.git: jig config set would refuse this value: /);
  const refused: Array<[string[], string]> = [
    [[], "config get: missing key (usage: jig config get <key>)"],
    [["agent.git", "route.depth"], "config get: unknown argument: route.depth (usage: jig config get <key>)"],
    [["agent.git", "--json"], "config get: unknown argument: --json (usage: jig config get <key>)"],
    [["nope"], "config get: nope is not a key jig reads (jig config keys lists every key)"],
  ];
  for (const [args, message] of refused) {
    assert.deepEqual(await jig(dir, ["config", "get", ...args]), { code: 1, out: "", err: `jig: error: ${message}\n` }, args.join(" "));
  }
  const bare = tmpDir(t);
  git(bare, "init", "-q", "-b", "main", ".");
  assert.equal((await jig(bare, ["config", "get", "agent.git"])).err, "jig: error: project is not initialised; run: jig init\n");
});

test("--help after a subcommand of config is the usage in plain text, --json beside it or not, and writes nothing", async (t) => {
  const dir = project(t);
  const help = await jig(dir, ["config", "help"]);
  assert.match(help.out, /^ {7}jig config get <key>$/m);
  for (const args of [["get", "--help"], ["set", "-h"], ["unset", "--help"], ["show", "--help"], ["keys", "--help"], ["keys", "--help", "--json"]]) {
    assert.deepEqual(await jig(dir, ["config", ...args]), help, args.join(" "));
  }
  assert.equal((await jig(dir, ["config", "bogus", "--help"])).code, 1);
});
