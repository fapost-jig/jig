// The ruby profile (profiles/ruby/verify.sh) as a module: rubocop and the project's test runner — rspec, or minitest through
// bin/rails or rake — through `bundle`, narrowed to the changed files and to the test files the changed paths map to, with the
// full set where a change can touch anything. A line-by-line port: the same checks, the same notes, the same lines; the comments
// of the script carry over.

import * as vfs from "../../storage/verify-files.ts";
import { ProfileRun } from "../profile-lib.ts";
import type { ProfileModule } from "../profile-run.ts";

// Files whose change can alter the result of any test.
const TEST_ALL_GLOBS = "Gemfile Gemfile.lock spec/spec_helper.rb spec/rails_helper.rb test/test_helper.rb config/* .rspec";

// Files that define how the front end is built: a change to one can alter every built asset, and a system test loads them.
const BUILD_ALL_GLOBS =
  "package.json package-lock.json npm-shrinkwrap.json yarn.lock pnpm-lock.yaml bun.lock bun.lockb vite.config.* webpack.config.* webpacker.yml rollup.config.* tailwind.config.* postcss.config.* app/assets/config/*";

// Front-end sources a test neither bundles nor serves; the compiled output and anything under spec/ or test/ fall through.
const FRONTEND_GLOBS = "*.vue *.svelte *.js *.mjs *.cjs *.jsx *.ts *.mts *.cts *.tsx *.css *.scss *.sass *.less *.styl app/assets/images/* app/assets/fonts/*";
const FRONTEND_NOT_GLOBS = "public/assets/* public/packs/* spec/* test/*";

const LINT_LABEL = "lint (rubocop)";

export const ruby: ProfileModule = async (input, host) => {
  const p = new ProfileRun("ruby", input, host);
  const at = (f: string): string => `${host.root}/${f}`;

  // `_rb_gem_locked <gem>`: the gem is a locked dependency (a four-space `<gem> (` line of Gemfile.lock).
  const lock = vfs.isFile(at("Gemfile.lock")) ? (vfs.readText(at("Gemfile.lock")) ?? "") : undefined;
  const gemLocked = (gem: string): boolean => lock !== undefined && lock.split("\n").some((l) => l.startsWith(`    ${gem} (`));

  // `_rb_is_test_file <path>`.
  const isTestFile = (f: string): boolean => (f.startsWith("spec/") && f.endsWith("_spec.rb")) || (f.startsWith("test/") && f.endsWith("_test.rb"));

  const viaRails = (): boolean => vfs.isFile(at("bin/rails"));
  const viaRake = (): boolean => vfs.isFile(at("Rakefile")) && vfs.isDir(at("test"));

  // `_rb_test_check_name`: which runner the project's tests use.
  const runner = gemLocked("rspec-core") || gemLocked("rspec") ? "rspec" : viaRails() || viaRake() ? "minitest" : "test";
  const testLabel = runner === "test" ? "tests" : `tests (${runner})`;
  const testCmd = runner === "minitest" ? (viaRails() ? ["bin/rails", "test"] : ["bundle", "exec", "rake", "test"]) : ["bundle", "exec", "rspec"];

  const lintCovered = p.covered("lint", LINT_LABEL);
  const testsCovered = p.covered("tests", testLabel);

  if (!(await p.have("bundle"))) {
    if (p.explain) {
      if (!lintCovered) p.plan(LINT_LABEL, "skip", "bundle not found on PATH");
      if (!testsCovered) p.plan(testLabel, "skip", "bundle not found on PATH");
      return p.exit(0);
    }
    if (!lintCovered) p.skip(LINT_LABEL, "bundle not found on PATH");
    if (!testsCovered) p.skip(testLabel, "bundle not found on PATH");
    return p.end();
  }

  // --- lint: rubocop -----------------------------------------------------------

  if (p.explain) {
    if (lintCovered) {
      // another profile's check
    } else if (lock === undefined || !gemLocked("rubocop")) {
      p.plan(LINT_LABEL, "skip", "rubocop not listed in Gemfile.lock");
    } else if (p.scoped() && p.changedAny([".rubocop.yml"])) {
      if (p.checkCmd("lint", LINT_LABEL, "full", [])) p.planFull(LINT_LABEL, ".rubocop.yml changed");
    } else if (p.scoped()) {
      const files = p.changed(["rb", "rake"]);
      if (files.length === 0) p.plan(LINT_LABEL, "skip", "no changed .rb or .rake files");
      else if (p.checkCmd("lint", LINT_LABEL, "narrowed", [])) p.plan(LINT_LABEL, "filtered", `changed files: ${files.join(",")}`);
    } else if (p.checkCmd("lint", LINT_LABEL, "full", [])) {
      p.plan(LINT_LABEL, "full", "full scope");
    }
  } else if (lintCovered) {
    // another profile's check
  } else if (lock === undefined) {
    p.skip(LINT_LABEL, "no Gemfile.lock");
  } else if (!gemLocked("rubocop")) {
    p.skip(LINT_LABEL, "rubocop not listed in Gemfile.lock");
  } else {
    const v = await p.version("bundle", "exec", "rubocop", "--version");
    if (p.scoped() && !p.changedAny([".rubocop.yml"])) {
      const files = p.changed(["rb", "rake"]);
      if (files.length === 0) {
        p.skip(LINT_LABEL, "scope: no changed .rb or .rake files");
      } else {
        const cmd = p.checkCmd("lint", LINT_LABEL, "narrowed", [], files);
        if (cmd !== undefined) await p.run(LINT_LABEL, `${v}, scope: ${files.length} files`, cmd);
      }
    } else if (p.scoped()) {
      if (!p.fullLeftToCi(LINT_LABEL, ".rubocop.yml changed")) {
        const cmd = p.checkCmd("lint", LINT_LABEL, "full", []);
        if (cmd !== undefined) await p.run(LINT_LABEL, `${v}, scope: .rubocop.yml changed, whole project`, cmd);
      }
    } else {
      const cmd = p.checkCmd("lint", LINT_LABEL, "full", []);
      if (cmd !== undefined) await p.run(LINT_LABEL, v, cmd);
    }
  }

  // --- tests -------------------------------------------------------------------

  // `_rb_builtin_test <path>`: itself for a test file, the spec or test named after an app/ or lib/ file, ALL for a project-wide
  // file or anything that maps to nothing, nothing for documentation and front-end sources.
  const builtin = (f: string): string[] => {
    if (p.pathMatches(f, TEST_ALL_GLOBS)) return ["ALL"];
    if (f.endsWith(".md") || f.endsWith(".rst") || f.startsWith("docs/") || f.startsWith(".ai/")) return [];
    if (p.pathMatches(f, BUILD_ALL_GLOBS)) return ["ALL"];
    if (!p.pathMatches(f, FRONTEND_NOT_GLOBS) && p.pathMatches(f, FRONTEND_GLOBS)) return [];
    if (!f.endsWith(".rb")) return ["ALL"];
    if (isTestFile(f)) return [f];
    if (f.startsWith("app/")) {
      const rest = f.slice("app/".length, f.length - ".rb".length);
      return [runner === "rspec" ? `spec/${rest}_spec.rb` : `test/${rest}_test.rb`];
    }
    if (f.startsWith("lib/")) {
      const rest = f.slice("lib/".length, f.length - ".rb".length);
      const c1 = runner === "rspec" ? `spec/lib/${rest}_spec.rb` : `test/lib/${rest}_test.rb`;
      const c2 = runner === "rspec" ? `spec/${rest}_spec.rb` : `test/${rest}_test.rb`;
      if (vfs.isFile(at(c1))) return [c1];
      if (vfs.isFile(at(c2))) return [c2];
      return ["ALL"];
    }
    return ["ALL"];
  };

  // `_rb_all_reason <path>`: why the full set runs, for the path `decideCause` named; "" is the project's own map.
  const allReason = (f: string): string => {
    if (f === "") return "not narrowable";
    if (p.pathMatches(f, BUILD_ALL_GLOBS)) return `${f} changes the asset build, which browser tests load`;
    if (p.pathMatches(f, TEST_ALL_GLOBS)) return `${f} can affect any test`;
    return f.endsWith(".rb") ? `no test is named after ${f}` : `the profile cannot map ${f} to tests`;
  };

  // `_rb_run_narrowed <note> <default-cmd>...`: a runner that takes test files, narrowed to the selection.
  const runNarrowed = async (note: string, defaults: readonly string[]): Promise<void> => {
    if (!p.scoped()) {
      const cmd = p.checkCmd("tests", testLabel, "full", defaults);
      if (cmd !== undefined) await p.run(testLabel, note, cmd);
      return;
    }
    p.select(builtin);
    const filters = p.selection;
    if (filters.length === 0) {
      p.skip(testLabel, "scope: no changed file maps to a test");
    } else if (filters.length === 1 && filters[0] === "ALL") {
      const why = allReason(p.decideCause(builtin));
      if (!p.fullLeftToCi(testLabel, why)) {
        const cmd = p.checkCmd("tests", testLabel, "full", defaults);
        if (cmd !== undefined) await p.run(testLabel, `${note}, scope: ${why}, ran full set`, cmd);
      }
    } else {
      const missing = p.firstMissing(filters);
      if (missing !== undefined) {
        if (!p.fullLeftToCi(testLabel, `filter '${missing}' selects no tests`)) {
          const cmd = p.checkCmd("tests", testLabel, "full", defaults);
          if (cmd !== undefined) await p.run(testLabel, `${note}, scope: filter '${missing}' selects no tests, ran full set`, cmd);
        }
      } else {
        const cmd = p.checkCmd("tests", testLabel, "narrowed", defaults, filters);
        if (cmd !== undefined) await p.run(testLabel, `${note}, scope: ${filters.length} test files${p.selectionNote}`, cmd);
      }
    }
  };

  if (p.explain) {
    if (testsCovered) return p.exit(0);
    if (runner === "test") {
      p.plan(testLabel, "skip", "no rspec or minitest runner found");
      return p.exit(0);
    }
    if (runner === "minitest" && viaRake() && !viaRails()) {
      if (p.checkCmd("tests", testLabel, "full", testCmd)) p.planFull(testLabel, "rake test cannot narrow by file");
      return p.exit(0);
    }
    p.select(builtin);
    let filters = p.selection;
    if (filters.length > 0 && !(filters.length === 1 && filters[0] === "ALL")) {
      if (filters.some((f) => f !== "" && !p.exists(f))) filters = ["ALL"];
    }
    const all = filters.length === 1 && filters[0] === "ALL";
    const why = all ? allReason(p.decideCause(builtin)) : "";
    if (p.scoped() && filters.length === 0) {
      p.planSelect(testLabel, filters, "test files", why);
    } else if (filters.length > 0 && !all && p.scoped()) {
      if (p.checkCmd("tests", testLabel, "narrowed", testCmd)) p.planSelect(testLabel, filters, "test files", why);
    } else if (p.checkCmd("tests", testLabel, "full", testCmd)) {
      p.planSelect(testLabel, filters, "test files", why);
    }
    return p.exit(0);
  }

  if (testsCovered) return p.end();

  if (runner === "rspec") {
    await runNarrowed(await p.version("bundle", "exec", "rspec", "--version"), testCmd);
  } else if (runner === "minitest") {
    if (viaRails()) {
      await runNarrowed(await p.version("bin/rails", "--version"), testCmd);
    } else {
      const v = await p.version("bundle", "exec", "rake", "--version");
      const note = p.scoped() ? `${v}, scope: not narrowable, ran full set` : v;
      if (p.scoped()) {
        if (!p.fullLeftToCi(testLabel, "not narrowable")) {
          const cmd = p.checkCmd("tests", testLabel, "full", testCmd);
          if (cmd !== undefined) await p.run(testLabel, note, cmd);
        }
      } else {
        const cmd = p.checkCmd("tests", testLabel, "full", testCmd);
        if (cmd !== undefined) await p.run(testLabel, note, cmd);
      }
    }
  } else {
    p.skip(testLabel, "no rspec or minitest runner found: no rspec-core/rspec in Gemfile.lock, no bin/rails, no Rakefile with a test/ directory");
  }

  return p.end();
};
