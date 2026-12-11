// The rust module (core/verify/profiles/rust.ts) and rust's detection, scenario by scenario: the toolchain it needs (cargo, then the
// rustfmt and clippy components), a full run's verdicts with each tool's version, how the three checks narrow to the crates the
// changed files belong to (`-p <crate>`), what forces the full set (lockfile, .cargo/, toolchain pin, root manifest, a file outside
// any crate), the project's map decisions, `verify.full_run: ci`, the check table, and a dropped or covered check. The tools are
// answered by the fake of profile-fake-tools.ts through the module's own environment prefix (no stub on a PATH), and the check
// table is the one of the stock profiles/rust/profile.yaml as `jig verify` hands it down. Detection runs `jig init` in-process.
// The one run of the real `jig verify --changed` with a project map is next/ts/test/verify-installed.test.ts.
// Moved from tests/profile-rust.t.sh (task bash-tests-to-ts-6). Rests on adr-20260918-profiles-narrow-per-check-with-project-tools,
// adr-20261117-a-profile-declares-its-checks-in-a-table, adr-20261118-a-layer-overrides-its-bases-checks-by-role,
// adr-20261125-verify-ends-the-processes-it-started.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { run as jigRun } from "../src/cli/run.ts";
import { systemClock } from "../src/core/clock.ts";
import type { JigCtx } from "../src/core/context.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { exec } from "../src/core/exec.ts";
import { paths } from "../src/core/os/paths.ts";
import { Profiles } from "../src/core/verify/profiles.ts";
import type { MergedRow } from "../src/core/verify/profiles.ts";
import { rust } from "../src/core/verify/profiles/rust.ts";
import { FakeProject, changed } from "./profile-fake-tools.ts";
import { cleanEnv, packageRoot, proc, repoRoot, tmpDir } from "./helpers.ts";

type T = { after(fn: () => void): void };

function profiles(t: T, files: Record<string, string> = {}): Profiles {
  const root = tmpDir(t);
  fs.mkdirSync(path.join(root, ".ai"), { recursive: true });
  fs.writeFileSync(path.join(root, ".ai", "config.yaml"), "");
  for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(root, rel), text);
  const ctx: JigCtx = { root: paths.fromOs(root), exec, clock: systemClock({}), env: {}, keys: KEY_LISTS, lib: path.join(repoRoot, "scripts", "lib") };
  return new Profiles(ctx, () => {});
}

const stockTable = (t: T): MergedRow[] => profiles(t).merged(path.join(repoRoot, "profiles", "rust"), []);

const FMT_V = "rustfmt 1.7.0-stable (abc 2024-01-01)";
const CLIPPY_V = "clippy 0.1.77 (abc 2024-01-01)";
const CARGO_V = "cargo 1.77.0 (abc 2024-01-01)";
const CHECKS = ["cargo fmt --check", "cargo clippy --all-targets", "cargo test"];
const GAP = (role: string): string => `profile.yaml names no check '${role}'; carry your edits onto the stock profile's new profile.yaml`;
const FULL_WHY = "full (root manifest, lockfile, toolchain pin or a file outside any crate changed)";

/** A rust project over `table`, `cargo` on the PATH of the run: rustfmt and clippy installed unless said otherwise. */
function rustFx(t: T, table: MergedRow[]) {
  return (opts: { fmt?: boolean; clippy?: boolean; rc?: Record<string, number>; cargo?: boolean } = {}): FakeProject => {
    const p = new FakeProject(t, rust, "rust", table);
    if (opts.cargo !== false) {
      p.tool("cargo", {
        answers: {
          "--version": { out: CARGO_V },
          "fmt --version": opts.fmt === false ? { rc: 1 } : { out: FMT_V },
          "clippy --version": opts.clippy === false ? { rc: 1 } : { out: CLIPPY_V },
        },
        ...(opts.rc !== undefined ? { rcBy: opts.rc } : {}),
      });
    }
    return p;
  };
}

/** A two-crate workspace: crate-a (crates/a) and crate-b (crates/b), and a root manifest with no [package] of its own. */
function workspace(p: FakeProject): FakeProject {
  return p
    .file("Cargo.toml", '[workspace]\nmembers = ["crates/a", "crates/b"]\n')
    .file("crates/a/Cargo.toml", '[package]\nname = "crate-a"\nversion = "0.1.0"\n')
    .file("crates/a/src/lib.rs", "pub fn a() {}\n")
    .file("crates/b/Cargo.toml", '[package]\nname = "crate-b"\nversion = "0.1.0"\n')
    .file("crates/b/src/lib.rs", "pub fn b() {}\n");
}

/** A single-crate project: the root Cargo.toml declares the package. */
function solo(p: FakeProject): FakeProject {
  return p.file("Cargo.toml", '[package]\nname = "solo"\nversion = "0.1.0"\n').file("src/main.rs", "fn main() {}\n");
}

// --- detect ---------------------------------------------------------------------------------------------------------

function freshRepo(t: T): string {
  const dir = tmpDir(t);
  proc("git", ["init", "-q", "-b", "main", "."], { cwd: dir, env: cleanEnv({ HOME: dir }) });
  proc("git", ["commit", "-q", "--allow-empty", "-m", "init"], { cwd: dir, env: cleanEnv({ HOME: dir }) });
  return dir;
}

async function jigInit(cwd: string): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await jigRun({
    argv: ["init", "--from", repoRoot, "--unreleased"],
    env: { ...cleanEnv({ HOME: cwd }), JIG_NOW: "1764633600", PWD: cwd },
    cwd,
    entryDir: path.join(packageRoot, "src", "cli"),
    io: { out: (x) => (out += x), err: (x) => (err += x) },
  });
  return { code, out, err };
}

test("jig init detects rust by a Cargo.toml", async (t) => {
  const root = freshRepo(t);
  fs.writeFileSync(path.join(root, "Cargo.toml"), '[package]\nname = "x"\nversion = "0.1.0"\n');
  const r = await jigInit(root);
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(r.out.includes("detected profiles:"), r.out);
  assert.match(r.out, /detected profiles:.*\brust\b/);
});

test("jig init detects no rust without a Cargo.toml", async (t) => {
  const root = freshRepo(t);
  const r = await jigInit(root);
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(!r.out.includes("rust"), r.out);
});

test("detect: a Cargo.toml makes the project a rust project; a project without one is not", (t) => {
  const withManifest = profiles(t, { "Cargo.toml": "[package]\nname = \"x\"\n" }).detect(path.join(repoRoot, "profiles"));
  assert.ok(withManifest.includes("rust"), withManifest.join(" "));
  assert.ok(!profiles(t).detect(path.join(repoRoot, "profiles")).includes("rust"));
});

// --- no cargo -------------------------------------------------------------------------------------------------------

test("without cargo every check skips with the same reason and the run ends 2", async (t) => {
  const p = workspace(rustFx(t, stockTable(t))({ cargo: false }));
  const r = await p.run();
  assert.equal(r.code, 2, r.output);
  assert.equal(r.output, "rust: style (cargo fmt): skip (cargo not found on PATH)\nrust: lint (cargo clippy): skip (cargo not found on PATH)\nrust: tests (cargo test): skip (cargo not found on PATH)\n");
  assert.deepEqual(p.calls(), []);
});

test("a check a layer dropped or another profile covers says so even without cargo, and not that cargo is missing", async (t) => {
  const table: MergedRow[] = [...stockTable(t), { role: "style", field: "drop", value: "warehouse" }, { role: "lint", field: "drop", value: "warehouse" }];
  const p = workspace(rustFx(t, table)({ cargo: false }));
  const r = await p.run({ covered: "tests=upper" });
  assert.equal(r.code, 2, r.output);
  assert.equal(r.output, "rust: style (cargo fmt): skip (scope: dropped by warehouse, rust:style)\nrust: lint (cargo clippy): skip (scope: dropped by warehouse, rust:lint)\nrust: tests (cargo test): skip (scope: covered by upper, rust:tests)\n");
});

// --- unscoped: pass, fail, version, missing components --------------------------------------------------------------

test("a full run passes with each tool's version in its verdict and runs the stock command lines; a failing tool fails its check", async (t) => {
  const fx = rustFx(t, stockTable(t));
  const ok = workspace(fx());
  const bad = workspace(fx({ rc: { fmt: 1, clippy: 1, test: 1 } }));
  const [a, b] = await Promise.all([ok.run(), bad.run()]);
  assert.equal(a.code, 0, a.output);
  assert.equal(a.output, `rust: style (cargo fmt): pass (${FMT_V})\nrust: lint (cargo clippy): pass (${CLIPPY_V})\nrust: tests (cargo test): pass (${CARGO_V})\n`);
  assert.deepEqual(ok.runs(...CHECKS), ["cargo fmt --check", "cargo clippy --all-targets -- -D warnings", "cargo test"]);
  assert.equal(b.code, 1, b.output);
  for (const line of ["rust: style (cargo fmt): fail", "rust: lint (cargo clippy): fail", "rust: tests (cargo test): fail"]) assert.ok(b.output.includes(line), b.output);
});

test("a missing rustfmt skips only the format check, a missing clippy only the lint", async (t) => {
  const fx = rustFx(t, stockTable(t));
  const noFmt = workspace(fx({ fmt: false }));
  const noClippy = workspace(fx({ clippy: false }));
  const [a, b] = await Promise.all([noFmt.run(), noClippy.run()]);
  assert.equal(a.code, 0, a.output);
  assert.equal(a.output, `rust: style (cargo fmt): skip (rustfmt not installed)\nrust: lint (cargo clippy): pass (${CLIPPY_V})\nrust: tests (cargo test): pass (${CARGO_V})\n`);
  assert.deepEqual(noFmt.runs("cargo fmt --check"), []);
  assert.equal(b.code, 0, b.output);
  assert.equal(b.output, `rust: style (cargo fmt): pass (${FMT_V})\nrust: lint (cargo clippy): skip (clippy not installed)\nrust: tests (cargo test): pass (${CARGO_V})\n`);
  assert.deepEqual(noClippy.runs("cargo clippy --all-targets"), []);
});

// --- narrowing: a changed source file narrows to its crate ----------------------------------------------------------

test("a change inside one crate narrows every check to -p <crate>, and the other crate is never named", async (t) => {
  const p = workspace(rustFx(t, stockTable(t))());
  const r = await p.run({ scope: changed(["crates/a/src/lib.rs"]) });
  assert.equal(r.code, 0, r.output);
  assert.equal(
    r.output,
    `rust: style (cargo fmt): pass (${FMT_V}, scope: crates crate-a)\nrust: lint (cargo clippy): pass (${CLIPPY_V}, scope: crates crate-a)\nrust: tests (cargo test): pass (${CARGO_V}, scope: crates crate-a)\n`,
  );
  assert.deepEqual(p.runs(...CHECKS), ["cargo fmt --check -p crate-a", "cargo clippy --all-targets -p crate-a -- -D warnings", "cargo test -p crate-a"]);
  assert.ok(!p.calls().join("\n").includes("crate-b"));
});

test("changes in two crates narrow to both, in the order the files came", async (t) => {
  const p = workspace(rustFx(t, stockTable(t))());
  const r = await p.run({ scope: changed(["crates/a/src/lib.rs", "crates/b/src/lib.rs"]) });
  assert.equal(r.code, 0, r.output);
  assert.ok(r.output.includes("scope: crates crate-a,crate-b"), r.output);
  assert.deepEqual(p.runs(...CHECKS), ["cargo fmt --check -p crate-a -p crate-b", "cargo clippy --all-targets -p crate-a -p crate-b -- -D warnings", "cargo test -p crate-a -p crate-b"]);
});

test("a member crate's own Cargo.toml, and a single-crate project's root Cargo.toml, narrow to the crate they declare", async (t) => {
  const fx = rustFx(t, stockTable(t));
  const member = workspace(fx());
  const root = solo(fx());
  const [a, b] = await Promise.all([member.run({ scope: changed(["crates/a/Cargo.toml"]) }), root.run({ scope: changed(["Cargo.toml"]) })]);
  assert.equal(a.code, 0, a.output);
  assert.ok(a.output.includes("scope: crates crate-a"), a.output);
  assert.deepEqual(member.runs("cargo test"), ["cargo test -p crate-a"]);
  assert.equal(b.code, 0, b.output);
  assert.ok(b.output.includes("scope: crates solo"), b.output);
  assert.deepEqual(root.runs("cargo test"), ["cargo test -p solo"]);
});

// --- what runs the full set -----------------------------------------------------------------------------------------

test("the lockfile, cargo's own configuration, the toolchain pin, a workspace root manifest and a file outside every crate each run the full set", async (t) => {
  const fx = rustFx(t, stockTable(t));
  const cases = ["Cargo.lock", ".cargo/config.toml", "rust-toolchain.toml", "Cargo.toml", "notes.txt"];
  const ps = cases.map((f) => f === "Cargo.toml" ? workspace(fx()) : workspace(fx()).file(f));
  const rs = await Promise.all(ps.map((p, i) => p.run({ scope: changed([cases[i] as string]) })));
  for (const [i, r] of rs.entries()) {
    assert.equal(r.code, 0, r.output);
    assert.ok(r.output.includes(`scope: ${FULL_WHY}`), `${cases[i]}: ${r.output}`);
    assert.deepEqual(ps[i]?.runs(...CHECKS), ["cargo fmt --check", "cargo clippy --all-targets -- -D warnings", "cargo test"], cases[i]);
  }
});

// A glob like `.cargo/*` must stay a pattern: a deleted .cargo/config.toml still matches it although another file of .cargo/ sits on
// disk, and so does not fall through to the crate lookup, which in a single-crate project would narrow to that crate.
test("a deleted .cargo/config.toml runs the full set although a sibling file is on disk, in a single-crate project", async (t) => {
  const p = solo(rustFx(t, stockTable(t))()).file(".cargo/other.toml");
  const r = await p.run({ scope: changed([".cargo/config.toml"]) });
  assert.equal(r.code, 0, r.output);
  assert.ok(r.output.includes(`scope: ${FULL_WHY}`), r.output);
  assert.deepEqual(p.runs("cargo test"), ["cargo test"]);
  assert.ok(!p.calls().join("\n").includes(" -p "));
});

// --- the project's map ----------------------------------------------------------------------------------------------

test("a map that marks every changed path `-` skips every check and the run ends 2", async (t) => {
  const p = workspace(rustFx(t, stockTable(t))());
  const r = await p.run({ scope: changed(["README.md"]), mapped: { changed: ["README.md\t-"], all: [] } });
  assert.equal(r.code, 2, r.output);
  assert.equal(
    r.output,
    "rust: style (cargo fmt): skip (scope: no changed file affects this check)\nrust: lint (cargo clippy): skip (scope: no changed file affects this check)\nrust: tests (cargo test): skip (scope: no changed file affects this check)\n",
  );
  assert.deepEqual(p.runs(...CHECKS), []);
});

test("a map decision naming a crate overrides the builtin mapping; one naming a crate the project does not declare runs the full set", async (t) => {
  const fx = rustFx(t, stockTable(t));
  const named = workspace(fx());
  const unknown = workspace(fx());
  const decide = (crate: string) => ({ changed: [`crates/a/src/lib.rs\t${crate}`], all: [] as string[] });
  const [a, b] = await Promise.all([
    named.run({ scope: changed(["crates/a/src/lib.rs"]), mapped: decide("crate-b") }),
    unknown.run({ scope: changed(["crates/a/src/lib.rs"]), mapped: decide("no-such-crate") }),
  ]);
  assert.equal(a.code, 0, a.output);
  assert.ok(a.output.includes("scope: crates crate-b"), a.output);
  assert.deepEqual(named.runs("cargo test"), ["cargo test -p crate-b"]);
  assert.equal(b.code, 0, b.output);
  assert.ok(b.output.includes("crate 'no-such-crate' not declared, ran full set"), b.output);
  assert.ok(!unknown.calls().join("\n").includes(" -p "));
});

// --- verify.full_run: ci --------------------------------------------------------------------------------------------

test("under full_run ci a Cargo.lock change leaves fmt, clippy and test to CI, and the run ends 2", async (t) => {
  const p = workspace(rustFx(t, stockTable(t))()).file("Cargo.lock");
  const r = await p.run({ scope: changed(["Cargo.lock"], "ci") });
  assert.equal(r.code, 2, r.output);
  const left = `skip (scope: ${FULL_WHY}, full set left to CI)`;
  assert.equal(r.output, `rust: style (cargo fmt): ${left}\nrust: lint (cargo clippy): ${left}\nrust: tests (cargo test): ${left}\n`);
  assert.deepEqual(p.runs(...CHECKS), []);
});

test("under full_run ci the crate named beside a Cargo.lock change still gets fmt, clippy and test", async (t) => {
  const p = workspace(rustFx(t, stockTable(t))()).file("Cargo.lock");
  const r = await p.run({ scope: changed(["crates/a/src/lib.rs", "Cargo.lock"], "ci") });
  assert.equal(r.code, 0, r.output);
  const left = "scope: crates crate-a, full set left to CI)";
  assert.equal(r.output, `rust: style (cargo fmt): pass (${FMT_V}, ${left}\nrust: lint (cargo clippy): pass (${CLIPPY_V}, ${left}\nrust: tests (cargo test): pass (${CARGO_V}, ${left}\n`);
  assert.deepEqual(p.runs(...CHECKS), ["cargo fmt --check -p crate-a", "cargo clippy --all-targets -p crate-a -- -D warnings", "cargo test -p crate-a"]);
});

// --- the check table ------------------------------------------------------------------------------------------------

test("the check table keeps every command line: a full run, a narrowed run, and one widened by the lockfile", async (t) => {
  const fx = rustFx(t, stockTable(t));
  const full = workspace(fx());
  const narrowed = workspace(fx());
  const widened = workspace(fx());
  const rs = await Promise.all([
    full.run(),
    narrowed.run({ scope: changed(["crates/a/src/lib.rs", "crates/b/src/lib.rs"]) }),
    widened.run({ scope: changed(["crates/a/src/lib.rs", "Cargo.lock"]) }),
  ]);
  for (const r of rs) assert.equal(r.code, 0, r.output);
  const all = ["cargo fmt --check", "cargo clippy --all-targets -- -D warnings", "cargo test"];
  assert.deepEqual(full.runs(...CHECKS), all);
  assert.deepEqual(narrowed.runs(...CHECKS), ["cargo fmt --check -p crate-a -p crate-b", "cargo clippy --all-targets -p crate-a -p crate-b -- -D warnings", "cargo test -p crate-a -p crate-b"]);
  assert.deepEqual(widened.runs(...CHECKS), all, "a lockfile falls back to the full set");
});

test("the table is what runs: a changed row changes the command line, the selection landing where {selection} stands", async (t) => {
  const table = stockTable(t).map((r) => (r.role === "lint" && r.field === "narrowed" ? { ...r, value: "clippy {selection} --all-targets -- -W clippy::pedantic" } : r));
  const p = workspace(rustFx(t, table)());
  const r = await p.run({ scope: changed(["crates/a/src/lib.rs"]) });
  assert.equal(r.code, 0, r.output);
  assert.deepEqual(p.runs("cargo clippy --all-targets", "cargo clippy -p"), ["cargo clippy -p crate-a --all-targets -- -W clippy::pedantic"]);
});

test("a table that names no check fails each check it would run, loudly and without starting a check; the plan skips them with the same words", async (t) => {
  const p = workspace(rustFx(t, [])());
  const r = await p.run();
  assert.equal(r.code, 1, r.output);
  for (const [role, label] of [["style", "cargo fmt"], ["lint", "cargo clippy"], ["tests", "cargo test"]] as const) {
    assert.ok(r.output.includes(`rust: ${role} (${label}): fail (${GAP(role)})`), r.output);
  }
  assert.deepEqual(p.runs(...CHECKS), []);
  const plan = await p.explain();
  assert.equal(plan.code, 0, plan.output);
  for (const [role, label] of [["style", "cargo fmt"], ["lint", "cargo clippy"], ["tests", "cargo test"]] as const) {
    assert.ok(plan.output.includes(`PLAN rust: ${role} (${label}): skip (${GAP(role)})`), plan.output);
  }
});

test("every role can be covered by another profile: the check says so and starts no cargo at all, not even a probe, in a run and in a plan", async (t) => {
  const p = workspace(rustFx(t, stockTable(t))());
  const covered = "style=other lint=other tests=other";
  const r = await p.run({ covered });
  assert.equal(r.code, 2, r.output);
  assert.equal(r.output, "rust: style (cargo fmt): skip (scope: covered by other, rust:style)\nrust: lint (cargo clippy): skip (scope: covered by other, rust:lint)\nrust: tests (cargo test): skip (scope: covered by other, rust:tests)\n");
  assert.deepEqual(p.calls(), [], "no cargo ran");
  const plan = await p.explain({ covered });
  assert.equal(plan.code, 0, plan.output);
  assert.equal(plan.output, "PLAN rust: style (cargo fmt): skip (scope: covered by other, rust:style)\nPLAN rust: lint (cargo clippy): skip (scope: covered by other, rust:lint)\nPLAN rust: tests (cargo test): skip (scope: covered by other, rust:tests)\n");
  assert.deepEqual(p.calls(), [], "no cargo ran under explain");
});
