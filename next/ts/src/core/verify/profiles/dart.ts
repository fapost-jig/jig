// The dart profile (profiles/dart/verify.sh) as a module: `dart analyze`, `dart format` and `dart test` — or `flutter analyze` and
// `flutter test` in a Flutter project — narrowed to the changed .dart files, with the full set where a change can touch anything.
// A line-by-line port: the same checks, the same notes, the same lines; the comments of the script carry over.

import * as vfs from "../../storage/verify-files.ts";
import { ProfileRun } from "../profile-lib.ts";
import type { ProfileModule } from "../profile-run.ts";
import { dartTestFile } from "../test-files.ts";

// Files whose change can alter the result of any check.
const ALL_GLOBS = ["pubspec.yaml", "pubspec.lock", "analysis_options.yaml"];
const ALL_GLOB_LIST = ALL_GLOBS.join(" ");

// Flutter's own front end for the web build target. Neither `flutter test` nor `dart test` bundles or serves it, so changing one
// cannot change what a test observes; it holds only the HTML/CSS/JS entry point, never a .dart source.
const FRONTEND_GLOBS = "web/*";

const SCOPE_ALL = "pubspec or analysis options changed";

export const dart: ProfileModule = async (input, host) => {
  const p = new ProfileRun("dart", input, host);

  // `_dart_is_flutter`: whether pubspec.yaml declares a dependency on the Flutter SDK, the one signal that decides which binary runs the checks.
  const pubspec = `${host.root}/pubspec.yaml`;
  const flutter = vfs.isFile(pubspec) && /sdk:[ \t\r\v\f]*flutter/.test(vfs.readText(pubspec) ?? "");
  const runner = flutter ? "flutter" : "dart";

  // The checks' labels: role and tool.
  const staticLabel = `static (${runner} analyze)`;
  const styleLabel = "style (dart format)";
  const testsLabel = `tests (${runner} test)`;

  // `_dart_builtin_test`: the same mapping is used by the run and by the preliminary plan.
  const builtin = (f: string): string[] => {
    if (p.pathMatches(f, ALL_GLOB_LIST)) return ["ALL"];
    if (f.endsWith(".md") || f.endsWith(".rst") || f.startsWith("docs/") || f.startsWith(".ai/")) return [];
    if (p.pathMatches(f, FRONTEND_GLOBS)) return [];
    if (!f.endsWith(".dart")) return ["ALL"];
    if (dartTestFile(f)) return [f];
    if (f.startsWith("lib/")) return [`test/${f.slice("lib/".length, f.length - ".dart".length)}_test.dart`];
    return ["ALL"];
  };

  // `_dart_all_reason`: why the full set runs, for the path `decideCause` named. An empty path means the project's own map asked
  // for the full set; that line's author knows why, so the old wording stands rather than a guess at their reason.
  const allReason = (f: string): string => {
    if (f === "") return "not narrowable";
    if (p.pathMatches(f, ALL_GLOB_LIST)) return `${f} can affect any test`;
    return f.endsWith(".dart") ? `no test is named after ${f}` : `the profile cannot map ${f} to tests`;
  };

  if (p.explain) {
    for (const role of ["static", "style"]) {
      const tool = role === "static" ? runner : "dart";
      const label = role === "static" ? staticLabel : styleLabel;
      if (p.covered(role, label)) {
        // another profile's check
      } else if (!(await p.have(tool))) {
        p.plan(label, "skip", `${tool} not found on PATH`);
      } else if (p.scoped() && p.changedAny(ALL_GLOBS)) {
        if (p.ciRunsFull() || p.checkCmd(role, label, "full", [tool])) p.planFull(label, SCOPE_ALL);
      } else if (p.scoped()) {
        const files = p.changed(["dart"]);
        if (files.length === 0) p.plan(label, "skip", "no changed .dart files");
        else if (p.checkCmd(role, label, "narrowed", [tool])) p.plan(label, "filtered", `changed .dart files: ${files.join(",")}`);
      } else if (p.checkCmd(role, label, "full", [tool])) {
        p.plan(label, "full", "full scope");
      }
    }
    if (p.covered("tests", testsLabel)) {
      // another profile's check
    } else if (!(await p.have(runner))) {
      p.plan(testsLabel, "skip", `${runner} not found on PATH`);
    } else {
      p.select(builtin);
      let filters = p.selection;
      if (filters.length > 0 && !(filters.length === 1 && filters[0] === "ALL")) {
        if (filters.some((f) => f !== "" && !p.exists(f))) filters = ["ALL"];
      }
      const all = filters.length === 1 && filters[0] === "ALL";
      const why = all ? allReason(p.decideCause(builtin)) : "";
      // A narrowed run with nothing to run needs no command; any other asks the check table, `narrowed` for a selection of test
      // files, `full` otherwise.
      const mode = p.scoped() && filters.length > 0 && !all ? "narrowed" : "full";
      if (p.scoped() && filters.length === 0) p.planSelect(testsLabel, filters, "test files", why);
      else if (p.checkCmd("tests", testsLabel, mode, [runner])) p.planSelect(testsLabel, filters, "test files", why);
    }
    return p.exit(0);
  }

  // --- static: analyze -------------------------------------------------------

  if (p.covered("static", staticLabel)) {
    // another profile's check
  } else if (!(await p.have(runner))) {
    p.skip(staticLabel, `${runner} not found on PATH`);
  } else {
    const v = await p.version(runner, "--version");
    if (p.scoped() && !p.changedAny(ALL_GLOBS)) {
      const files = p.changed(["dart"]);
      if (files.length === 0) {
        p.skip(staticLabel, "scope: no changed .dart files");
      } else {
        const cmd = p.checkCmd("static", staticLabel, "narrowed", [runner], files);
        if (cmd !== undefined) await p.run(staticLabel, `${v}, scope: ${files.length} files`, cmd);
      }
    } else if (p.scoped()) {
      if (!p.fullLeftToCi(staticLabel, SCOPE_ALL)) {
        const cmd = p.checkCmd("static", staticLabel, "full", [runner]);
        if (cmd !== undefined) await p.run(staticLabel, `${v}, scope: ${SCOPE_ALL}, whole project`, cmd);
      }
    } else {
      const cmd = p.checkCmd("static", staticLabel, "full", [runner]);
      if (cmd !== undefined) await p.run(staticLabel, v, cmd);
    }
  }

  // --- style: format -----------------------------------------------------------

  // `dart format` is bundled with the Dart SDK, and the Flutter SDK bundles its own copy of `dart` too, so a project with either
  // toolchain installed ordinarily has it; a project with only a bare `flutter` shim on PATH does not, and the check skips rather
  // than guessing at `flutter format`.
  if (p.covered("style", styleLabel)) {
    // another profile's check
  } else if (!(await p.have("dart"))) {
    p.skip(styleLabel, "dart not found on PATH");
  } else {
    const v = await p.version("dart", "--version");
    if (p.scoped() && !p.changedAny(ALL_GLOBS)) {
      const files = p.changed(["dart"]);
      if (files.length === 0) {
        p.skip(styleLabel, "scope: no changed .dart files");
      } else {
        const cmd = p.checkCmd("style", styleLabel, "narrowed", ["dart"], files);
        if (cmd !== undefined) await p.run(styleLabel, `${v}, scope: ${files.length} files`, cmd);
      }
    } else if (p.scoped()) {
      if (!p.fullLeftToCi(styleLabel, SCOPE_ALL)) {
        const cmd = p.checkCmd("style", styleLabel, "full", ["dart"]);
        if (cmd !== undefined) await p.run(styleLabel, `${v}, scope: ${SCOPE_ALL}, whole project`, cmd);
      }
    } else {
      const cmd = p.checkCmd("style", styleLabel, "full", ["dart"]);
      if (cmd !== undefined) await p.run(styleLabel, v, cmd);
    }
  }

  // --- tests: test -------------------------------------------------------------

  if (p.covered("tests", testsLabel)) {
    // another profile's check
  } else if (!(await p.have(runner))) {
    p.skip(testsLabel, `${runner} not found on PATH`);
  } else {
    const v = await p.version(runner, "--version");
    if (!p.scoped()) {
      const cmd = p.checkCmd("tests", testsLabel, "full", [runner]);
      if (cmd !== undefined) await p.run(testsLabel, v, cmd);
    } else {
      p.select(builtin);
      const filters = p.selection;
      if (filters.length === 0) {
        p.skip(testsLabel, "scope: no changed file maps to a test");
      } else if (filters.length === 1 && filters[0] === "ALL") {
        const why = allReason(p.decideCause(builtin));
        if (!p.fullLeftToCi(testsLabel, why)) {
          const cmd = p.checkCmd("tests", testsLabel, "full", [runner]);
          if (cmd !== undefined) await p.run(testsLabel, `${v}, scope: ${why}, ran full set`, cmd);
        }
      } else {
        const missing = p.firstMissing(filters);
        if (missing !== undefined) {
          if (!p.fullLeftToCi(testsLabel, `filter '${missing}' selects no tests`)) {
            const cmd = p.checkCmd("tests", testsLabel, "full", [runner]);
            if (cmd !== undefined) await p.run(testsLabel, `${v}, scope: filter '${missing}' selects no tests, ran full set`, cmd);
          }
        } else {
          const cmd = p.checkCmd("tests", testsLabel, "narrowed", [runner], filters);
          if (cmd !== undefined) await p.run(testsLabel, `${v}, scope: ${filters.length} test files${p.selectionNote}`, cmd);
        }
      }
    }
  }

  return p.end();
};
