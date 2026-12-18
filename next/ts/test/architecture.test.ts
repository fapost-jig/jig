// The module boundaries, held by looking at what src/ imports. No linter: one test, no dependency.
//
// The port reaches the operating system only through core/os/ (adr-20261130-the-typescript-port-reaches-the-os-only-through-core-os):
//   - node:path             only core/os/**           (paths.ts holds the internal path form)
//   - node:fs, node:os      only core/os/**           (files.ts), and core/os/files.ts is imported only by core/storage/**
//   - node:child_process    only core/os/process.ts   (imported only by core/exec.ts, which keeps the allow-list)
//   - node:sqlite           only core/os/sqlite.ts, and core/os/sqlite.ts is imported only by core/storage/** (the metrics store
//                           opens its database through core/storage/sqlite.ts)
//   - process.platform      only core/os/**
//   - the program `bash`    only core/os/process.ts: runProfileScript, for a project's own verify.sh, runHook, for a project's
//                           gate hook that lost its executable bit, runInstaller, for the release installer
//                           `jig self-update` runs, and jigVersionOf, for the `jig version` it asks a release it moved
//                           in place on 0.51.2's layout (the exceptions to "no bash from the port")
// A file that has not been migrated yet is named in WAITING with the reason; the test fails when the
// exemption is no longer needed, so it is removed with the migration.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { packageRoot } from "./helpers.ts";

const src = path.join(packageRoot, "src");

export interface Import {
  readonly file: string; // relative to src/, with forward slashes
  readonly spec: string;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith(".ts")) out.push(p);
  }
  return out;
}

/** What `specifiers` yields for a `getBuiltinModule(` or `require(` whose argument is not a string literal. */
export const NON_LITERAL = "?non-literal";

/**
 * Every module specifier a source text imports, exports from, dynamically imports or requires,
 * including `process.getBuiltinModule("…")` and `createRequire(…)("…")`, which reach a built-in
 * module without an import. A `getBuiltinModule(` or `require(` with an argument that is not a
 * literal cannot be followed by a scan: it yields NON_LITERAL, which `violations` refuses.
 */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

export function specifiers(text: string): string[] {
  const code = stripComments(text);
  const found: string[] = [];
  const patterns = [
    /\bimport\s+(?:type\s+)?(?:[\w*${},\s]+\s+from\s+)?["']([^"']+)["']/g,
    /\bexport\s+(?:type\s+)?(?:[\w*${},\s]+)\s+from\s+["']([^"']+)["']/g,
    /\bimport\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\(\s*["']([^"']+)["']\s*\)/g,
    /\bgetBuiltinModule\(\s*["']([^"']+)["']\s*\)/g,
    // createRequire(import.meta.url)("node:fs"): one level of parentheses in the argument.
    /\bcreateRequire\((?:[^()]|\([^()]*\))*\)\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const re of patterns) for (const m of code.matchAll(re)) found.push(m[1] as string);
  for (const m of code.matchAll(/\b(?:getBuiltinModule|require)\(/g)) {
    if (!/^(?:getBuiltinModule|require)\(\s*["'][^"']+["']\s*\)/.test(code.slice(m.index))) found.push(NON_LITERAL);
  }
  return found;
}

/** Files that still import `node:path` for a named reason; each lapses when the file no longer imports it. */
export const WAITING: Readonly<Record<string, string>> = {};

function allImports(): Import[] {
  const out: Import[] = [];
  for (const file of walk(src)) {
    const rel = path.relative(src, file).split(path.sep).join("/");
    for (const spec of specifiers(fs.readFileSync(file, "utf8"))) out.push({ file: rel, spec });
  }
  return out;
}

/** Where a relative specifier lands, relative to src/ (empty when it leaves src/ ... only by `..`). */
function resolveRel(file: string, spec: string): string {
  return path.posix.normalize(path.posix.join(path.posix.dirname(file), spec));
}

export function violations(imports: readonly Import[], waiting: Readonly<Record<string, string>> = WAITING): string[] {
  const bad: string[] = [];
  for (const { file, spec } of imports) {
    const bare = spec.replace(/^node:/, "");
    const inStorage = file.startsWith("core/storage/");
    const inOs = file.startsWith("core/os/");
    if (bare === "child_process" && file !== "core/os/process.ts") bad.push(`${file}: imports ${spec}; only core/os/process.ts starts processes`);
    if ((bare === "fs" || bare.startsWith("fs/") || bare === "os") && !inOs) bad.push(`${file}: imports ${spec}; only core/os/** touches the file system`);
    if ((bare === "path" || bare.startsWith("path/")) && !inOs && waiting[file] === undefined) bad.push(`${file}: imports ${spec}; only core/os/** reasons about paths`);
    if (bare === "module") bad.push(`${file}: imports ${spec}; createRequire would reach modules no scan can follow`);
    if (spec === NON_LITERAL) bad.push(`${file}: getBuiltinModule( or require( with an argument that is not a string literal`);
    if (bare === "sqlite" && file !== "core/os/sqlite.ts") bad.push(`${file}: imports ${spec}; only core/os/sqlite.ts opens a database`);
    if (spec === "yaml" && !inStorage) bad.push(`${file}: imports yaml; only core/storage/** reads YAML`);
    if (spec.startsWith(".")) {
      const target = resolveRel(file, spec);
      if (file.startsWith("core/") && (target === "cli" || target.startsWith("cli/"))) bad.push(`${file}: the core imports the CLI (${spec})`);
      if (target.startsWith("..")) bad.push(`${file}: imports ${spec}, which leaves src/ (tools/ and test/ are not for src/)`);
      if (target === "core/os/files.ts" && !inStorage && !inOs) bad.push(`${file}: imports ${spec}; only core/storage/** and core/os/** use os/files.ts`);
      if (target === "core/os/sqlite.ts" && !inStorage && !inOs) bad.push(`${file}: imports ${spec}; only core/storage/** uses os/sqlite.ts`);
      if (target === "core/os/process.ts" && file !== "core/exec.ts" && !inOs) bad.push(`${file}: imports ${spec}; only core/exec.ts uses os/process.ts`);
    }
  }
  return bad;
}

/** Files outside core/os/ that read `process.platform`: the platform is asked in one place. */
export function platformViolations(sources: ReadonlyArray<{ readonly file: string; readonly text: string }>): string[] {
  return sources
    .filter(({ file, text }) => !file.startsWith("core/os/") && /\bprocess\.platform\b/.test(stripComments(text)))
    .map(({ file }) => `${file}: reads process.platform; only core/os/** knows the platform`);
}

test("src/ keeps its boundaries", () => {
  const imports = allImports();
  assert.ok(imports.length > 20, "the scan found the imports");
  assert.deepEqual(violations(imports), []);
});

test("src/ does not ask which platform it runs on outside core/os/", () => {
  const sources = walk(src).map((f) => ({ file: path.relative(src, f).split(path.sep).join("/"), text: fs.readFileSync(f, "utf8") }));
  assert.deepEqual(platformViolations(sources), []);
});

test("an exemption in WAITING is removed with the migration of its file", () => {
  const imports = allImports();
  for (const [file, why] of Object.entries(WAITING)) {
    assert.ok(why.length > 0, `${file}: the exemption names its reason`);
    const paths = imports.filter((i) => i.file === file && /^(node:)?path(\/|$)/.test(i.spec));
    assert.ok(paths.length > 0, `${file} no longer imports node:path: remove it from WAITING`);
  }
});

test("src/ imports only node:*, zod, yaml and itself", () => {
  const strangers = allImports().filter(({ spec }) => !spec.startsWith(".") && !spec.startsWith("node:") && spec !== "zod" && spec !== "yaml");
  assert.deepEqual(strangers, []);
});

test("src/ imports with .ts extensions", () => {
  const bad = allImports().filter(({ spec }) => spec.startsWith(".") && !spec.endsWith(".ts"));
  assert.deepEqual(bad, []);
});

/** Files whose code (comments stripped) names the program `bash` as a string: the one that may start it is the profile runner. */
export function bashViolations(sources: ReadonlyArray<{ readonly file: string; readonly text: string }>): string[] {
  return sources
    .filter(({ file, text }) => file !== BASH_EXCEPTION && /["'`]bash(?:\.exe)?["'`]/.test(stripComments(text)))
    .map(({ file }) => `${file}: names the program bash; only ${BASH_EXCEPTION} (runProfileScript, runHook, runInstaller) may start it`);
}

/**
 * The exceptions to "no bash from the port", all in one file: a project's own `verify.sh` is a bash program, run by
 * `bash <script>` in `runProfileScript`, a project's gate hook without its executable bit is run by `bash ./<path>` in
 * `runHook`, and the installer of a release is run by `bash install.sh` in `runInstaller` (`jig self-update`).
 * core/exec.ts hands them out as `runProfile`, `runGateHook` and `runInstaller`; its allow-list never names bash.
 */
export const BASH_EXCEPTION = "core/os/process.ts";

test("bash is started in one file only: core/os/process.ts (runProfileScript, runHook, runInstaller, jigVersionOf)", () => {
  const sources = walk(src).map((f) => ({ file: path.relative(src, f).split(path.sep).join("/"), text: fs.readFileSync(f, "utf8") }));
  assert.deepEqual(bashViolations(sources), []);
  const process = sources.find((s) => s.file === BASH_EXCEPTION);
  assert.ok(process !== undefined && /planProgram\("bash"/.test(process.text), "the exception is in use: runProfileScript starts bash");
  const exec = sources.find((s) => s.file === "core/exec.ts");
  assert.ok(exec !== undefined && /ALLOWED: readonly string\[\] = \[[^\]]*\]/.test(exec.text) && !/ALLOWED: readonly string\[\] = \[[^\]]*"bash"/.test(exec.text), "the allow-list of exec.ts does not name bash");
  // The check sees what it forbids, and lets the exception and a comment pass.
  assert.equal(bashViolations([{ file: "core/verify/run.ts", text: 'spawn("bash", [script])' }]).length, 1);
  assert.equal(bashViolations([{ file: "core/exec.ts", text: "const ALLOWED = ['git', 'bash'];" }]).length, 1);
  assert.equal(bashViolations([{ file: "core/os/files.ts", text: "const p = `bash`;" }]).length, 1);
  assert.deepEqual(bashViolations([{ file: BASH_EXCEPTION, text: 'planProgram("bash", [script], env, platform)' }]), []);
  assert.deepEqual(bashViolations([{ file: "core/verify/run.ts", text: '// run by "bash" itself\nconst m = "run it with the bash jig";' }]), []);
});

test("the check itself sees a violation of each rule", () => {
  const imports: Import[] = [
    { file: "core/version.ts", spec: "node:child_process" },
    { file: "core/exec.ts", spec: "node:child_process" }, // only os/process.ts spawns now
    { file: "cli/run.ts", spec: "node:fs" },
    { file: "core/clock.ts", spec: "fs/promises" },
    { file: "core/storage/state.ts", spec: "node:fs" }, // storage reaches the file system through os/files.ts
    { file: "core/storage/state.ts", spec: "node:fs/promises" },
    { file: "core/storage/files.ts", spec: "node:os" },
    { file: "core/version.ts", spec: "os" },
    { file: "core/version.ts", spec: "node:path" },
    { file: "cli/main.ts", spec: "path" },
    { file: "core/storage/files.ts", spec: "node:path/posix" },
    { file: "core/storage/files.ts", spec: "path/win32" },
    { file: "core/task/workspace.ts", spec: "node:path/win32" },
    { file: "core/version.ts", spec: "./os/files.ts" }, // os/files.ts is for the storage layer
    { file: "core/git/read.ts", spec: "../os/files.ts" },
    { file: "cli/run.ts", spec: "../core/os/files.ts" },
    { file: "core/storage/state.ts", spec: "../os/process.ts" }, // os/process.ts is for core/exec.ts
    { file: "core/git/read.ts", spec: "../os/process.ts" },
    { file: "core/errors.ts", spec: "yaml" },
    { file: "core/metrics/store.ts", spec: "node:sqlite" }, // the one door to SQLite is core/os/sqlite.ts
    { file: "core/storage/sqlite.ts", spec: "node:sqlite" }, // storage reaches it through os/sqlite.ts
    { file: "core/metrics/store.ts", spec: "../os/sqlite.ts" }, // os/sqlite.ts is for the storage layer
    { file: "cli/main.ts", spec: "sqlite" },
    { file: "core/context.ts", spec: "../cli/run.ts" },
    { file: "core/exec.ts", spec: "../../tools/bundle.ts" },
    { file: "schemas/index.ts", spec: "../../test/helpers.ts" },
    { file: "core/clock.ts", spec: "node:module" },
    { file: "core/storage/state.ts", spec: "module" },
    { file: "core/errors.ts", spec: NON_LITERAL },
  ];
  assert.equal(violations(imports).length, imports.length);
  // The forms that reach a built-in module without an import are scanned, then refused, end to end.
  const planted: ReadonlyArray<readonly [string, number]> = [
    ['process.getBuiltinModule("node:fs")', 1],
    ['process.getBuiltinModule("node:sqlite")', 1],
    ['getBuiltinModule("child_process")', 1],
    ['createRequire(import.meta.url)("node:fs")', 1],
    ['createRequire(x)("node:child_process")', 1],
    ["process.getBuiltinModule(name)", 1],
    ["require(name)", 1],
  ];
  for (const [code, count] of planted) {
    assert.equal(violations(specifiers(code).map((spec) => ({ file: "cli/run.ts", spec }))).length, count, code);
  }
  assert.deepEqual(violations(specifiers('process.getBuiltinModule("node:fs")').map((spec) => ({ file: "core/os/x.ts", spec }))), []);
  // What is allowed passes.
  assert.deepEqual(
    violations([
      { file: "core/os/process.ts", spec: "node:child_process" },
      { file: "core/os/files.ts", spec: "node:fs" },
      { file: "core/os/files.ts", spec: "node:os" },
      { file: "core/os/paths.ts", spec: "node:path" },
      { file: "core/os/paths.ts", spec: "node:path/posix" },
      { file: "core/storage/frontmatter.ts", spec: "yaml" },
      { file: "core/os/sqlite.ts", spec: "node:sqlite" },
      { file: "core/storage/sqlite.ts", spec: "../os/sqlite.ts" },
      { file: "core/storage/state.ts", spec: "../os/files.ts" },
      { file: "core/storage/state.ts", spec: "../os/paths.ts" },
      { file: "core/os/process.ts", spec: "./files.ts" },
      { file: "core/exec.ts", spec: "./os/process.ts" },
      { file: "cli/main.ts", spec: "node:url" },
      { file: "core/version.ts", spec: "./os/paths.ts" },
    ]),
    [],
  );
  // A file named in the exemption map keeps node:path; any other file does not, and nothing else is exempt.
  const waiting = { "core/context/ledger.ts": "waits" };
  assert.deepEqual(violations([{ file: "core/context/ledger.ts", spec: "node:path" }], waiting), []);
  assert.equal(violations([{ file: "core/context/ledger.ts", spec: "node:fs" }], waiting).length, 1);
  assert.equal(violations([{ file: "core/context/linked.ts", spec: "node:path" }], waiting).length, 1);
  // process.platform is read in core/os/ only; a comment does not count.
  assert.equal(platformViolations([{ file: "core/version.ts", text: "const w = process.platform === 'win32';" }]).length, 1);
  assert.equal(platformViolations([{ file: "cli/run.ts", text: "if (process.platform !== 'x') {}" }]).length, 1);
  assert.deepEqual(platformViolations([{ file: "core/os/paths.ts", text: "process.platform" }]), []);
  assert.deepEqual(platformViolations([{ file: "core/version.ts", text: "// process.platform is for core/os\nconst x = 1;" }]), []);
});

test("the scanner reads every import form and skips comments", () => {
  const text = `
    import a from "node:path";
    import { b } from "./b.ts";
    import type { C } from "./c.ts";
    export { d } from "./d.ts";
    export * from "./e.ts";
    const x = await import("./f.ts");
    // import nope from "./commented.ts";
    /* import nope2 from "./block.ts"; */
    const s = "not an import";
    const g = process.getBuiltinModule("node:child_process");
    const h = getBuiltinModule('fs');
    const r = createRequire(import.meta.url)("node:fs");
    const q = createRequire(path.join(a, "b"))('child_process');
  `;
  assert.deepEqual(specifiers(text).sort(), ["./b.ts", "./c.ts", "./d.ts", "./e.ts", "./f.ts", "child_process", "fs", "node:child_process", "node:fs", "node:path"]);
  // Forms a literal scan cannot follow are named, not skipped.
  for (const code of ["process.getBuiltinModule(name)", "getBuiltinModule(`fs`)", "require(name)", "require(\"a\" + b)"]) {
    assert.deepEqual(specifiers(code), [NON_LITERAL], code);
  }
  assert.deepEqual(specifiers('require("node:fs"); createRequire(url)'), ["node:fs"]);
});
