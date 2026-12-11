// The go module (core/verify/profiles/go.ts) and go's detection, scenario by scenario: the toolchain it needs, a full run's verdicts,
// how `go vet` narrows to the changed packages and `go test` adds their importers, what forces the whole module (go.mod, go.sum,
// go.work, a deleted package, `go list` failing), the project's map decisions, `verify.full_run: ci`, the check table and a covered
// check. The tools are answered by the fake of profile-fake-tools.ts (canned `go version` and `go list` output) through the
// module's own environment prefix, and the check table is the one of the stock profiles/go/profile.yaml as `jig verify` hands it down.
// Moved from tests/profile-go.t.sh (task bash-tests-to-ts-6). Rests on adr-20260918-profiles-narrow-per-check-with-project-tools,
// adr-20261117-a-profile-declares-its-checks-in-a-table, adr-20261125-verify-ends-the-processes-it-started.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { systemClock } from "../src/core/clock.ts";
import type { JigCtx } from "../src/core/context.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { exec } from "../src/core/exec.ts";
import { paths } from "../src/core/os/paths.ts";
import { Profiles } from "../src/core/verify/profiles.ts";
import type { MergedRow } from "../src/core/verify/profiles.ts";
import { go } from "../src/core/verify/profiles/go.ts";
import { FakeProject, changed } from "./profile-fake-tools.ts";
import { repoRoot, tmpDir } from "./helpers.ts";

type T = { after(fn: () => void): void };

function profiles(t: T, files: Record<string, string> = {}): Profiles {
  const root = tmpDir(t);
  fs.mkdirSync(path.join(root, ".ai"), { recursive: true });
  fs.writeFileSync(path.join(root, ".ai", "config.yaml"), "");
  for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(root, rel), text);
  const ctx: JigCtx = { root: paths.fromOs(root), exec, clock: systemClock({}), env: {}, keys: KEY_LISTS, lib: path.join(repoRoot, "scripts", "lib") };
  return new Profiles(ctx, () => {});
}

const stockTable = (t: T): MergedRow[] => profiles(t).merged(path.join(repoRoot, "profiles", "go"), []);

const VERSION = "go version go1.22.1 darwin/arm64";
const V = `(${VERSION}`;
const GAP = (role: string): string => `profile.yaml names no check '${role}'; carry your edits onto the stock profile's new profile.yaml`;
const CHECKS = ["go vet", "go test"];
const IMPORTERS_IMP = "example.com/x/internal/foo %ROOT%/internal/foo\nexample.com/x/cmd/bar %ROOT%/cmd/bar";
const IMPORTERS_DEP = "%ROOT%/internal/foo std/fmt\n%ROOT%/cmd/bar example.com/x/internal/foo std/fmt";

/** What `go list` prints for the importers: the import paths and directories, then each directory's dependencies. */
const listing = (imp: string, dep: string) => [{ includes: "{{.ImportPath}}", out: imp }, { includes: "{{.Dir}}", out: dep }];

/** A go project over `table`: `go` on the PATH of the run, the packages internal/foo and cmd/bar (bar imports foo) when `list` is set. */
function goFx(t: T, table: MergedRow[]) {
  return (opts: { rc?: Record<string, number>; list?: boolean; bare?: boolean } = {}): FakeProject => {
    const p = new FakeProject(t, go, "go", table);
    if (opts.bare !== true) {
      p.file("internal/foo/foo.go", "package foo\n").file("cmd/bar/bar.go", "package bar\n");
      p.tool("go", {
        answers: { version: { out: VERSION } },
        ...(opts.rc !== undefined ? { rcBy: opts.rc } : {}),
        when: opts.list !== false ? listing(IMPORTERS_IMP, IMPORTERS_DEP) : [{ includes: "list -f", rc: 1 }],
      });
    }
    return p;
  };
}

// --- detect ---------------------------------------------------------------------------------------------------------

test("detect: a go.mod makes the project a go project; a project without one is not", (t) => {
  const withMod = profiles(t, { "go.mod": "module example.com/x\n" }).detect(path.join(repoRoot, "profiles"));
  assert.ok(withMod.includes("go"), withMod.join(" "));
  const without = profiles(t).detect(path.join(repoRoot, "profiles"));
  assert.ok(!without.includes("go"), without.join(" "));
});

// --- no toolchain ---------------------------------------------------------------------------------------------------

test("without go both checks skip with the same reason and the run ends 2", async (t) => {
  const p = goFx(t, stockTable(t))({ bare: true });
  const r = await p.run();
  assert.equal(r.code, 2, r.output);
  assert.equal(r.output, "go: static (go vet): skip (go not found in $PATH)\ngo: tests (go test): skip (go not found in $PATH)\n");
  assert.deepEqual(p.calls(), []);
});

// --- full (unscoped) run ---------------------------------------------------------------------------------------------

test("a full run passes with go's version in each verdict and runs vet ./... and test ./...; a failing vet and test each fail the run", async (t) => {
  const fx = goFx(t, stockTable(t));
  const ok = fx();
  const bad = fx({ rc: { vet: 1, test: 1 } });
  const [a, b] = await Promise.all([ok.run(), bad.run()]);
  assert.equal(a.code, 0, a.output);
  assert.equal(a.output, `go: static (go vet): pass ${V})\ngo: tests (go test): pass ${V})\n`);
  assert.deepEqual(ok.runs(...CHECKS), ["go vet ./...", "go test ./..."]);
  assert.equal(b.code, 1, b.output);
  assert.ok(b.output.includes(`go: static (go vet): fail ${V})\n`), b.output);
  assert.ok(b.output.includes(`go: tests (go test): fail ${V})\n`), b.output);
});

// --- narrowing: vet by package, test by package plus importers ----------------------------------------------------------

test("vet narrows to the changed package alone; a file under its testdata/ maps to that package, not to a testdata package", async (t) => {
  const fx = goFx(t, stockTable(t));
  const src = fx({ list: false });
  const golden = fx({ list: false }).file("internal/foo/testdata/golden.txt", "golden\n");
  const [a, b] = await Promise.all([src.run({ scope: changed(["internal/foo/foo.go"]) }), golden.run({ scope: changed(["internal/foo/testdata/golden.txt"]) })]);
  for (const r of [a, b]) assert.ok(r.output.includes(`go: static (go vet): pass (${VERSION}, scope: 1 packages)\n`), r.output);
  assert.deepEqual(src.runs("go vet"), ["go vet ./internal/foo"]);
  assert.deepEqual(golden.runs("go vet"), ["go vet ./internal/foo"]);
});

test("test runs the changed package plus every package that imports it, transitively through Deps; vet never adds importers", async (t) => {
  const p = goFx(t, stockTable(t))();
  const r = await p.run({ scope: changed(["internal/foo/foo.go"]) });
  assert.equal(r.code, 0, r.output);
  assert.equal(r.output, `go: static (go vet): pass (${VERSION}, scope: 1 packages)\ngo: tests (go test): pass (${VERSION}, scope: 2 packages)\n`);
  assert.deepEqual(p.runs(...CHECKS), ["go vet ./internal/foo", "go test ./cmd/bar ./internal/foo"]);
});

// --- what forces the whole module -------------------------------------------------------------------------------------

test("go.mod, go.sum and go.work each run both checks on the whole module and say why", async (t) => {
  const fx = goFx(t, stockTable(t));
  const files = ["go.mod", "go.sum", "go.work"];
  const ps = files.map(() => fx());
  const rs = await Promise.all(ps.map((p, i) => p.run({ scope: changed([files[i] as string]) })));
  const why = "scope: module-wide file changed, whole project)";
  for (const [i, r] of rs.entries()) {
    assert.equal(r.code, 0, r.output);
    assert.equal(r.output, `go: static (go vet): pass (${VERSION}, ${why}\ngo: tests (go test): pass (${VERSION}, ${why}\n`, files[i]);
    assert.deepEqual(ps[i]?.runs(...CHECKS), ["go vet ./...", "go test ./..."]);
  }
});

test("a documentation-only change skips both checks, and the run ends 2", async (t) => {
  const p = goFx(t, stockTable(t))();
  const r = await p.run({ scope: changed(["README.md"]) });
  assert.equal(r.code, 2, r.output);
  assert.equal(r.output, "go: static (go vet): skip (scope: no changed file maps to a package)\ngo: tests (go test): skip (scope: no changed file maps to a package)\n");
  assert.deepEqual(p.runs(...CHECKS), []);
});

test("a package that lost its last .go file runs the full set; so does a go list that fails, for test alone", async (t) => {
  const fx = goFx(t, stockTable(t));
  // The directory is still there, with a note in it, and `go list` answers for the packages that remain.
  const dead = fx().file("internal/dead/NOTES.md", "was here\n");
  const failing = fx({ list: false });
  const [a, b] = await Promise.all([dead.run({ scope: changed(["internal/dead/x.go"]) }), failing.run({ scope: changed(["internal/foo/foo.go"]) })]);
  assert.equal(a.code, 0, a.output);
  const gone = "scope: package './internal/dead' has no .go files, ran full set)";
  assert.equal(a.output, `go: static (go vet): pass (${VERSION}, ${gone}\ngo: tests (go test): pass (${VERSION}, ${gone}\n`);
  assert.deepEqual(dead.runs(...CHECKS), ["go vet ./...", "go test ./..."]);
  assert.equal(b.code, 0, b.output);
  // vet needs no importer graph, so it still narrows.
  assert.equal(b.output, `go: static (go vet): pass (${VERSION}, scope: 1 packages)\ngo: tests (go test): pass (${VERSION}, scope: go list failed, ran full set)\n`);
  assert.deepEqual(failing.runs(...CHECKS), ["go vet ./internal/foo", "go test ./..."]);
});

// --- the project's map ----------------------------------------------------------------------------------------------

test("a map decision names a package, a package that does not exist or ALL (both run the full set), or `-` (nothing)", async (t) => {
  const fx = goFx(t, stockTable(t));
  const decide = (path: string, decision: string) => ({ changed: [`${path}\t${decision}`], all: [] as string[] });
  const named = fx({ list: false });
  const missing = fx({ list: false });
  const all = fx({ list: false });
  const dash = fx({ list: false });
  const [a, b, c, d] = await Promise.all([
    named.run({ scope: changed(["unrelated.txt"]), mapped: decide("unrelated.txt", "./internal/foo") }),
    missing.run({ scope: changed(["unrelated.txt"]), mapped: decide("unrelated.txt", "./internal/nope") }),
    all.run({ scope: changed(["unrelated.txt"]), mapped: decide("unrelated.txt", "ALL") }),
    dash.run({ scope: changed(["README.md"]), mapped: decide("README.md", "-") }),
  ]);
  assert.equal(a.code, 0, a.output);
  assert.ok(a.output.includes(`go: static (go vet): pass (${VERSION}, scope: 1 packages)\n`), a.output);
  assert.deepEqual(named.runs("go vet"), ["go vet ./internal/foo"]);
  assert.equal(b.code, 0, b.output);
  assert.ok(b.output.includes(`go: static (go vet): pass (${VERSION}, scope: package './internal/nope' has no .go files, ran full set)\n`), b.output);
  assert.deepEqual(missing.runs("go vet"), ["go vet ./..."]);
  assert.equal(c.code, 0, c.output);
  assert.ok(c.output.includes(`go: static (go vet): pass (${VERSION}, scope: module-wide file changed, whole project)\n`), c.output);
  assert.deepEqual(all.runs(...CHECKS), ["go vet ./...", "go test ./..."]);
  assert.equal(d.code, 2, d.output);
  assert.equal(d.output, "go: static (go vet): skip (scope: no changed file maps to a package)\ngo: tests (go test): skip (scope: no changed file maps to a package)\n");
  assert.deepEqual(dash.runs(...CHECKS), []);
});

// --- verify.full_run: ci ---------------------------------------------------------------------------------------------

test("under full_run ci a go.mod change leaves vet and test to CI; the package named beside it still runs", async (t) => {
  const fx = goFx(t, stockTable(t));
  const only = fx();
  const beside = fx();
  // `go list` knows the one package only, so nothing imports it.
  Object.assign(beside.tools["go"] ?? {}, { when: listing("example.com/x/internal/foo %ROOT%/internal/foo", "%ROOT%/internal/foo std/fmt") });
  const [a, b] = await Promise.all([only.run({ scope: changed(["go.mod"], "ci") }), beside.run({ scope: changed(["internal/foo/foo.go", "go.mod"], "ci") })]);
  assert.equal(a.code, 2, a.output);
  assert.equal(a.output, "go: static (go vet): skip (scope: module-wide file changed, whole project, full set left to CI)\ngo: tests (go test): skip (scope: module-wide file changed, whole project, full set left to CI)\n");
  assert.deepEqual(only.runs(...CHECKS), []);
  assert.equal(b.code, 0, b.output);
  assert.equal(b.output, `go: static (go vet): pass (${VERSION}, scope: 1 packages, full set left to CI)\ngo: tests (go test): pass (${VERSION}, scope: 1 packages, full set left to CI)\n`);
  assert.deepEqual(beside.runs(...CHECKS), ["go vet ./internal/foo", "go test ./internal/foo"]);
});

// --- the check table ------------------------------------------------------------------------------------------------

test("the check table keeps every command line: a full run, a narrowed run, and one widened by a module-wide file", async (t) => {
  const fx = goFx(t, stockTable(t));
  const full = fx();
  const narrowed = fx();
  const widened = fx();
  const rs = await Promise.all([full.run(), narrowed.run({ scope: changed(["internal/foo/foo.go"]) }), widened.run({ scope: changed(["internal/foo/foo.go", "go.mod"]) })]);
  for (const r of rs) assert.equal(r.code, 0, r.output);
  assert.deepEqual(full.runs(...CHECKS), ["go vet ./...", "go test ./..."]);
  assert.deepEqual(narrowed.runs(...CHECKS), ["go vet ./internal/foo", "go test ./cmd/bar ./internal/foo"]);
  assert.deepEqual(widened.runs(...CHECKS), ["go vet ./...", "go test ./..."], "a module-wide file falls back to the full set");
});

test("the table is what runs: a changed row changes the command line, the selection landing where {selection} stands", async (t) => {
  const table = stockTable(t).map((r) => (r.role === "static" && r.field === "narrowed" ? { ...r, value: "vet -tags x {selection}" } : r));
  const p = goFx(t, table)();
  const r = await p.run({ scope: changed(["internal/foo/foo.go"]) });
  assert.equal(r.code, 0, r.output);
  assert.deepEqual(p.runs("go vet"), ["go vet -tags x ./internal/foo"]);
});

test("a table that names no check fails each check it would run, loudly and without starting a tool; the plan skips them with the same words", async (t) => {
  const p = goFx(t, [])();
  const r = await p.run();
  assert.equal(r.code, 1, r.output);
  assert.ok(r.output.includes(`go: static (go vet): fail (${GAP("static")})`), r.output);
  assert.ok(r.output.includes(`go: tests (go test): fail (${GAP("tests")})`), r.output);
  assert.deepEqual(p.runs(...CHECKS), []);
  const plan = await p.explain();
  assert.equal(plan.code, 0, plan.output);
  assert.ok(plan.output.includes(`PLAN go: static (go vet): skip (${GAP("static")})`), plan.output);
  assert.ok(plan.output.includes(`PLAN go: tests (go test): skip (${GAP("tests")})`), plan.output);
});

test("every role can be covered by another profile: the check says so and starts no tool, in a run and in a plan", async (t) => {
  const p = goFx(t, stockTable(t))();
  const covered = "static=other tests=other";
  const r = await p.run({ covered });
  assert.equal(r.code, 2, r.output);
  assert.equal(r.output, "go: static (go vet): skip (scope: covered by other, go:static)\ngo: tests (go test): skip (scope: covered by other, go:tests)\n");
  const plan = await p.explain({ covered });
  assert.equal(plan.code, 0, plan.output);
  assert.equal(plan.output, "PLAN go: static (go vet): skip (scope: covered by other, go:static)\nPLAN go: tests (go test): skip (scope: covered by other, go:tests)\n");
  assert.deepEqual(p.runs(...CHECKS), [], "no go ran");
});
