// The python profile (profiles/python/verify.sh) as a module: ruff, mypy and pytest from the project's own environment, narrowed
// to the changed .py files and to the test files the changed paths map to, with the full set where a change can touch anything.
// A line-by-line port: the same checks, the same notes, the same lines; the comments of the script carry over.
//
// Tools come from the project's own environment only (adr-20260918-profiles-narrow-per-check-with-project-tools): the active
// $VIRTUAL_ENV, then .venv/ or venv/ (bin/ on Unix, Scripts/ on Windows), then the poetry environment when the project has
// poetry.lock. A global pytest or ruff is never used. Under an environment (`run.exec`, a container) the tool is the project's
// .venv or venv one the environment can run, else the one on the environment's PATH; a host virtualenv or poetry is never asked.

import * as vfs from "../../storage/verify-files.ts";
import { ProfileRun } from "../profile-lib.ts";
import type { ProfileModule } from "../profile-run.ts";

// Files whose change can alter the result of any test.
const ALL_GLOBS = "pyproject.toml requirements*.txt setup.py setup.cfg Pipfile Pipfile.lock poetry.lock uv.lock tox.ini pytest.ini conftest.py */conftest.py";

// Files that define how a project's front end is built: the package manifest, its lock file, and the bundler's configuration. A
// change to one can alter every built asset, and a browser test loads the built assets. So the full set runs.
const BUILD_ALL_GLOBS =
  "package.json package-lock.json npm-shrinkwrap.json yarn.lock pnpm-lock.yaml bun.lock bun.lockb vite.config.* webpack.config.* rollup.config.* tailwind.config.* postcss.config.*";

// Front-end sources. pytest neither bundles nor serves them, so changing one cannot change what a test observes. A static/ (any
// depth) or staticfiles/ path, and a file under tests/, fall through to the rules below, because for them it can.
const FRONTEND_GLOBS = "*.vue *.svelte *.js *.mjs *.cjs *.jsx *.ts *.mts *.cts *.tsx *.css *.scss *.sass *.less *.styl";
const FRONTEND_NOT_GLOBS = "static/* */static/* staticfiles/* */staticfiles/* tests/*";


const LINT_LABEL = "lint (ruff)";
const TYPECHECK_LABEL = "typecheck (mypy)";
const TEST_LABEL = "tests (pytest)";

// mypy's exclusion: the pattern holds a backslash, which the table's word grammar forbids, so it follows the table's words.
const MYPY_EXCLUDE = ["--exclude", "(^|/)(\\.venv|venv)/"];

export const python: ProfileModule = async (input, host) => {
  const p = new ProfileRun("python", input, host);
  const root = host.root;
  const at = (f: string): string => (f.startsWith("/") || /^[A-Za-z]:[\\/]/.test(f) ? f : `${root}/${f}`);
  const WHERE = p.inEnvironment
    ? "not found in .venv, venv or the PATH of the environment the project runs in"
    : "not found in $VIRTUAL_ENV, .venv, venv or the poetry environment";

  // `_py_poetry_env`: the poetry environment's directory, when the project uses poetry and poetry is installed; "" otherwise.
  const poetryEnv = async (): Promise<string> => {
    if (p.inEnvironment) return "";
    if (!vfs.isFile(at("poetry.lock")) || !p.hostHas("poetry")) return "";
    const r = await p.ask(["poetry", "env", "info", "-p"]);
    const nl = r.stdout.indexOf("\n");
    return nl < 0 ? r.stdout : r.stdout.slice(0, nl);
  };

  // `_py_tool <name>`: the path of <name> in the project's environment, or "". Both layouts are probed on every machine: the
  // question is what the environment contains, not which OS this is (ADR-0037).
  const tool = async (name: string): Promise<string> => {
    if (p.inEnvironment) {
      for (const d of [".venv", "venv"]) {
        if (vfs.isFile(at(`${d}/bin/${name}`)) && (await p.ask([`${d}/bin/${name}`, "--version"])).code === 0) return `${d}/bin/${name}`;
      }
      return (await p.have(name)) ? name : "";
    }
    const poetryDir = p.explain ? "" : await poetryEnv();
    for (const d of [host.env["VIRTUAL_ENV"] ?? "", ".venv", "venv", poetryDir]) {
      if (d === "") continue;
      for (const b of ["bin", "Scripts"]) {
        if (vfs.isFile(at(`${d}/${b}/${name}`))) return `${d}/${b}/${name}`;
        if (vfs.isFile(at(`${d}/${b}/${name}.exe`))) return `${d}/${b}/${name}.exe`;
      }
    }
    return "";
  };

  // `_py_is_test <path>`: a pytest test file by pytest's default naming.
  const isTest = (f: string): boolean => {
    const base = f.slice(f.lastIndexOf("/") + 1);
    return (base.startsWith("test_") && base.endsWith(".py")) || base.endsWith("_test.py");
  };

  // The project's files (`jp_files`), read once where the mapping needs them.
  let files: string[] = [];

  // `_py_tests_named <stem>`: the project's test files named after a module.
  const testsNamed = (stem: string): string[] =>
    files.filter((g) => {
      const base = g.slice(g.lastIndexOf("/") + 1);
      return base === `test_${stem}.py` || base === `${stem}_test.py`;
    });

  // `_py_builtin <path>`: itself for a test file, the test files named after a module, ALL for a project-wide file or anything
  // that maps to nothing, nothing for documentation.
  const builtin = (f: string): string[] => {
    if (p.pathMatches(f, ALL_GLOBS)) return ["ALL"];
    if (f.endsWith(".md") || f.endsWith(".rst") || f.startsWith("docs/") || f.startsWith(".ai/")) return [];
    // Before the front-end list, not after it: vite.config.ts matches *.ts there, and the build has to win over the extension.
    if (p.pathMatches(f, BUILD_ALL_GLOBS)) return ["ALL"];
    if (!p.pathMatches(f, FRONTEND_NOT_GLOBS) && p.pathMatches(f, FRONTEND_GLOBS)) return [];
    if (!f.endsWith(".py")) return ["ALL"];
    if (isTest(f)) return [f];
    const file = f.slice(f.lastIndexOf("/") + 1);
    const hits = testsNamed(file.slice(0, file.length - ".py".length));
    return hits.length > 0 ? hits : ["ALL"];
  };

  // `_py_all_reason <path>`: why the full set runs, for the path `decideCause` named. An empty path means the project's own map
  // asked for the full set; that line's author knows why, so the old wording stands rather than a guess at their reason.
  const allReason = (f: string): string => {
    if (f === "") return "not narrowable";
    if (p.pathMatches(f, BUILD_ALL_GLOBS)) return `${f} changes the asset build, which browser tests load`;
    if (p.pathMatches(f, ALL_GLOBS)) return `${f} can affect any test`;
    return f.endsWith(".py") ? `no test is named after ${f}` : `the profile cannot map ${f} to tests`;
  };

  // `_py_mypy_configured`: used by both the run and the plan; a read-only configuration check.
  const lineStarts = (file: string, prefix: string): boolean =>
    vfs.isFile(at(file)) && (vfs.readText(at(file)) ?? "").split("\n").some((l) => l.startsWith(prefix));
  const mypyConfigured = (): boolean =>
    vfs.isFile(at("mypy.ini")) || vfs.isFile(at(".mypy.ini")) || lineStarts("pyproject.toml", "[tool.mypy]") || lineStarts("setup.cfg", "[mypy]");

  if (p.scoped()) files = await p.files();

  if (p.explain) {
    for (const check of ["ruff", "mypy", "pytest"]) {
      const role = check === "ruff" ? "lint" : check === "mypy" ? "typecheck" : "tests";
      const label = check === "ruff" ? LINT_LABEL : check === "mypy" ? TYPECHECK_LABEL : TEST_LABEL;
      if (p.covered(role, label)) continue;
      const t = await tool(check);
      if (t === "") {
        if (!p.inEnvironment && vfs.isFile(at("poetry.lock")) && p.hostHas("poetry")) {
          // Under `ci` no check here can run a full set: nothing to be possible.
          const possible = p.ciRunsFull() ? "" : "; full set possible";
          p.plan(label, "conditional", `poetry environment needs a tool query${possible}`);
        } else {
          p.plan(label, "skip", WHERE);
        }
        continue;
      }
      if (check === "mypy") {
        if (mypyConfigured()) {
          if (p.ciRunsFull()) {
            if (p.changedAny(["mypy.ini", ".mypy.ini", "pyproject.toml", "setup.cfg"])) {
              if (p.checkCmd(role, label, "full", [t])) p.planFull(label, "mypy configuration changed");
            } else if (p.changed(["py"]).length === 0) {
              p.plan(label, "skip", "no changed .py files");
            } else if (p.checkCmd(role, label, "narrowed", [t])) {
              p.plan(label, "filtered", `changed .py files: ${p.changed(["py"]).join(",")}, full set left to CI`);
            }
          } else if (p.checkCmd(role, label, "full", [t])) {
            p.plan(label, "full", "mypy is not narrowed by file");
          }
        } else {
          p.plan(label, "skip", "mypy not configured");
        }
      } else if (check === "ruff") {
        if (p.scoped() && p.changedAny(["pyproject.toml", "ruff.toml", ".ruff.toml"])) {
          if (p.checkCmd(role, label, "full", [t])) p.planFull(label, "ruff configuration changed");
        } else if (p.scoped()) {
          const changed = p.changed(["py"]);
          if (changed.length === 0) p.plan(label, "skip", "no changed .py files");
          else if (p.checkCmd(role, label, "narrowed", [t])) p.plan(label, "filtered", `changed .py files: ${changed.join(",")}`);
        } else if (p.checkCmd(role, label, "full", [t])) {
          p.plan(label, "full", "full scope");
        }
      } else {
        p.select(builtin);
        let filters = p.selection;
        if (filters.length > 0 && !(filters.length === 1 && filters[0] === "ALL")) {
          if (filters.some((f) => f !== "" && !p.exists(f))) filters = ["ALL"];
        }
        const all = filters.length === 1 && filters[0] === "ALL";
        const why = all ? allReason(p.decideCause(builtin)) : "";
        // `_py_explain_cmd`: `narrowed` for a selection of files in a scoped run, `full` otherwise.
        const mode = p.scoped() && filters.length > 0 && !all ? "narrowed" : "full";
        if (p.scoped() && filters.length === 0) p.planSelect(label, filters, "test files", why);
        else if (p.checkCmd(role, label, mode, [t])) p.planSelect(label, filters, "test files", why);
      }
    }
    return p.exit(0);
  }

  // --- ruff --------------------------------------------------------------------

  if (p.covered("lint", LINT_LABEL)) {
    // another profile's check
  } else {
    const ruff = await tool("ruff");
    if (ruff === "") {
      p.skip(LINT_LABEL, WHERE);
    } else {
      const v = await p.version(ruff, "--version");
      if (p.scoped() && !p.changedAny(["pyproject.toml", "ruff.toml", ".ruff.toml"])) {
        const changed = p.changed(["py"]);
        if (changed.length === 0) {
          p.skip(LINT_LABEL, "scope: no changed .py files");
        } else {
          const cmd = p.checkCmd("lint", LINT_LABEL, "narrowed", [ruff], changed);
          if (cmd !== undefined) await p.run(LINT_LABEL, `${v}, scope: ${changed.length} files`, cmd);
        }
      } else if (p.scoped()) {
        if (!p.fullLeftToCi(LINT_LABEL, "ruff configuration changed")) {
          const cmd = p.checkCmd("lint", LINT_LABEL, "full", [ruff]);
          if (cmd !== undefined) await p.run(LINT_LABEL, `${v}, scope: ruff configuration changed, whole project`, cmd);
        }
      } else {
        const cmd = p.checkCmd("lint", LINT_LABEL, "full", [ruff]);
        if (cmd !== undefined) await p.run(LINT_LABEL, v, cmd);
      }
    }
  }

  // --- mypy --------------------------------------------------------------------

  // mypy runs only where the project configured it: without a configuration it reports on code nobody asked it to type-check.
  if (p.covered("typecheck", TYPECHECK_LABEL)) {
    // another profile's check
  } else {
    const mypy = await tool("mypy");
    if (mypy === "") {
      p.skip(TYPECHECK_LABEL, WHERE);
    } else if (!mypyConfigured()) {
      p.skip(TYPECHECK_LABEL, "not configured: no mypy.ini, .mypy.ini, [tool.mypy] or [mypy] in setup.cfg");
    } else {
      const v = await p.version(mypy, "--version");
      const note = p.scoped() ? `${v}, scope: not narrowable, ran full set` : v;
      if (p.ciRunsFull() && p.changedAny(["mypy.ini", ".mypy.ini", "pyproject.toml", "setup.cfg"])) {
        p.fullLeftToCi(TYPECHECK_LABEL, "mypy configuration changed");
      } else if (p.ciRunsFull()) {
        // Under `ci` mypy checks the changed files and leaves the whole tree to CI: what a changed file breaks in code that calls
        // it is CI's to find.
        const changed = p.changed(["py"]);
        if (changed.length === 0) {
          p.skip(TYPECHECK_LABEL, "scope: no changed .py files");
        } else {
          const cmd = p.checkCmd("typecheck", TYPECHECK_LABEL, "narrowed", [mypy], changed);
          if (cmd !== undefined) await p.run(TYPECHECK_LABEL, `${v}, scope: ${changed.length} files, full set left to CI`, cmd);
        }
      } else {
        // The virtualenv lives inside the project; mypy would otherwise walk it.
        const cmd = p.checkCmd("typecheck", TYPECHECK_LABEL, "full", [mypy]);
        if (cmd !== undefined) await p.run(TYPECHECK_LABEL, note, [...cmd, ...MYPY_EXCLUDE]);
      }
    }
  }

  // --- pytest ------------------------------------------------------------------

  // pytest answers to `tests` (`checks: [tests]`): a profile in the same run that declares `covers: [python:tests]` takes it over.
  if (p.covered("tests", TEST_LABEL)) {
    // another profile's check
  } else {
    const pytest = await tool("pytest");
    // `_py_pytest full|narrowed <note> [<path>...]`: pytest, with exit 5 ("no tests collected") reported as a skip: a run that
    // collected nothing proved nothing.
    const runPytest = async (mode: "full" | "narrowed", note: string, paths: readonly string[] = []): Promise<void> => {
      const cmd = p.checkCmd("tests", TEST_LABEL, mode, [pytest], paths);
      if (cmd === undefined) return;
      const rc = await p.exec(cmd);
      if (rc === 0) p.pass(TEST_LABEL, note);
      else if (rc === 5) p.skip(TEST_LABEL, `no tests collected${note === "" ? "" : `; ${note}`}`);
      else p.fail(TEST_LABEL, note);
    };
    if (pytest === "") {
      p.skip(TEST_LABEL, WHERE);
    } else {
      const v = await p.version(pytest, "--version");
      if (!p.scoped()) {
        await runPytest("full", v);
      } else {
        p.select(builtin);
        const filters = p.selection;
        if (filters.length === 0) {
          p.skip(TEST_LABEL, "scope: no changed file maps to a test");
        } else if (filters.length === 1 && filters[0] === "ALL") {
          const why = allReason(p.decideCause(builtin));
          if (!p.fullLeftToCi(TEST_LABEL, why)) await runPytest("full", `${v}, scope: ${why}, ran full set`);
        } else {
          const missing = p.firstMissing(filters);
          if (missing !== undefined) {
            if (!p.fullLeftToCi(TEST_LABEL, `filter '${missing}' selects no tests`)) {
              await runPytest("full", `${v}, scope: filter '${missing}' selects no tests, ran full set`);
            }
          } else {
            await runPytest("narrowed", `${v}, scope: ${filters.length} test files${p.selectionNote}`, filters);
          }
        }
      }
    }
  }

  return p.end();
};
