// The php profile (profiles/php/verify.sh) as a module: phpunit or pest, phpstan and pint from vendor/bin/, and `composer validate`
// from PATH, each narrowed to what the changed files need, with the full set where a change can touch anything.
// A line-by-line port: the same checks, the same notes, the same lines; the comments of the script carry over.
//
// Tools come from the project's own environment only (adr-20260918-profiles-narrow-per-check-with-project-tools): phpunit, pest,
// phpstan and pint are read from vendor/bin/ and nowhere else — a global install would check the project with another version and
// other rules. composer is the stack's own toolchain and comes from PATH.
//
// The test rule is not "anything that is not .php needs no test". What decides is whether a path can change the result of the
// test run, which runs PHP: a front-end source is neither bundled nor served by it, while the build that produces the assets a
// browser test loads is a different matter and keeps the full set. The lists below draw that line; what neither describes still
// runs everything, so an unrecognised path costs time rather than coverage (ADR-0013).

import * as vfs from "../../storage/verify-files.ts";
import { ProfileRun } from "../profile-lib.ts";
import type { ProfileModule } from "../profile-run.ts";

const WHERE = "not found in vendor/bin";

// Files whose change can alter the result of any test: the dependency manifest/lock (autoloading), PHPUnit's own configuration,
// and the directories a PHP framework loads on every request — routes, configuration, migrations and seeders, its bootstrap — which
// no test is named after.
const TEST_ALL_GLOBS = "composer.json composer.lock phpunit.xml* routes/* config/* database/* bootstrap/*";

// Files that define how a project's front end is built: the package manifest, its lock file, and the bundler's configuration. A
// change to one can alter every built asset, and a browser test driven by phpunit loads the built assets. So the full set runs.
const BUILD_ALL_GLOBS =
  "package.json package-lock.json npm-shrinkwrap.json yarn.lock pnpm-lock.yaml bun.lock bun.lockb vite.config.* webpack.mix.js webpack.config.* rollup.config.* tailwind.config.* postcss.config.*";

// Front-end sources. The test run neither bundles nor serves them, so changing one cannot change what a test observes. Two kinds
// of path are excluded and fall through to the rules below, because for them it can: public/ holds what a browser test actually
// loads (the built asset, not this source), and a file under tests/ may be a fixture or a snapshot a test asserts on.
const FRONTEND_GLOBS =
  "*.vue *.svelte *.js *.mjs *.cjs *.jsx *.ts *.mts *.cts *.tsx *.css *.scss *.sass *.less *.styl resources/images/* resources/fonts/*";
const FRONTEND_NOT_GLOBS = "public/* tests/*";

const PHPSTAN_CONFIG = ["phpstan.neon", "phpstan.neon.dist"];
const COMPOSER_FILES = ["composer.json", "composer.lock"];

export const php: ProfileModule = async (input, host) => {
  const p = new ProfileRun("php", input, host);

  // `_php_tool <name>`: the path of <name> in vendor/bin/, Unix and Windows layouts both probed by what exists, never by OS name
  // (ADR-0037); "" when there is none.
  const tool = (name: string): string => {
    for (const b of ["", ".bat", ".exe"]) {
      if (vfs.isFile(`${host.root}/vendor/bin/${name}${b}`)) return `vendor/bin/${name}${b}`;
    }
    return "";
  };

  // `_php_is_test <path>`: a PHPUnit/Pest test file by the stack's own naming convention.
  const isTest = (f: string): boolean => (f.slice(f.lastIndexOf("/") + 1)).endsWith("Test.php");

  // `jp_files`, read once: `_php_tests_named` asks it for every changed module, and only a narrowed run's selection does.
  const projectFiles = p.scoped() ? await p.files() : [];

  // `_php_tests_named <stem>`: the project's test files under tests/ named after a module.
  const testsNamed = (stem: string): string[] =>
    projectFiles.filter((g) => g.startsWith("tests/") && g.slice(g.lastIndexOf("/") + 1) === `${stem}Test.php`);

  // `_php_builtin <path>`: the tests a changed path needs: itself for a test file, the tests/*Test.php files named after a module,
  // ALL for a project-wide file or anything that maps to nothing, nothing for documentation.
  const builtin = (f: string): string[] => {
    if (p.pathMatches(f, TEST_ALL_GLOBS)) return ["ALL"];
    if (f.endsWith(".md") || f.endsWith(".rst") || f.startsWith("docs/") || f.startsWith(".ai/")) return [];
    // Before the front-end list, not after it: vite.config.ts matches *.ts there, and the build has to win over the extension.
    if (p.pathMatches(f, BUILD_ALL_GLOBS)) return ["ALL"];
    if (!p.pathMatches(f, FRONTEND_NOT_GLOBS) && p.pathMatches(f, FRONTEND_GLOBS)) return [];
    if (!f.endsWith(".php")) return ["ALL"];
    if (isTest(f)) return [f];
    let stem = f.slice(f.lastIndexOf("/") + 1);
    stem = stem.slice(0, stem.length - ".php".length);
    const hits = testsNamed(stem);
    return hits.length > 0 ? hits : ["ALL"];
  };

  // `_php_all_reason <path>`: why the full set runs, for the path `decideCause` named. An empty path means the project's own map
  // asked for the full set; that line's author knows why, so the old wording stands rather than a guess at their reason.
  const allReason = (f: string): string => {
    if (f === "") return "not narrowable";
    if (p.pathMatches(f, BUILD_ALL_GLOBS)) return `${f} changes the asset build, which browser tests load`;
    if (p.pathMatches(f, TEST_ALL_GLOBS)) return `${f} can affect any test`;
    return f.endsWith(".php") ? `no test is named after ${f}` : `the profile cannot map ${f} to tests`;
  };

  // --- tests: phpunit / pest ------------------------------------------------
  //
  // Every check is named by its role, the tool inside the label (`tests (phpunit)`), and its command line comes from the profile's
  // check table through `checkCmd` (schemas/profile.md, Check table): the words below are the defaults the table leaves to this
  // module — the runner chosen on the fly and the path of each vendor/bin tool. Every fallback to the full set (ALL, a filter that
  // selects nothing, a changed configuration) is a `full` command line.

  // `_php_explain_cmd <role> <label> <selection> <default-cmd>...`: under explain, whether the check table can build the command
  // line the planned run would use: `narrowed` for a selection of files, `full` otherwise. When it cannot, `checkCmd` has printed
  // the check's PLAN line.
  const explainCmd = (role: string, label: string, selection: readonly string[], defaults: readonly string[]): boolean => {
    const narrowed = p.scoped() && selection.length > 0 && !(selection.length === 1 && selection[0] === "ALL");
    return p.checkCmd(role, label, narrowed ? "narrowed" : "full", defaults) !== undefined;
  };

  let testBin = tool("phpunit");
  let testCheck = "phpunit";
  if (testBin === "") {
    testBin = tool("pest");
    testCheck = "pest";
  }
  // With neither runner, the check's lines name it phpunit.
  if (testBin === "") testCheck = "phpunit";
  const testLabel = `tests (${testCheck})`;

  if (p.explain) {
    if (p.covered("tests", testLabel)) {
      // another profile's check
    } else if (testBin === "") {
      p.plan(testLabel, "skip", WHERE);
    } else {
      p.select(builtin);
      let filters = p.selection;
      if (filters.length > 0 && !(filters.length === 1 && filters[0] === "ALL")) {
        if (filters.some((f) => f !== "" && !p.exists(f))) filters = ["ALL"];
      }
      const all = filters.length === 1 && filters[0] === "ALL";
      const why = all ? allReason(p.decideCause(builtin)) : "";
      if (p.scoped() && filters.length === 0) p.planSelect(testLabel, filters, "test files", why);
      else if (explainCmd("tests", testLabel, filters, [testBin])) p.planSelect(testLabel, filters, "test files", why);
    }

    for (const role of ["static", "style"]) {
      const check = role === "static" ? "phpstan" : "pint";
      const label = `${role} (${check})`;
      if (p.covered(role, label)) continue;
      const bin = tool(check);
      if (bin === "") {
        p.plan(label, "skip", WHERE);
      } else if (check === "phpstan" && p.scoped() && p.changedAny(PHPSTAN_CONFIG)) {
        if (p.checkCmd(role, label, "full", [bin]) !== undefined) p.planFull(label, "phpstan configuration changed");
      } else if (p.scoped()) {
        const files = p.changed(["php"]);
        if (files.length === 0) p.plan(label, "skip", "no changed .php files");
        else if (p.checkCmd(role, label, "narrowed", [bin]) !== undefined) p.plan(label, "filtered", `changed .php files: ${files.join(",")}`);
      } else if (p.checkCmd(role, label, "full", [bin]) !== undefined) {
        p.plan(label, "full", "full scope");
      }
    }

    const label = "manifest (composer validate)";
    if (p.covered("manifest", label)) {
      // another profile's check
    } else if (!(await p.have("composer"))) {
      p.plan(label, "skip", "composer not found in PATH");
    } else if (p.scoped() && !p.changedAny(COMPOSER_FILES)) {
      p.plan(label, "skip", "composer.json/composer.lock not changed");
    } else if (p.checkCmd("manifest", label, "full", ["composer"]) !== undefined) {
      p.plan(label, "full", "manifest validation");
    }
    return p.exit(0);
  }

  if (p.covered("tests", testLabel)) {
    // another profile's check
  } else if (testBin === "") {
    p.skip(testLabel, WHERE);
  } else {
    const v = await p.version(testBin, "--version");
    if (!p.scoped()) {
      const cmd = p.checkCmd("tests", testLabel, "full", [testBin]);
      if (cmd !== undefined) await p.run(testLabel, v, cmd);
    } else {
      p.select(builtin);
      const filters = p.selection;
      if (filters.length === 0) {
        p.skip(testLabel, "scope: no changed file maps to a test");
      } else if (filters.length === 1 && filters[0] === "ALL") {
        const why = allReason(p.decideCause(builtin));
        if (!p.fullLeftToCi(testLabel, why)) {
          const cmd = p.checkCmd("tests", testLabel, "full", [testBin]);
          if (cmd !== undefined) await p.run(testLabel, `${v}, scope: ${why}, ran full set`, cmd);
        }
      } else {
        const missing = p.firstMissing(filters);
        if (missing !== undefined) {
          if (!p.fullLeftToCi(testLabel, `filter '${missing}' selects no tests`)) {
            const cmd = p.checkCmd("tests", testLabel, "full", [testBin]);
            if (cmd !== undefined) await p.run(testLabel, `${v}, scope: filter '${missing}' selects no tests, ran full set`, cmd);
          }
        } else {
          const cmd = p.checkCmd("tests", testLabel, "narrowed", [testBin], filters);
          if (cmd !== undefined) await p.run(testLabel, `${v}, scope: ${filters.length} test files${p.selectionNote}`, cmd);
        }
      }
    }
  }

  // --- static: phpstan ---------------------------------------------------------

  {
    const label = "static (phpstan)";
    const phpstan = p.covered("static", label) ? undefined : tool("phpstan");
    if (phpstan === undefined) {
      // another profile's check
    } else if (phpstan === "") {
      p.skip(label, WHERE);
    } else {
      const v = await p.version(phpstan, "--version");
      if (p.scoped() && !p.changedAny(PHPSTAN_CONFIG)) {
        const files = p.changed(["php"]);
        if (files.length === 0) {
          p.skip(label, "scope: no changed .php files");
        } else {
          const cmd = p.checkCmd("static", label, "narrowed", [phpstan], files);
          if (cmd !== undefined) await p.run(label, `${v}, scope: ${files.length} files`, cmd);
        }
      } else if (p.scoped()) {
        if (!p.fullLeftToCi(label, "phpstan configuration changed")) {
          const cmd = p.checkCmd("static", label, "full", [phpstan]);
          if (cmd !== undefined) await p.run(label, `${v}, scope: phpstan configuration changed, whole project`, cmd);
        }
      } else {
        const cmd = p.checkCmd("static", label, "full", [phpstan]);
        if (cmd !== undefined) await p.run(label, v, cmd);
      }
    }
  }

  // --- style: pint -------------------------------------------------------------

  {
    const label = "style (pint)";
    const pint = p.covered("style", label) ? undefined : tool("pint");
    if (pint === undefined) {
      // another profile's check
    } else if (pint === "") {
      p.skip(label, WHERE);
    } else {
      const v = await p.version(pint, "--version");
      if (p.scoped()) {
        const files = p.changed(["php"]);
        if (files.length === 0) {
          p.skip(label, "scope: no changed .php files");
        } else {
          const cmd = p.checkCmd("style", label, "narrowed", [pint], files);
          if (cmd !== undefined) await p.run(label, `${v}, scope: ${files.length} files`, cmd);
        }
      } else {
        const cmd = p.checkCmd("style", label, "full", [pint]);
        if (cmd !== undefined) await p.run(label, v, cmd);
      }
    }
  }

  // --- manifest: composer validate ---------------------------------------------
  // Not narrowable by files: composer.json describes the whole project. Runs always in full mode; in a scoped run, only when the
  // manifest or lock file it validates actually changed.

  {
    const label = "manifest (composer validate)";
    if (p.covered("manifest", label)) {
      // another profile's check
    } else if (await p.have("composer")) {
      const v = await p.version("composer", "--version");
      if (p.scoped() && !p.changedAny(COMPOSER_FILES)) {
        p.skip(label, "scope: composer.json/composer.lock not changed");
      } else {
        const cmd = p.checkCmd("manifest", label, "full", ["composer"]);
        if (cmd !== undefined) await p.run(label, v, cmd);
      }
    } else {
      p.skip(label, "composer not found in PATH");
    }
  }

  return p.end();
};
