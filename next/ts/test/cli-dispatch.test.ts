// The `jig` command line itself, in-process through run(): the commands the usage names. `jig version` is cli.test.ts's.
//
// Moved from tests/dispatcher.t.sh (task bash-tests-to-ts-7): test_help_lists_commands, test_help_lists_self_update and
// test_help_lists_spec_{list,new,done,remove,close,epic}.
// Rests on adr-20261209-the-port-becomes-jig-with-bash-as-its-fallback (scripts/jig runs the port).

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { run } from "../src/cli/run.ts";
import { packageRoot, repoRoot } from "./helpers.ts";

async function cli(argv: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await run({
    argv,
    env: {},
    cwd: repoRoot,
    entryDir: path.join(packageRoot, "src", "cli"),
    io: { out: (s) => (out += s), err: (s) => (err += s) },
  });
  return { code, out, err };
}

test("help names every command the way a person looks for it: housekeeping, knowledge check, gh, self-update and the spec subcommands", async () => {
  const r = await cli(["help"]);
  assert.equal(r.code, 0);
  for (const phrase of [
    "housekeeping",
    "knowledge check",
    "gh <args>...",
    "self-update",
    "spec list",
    "spec new <id>",
    "spec done <task-id>",
    "spec remove <id>",
    "spec close <id>",
    "spec epic <id>",
  ]) {
    assert.ok(r.out.includes(phrase), `the usage names ${phrase}`);
  }
});
