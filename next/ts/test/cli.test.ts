import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { run } from "../src/cli/run.ts";
import { JsonEnvelope } from "../src/schemas/index.ts";
import { bashJig, cleanEnv, makeProject, packageRoot, proc, repoRoot, tmpDir } from "./helpers.ts";

async function cli(argv: string[], env: Record<string, string> = {}, extra: { baked?: string; entryDir?: string; cwd?: string } = {}) {
  let out = "";
  let err = "";
  const code = await run({
    argv,
    env,
    cwd: extra.cwd ?? repoRoot,
    entryDir: extra.entryDir ?? path.join(packageRoot, "src", "cli"),
    bakedVersion: extra.baked,
    io: { out: (s) => (out += s), err: (s) => (err += s) },
  });
  return { code, out, err };
}

test("no arguments, help, -h and --help print the usage and succeed", async () => {
  for (const argv of [[], ["help"], ["-h"], ["--help"]]) {
    const r = await cli(argv);
    assert.equal(r.code, 0);
    assert.match(r.out, /^jig \d+\.\d+\.\d+ — deterministic mechanics for agent-driven SDLC\n\nUsage: jig <command> \[args\]\n/);
    assert.doesNotMatch(r.out, /skeleton|not ported/);
    assert.equal(r.err, "");
  }
});

test("version and --version print what bash prints", async () => {
  const sh = bashJig(repoRoot, ["--version"]);
  for (const argv of [["version"], ["--version"]]) {
    const r = await cli(argv);
    assert.equal(r.code, sh.code);
    assert.equal(r.out, sh.stdout);
  }
});

test("a version nobody can read falls back to the one baked into the bundle", async () => {
  const r = await cli(["--version"], {}, { entryDir: "/", baked: "9.9.9" });
  assert.deepEqual([r.code, r.out], [0, "jig 9.9.9\n"]);
  const none = await cli(["--version"], {}, { entryDir: "/" });
  assert.equal(none.code, 1);
  assert.match(none.err, /^jig: error: cannot tell the version/);
});

// The one entry the port has and bash has not: `jig upgrade --branches` (adr-20261209-upgrade-branches-merges-the-base-into-open-branches).
const PORT_ONLY_USAGE = `  upgrade --branches [--by human]
                                 merge the base into each open branch left on an older
                                 Jig, skipping and naming the ones it must not touch
`;

test("the usage is the bash Jig's, word for word but for what only the port does, now that scripts/jig runs the port", async () => {
  const r = await cli(["help"]);
  const sh = bashJig(repoRoot, ["help"]);
  assert.equal(sh.code, 0);
  assert.ok(r.out.includes(PORT_ONLY_USAGE), "the port names upgrade --branches");
  assert.equal(r.out.replace(PORT_ONLY_USAGE, ""), sh.stdout);
  const unknown = await cli(["bogus"]);
  assert.equal(unknown.err.replace(PORT_ONLY_USAGE, ""), bashJig(repoRoot, ["bogus"]).stderr);
});

test("an unknown command and an unknown option are refused as bash refuses them", async () => {
  const r = await cli(["bogus"]);
  const sh = bashJig(repoRoot, ["bogus"]);
  assert.equal(r.code, sh.code);
  assert.equal(r.code, 1);
  assert.equal(r.out, "");
  assert.ok(r.err.endsWith("jig: error: unknown command: bogus\n"));
  assert.ok(sh.stderr.endsWith("jig: error: unknown command: bogus\n"));

  const v = await cli(["version", "foo"]);
  const shv = bashJig(repoRoot, ["version", "foo"]);
  assert.equal(v.code, shv.code);
  assert.equal(v.err, shv.stderr);
});

test("a malformed JIG_NOW is refused before any command, help included, as bash refuses it", async () => {
  for (const argv of [["help"], ["--version"], ["bogus"]]) {
    const r = await cli(argv, { JIG_NOW: "soon" });
    const sh = bashJig(repoRoot, argv, { JIG_NOW: "soon" });
    assert.equal(r.code, sh.code, argv.join(" "));
    assert.equal(r.err, sh.stderr, argv.join(" "));
    assert.equal(r.out, "");
  }
});

test("--json answers with one envelope line: the refusal, with its code", async (t) => {
  // Outside a repository: nothing has been written there, revision 0.
  const r = await cli(["queue", "bogus", "--json"], { JIG_NOW: "1790000000" }, { cwd: tmpDir(t) });
  assert.equal(r.code, 1);
  // `json_run` passes the producer's refusal through on stderr, besides the envelope.
  assert.match(r.err, /^jig: error: queue: unknown subcommand: bogus; usage: /);
  assert.equal(r.out.split("\n").length, 2, "one line and its newline");
  const env = JsonEnvelope.parse(JSON.parse(r.out));
  assert.ok("error" in env);
  assert.deepEqual([env.schema, env.revision, env.generated_at, env.error.code], [1, 0, "2026-09-21T14:13:20Z", "usage"]);
  assert.match(env.error.message, /^queue: unknown subcommand: bogus; usage: /);
});

test("the --json envelope reports the revision of the repository the command runs in, as json_run does", async (t) => {
  const root = makeProject(tmpDir(t));
  const sub = path.join(root, "a", "b");
  fs.mkdirSync(sub, { recursive: true });
  const dir = path.join(root, ".ai", "runtime", "revision");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "41"), "");
  fs.writeFileSync(path.join(dir, "1234"), "");
  const sh = bashJig(sub, ["task", "list", "--json"], { JIG_NOW: "1790000000" });
  assert.equal((JSON.parse(sh.stdout) as { revision: number }).revision, 1234, "bash reads the same counter from the subdirectory");
  for (const cwd of [root, sub]) {
    const r = await cli(["queue", "bogus", "--json"], { JIG_NOW: "1790000000" }, { cwd });
    const env = JsonEnvelope.parse(JSON.parse(r.out));
    assert.equal(env.revision, 1234, cwd);
  }
  // Not in a repository, 0.
  const outside = await cli(["queue", "bogus", "--json"], { JIG_NOW: "1790000000" }, { cwd: tmpDir(t) });
  assert.equal(JsonEnvelope.parse(JSON.parse(outside.out)).revision, 0);
});

test("--json with a bad JIG_NOW refuses inside its envelope, as bash's json_run does", async () => {
  const r = await cli(["--version", "--json"], { JIG_NOW: "soon" });
  assert.equal(r.code, 1);
  const env = JsonEnvelope.parse(JSON.parse(r.out));
  assert.ok("error" in env);
  assert.deepEqual(env.error, { code: "usage", message: "JIG_NOW must be seconds since the epoch, got 'soon'" });
});

test("the process entry point prints the same as the function", () => {
  const r = proc(process.execPath, [path.join(packageRoot, "src", "cli", "main.ts"), "--version"], { env: cleanEnv() });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, bashJig(repoRoot, ["--version"]).stdout);
});

test("a command that has no --json refuses the word in plain text, in its own words, as bash does", async (t) => {
  const root = makeProject(tmpDir(t));
  for (const argv of [["context", "--json"], ["init", "--json"], ["notify", "--json"]]) {
    const r = await cli(argv, { JIG_NOW: "1790000000" }, { cwd: root });
    const sh = bashJig(root, argv, { JIG_NOW: "1790000000" });
    assert.equal(r.code, 1, argv.join(" "));
    assert.equal(r.code, sh.code, argv.join(" "));
    assert.equal(r.out, sh.stdout, argv.join(" "));
    assert.equal(r.err, sh.stderr, argv.join(" "));
    assert.ok(!r.out.includes('"schema"'), "no envelope");
  }
  const words = {
    context: "jig: error: context: unknown argument: --json\n",
    init: "jig: error: init: unknown argument: --json\n",
    notify: "jig: error: notify: unknown subcommand: --json (usage: jig notify setup|test)\n",
  };
  for (const [cmd, line] of Object.entries(words)) assert.equal((await cli([cmd, "--json"], {}, { cwd: root })).err, line);
});

test("an unknown command with --json prints the usage and refuses in plain text, as bash does", async (t) => {
  const root = makeProject(tmpDir(t));
  const r = await cli(["frobnicate", "--json"], { JIG_NOW: "1790000000" }, { cwd: root });
  const sh = bashJig(root, ["frobnicate", "--json"], { JIG_NOW: "1790000000" });
  assert.equal(r.code, 1);
  assert.equal(r.code, sh.code);
  assert.equal(r.out, "");
  assert.ok(r.err.endsWith("jig: error: unknown command: frobnicate\n"));
  assert.ok(sh.stderr.endsWith("jig: error: unknown command: frobnicate\n"));
  assert.match(r.err, /^jig \S+ — /, "the usage comes first, on standard error");
});

test("--json among the words keeps the dispatcher from looking at JIG_NOW, except for a command that answers it", async (t) => {
  const root = makeProject(tmpDir(t));
  // `help` has no business with a malformed JIG_NOW once --json is there; without --json it is refused first.
  assert.equal((await cli(["help", "--json"], { JIG_NOW: "soon" }, { cwd: root })).code, 0);
  assert.equal((await cli(["help"], { JIG_NOW: "soon" }, { cwd: root })).code, 1);
  // A command that answers --json refuses the clock inside its envelope.
  const q = await cli(["queue", "--json"], { JIG_NOW: "soon" }, { cwd: root });
  assert.equal(q.code, 1);
  const env = JsonEnvelope.parse(JSON.parse(q.out));
  assert.ok("error" in env);
  assert.equal(env.error.message, "JIG_NOW must be seconds since the epoch, got 'soon'");
});
