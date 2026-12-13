// The stock profile modules that declare `environment` (shell, python, go, rust, ruby, jvm, dotnet, dart, swift) run every project
// command through the environment's prefix, ask the environment — not this machine — whether a tool exists, and never fall back to
// the host. The prefix here is the fake environment of runenv-fake-env.ts: it logs what it is handed and answers as an environment
// that holds only the tools a test names; the host's PATH holds none of them.
// Moved from tests/profile-environment.t.sh (task bash-tests-to-ts-6).
// Rests on adr-20261001-checks-run-where-the-project-runs and adr-20261125-verify-ends-the-processes-it-started (the run's token
// goes before every command).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { dart } from "../src/core/verify/profiles/dart.ts";
import { dotnet } from "../src/core/verify/profiles/dotnet.ts";
import { go } from "../src/core/verify/profiles/go.ts";
import { jvm } from "../src/core/verify/profiles/jvm.ts";
import { python } from "../src/core/verify/profiles/python.ts";
import { ruby } from "../src/core/verify/profiles/ruby.ts";
import { rust } from "../src/core/verify/profiles/rust.ts";
import { shell } from "../src/core/verify/profiles/shell.ts";
import { swift } from "../src/core/verify/profiles/swift.ts";
import type { MergedRow } from "../src/core/verify/profiles.ts";
import type { ProfileInput, ProfileModule, ProfileResult } from "../src/core/verify/profile-run.ts";
import { fakeEnv } from "./runenv-fake-env.ts";
import type { FakeEnv, FakeEnvSpec } from "./runenv-fake-env.ts";
import { tmpDir } from "./helpers.ts";

type T = { after(fn: () => void): void };

const rows = (...r: Array<[string, string, string]>): MergedRow[] => r.map(([role, field, value]) => ({ role, field, value }));

const TABLES: Record<string, MergedRow[]> = {
  shell: rows(["lint", "narrowed", "-s bash -e SC1091 {selection}"], ["tests", "narrowed", "{selection}"]),
  python: rows(["lint", "full", "check ."], ["lint", "narrowed", "check {selection}"], ["typecheck", "full", "."], ["typecheck", "narrowed", "{selection}"], ["tests", "full", "[]"], ["tests", "narrowed", "{selection}"]),
  go: rows(["static", "command", "go"], ["static", "full", "vet ./..."], ["static", "narrowed", "vet {selection}"], ["tests", "command", "go"], ["tests", "full", "test ./..."], ["tests", "narrowed", "test {selection}"]),
  rust: rows(["style", "full", "fmt --all -- --check"], ["style", "narrowed", "fmt {selection} -- --check"], ["lint", "full", "clippy"], ["lint", "narrowed", "clippy {selection}"], ["tests", "full", "test"], ["tests", "narrowed", "test {selection}"]),
  ruby: rows(["lint", "command", "bundle exec rubocop"], ["lint", "narrowed", "{selection}"], ["tests", "narrowed", "{selection}"]),
  jvm: rows(["tests", "narrowed", "{selection}"]),
  dotnet: rows(["style", "command", "dotnet"], ["style", "full", "format --verify-no-changes"], ["style", "narrowed", "format --verify-no-changes --include {selection}"], ["tests", "command", "dotnet"], ["tests", "full", "test"], ["tests", "narrowed", "test {selection}"]),
  dart: rows(["static", "full", "analyze"], ["static", "narrowed", "analyze {selection}"], ["style", "command", "dart"], ["style", "full", "format --output=none --set-exit-if-changed ."], ["style", "narrowed", "format --output=none --set-exit-if-changed {selection}"], ["tests", "full", "test"], ["tests", "narrowed", "test {selection}"]),
  swift: rows(["build", "full", "build"], ["tests", "full", "test"]),
};

const MODULES: Record<string, ProfileModule> = { shell, python, go, rust, ruby, jvm, dotnet, dart, swift };

interface Setup {
  readonly root: string;
  readonly env: FakeEnv;
}

/** A project of the given files, and a fake environment holding `spec`'s tools. The host's PATH is a directory with nothing in it. */
function setup(t: T, files: Record<string, string>, spec: FakeEnvSpec): Setup {
  const dir = tmpDir(t);
  const root = path.join(dir, "proj");
  fs.mkdirSync(root);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text, rel === "tests/run.sh" ? { mode: 0o755 } : undefined);
  }
  fs.mkdirSync(path.join(dir, "no-tools"));
  return { root, env: fakeEnv(dir, spec) };
}

function run(profile: string, s: Setup, token = ""): Promise<ProfileResult> {
  const input: ProfileInput = { name: profile, dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: TABLES[profile] as MergedRow[], streams: "merged" };
  const noTools = path.join(path.dirname(s.root), "no-tools");
  return (MODULES[profile] as ProfileModule)(input, { root: s.root, env: { PATH: noTools, HOME: s.root }, tmpDir: s.root, exec: { prefix: s.env.prefix, token } });
}

/**
 * The commands the environment ran, without its asks "is this tool there" (`sh -c command -v`). A question about the checkout (git)
 * is answered on this machine and never reaches the environment, so none is filtered out: a `git` line here is a failure.
 */
const ran = (e: FakeEnv): string[] => {
  const calls = e.calls().filter((c) => !c.startsWith("sh -c command -v"));
  assert.deepEqual(calls.filter((c) => c === "git" || c.startsWith("git ")), [], "git reached the environment");
  return calls;
};

test("shell: shellcheck and tests/run.sh run through the prefix, every command carrying the run's token", { skip: process.platform === "win32" ? "tests/run.sh must be executable, which Windows does not record" : false }, async (t) => {
  const s = setup(t, { "scripts/a.sh": "true\n", "tests/run.sh": "exit 0\n" }, { tools: ["shellcheck", "tests/run.sh"], answers: [{ includes: "shellcheck --version", stdout: "version: 0.9.0\n" }] });
  const r = await run("shell", s, "tok1");
  assert.equal(r.code, 0, r.output);
  assert.equal(r.output, "shell: lint (shellcheck): pass (shellcheck 0.9.0)\nshell: tests (tests/run.sh): pass\n");
  assert.deepEqual(ran(s.env), ["shellcheck --version", "shellcheck -s bash -e SC1091 ./tests/run.sh", "shellcheck -s bash -e SC1091 ./scripts/a.sh", "tests/run.sh"]);
  assert.ok(s.env.rawCalls().every((c) => c.startsWith("env JIG_VERIFY_RUN=tok1 ")), s.env.rawCalls().join("\n"));
});

test("python: ruff and pytest come from the environment's PATH", async (t) => {
  const s = setup(t, { "pyproject.toml": '[project]\nname = "x"\n' }, { tools: ["ruff", "pytest"] });
  const r = await run("python", s);
  assert.equal(r.code, 0, r.output);
  for (const line of ["python: lint (ruff): pass (ruff 1.2.3)", "python: tests (pytest): pass (pytest 1.2.3)"]) assert.ok(r.output.includes(line), r.output);
  assert.deepEqual(ran(s.env), ["ruff --version", "ruff check .", "pytest --version", "pytest"]);
});

test("python: a host virtualenv the environment cannot run is ignored for the tool on the environment's PATH", async (t) => {
  const s = setup(t, { "pyproject.toml": '[project]\nname = "x"\n', ".venv/bin/pytest": "#!/nonexistent/python\n" }, { tools: ["pytest"], unrunnable: [".venv/bin/pytest"] });
  const r = await run("python", s);
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /python: tests \(pytest\): pass/);
  assert.ok(ran(s.env).includes(".venv/bin/pytest --version"), "the virtualenv's tool was asked about once");
  assert.ok(!ran(s.env).some((c) => c === ".venv/bin/pytest"), "and never run");
  assert.ok(ran(s.env).includes("pytest"));
});

test("go: vet and test run through the prefix", async (t) => {
  const s = setup(t, { "go.mod": "module x\n" }, { tools: ["go"] });
  const r = await run("go", s);
  assert.equal(r.code, 0, r.output);
  assert.equal(r.output, "go: static (go vet): pass (go 1.2.3)\ngo: tests (go test): pass (go 1.2.3)\n");
  assert.deepEqual(ran(s.env), ["go version", "go vet ./...", "go test ./..."]);
});

test("go: a narrowed run asks `go list` through the prefix and reads the environment's own paths", async (t) => {
  const s = setup(
    t,
    { "go.mod": "module x\n", "sub/a.go": "package sub\n", "main.go": "package main\n" },
    {
      tools: ["go"],
      answers: [
        { includes: "go version", stdout: "go version go1.22\n" },
        { includes: "{{.ImportPath}} {{.Dir}}", stdout: "x /app\nx/sub /app/sub\n" },
        { includes: "{{.Dir}} {{join", stdout: "/app x/sub\n/app/sub \n" },
        { includes: "pwd", stdout: "/app\n" },
      ],
    },
  );
  const input: ProfileInput = { name: "go", dir: "", explain: false, scope: { files: ["sub/a.go"], base: "", fullRun: "" }, mapped: undefined, covered: "", checks: TABLES["go"] as MergedRow[], streams: "merged" };
  const r = await go(input, { root: s.root, env: { PATH: path.join(path.dirname(s.root), "no-tools") }, tmpDir: s.root, exec: { prefix: s.env.prefix, token: "" } });
  assert.equal(r.code, 0, r.output);
  assert.equal(r.output, "go: static (go vet): pass (go version go1.22, scope: 1 packages)\ngo: tests (go test): pass (go version go1.22, scope: 2 packages)\n");
  const list = ran(s.env).filter((c) => c.startsWith("go list"));
  assert.equal(list.length, 2, "both queries went through the prefix");
  assert.ok(ran(s.env).includes("go vet ./sub"), ran(s.env).join("\n"));
  assert.ok(ran(s.env).includes("go test . ./sub"), ran(s.env).join("\n"));
});

test("a tool the environment lacks is a skip, never a run on the host", { skip: process.platform === "win32" ? "the host's go is a shell script" : false }, async (t) => {
  const s = setup(t, { "go.mod": "module x\n" }, { tools: [] });
  // A go on the host's own PATH: were the module to look at this machine it would find and run it.
  const hostBin = path.join(path.dirname(s.root), "host-bin");
  fs.mkdirSync(hostBin);
  const hostLog = path.join(path.dirname(s.root), "host-go.log");
  fs.writeFileSync(path.join(hostBin, "go"), `#!/bin/sh\necho ran >> '${hostLog}'\nexit 0\n`, { mode: 0o755 });
  const input: ProfileInput = { name: "go", dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: TABLES["go"] as MergedRow[], streams: "merged" };
  const r = await go(input, { root: s.root, env: { PATH: `${hostBin}:/usr/bin:/bin` }, tmpDir: s.root, exec: { prefix: s.env.prefix, token: "" } });
  assert.equal(r.code, 2);
  assert.match(r.output, /^go: static \(go vet\): skip/);
  assert.ok(!fs.existsSync(hostLog), "go ran on the host");
  assert.deepEqual(ran(s.env), []);
});

test("rust: cargo fmt, clippy and test run through the prefix", async (t) => {
  const s = setup(t, { "Cargo.toml": '[package]\nname = "x"\n' }, { tools: ["cargo"] });
  const r = await run("rust", s);
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /rust: style \(cargo fmt\): pass/);
  assert.match(r.output, /rust: lint \(cargo clippy\): pass/);
  assert.match(r.output, /rust: tests \(cargo test\): pass/);
  const calls = ran(s.env);
  for (const c of ["cargo fmt --all -- --check", "cargo clippy", "cargo test"]) assert.ok(calls.includes(c), `${c} in\n${calls.join("\n")}`);
});

test("ruby: bundle exec rubocop and rspec run through the prefix", async (t) => {
  const s = setup(t, { Gemfile: "source 'https://rubygems.org'\n", "Gemfile.lock": "GEM\n  specs:\n    rspec-core (3.13.0)\n    rubocop (1.60.0)\n" }, { tools: ["bundle"] });
  const r = await run("ruby", s);
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /ruby: lint \(rubocop\): pass/);
  assert.match(r.output, /ruby: tests \(rspec\): pass/);
  const calls = ran(s.env);
  for (const c of ["bundle exec rubocop", "bundle exec rspec"]) assert.ok(calls.includes(c), `${c} in\n${calls.join("\n")}`);
});

test("jvm: gradle comes from the environment's PATH", async (t) => {
  const s = setup(t, { "build.gradle": "" }, { tools: ["gradle"] });
  const r = await run("jvm", s);
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /jvm: tests \(gradle check\): pass/);
  assert.ok(ran(s.env).includes("gradle check"), ran(s.env).join("\n"));
});

test("jvm: the Maven wrapper runs through the prefix as `sh ./mvnw`", async (t) => {
  const s = setup(t, { "pom.xml": "", mvnw: "#!/bin/sh\nexit 0\n" }, { tools: ["sh"] });
  const r = await run("jvm", s);
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /jvm: tests \(mvn test\): pass/);
  assert.ok(ran(s.env).includes("sh ./mvnw test"), ran(s.env).join("\n"));
});

test("dotnet: format and test run through the prefix", async (t) => {
  const s = setup(t, { "App.sln": "" }, { tools: ["dotnet"] });
  const r = await run("dotnet", s);
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /dotnet: style \(dotnet format\): pass \(dotnet 1\.2\.3\)/);
  assert.match(r.output, /dotnet: tests \(dotnet test\): pass/);
  const calls = ran(s.env);
  for (const c of ["dotnet format --verify-no-changes", "dotnet test"]) assert.ok(calls.includes(c), `${c} in\n${calls.join("\n")}`);
});

test("dart: analyze, format and test run through the prefix", async (t) => {
  const s = setup(t, { "pubspec.yaml": "name: x\n" }, { tools: ["dart"] });
  const r = await run("dart", s);
  assert.equal(r.code, 0, r.output);
  for (const line of ["dart: static (dart analyze): pass", "dart: style (dart format): pass", "dart: tests (dart test): pass"]) assert.ok(r.output.includes(line), r.output);
  const calls = ran(s.env);
  for (const c of ["dart analyze", "dart format --output=none --set-exit-if-changed .", "dart test"]) assert.ok(calls.includes(c), `${c} in\n${calls.join("\n")}`);
});

test("swift: build and test run through the prefix", async (t) => {
  const s = setup(t, { "Package.swift": "" }, { tools: ["swift"] });
  const r = await run("swift", s);
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /swift: build \(swift build\): pass/);
  assert.match(r.output, /swift: tests \(swift test\): pass/);
  assert.deepEqual(ran(s.env).filter((c) => !c.includes("version")), ["swift build", "swift test"]);
});
