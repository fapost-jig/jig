// The `jig` command line itself, in-process through run(): what `jig version` prints, the words an unknown option of
// `version` is refused with, and the commands the usage names. Literal expectations only: the bash twin is gone once
// task delete-bash lands, and the other cli*.test.ts files hold what the two engines share.
//
// Moved from tests/dispatcher.t.sh (task bash-tests-to-ts-7): test_version_prints_semver,
// test_version_rejects_an_unknown_option, test_help_lists_commands, test_help_lists_self_update and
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

test("version prints `jig X.Y.Z` and succeeds, as does --version", async () => {
  for (const argv of [["version"], ["--version"]]) {
    const r = await cli(argv);
    assert.equal(r.code, 0, argv.join(" "));
    assert.match(r.out, /^jig \d+\.\d+\.\d+(\+[0-9a-z]+)?\n$/, argv.join(" "));
    assert.equal(r.err, "");
  }
});

test("version refuses an option it does not know, in words, with exit 1", async () => {
  const r = await cli(["version", "--bogus"]);
  assert.equal(r.code, 1);
  assert.equal(r.out, "");
  assert.match(r.err, /unknown option/);
  assert.ok(r.err.includes("--bogus"), r.err);
});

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
