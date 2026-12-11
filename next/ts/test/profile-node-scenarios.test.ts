// The node module (core/verify/profiles/node.ts) and node's detection, scenario by scenario: the package manager and its
// version in the verdict, the scripts a project declares, how lint narrows through the project's eslint and test through its jest or
// vitest, what forces the full set, assets that map to no test, `verify.full_run: ci`, the plan, the check table and a covered check.
// The tools are answered by the fake of profile-fake-tools.ts, through the module's own environment prefix (no stub on a PATH), and
// the check table is the one of the stock profiles/node/profile.yaml as `jig verify` hands it down. Each scenario runs on a
// project of its own, the variants of one branch side by side.
// Moved from tests/profile-node.t.sh (task bash-tests-to-ts-6). Rests on adr-20260918-profiles-narrow-per-check-with-project-tools,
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
import { node } from "../src/core/verify/profiles/node.ts";
import { FakeProject, changed } from "./profile-fake-tools.ts";
import { repoRoot, tmpDir } from "./helpers.ts";

type T = { after(fn: () => void): void };

/** The table `jig verify` hands the node profile: the merged rows of the stock profile.yaml. */
function stockTable(t: T): MergedRow[] {
  const root = tmpDir(t);
  fs.mkdirSync(path.join(root, ".ai"), { recursive: true });
  fs.writeFileSync(path.join(root, ".ai", "config.yaml"), "");
  const ctx: JigCtx = { root: paths.fromOs(root), exec, clock: systemClock({}), env: {}, keys: KEY_LISTS, lib: path.join(repoRoot, "scripts", "lib") };
  return new Profiles(ctx, () => {}).merged(path.join(repoRoot, "profiles", "node"), []);
}

const pkg = (scripts: Record<string, string>, deps?: Record<string, string>): string => JSON.stringify({ scripts, ...(deps !== undefined ? { devDependencies: deps } : {}) }, null, 2);
const ALL_SCRIPTS = { test: "echo ok", lint: "echo ok", typecheck: "echo ok" };
const JEST = { jest: "^29.0.0" };
const VITEST = { vitest: "^1.0.0" };

/** A node project over the stock table; `fx` makes the next one. */
function nodeFx(t: T, table: MergedRow[]) {
  return (scripts: Record<string, string> | undefined, deps?: Record<string, string>): FakeProject => {
    const p = new FakeProject(t, node, "node", table);
    p.file("package.json", scripts === undefined ? "{}\n" : pkg(scripts, deps));
    return p;
  };
}

// --- detect ---------------------------------------------------------------------------------------------------------

test("detect: a package.json makes the project a node project", (t) => {
  const root = tmpDir(t);
  fs.mkdirSync(path.join(root, ".ai"), { recursive: true });
  fs.writeFileSync(path.join(root, ".ai", "config.yaml"), "");
  fs.writeFileSync(path.join(root, "package.json"), "{}\n");
  const ctx: JigCtx = { root: paths.fromOs(root), exec, clock: systemClock({}), env: {}, keys: KEY_LISTS, lib: path.join(repoRoot, "scripts", "lib") };
  assert.ok(new Profiles(ctx, () => {}).detect(path.join(repoRoot, "profiles")).includes("node"));
});

// --- no manager, no scripts -----------------------------------------------------------------------------------------

test("without any package manager on the PATH every check skips by name and the run ends 2; the chosen manager is the one named", async (t) => {
  const fx = nodeFx(t, stockTable(t));
  const none = fx(ALL_SCRIPTS);
  const r = await none.run();
  assert.equal(r.code, 2, r.output);
  assert.equal(r.output, "node: tests (npm test): skip (no test script or npm not found)\nnode: lint (npm run lint): skip (no lint script or npm not found)\nnode: typecheck (npm run typecheck): skip (no typecheck script or npm not found)\n");
  const pnpm = fx({ test: "echo ok" }).file("pnpm-lock.yaml");
  const q = await pnpm.run();
  assert.equal(q.code, 2, q.output);
  assert.match(q.output, /^node: tests \(pnpm test\): skip \(no test script or pnpm not found\)\n/);
});

test("a project that declares no script skips all three checks even with npm present", async (t) => {
  const p = nodeFx(t, stockTable(t))(undefined).tool("npm", { version: "9.9.9" });
  const r = await p.run();
  assert.equal(r.code, 2, r.output);
  assert.equal(
    r.output,
    "node: tests (npm test): skip (no test script or npm not found)\nnode: lint (npm run lint): skip (no lint script or npm not found)\nnode: typecheck (npm run typecheck): skip (no typecheck script or npm not found)\n",
  );
  assert.deepEqual(p.calls(), []);
});

// --- full run -------------------------------------------------------------------------------------------------------

test("a full run passes with npm's version in each verdict and runs the three scripts; a failing script fails the run with exit 1", async (t) => {
  const fx = nodeFx(t, stockTable(t));
  const ok = fx(ALL_SCRIPTS).tool("npm", { version: "10.2.0" });
  const r = await ok.run();
  assert.equal(r.code, 0, r.output);
  assert.equal(r.output, "node: tests (npm test): pass (10.2.0)\nnode: lint (npm run lint): pass (10.2.0)\nnode: typecheck (npm run typecheck): pass (10.2.0)\n");
  assert.deepEqual(ok.calls(), ["npm test", "npm run lint", "npm run typecheck"]);
  const bad = fx({ test: "exit 1" }).tool("npm", { version: "10.2.0", rc: 1 });
  const f = await bad.run();
  assert.equal(f.code, 1, f.output);
  assert.match(f.output, /^node: tests \(npm test\): fail \(10\.2\.0\)\n/);
});

// --- the package manager --------------------------------------------------------------------------------------------

test("the manager comes from package.json's packageManager field, else the lock file, else npm; bun runs `bun run test`", async (t) => {
  const fx = nodeFx(t, stockTable(t));
  const field = fx(undefined).file("package.json", '{\n  "packageManager": "pnpm@8.6.0",\n  "scripts": {"test": "echo ok"}\n}\n').tool("pnpm", { version: "8.6.0" });
  const pnpmLock = fx({ test: "echo ok" }).file("pnpm-lock.yaml").tool("pnpm", { version: "8.0.0" });
  const yarn = fx({ test: "echo ok" }).file("yarn.lock").tool("yarn", { version: "1.22.0" });
  const bun = fx({ test: "echo ok" }).file("bun.lockb").tool("bun", { version: "1.1.0" });
  const bunText = fx({ test: "echo ok" }).file("bun.lock").tool("bun", { version: "1.1.0" });
  const [a, b, c, d, e] = await Promise.all([field.run(), pnpmLock.run(), yarn.run(), bun.run(), bunText.run()]);
  assert.match(a.output, /^node: tests \(pnpm test\): pass \(8\.6\.0\)\n/);
  assert.deepEqual(field.calls(), ["pnpm test"]);
  assert.match(b.output, /^node: tests \(pnpm test\): pass\b/);
  assert.match(c.output, /^node: tests \(yarn test\): pass\b/);
  // `bun test` is Bun's own test runner and ignores the "test" script: only `bun run test` runs it.
  assert.match(d.output, /^node: tests \(bun run test\): pass\b/);
  assert.deepEqual(bun.calls(), ["bun run test"]);
  assert.match(e.output, /^node: tests \(bun run test\): pass\b/);
});

// --- lint -----------------------------------------------------------------------------------------------------------

test("lint narrows to the changed files through the project's own eslint, and runs the full script when it cannot", async (t) => {
  const fx = nodeFx(t, stockTable(t));
  const scope = (files: string[], over = {}) => ({ scope: changed(files), ...over });
  const eslint = { version: "8.5.0" };
  const narrow = fx({ lint: "eslint ." }).tool("npm", { version: "10.0.0" }).tool("eslint", eslint, "node_modules/.bin/eslint").file("a.ts").file("b.ts").file("README.md", "# doc\n");
  const notEslint = fx({ lint: "prettier --check ." }).tool("npm", { version: "10.0.0" }).tool("eslint", eslint, "node_modules/.bin/eslint").file("a.ts");
  const noBinary = fx({ lint: "eslint ." }).tool("npm", { version: "10.0.0" }).file("a.ts");
  const config = fx({ lint: "eslint ." }).tool("npm", { version: "10.0.0" }).tool("eslint", eslint, "node_modules/.bin/eslint");
  const docs = fx({ lint: "eslint ." }).tool("npm", { version: "10.0.0" }).tool("eslint", eslint, "node_modules/.bin/eslint").file("README.md", "# doc\n");
  const [n, ne, nb, cf, dc] = await Promise.all([
    narrow.run(scope(["a.ts", "b.ts", "README.md"])),
    notEslint.run(scope(["a.ts"])),
    noBinary.run(scope(["a.ts"])),
    config.run(scope(["package.json"])),
    docs.run(scope(["README.md"])),
  ]);
  assert.equal(n.code, 0, n.output);
  assert.match(n.output, /node: lint \(npm run lint\): pass \(8\.5\.0, scope: eslint, 2 files\)\n/);
  assert.deepEqual(narrow.calls(), ["eslint a.ts b.ts"]);
  assert.match(ne.output, /node: lint \(npm run lint\): pass \(10\.0\.0, scope: not narrowable, ran full set\)\n/);
  assert.deepEqual(notEslint.calls(), ["npm run lint"]);
  assert.match(nb.output, /node: lint \(npm run lint\): pass \(10\.0\.0, scope: not narrowable, ran full set\)\n/);
  assert.deepEqual(noBinary.calls(), ["npm run lint"]);
  assert.match(cf.output, /node: lint \(npm run lint\): pass \(10\.0\.0, scope: project configuration changed, whole project\)\n/);
  assert.deepEqual(config.calls(), ["npm run lint"]);
  assert.equal(dc.code, 2, dc.output);
  assert.match(dc.output, /node: lint \(npm run lint\): skip \(scope: no changed lintable files\)\n/);
  assert.deepEqual(docs.calls(), []);
});

// --- test through jest ----------------------------------------------------------------------------------------------

test("test narrows through jest --findRelatedTests once --listTests found related tests, and falls back to the full script otherwise", async (t) => {
  const fx = nodeFx(t, stockTable(t));
  const jest = (related: number) => fx({ test: "jest" }, JEST).tool("npm", { version: "10.0.0" }).tool("jest", { version: "29.0.0", related }, "node_modules/.bin/jest");
  const some = jest(2).file("a.ts");
  const none = jest(0).file("a.ts");
  const lock = jest(3);
  const empty = jest(1).file("README.md", "# doc\n");
  const gone = jest(1);
  const mapped = jest(1).file("a.ts").file("custom.test.ts");
  const [s, n, l, e, g, m] = await Promise.all([
    some.run({ scope: changed(["a.ts"]) }),
    none.run({ scope: changed(["a.ts"]) }),
    lock.run({ scope: changed(["package-lock.json"]) }),
    empty.run({ scope: changed(["README.md"]) }),
    // A deleted tracked file is still "changed": the map can point at a test file that no longer exists; that never selects nothing.
    gone.run({ scope: changed(["gone.ts"]), mapped: { changed: ["gone.ts\tgone.test.ts"], all: [] } }),
    mapped.run({ scope: changed(["a.ts"]), mapped: { changed: ["a.ts\tcustom.test.ts"], all: [] } }),
  ]);
  assert.equal(s.code, 0, s.output);
  assert.match(s.output, /node: tests \(npm test\): pass \(29\.0\.0, scope: jest related, 2 files\)\n/);
  assert.deepEqual(some.callsOf("jest"), ["jest --listTests --findRelatedTests a.ts", "jest --findRelatedTests a.ts"]);
  assert.match(n.output, /node: tests \(npm test\): pass \(10\.0\.0, scope: jest finds no related tests, ran full set\)\n/);
  assert.deepEqual(none.calls().filter((c) => c === "npm test"), ["npm test"]);
  assert.match(l.output, /node: tests \(npm test\): pass \(10\.0\.0, scope: package-lock\.json can affect any test, ran full set\)\n/);
  assert.deepEqual(lock.callsOf("jest"), []);
  assert.equal(e.code, 2, e.output);
  assert.match(e.output, /node: tests \(npm test\): skip \(scope: no changed file maps to a test\)\n/);
  assert.deepEqual(empty.callsOf("jest"), []);
  assert.equal(g.code, 0, g.output);
  assert.match(g.output, /node: tests \(npm test\): pass \(10\.0\.0, scope: filter 'gone\.test\.ts' selects no tests, ran full set\)\n/);
  assert.deepEqual(gone.callsOf("jest"), []);
  assert.match(m.output, /node: tests \(npm test\): pass \(29\.0\.0, scope: jest related, 1 files\)\n/);
  assert.ok(mapped.callsOf("jest").includes("jest --findRelatedTests custom.test.ts"), mapped.calls().join("\n"));
  assert.ok(!mapped.calls().some((c) => c.includes("a.ts")), "the map's filter replaces the builtin one");
});

// --- test through vitest --------------------------------------------------------------------------------------------

test("test narrows through vitest only for a changed test file; any other source file runs the full script", async (t) => {
  const fx = nodeFx(t, stockTable(t));
  const vitest = () => fx({ test: "vitest run" }, VITEST).tool("npm", { version: "10.0.0" }).tool("vitest", { version: "1.4.0" }, "node_modules/.bin/vitest");
  const file = vitest().file("a.test.ts");
  const source = vitest().file("a.ts");
  const [f, s] = await Promise.all([file.run({ scope: changed(["a.test.ts"]) }), source.run({ scope: changed(["a.ts"]) })]);
  assert.equal(f.code, 0, f.output);
  assert.match(f.output, /node: tests \(npm test\): pass \(1\.4\.0, scope: vitest related, 1 files\)\n/);
  assert.deepEqual(file.callsOf("vitest"), ["vitest run a.test.ts"]);
  // vitest's own `related` runs the tests it selects rather than listing them, so a source file is never narrowed through it.
  assert.match(s.output, /node: tests \(npm test\): pass \(10\.0\.0, scope: no related tests found for a\.ts, ran full set\)\n/);
  assert.deepEqual(source.calls().filter((c) => c.startsWith("vitest")), []);
  assert.deepEqual(source.callsOf("npm"), ["npm test"]);
});

// --- typecheck ------------------------------------------------------------------------------------------------------

test("typecheck never narrows: a scoped run runs the whole script", async (t) => {
  const p = nodeFx(t, stockTable(t))({ typecheck: "tsc --noEmit" }).tool("npm", { version: "10.0.0" }).file("a.ts");
  const r = await p.run({ scope: changed(["a.ts"]) });
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /node: typecheck \(npm run typecheck\): pass \(10\.0\.0, scope: not narrowable, ran full set\)\n/);
  assert.deepEqual(p.calls(), ["npm run typecheck"]);
});

// --- assets ---------------------------------------------------------------------------------------------------------

test("a stylesheet maps to no test; one under public/ or test fixtures runs the full script; one beside its source runs only the source's test", async (t) => {
  const fx = nodeFx(t, stockTable(t));
  const jest = () => fx({ test: "jest" }, JEST).tool("npm", { version: "10.0.0" }).tool("jest", { version: "29.0.0", related: 1 }, "node_modules/.bin/jest");
  const vitest = () => fx({ test: "vitest run" }, VITEST).tool("npm", { version: "10.0.0" }).tool("vitest", { version: "1.4.0" }, "node_modules/.bin/vitest");
  const viaJest = jest().file("src/app.css", "body{}\n");
  const viaVitest = vitest().file("src/app.scss", "body{}\n");
  const pub = jest().file("public/app.css", "body{}\n");
  const fixture = jest().file("test/fixtures/sample.png", "\x89PNG\n");
  const beside = jest().file("src/a.ts").file("src/a.css", "body{}\n");
  const [a, b, c, d, e] = await Promise.all([
    viaJest.run({ scope: changed(["src/app.css"]) }),
    viaVitest.run({ scope: changed(["src/app.scss"]) }),
    pub.run({ scope: changed(["public/app.css"]) }),
    fixture.run({ scope: changed(["test/fixtures/sample.png"]) }),
    beside.run({ scope: changed(["src/a.css", "src/a.ts"]) }),
  ]);
  assert.equal(a.code, 2, a.output);
  assert.match(a.output, /node: tests \(npm test\): skip \(scope: no changed file maps to a test\)\n/);
  assert.deepEqual(viaJest.callsOf("jest"), []);
  assert.equal(b.code, 2, b.output);
  assert.match(b.output, /node: tests \(npm test\): skip \(scope: no changed file maps to a test\)\n/);
  assert.deepEqual(viaVitest.callsOf("vitest"), []);
  assert.match(c.output, /node: tests \(npm test\): pass \(10\.0\.0, scope: the profile cannot map public\/app\.css to tests, ran full set\)\n/);
  assert.match(d.output, /node: tests \(npm test\): pass \(10\.0\.0, scope: the profile cannot map test\/fixtures\/sample\.png to tests, ran full set\)\n/);
  assert.match(e.output, /node: tests \(npm test\): pass \(29\.0\.0, scope: jest related, 1 files\)\n/);
  assert.ok(beside.callsOf("jest").includes("jest --findRelatedTests src/a.ts"), beside.calls().join("\n"));
  assert.ok(!beside.calls().some((c) => c.includes("src/a.css")));
});

// --- the plan -------------------------------------------------------------------------------------------------------

test("a plan says why a check skips or runs the full set, and starts no tool", async (t) => {
  const fx = nodeFx(t, stockTable(t));
  const jest = () => fx({ test: "jest" }, JEST).tool("npm", { version: "10.0.0" }).tool("jest", { version: "29.0.0", related: 1 }, "node_modules/.bin/jest");
  const asset = jest().file("src/app.css", "body{}\n");
  const lock = jest();
  const [a, l] = await Promise.all([asset.explain({ scope: changed(["src/app.css"]) }), lock.explain({ scope: changed(["package-lock.json"]) })]);
  assert.equal(a.code, 0, a.output);
  assert.match(a.output, /^PLAN node: tests \(npm test\): skip \(no changed file maps to this check\)$/m);
  assert.equal(l.code, 0, l.output);
  assert.match(l.output, /^PLAN node: tests \(npm test\): full \(package-lock\.json can affect any test\)$/m);
  assert.deepEqual(asset.calls(), []);
  assert.deepEqual(lock.calls(), []);
});

// --- verify.full_run: ci --------------------------------------------------------------------------------------------

test("under full_run ci a lock file's full set is left to CI, while the related tests and the changed files still run", async (t) => {
  const fx = nodeFx(t, stockTable(t));
  const ci = (files: string[]) => ({ scope: changed(files, "ci") });
  const jest = (related: number) => fx({ test: "jest" }, JEST).tool("npm", { version: "10.0.0" }).tool("jest", { version: "29.0.0", related }, "node_modules/.bin/jest");
  const lockOnly = jest(3);
  const related = jest(2).file("a.ts");
  const vitest = fx({ test: "vitest run" }, VITEST).tool("npm", { version: "10.0.0" }).tool("vitest", { version: "1.4.0" }, "node_modules/.bin/vitest").file("a.test.ts");
  const [a, b, c] = await Promise.all([lockOnly.run(ci(["package-lock.json"])), related.run(ci(["a.ts", "package-lock.json"])), vitest.run(ci(["a.test.ts", "package-lock.json"]))]);
  // Nothing ran, so the profile exits 2 ("verified nothing"), as for any all-skip run.
  assert.equal(a.code, 2, a.output);
  assert.match(a.output, /node: tests \(npm test\): skip \(scope: package-lock\.json can affect any test, full set left to CI\)\n/);
  assert.deepEqual(lockOnly.calls(), []);
  assert.equal(b.code, 0, b.output);
  assert.match(b.output, /node: tests \(npm test\): pass \(29\.0\.0, scope: jest related, 2 files, full set left to CI\)\n/);
  assert.ok(related.callsOf("jest").includes("jest --findRelatedTests a.ts"));
  assert.deepEqual(related.callsOf("npm"), []);
  assert.equal(c.code, 0, c.output);
  assert.match(c.output, /node: tests \(npm test\): pass \(1\.4\.0, scope: vitest related, 1 files, full set left to CI\)\n/);
  assert.deepEqual(vitest.calls(), ["vitest run a.test.ts"]);
});

test("under full_run ci a lint script that is not eslint, a configuration change and typecheck are left to CI; the changed files are still linted", async (t) => {
  const fx = nodeFx(t, stockTable(t));
  const ci = (files: string[]) => ({ scope: changed(files, "ci") });
  const eslint = { version: "8.5.0" };
  const prettier = fx({ lint: "prettier --check ." }).tool("npm", { version: "10.0.0" }).file("a.ts");
  const config = fx({ lint: "eslint ." }).tool("npm", { version: "10.0.0" }).tool("eslint", eslint, "node_modules/.bin/eslint");
  const files = fx({ lint: "eslint ." }).tool("npm", { version: "10.0.0" }).tool("eslint", eslint, "node_modules/.bin/eslint").file("a.ts");
  const typecheck = fx({ typecheck: "tsc --noEmit" }).tool("npm", { version: "10.0.0" }).file("a.ts");
  const [a, b, c, d] = await Promise.all([prettier.run(ci(["a.ts"])), config.run(ci(["package.json"])), files.run(ci(["a.ts"])), typecheck.run(ci(["a.ts"]))]);
  assert.match(a.output, /node: lint \(npm run lint\): skip \(scope: not narrowable, full set left to CI\)\n/);
  assert.deepEqual(prettier.calls(), []);
  assert.match(b.output, /node: lint \(npm run lint\): skip \(scope: project configuration changed, full set left to CI\)\n/);
  assert.deepEqual(config.calls(), []);
  assert.match(c.output, /node: lint \(npm run lint\): pass \(8\.5\.0, scope: eslint, 1 files\)\n/);
  assert.deepEqual(files.calls(), ["eslint a.ts"]);
  assert.match(d.output, /node: typecheck \(npm run typecheck\): skip \(scope: not narrowable, full set left to CI\)\n/);
  assert.deepEqual(typecheck.calls(), []);
});

// --- the check table ------------------------------------------------------------------------------------------------

test("the check table keeps every command line: a full run, a narrowed run, and a lock file widening the narrowed run to the full set", async (t) => {
  const table = stockTable(t);
  const fx = nodeFx(t, table);
  const make = () => fx({ test: "jest", lint: "eslint .", typecheck: "tsc" }, JEST).tool("npm", { version: "10.0.0" }).tool("jest", { version: "29.0.0", related: 2 }, "node_modules/.bin/jest").tool("eslint", { version: "8.5.0" }, "node_modules/.bin/eslint").file("a.ts");
  const full = make();
  const narrowed = make();
  const lock = make();
  const [f, n, l] = await Promise.all([full.run(), narrowed.run({ scope: changed(["a.ts"]) }), lock.run({ scope: changed(["package-lock.json"]) })]);
  assert.equal(f.code, 0, f.output);
  assert.deepEqual(full.calls(), ["npm test", "npm run lint", "npm run typecheck"]);
  assert.equal(n.code, 0, n.output);
  assert.deepEqual(narrowed.calls(), ["jest --listTests --findRelatedTests a.ts", "jest --findRelatedTests a.ts", "eslint a.ts", "npm run typecheck"]);
  assert.equal(l.code, 0, l.output);
  assert.deepEqual(lock.calls(), ["npm test", "npm run lint", "npm run typecheck"], "a lock file widens test and lint to the full set");
});

test("the runner and the manager are words the table leaves to the module: vitest narrows to `vitest run <files>`, bun runs `bun run test`", async (t) => {
  const fx = nodeFx(t, stockTable(t));
  const make = () => fx({ test: "vitest run" }, VITEST).file("bun.lockb").tool("bun", { version: "1.1.0" }).tool("vitest", { version: "1.4.0" }, "node_modules/.bin/vitest").file("a.test.ts").file("a.ts");
  const testFile = make();
  const source = make();
  const [a, b] = await Promise.all([testFile.run({ scope: changed(["a.test.ts"]) }), source.run({ scope: changed(["a.ts"]) })]);
  assert.equal(a.code, 0, a.output);
  assert.deepEqual(testFile.calls(), ["vitest run a.test.ts"]);
  assert.equal(b.code, 0, b.output);
  assert.deepEqual(source.calls(), ["bun run test"]);
});

test("the table is what runs: a changed row changes the command line, the selection landing where {selection} stands", async (t) => {
  const table = stockTable(t).map((r) => (r.role === "lint" && r.field === "narrowed" ? { ...r, value: "--max-warnings 0 {selection}" } : r));
  const p = nodeFx(t, table)({ lint: "eslint ." }).tool("npm", { version: "10.0.0" }).tool("eslint", { version: "8.5.0" }, "node_modules/.bin/eslint").file("a.ts");
  const r = await p.run({ scope: changed(["a.ts"]) });
  assert.equal(r.code, 0, r.output);
  assert.deepEqual(p.calls(), ["eslint --max-warnings 0 a.ts"]);
});

test("a table that names no check fails each check it would run, loudly and without starting a tool; the plan skips them with the same words", async (t) => {
  const p = nodeFx(t, [])({ test: "jest", lint: "eslint .", typecheck: "tsc" }).tool("npm", { version: "10.0.0" });
  const gap = (role: string): string => `profile.yaml names no check '${role}'; carry your edits onto the stock profile's new profile.yaml`;
  const r = await p.run();
  assert.equal(r.code, 1, r.output);
  assert.ok(r.output.includes(`node: tests (npm test): fail (${gap("tests")})`));
  assert.ok(r.output.includes(`node: lint (npm run lint): fail (${gap("lint")})`));
  assert.ok(r.output.includes(`node: typecheck (npm run typecheck): fail (${gap("typecheck")})`));
  assert.deepEqual(p.calls(), []);
  const plan = await p.explain();
  assert.equal(plan.code, 0, plan.output);
  assert.ok(plan.output.includes(`PLAN node: tests (npm test): skip (${gap("tests")})`));
  assert.ok(plan.output.includes(`PLAN node: lint (npm run lint): skip (${gap("lint")})`));
  assert.ok(plan.output.includes(`PLAN node: typecheck (npm run typecheck): skip (${gap("typecheck")})`));
});

test("every role can be covered by another profile: the check says so and starts no tool, in a run and in a plan", async (t) => {
  const p = nodeFx(t, stockTable(t))({ test: "jest", lint: "eslint .", typecheck: "tsc" }).tool("npm", { version: "10.0.0" });
  const covered = "tests=other lint=other typecheck=other";
  const r = await p.run({ covered });
  assert.equal(r.code, 2, r.output);
  assert.equal(r.output, "node: tests (npm test): skip (scope: covered by other, node:tests)\nnode: lint (npm run lint): skip (scope: covered by other, node:lint)\nnode: typecheck (npm run typecheck): skip (scope: covered by other, node:typecheck)\n");
  const plan = await p.explain({ covered });
  assert.equal(plan.code, 0, plan.output);
  assert.equal(plan.output, "PLAN node: tests (npm test): skip (scope: covered by other, node:tests)\nPLAN node: lint (npm run lint): skip (scope: covered by other, node:lint)\nPLAN node: typecheck (npm run typecheck): skip (scope: covered by other, node:typecheck)\n");
  assert.deepEqual(p.calls(), []);
});
