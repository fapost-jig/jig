// The node profile (profiles/node/verify.sh) as a module: the project's "test", "lint" and "typecheck" scripts through its package
// manager, with test narrowed through jest or vitest and lint through eslint where the project has them, and the full set where a
// change can touch anything. A line-by-line port: the same checks, the same notes, the same lines; the comments of the script carry
// over.
//
// The package manager is the stack toolchain (adr-20260918-profiles-narrow-per-check-with-project-tools): resolved from PATH, never
// from node_modules. It is chosen by package.json's own "packageManager" field (pnpm@…, yarn@…, bun@…, npm@…) when present, else by
// the lock file on disk (pnpm-lock.yaml -> pnpm, yarn.lock -> yarn, bun.lock/bun.lockb -> bun), else npm. bun is special-cased to
// `bun run test`: `bun test` is Bun's own built-in test runner and ignores the package.json script entirely.
//
// package.json is read by pattern, not parsed, exactly as the script greps it: what it declares is a question of whether a
// `"<name>":` appears in it.
//
// Narrowing (ADR-0041), per check:
// - lint narrows to the changed js/jsx/ts/tsx/mjs/cjs/mts/cts files, but only when the "lint" script itself invokes eslint and
//   node_modules/.bin/eslint exists — the project's own eslint, never a global one. Otherwise, or when a project-wide file changed,
//   the full lint script runs, with a reason.
// - test detects the project's runner (vitest or jest) from package.json's own dependencies and node_modules/.bin/<runner>. jest
//   narrows through `--findRelatedTests`, confirmed non-empty first via `--listTests` (which only lists and exits). vitest narrows
//   only to changed files that are themselves test files (*.test.*/*.spec.*), run directly. Any other changed source file, or no
//   runner found, sends test to the full script.
// - typecheck never narrows: a per-file check cannot see the errors a changed file introduces in code that calls it.
// - package.json, any lock file, tsconfig*, and the eslint/vite/vitest/jest configs affect the whole project and send lint and test
//   to their full set.
//
// A stylesheet or an image/font asset is never imported or executed as code by jest or vitest, so it is narrowed to nothing unless
// it sits under a served or built directory (public/, dist/, build/) or beside the test suite's own fixtures (ADR-0013).

import * as vfs from "../../storage/verify-files.ts";
import { ProfileRun } from "../profile-lib.ts";
import type { ProfileModule } from "../profile-run.ts";

// Files whose change can alter the result of lint or test project-wide.
const ALL_GLOBS = "package.json package-lock.json pnpm-lock.yaml yarn.lock bun.lock bun.lockb tsconfig.json tsconfig.*.json .eslintrc .eslintrc.* eslint.config.* vite.config.* vitest.config.* jest.config.*";
const ALL_GLOB_LIST = ALL_GLOBS.split(" ");

export const TEST_EXTS = ["js", "jsx", "ts", "tsx", "mjs", "cjs", "mts", "cts"];

// The two kinds of path excluded from `isAssetExt` and left to map to ALL, because for them an asset change can change a test's
// result: public/, dist/ and build/ hold what gets served or is already built, and a file under a fixtures/mocks directory may be
// read by a test as data.
const ASSET_NOT_GLOBS = "public/* dist/* build/* */__fixtures__/* */__mocks__/* test/fixtures/* tests/fixtures/*";

const ASSET_EXTS = [".css", ".scss", ".sass", ".less", ".styl", ".svg", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".woff", ".woff2", ".ttf", ".eot"];

/** `_node_is_asset_ext <path>`: a stylesheet or image/font extension. */
function isAssetExt(f: string): boolean {
  return ASSET_EXTS.some((e) => f.endsWith(e));
}

/** `_node_is_source_ext <path>`: one of the extensions lint and test narrow by. */
function isSourceExt(f: string): boolean {
  return TEST_EXTS.some((e) => f.endsWith(`.${e}`));
}

/** `_node_is_test_file <path>`: a *.test.* or *.spec.* file, by the naming convention both vitest and jest ship with. */
function isTestFile(f: string): boolean {
  const base = f.slice(f.lastIndexOf("/") + 1);
  return base.includes(".test.") || base.includes(".spec.");
}

/** The first line of `text` that matches `re` (global), as `grep -m 1 -oE` prints it: every match on that line, one per line. */
function grepFirst(text: string, re: RegExp): string {
  for (const line of text.split("\n")) {
    const hits = line.match(re);
    if (hits !== null) return hits.join("\n");
  }
  return "";
}

export const node: ProfileModule = async (input, host) => {
  const p = new ProfileRun("node", input, host);
  const pkgPath = `${host.root}/package.json`;
  const pkg = vfs.isFile(pkgPath) ? (vfs.readText(pkgPath) ?? "") : undefined;
  const at = (f: string): string => `${host.root}/${f}`;

  // `_node_has_script <name>` / `_node_dep_present <name>`: package.json holds a `"<name>":`, anywhere in it.
  const declares = (name: string): boolean => pkg !== undefined && pkg.split("\n").some((l) => new RegExp(`"${name}"[ \t\r\v\f]*:`).test(l));

  // `_node_pm`: the package manager name: package.json's own "packageManager" field wins; else the lock file on disk; else npm.
  const pm = (): string => {
    if (pkg !== undefined) {
      const field = grepFirst(pkg, /"packageManager"[ \t\r\v\f]*:[ \t\r\v\f]*"[a-zA-Z0-9._-]+@[^"]+"/g);
      if (field.includes("pnpm@")) return "pnpm";
      if (field.includes("yarn@")) return "yarn";
      if (field.includes("bun@")) return "bun";
      if (field.includes("npm@")) return "npm";
    }
    if (vfs.isFile(at("pnpm-lock.yaml"))) return "pnpm";
    if (vfs.isFile(at("yarn.lock"))) return "yarn";
    if (vfs.isFile(at("bun.lock")) || vfs.isFile(at("bun.lockb"))) return "bun";
    return "npm";
  };

  // `_node_local_bin <name>`: the path of <name> in node_modules/.bin, probing the extensionless and Windows-suffixed forms by what
  // exists, never by OS name (ADR-0037); "" when the project's own environment does not have it.
  const localBin = (name: string): string => {
    for (const s of ["", ".cmd", ".exe"]) if (vfs.isFile(at(`node_modules/.bin/${name}${s}`))) return `node_modules/.bin/${name}${s}`;
    return "";
  };

  // `_node_lint_uses_eslint`: the "lint" script's own text invokes eslint.
  const lintUsesEslint = (): boolean => pkg !== undefined && grepFirst(pkg, /"lint"[ \t\r\v\f]*:[ \t\r\v\f]*"[^"]*"/g).includes("eslint");

  // `_node_test_runner`: "vitest" or "jest" when package.json depends on one (vitest preferred), "" when neither is declared.
  const testRunner = (): string => (declares("vitest") ? "vitest" : declares("jest") ? "jest" : "");

  // `_node_all_glob_changed`: a changed path matches ALL_GLOBS.
  const allGlobChanged = (): boolean => p.changedAny(ALL_GLOB_LIST);

  // `_node_builtin_all_glob <path>`: the same against one path.
  const builtinAllGlob = (f: string): boolean => p.pathMatches(f, ALL_GLOBS);

  const MGR = pm();
  const MGR_BIN = (await p.have(MGR)) ? MGR : "";

  // The label is the role and the command the check runs: `tests (npm test)`.
  let TEST_CMD: string;
  let LINT_CMD: string;
  let TYPECHECK_CMD: string;
  if (MGR === "npm") {
    TEST_CMD = "npm test";
    LINT_CMD = "npm run lint";
    TYPECHECK_CMD = "npm run typecheck";
  } else if (MGR === "bun") {
    // bun reserves `bun test` for its own built-in test runner; the check line must name the command actually run.
    TEST_CMD = "bun run test";
    LINT_CMD = "bun run lint";
    TYPECHECK_CMD = "bun run typecheck";
  } else {
    TEST_CMD = `${MGR} test`;
    LINT_CMD = `${MGR} run lint`;
    TYPECHECK_CMD = `${MGR} run typecheck`;
  }
  const TEST_LABEL = `tests (${TEST_CMD})`;
  const LINT_LABEL = `lint (${LINT_CMD})`;
  const TYPECHECK_LABEL = `typecheck (${TYPECHECK_CMD})`;

  // `_node_test_cmd`: the command of the full "test" script (never narrowed here); bun alone needs `run`.
  const testCmd = (): string[] | undefined =>
    MGR === "bun" ? p.checkCmd("tests", TEST_LABEL, "full", [MGR_BIN, "run", "test"]) : p.checkCmd("tests", TEST_LABEL, "full", [MGR_BIN, "test"]);

  // `_node_full_test <note>`: run the project's own "test" script.
  const fullTest = async (note: string): Promise<void> => {
    const cmd = testCmd();
    if (cmd !== undefined) await p.run(TEST_LABEL, note, cmd);
  };

  const lintCmd = (): string[] | undefined => p.checkCmd("lint", LINT_LABEL, "full", [MGR_BIN, "run", "lint"]);

  const fullLint = async (note: string): Promise<void> => {
    const cmd = lintCmd();
    if (cmd !== undefined) await p.run(LINT_LABEL, note, cmd);
  };

  const typecheckCmd = (): string[] | undefined => p.checkCmd("typecheck", TYPECHECK_LABEL, "full", [MGR_BIN, "run", "typecheck"]);

  const fullTypecheck = async (note: string): Promise<void> => {
    const cmd = typecheckCmd();
    if (cmd !== undefined) await p.run(TYPECHECK_LABEL, note, cmd);
  };

  // --- test ----------------------------------------------------------------

  // `_node_builtin_jest <path>`: the filter jest's own --findRelatedTests understands: the changed path itself. ALL for a
  // project-wide file or anything that is not one of TEST_EXTS; nothing for documentation and assets.
  const builtinJest = (f: string): string[] => {
    if (builtinAllGlob(f)) return ["ALL"];
    if (f.endsWith(".md") || f.endsWith(".mdx") || f.startsWith("docs/") || f.startsWith(".ai/")) return [];
    if (isAssetExt(f) && !p.pathMatches(f, ASSET_NOT_GLOBS)) return [];
    if (!isSourceExt(f)) return ["ALL"];
    return [f];
  };

  // `_node_builtin_vitest <path>`: a changed test file narrows to itself; any other changed source file is ALL (vitest's `related`
  // runs the tests it finds rather than listing them).
  const builtinVitest = (f: string): string[] => {
    if (builtinAllGlob(f)) return ["ALL"];
    if (f.endsWith(".md") || f.endsWith(".mdx") || f.startsWith("docs/") || f.startsWith(".ai/")) return [];
    if (isAssetExt(f) && !p.pathMatches(f, ASSET_NOT_GLOBS)) return [];
    if (!isSourceExt(f)) return ["ALL"];
    return isTestFile(f) ? [f] : ["ALL"];
  };

  // `_node_all_reason <path>`: why the full set runs, for the path `decideCause` named. An empty path means the project's own map
  // asked for the full set; that line's author knows why, so the old wording stands.
  const allReason = (f: string): string => {
    if (f === "") return "not narrowable";
    if (builtinAllGlob(f)) return `${f} can affect any test`;
    if (isSourceExt(f)) return `no related tests found for ${f}`;
    return `the profile cannot map ${f} to tests`;
  };

  // `_node_test_via_jest <jest-bin> <manager-version-note>`
  const testViaJest = async (jest: string, mv: string): Promise<void> => {
    const v = await p.version(jest, "--version");
    p.select(builtinJest);
    const filters = p.selection;
    if (filters.length === 0) {
      p.skip(TEST_LABEL, "scope: no changed file maps to a test");
      return;
    }
    if (filters.length === 1 && filters[0] === "ALL") {
      const why = allReason(p.decideCause(builtinJest));
      if (!p.fullLeftToCi(TEST_LABEL, why)) await fullTest(`${mv}, scope: ${why}, ran full set`);
      return;
    }
    const missing = p.firstMissing(filters);
    if (missing !== undefined) {
      if (!p.fullLeftToCi(TEST_LABEL, `filter '${missing}' selects no tests`)) await fullTest(`${mv}, scope: filter '${missing}' selects no tests, ran full set`);
      return;
    }
    // --listTests only lists and exits; it never runs a test, so this is safe to call before deciding whether to narrow.
    const listed = await p.ask([jest, "--listTests", "--findRelatedTests", ...filters]);
    const listing = listed.code === 0 ? listed.stdout : "";
    const n = listing.split("\n").filter((l) => l !== "").length;
    if (n === 0) {
      if (!p.fullLeftToCi(TEST_LABEL, "jest finds no related tests")) await fullTest(`${mv}, scope: jest finds no related tests, ran full set`);
    } else {
      const cmd = p.checkCmd("tests", TEST_LABEL, "narrowed", [jest, "--findRelatedTests"], filters);
      if (cmd !== undefined) await p.run(TEST_LABEL, `${v}, scope: jest related, ${n} files${p.selectionNote}`, cmd);
    }
  };

  // `_node_test_via_vitest <vitest-bin> <manager-version-note>`
  const testViaVitest = async (vitest: string, mv: string): Promise<void> => {
    const v = await p.version(vitest, "--version");
    p.select(builtinVitest);
    const filters = p.selection;
    if (filters.length === 0) {
      p.skip(TEST_LABEL, "scope: no changed file maps to a test");
      return;
    }
    if (filters.length === 1 && filters[0] === "ALL") {
      const why = allReason(p.decideCause(builtinVitest));
      if (!p.fullLeftToCi(TEST_LABEL, why)) await fullTest(`${mv}, scope: ${why}, ran full set`);
      return;
    }
    const missing = p.firstMissing(filters);
    if (missing !== undefined) {
      if (!p.fullLeftToCi(TEST_LABEL, `filter '${missing}' selects no tests`)) await fullTest(`${mv}, scope: filter '${missing}' selects no tests, ran full set`);
      return;
    }
    const cmd = p.checkCmd("tests", TEST_LABEL, "narrowed", [vitest, "run"], filters);
    if (cmd !== undefined) await p.run(TEST_LABEL, `${v}, scope: vitest related, ${filters.length} files${p.selectionNote}`, cmd);
  };

  /** The explain branch's check of a selection: a filter that names no file or directory sends it to ALL. */
  const existingOrAll = (filters: string[]): string[] => {
    if (filters.length > 0 && !(filters.length === 1 && filters[0] === "ALL") && filters.some((f) => f !== "" && !p.exists(f))) return ["ALL"];
    return filters;
  };

  if (p.explain) {
    // The test check answers to `tests` (`checks: [tests]`): a profile in the same run that declares `covers: [node:tests]` takes it over.
    if (p.covered("tests", TEST_LABEL)) {
      // another profile's check
    } else if (!declares("test") || MGR_BIN === "") {
      p.plan(TEST_LABEL, "skip", `no test script or ${MGR} not found`);
    } else if (!p.scoped()) {
      if (testCmd() !== undefined) p.plan(TEST_LABEL, "full", "full scope");
    } else {
      const runner = testRunner();
      const runnerBin = runner !== "" ? localBin(runner) : "";
      if (runnerBin === "") {
        if (testCmd() !== undefined) p.planFull(TEST_LABEL, "no local supported runner for narrowing");
      } else if (runner === "jest") {
        p.select(builtinJest);
        const filters = existingOrAll(p.selection);
        const all = filters.length === 1 && filters[0] === "ALL";
        if (filters.length > 0 && !all) {
          // Under `ci` a full set is never run here: the cases that would are skips.
          const possible = p.ciRunsFull() ? "" : "; full set possible";
          if (p.checkCmd("tests", TEST_LABEL, "narrowed", [runnerBin, "--findRelatedTests"]) !== undefined) {
            p.plan(TEST_LABEL, "conditional", `related tests for ${filters.join(",")} require jest --listTests${p.selectionNote}${possible}`);
          }
        } else if (all) {
          if (testCmd() !== undefined) p.planSelect(TEST_LABEL, filters, "test files", allReason(p.decideCause(builtinJest)));
        } else {
          p.planSelect(TEST_LABEL, filters, "test files");
        }
      } else {
        p.select(builtinVitest);
        const filters = existingOrAll(p.selection);
        const all = filters.length === 1 && filters[0] === "ALL";
        const why = all ? allReason(p.decideCause(builtinVitest)) : "";
        if (filters.length === 0) {
          p.planSelect(TEST_LABEL, filters, "test files", why);
        } else if (all) {
          if (testCmd() !== undefined) p.planSelect(TEST_LABEL, filters, "test files", why);
        } else if (p.checkCmd("tests", TEST_LABEL, "narrowed", [runnerBin, "run"]) !== undefined) {
          p.planSelect(TEST_LABEL, filters, "test files", why);
        }
      }
    }

    if (p.covered("lint", LINT_LABEL)) {
      // another profile's check
    } else if (!declares("lint") || MGR_BIN === "") {
      p.plan(LINT_LABEL, "skip", `no lint script or ${MGR} not found`);
    } else {
      const eslintBin = lintUsesEslint() ? localBin("eslint") : "";
      if (eslintBin === "" || !p.scoped() || allGlobChanged()) {
        if (lintCmd() !== undefined) p.planFull(LINT_LABEL, "lint script or project configuration requires full set");
      } else {
        const files = p.changed(TEST_EXTS);
        if (files.length === 0) p.plan(LINT_LABEL, "skip", "no changed lintable files");
        else if (p.checkCmd("lint", LINT_LABEL, "narrowed", [eslintBin]) !== undefined) p.plan(LINT_LABEL, "filtered", `eslint files: ${files.join(",")}`);
      }
    }

    if (p.covered("typecheck", TYPECHECK_LABEL)) {
      // another profile's check
    } else if (!declares("typecheck") || MGR_BIN === "") {
      p.plan(TYPECHECK_LABEL, "skip", `no typecheck script or ${MGR} not found`);
    } else if (typecheckCmd() !== undefined) {
      p.planFull(TYPECHECK_LABEL, "typecheck cannot narrow by file");
    }
    return p.exit(0);
  }

  if (p.covered("tests", TEST_LABEL)) {
    // another profile's check
  } else if (!declares("test") || MGR_BIN === "") {
    p.skip(TEST_LABEL, `no test script or ${MGR} not found`);
  } else {
    const mgrV = await p.version(MGR_BIN, "--version");
    if (!p.scoped()) {
      await fullTest(mgrV);
    } else {
      const runner = testRunner();
      const runnerBin = runner === "" ? "" : localBin(runner);
      if (runner === "" || runnerBin === "") {
        if (!p.fullLeftToCi(TEST_LABEL, "not narrowable")) await fullTest(`${mgrV}, scope: not narrowable, ran full set`);
      } else if (runner === "jest") {
        await testViaJest(runnerBin, mgrV);
      } else {
        await testViaVitest(runnerBin, mgrV);
      }
    }
  }

  // --- lint ------------------------------------------------------------------

  if (p.covered("lint", LINT_LABEL)) {
    // another profile's check
  } else if (!declares("lint") || MGR_BIN === "") {
    p.skip(LINT_LABEL, `no lint script or ${MGR} not found`);
  } else {
    const eslintBin = lintUsesEslint() ? localBin("eslint") : "";
    const mgrV = await p.version(MGR_BIN, "--version");
    if (eslintBin === "") {
      const note = p.scoped() ? `${mgrV}, scope: not narrowable, ran full set` : mgrV;
      if (!p.fullLeftToCi(LINT_LABEL, "not narrowable")) await fullLint(note);
    } else if (!p.scoped()) {
      await fullLint(mgrV);
    } else if (allGlobChanged()) {
      if (!p.fullLeftToCi(LINT_LABEL, "project configuration changed")) await fullLint(`${mgrV}, scope: project configuration changed, whole project`);
    } else {
      const files = p.changed(TEST_EXTS);
      if (files.length === 0) {
        p.skip(LINT_LABEL, "scope: no changed lintable files");
      } else {
        const v = await p.version(eslintBin, "--version");
        const cmd = p.checkCmd("lint", LINT_LABEL, "narrowed", [eslintBin], files);
        if (cmd !== undefined) await p.run(LINT_LABEL, `${v}, scope: eslint, ${files.length} files`, cmd);
      }
    }
  }

  // --- typecheck ---------------------------------------------------------------

  if (p.covered("typecheck", TYPECHECK_LABEL)) {
    // another profile's check
  } else if (!declares("typecheck") || MGR_BIN === "") {
    p.skip(TYPECHECK_LABEL, `no typecheck script or ${MGR} not found`);
  } else {
    const mgrV = await p.version(MGR_BIN, "--version");
    const note = p.scoped() ? `${mgrV}, scope: not narrowable, ran full set` : mgrV;
    if (!p.fullLeftToCi(TYPECHECK_LABEL, "not narrowable")) await fullTypecheck(note);
  }

  return p.end();
};
