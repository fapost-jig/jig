// The dotnet profile (profiles/dotnet/verify.sh) as a module: `dotnet format` on the changed .cs/.fs/.vb files and `dotnet test` on
// the test projects they resolve to, with the full run where a change can touch the whole solution. A line-by-line port: the same
// checks, the same notes, the same lines; the comments of the script carry over.
//
// The `dotnet` CLI is the only tool (adr-20260918-profiles-narrow-per-check-with-project-tools): the stack toolchain, from PATH.
// dotnet itself resolves which project or solution to build or test; this profile never guesses among several root *.sln files, it
// only ever passes an explicit project path when narrowing names one (D4).
//
// Narrowing (ADR-0041), per check: `dotnet format` lints the changed .cs/.fs/.vb files via `--include`; `dotnet test` runs the
// test project a changed path resolves to — the nearest ancestor directory that holds a *.csproj/*.fsproj, when that project
// references a test SDK (Microsoft.NET.Test.Sdk, or a PackageReference for xunit/NUnit/MSTest) — and runs the full suite, with a
// reason, for every other change. A solution file, a Directory.Build.props/targets, a Directory.Packages.props, a global.json or a
// nuget.config always sends both checks to their full run.

import * as vfs from "../../storage/verify-files.ts";
import { ProfileRun } from "../profile-lib.ts";
import type { ProfileModule } from "../profile-run.ts";

const STYLE_LABEL = "style (dotnet format)";
const TESTS_LABEL = "tests (dotnet test)";

const WHERE = "not found on PATH";

/**
 * `_dotnet_is_always_all <path>`: a file whose change can alter the result of any check regardless of which project it lives in: a
 * solution, an MSBuild-wide props/targets file, central package versions, the pinned SDK, or the NuGet configuration.
 */
function isAlwaysAll(f: string): boolean {
  return (
    f.endsWith(".sln") ||
    f.endsWith("Directory.Build.props") ||
    f.endsWith("Directory.Build.targets") ||
    f.endsWith("Directory.Packages.props") ||
    f === "global.json" ||
    f.endsWith("nuget.config") ||
    f.endsWith("NuGet.Config")
  );
}

/** `dirname`: the directory part of a relative path, "." for a bare name. */
function dirname(p: string): string {
  const t = p.replace(/\/+$/, "");
  const i = t.lastIndexOf("/");
  if (i < 0) return ".";
  const d = t.slice(0, i).replace(/\/+$/, "");
  return d === "" ? "/" : d;
}

export const dotnet: ProfileModule = async (input, host) => {
  const p = new ProfileRun("dotnet", input, host);

  // `_dotnet_always_all_changed`: a changed path is one of the always-ALL files above.
  const alwaysAllChanged = (): boolean => p.scoped() && p.changed().some(isAlwaysAll);

  // A check another profile took over (`covered`) prints its own skip line and is left out of everything below, before any tool is
  // looked for.
  const styleCovered = p.covered("style", STYLE_LABEL);
  const testsCovered = p.covered("tests", TESTS_LABEL);

  if (!(await p.have("dotnet"))) {
    if (p.explain) {
      if (!styleCovered) p.plan(STYLE_LABEL, "skip", WHERE);
      if (!testsCovered) p.plan(TESTS_LABEL, "skip", WHERE);
      return p.exit(0);
    }
    if (!styleCovered) p.skip(STYLE_LABEL, WHERE);
    if (!testsCovered) p.skip(TESTS_LABEL, WHERE);
    return p.end();
  }

  let v = "";
  if (!p.explain && (!styleCovered || !testsCovered)) v = await p.version("dotnet", "--version");

  // --- style: dotnet format --------------------------------------------------------------------

  if (!p.explain) {
    if (styleCovered) {
      // another profile's check
    } else if (p.scoped() && !alwaysAllChanged()) {
      const files = p.changed(["cs", "fs", "vb"]);
      if (files.length === 0) {
        p.skip(STYLE_LABEL, "scope: no changed .cs/.fs/.vb files");
      } else {
        const cmd = p.checkCmd("style", STYLE_LABEL, "narrowed", ["dotnet"], files);
        if (cmd !== undefined) await p.run(STYLE_LABEL, `${v}, scope: ${files.length} files`, cmd);
      }
    } else if (p.scoped()) {
      if (!p.fullLeftToCi(STYLE_LABEL, "sln/build config changed")) {
        const cmd = p.checkCmd("style", STYLE_LABEL, "full", ["dotnet"]);
        if (cmd !== undefined) await p.run(STYLE_LABEL, `${v}, scope: sln/build config changed, whole project`, cmd);
      }
    } else {
      const cmd = p.checkCmd("style", STYLE_LABEL, "full", ["dotnet"]);
      if (cmd !== undefined) await p.run(STYLE_LABEL, v, cmd);
    }
  }

  // --- tests: dotnet test ------------------------------------------------------------------

  // Every *.csproj/*.fsproj in the project, computed once (a scoped run only).
  const projectFiles = p.scoped() ? (await p.files()).filter((f) => f.endsWith(".csproj") || f.endsWith(".fsproj")) : [];

  // `_dotnet_project_at <dir>`: the project file directly inside <dir>, or undefined.
  const projectAt = (dir: string): string | undefined => projectFiles.find((f) => dirname(f) === dir);

  // `_dotnet_nearest_project <path>`: the project file of the nearest ancestor directory that has one, walking up from <path>'s own
  // directory to the repository root; undefined when no ancestor has a project file at all.
  const nearestProject = (f: string): string | undefined => {
    let dir = dirname(f);
    for (;;) {
      const hit = projectAt(dir);
      if (hit !== undefined) return hit;
      if (dir === ".") return undefined;
      const up = dirname(dir);
      if (up === dir) return undefined;
      dir = up;
    }
  };

  // `_dotnet_is_test_project <project-file>`: the project references a test SDK: Microsoft.NET.Test.Sdk, or a PackageReference for
  // xunit, NUnit or MSTest.
  const isTestProject = (proj: string): boolean => {
    const file = `${host.root}/${proj}`;
    if (!vfs.isFile(file)) return false;
    const text = vfs.readText(file) ?? "";
    if (text.split("\n").some((l) => /Microsoft.NET.Test.Sdk/.test(l))) return true;
    return text.split("\n").some((l) => /<PackageReference[ \t\r\v\f]+Include="(xunit|nunit|mstest)/i.test(l));
  };

  // `_dotnet_builtin <path>`: the test project a changed path needs: that project's file when the nearest ancestor project
  // references a test SDK; ALL for a project-wide file, a path with no ancestor project, or an ancestor project that is not itself a
  // test project (D4: "any other change" runs the full suite, it is never widened to a sibling test project).
  const builtin = (f: string): string[] => {
    if (p.isDoc(f)) return [];
    if (isAlwaysAll(f)) return ["ALL"];
    const proj = nearestProject(f);
    return proj !== undefined && isTestProject(proj) ? [proj] : ["ALL"];
  };

  // `_dotnet_test <note> [<project>...]`: `dotnet test`, once with no argument for a full run, once per project when narrowed:
  // `dotnet test` accepts at most one project or solution. Each invocation is its own `narrowed` command line, with that one project
  // as the selection. A table that cannot build the command line has printed the check's fail line, so no verdict follows it.
  const dotnetTest = async (note: string, projects: readonly string[] = []): Promise<void> => {
    if (projects.length === 0) {
      const cmd = p.checkCmd("tests", TESTS_LABEL, "full", ["dotnet"]);
      if (cmd === undefined) return;
      if ((await p.exec(cmd)) === 0) p.pass(TESTS_LABEL, note);
      else p.fail(TESTS_LABEL, note);
      return;
    }
    let failed = false;
    for (const proj of projects) {
      const cmd = p.checkCmd("tests", TESTS_LABEL, "narrowed", ["dotnet"], [proj]);
      if (cmd === undefined) return;
      if ((await p.exec(cmd)) !== 0) failed = true;
    }
    if (!failed) p.pass(TESTS_LABEL, note);
    else p.fail(TESTS_LABEL, note);
  };

  if (p.explain) {
    if (styleCovered) {
      // another profile's check
    } else if (p.scoped() && alwaysAllChanged()) {
      if (p.checkCmd("style", STYLE_LABEL, "full", ["dotnet"]) !== undefined) p.planFull(STYLE_LABEL, "solution or build configuration changed");
    } else if (p.scoped()) {
      const files = p.changed(["cs", "fs", "vb"]);
      if (files.length === 0) p.plan(STYLE_LABEL, "skip", "no changed .cs/.fs/.vb files");
      else if (p.checkCmd("style", STYLE_LABEL, "narrowed", ["dotnet"], [files.join("\n")]) !== undefined) p.plan(STYLE_LABEL, "filtered", `changed files: ${files.join(",")}`);
    } else if (p.checkCmd("style", STYLE_LABEL, "full", ["dotnet"]) !== undefined) {
      p.plan(STYLE_LABEL, "full", "full scope");
    }
    p.select(builtin);
    let filters = p.selection;
    if (filters.length > 0 && !(filters.length === 1 && filters[0] === "ALL") && filters.some((f) => f !== "" && !p.exists(f))) filters = ["ALL"];
    const all = filters.length === 1 && filters[0] === "ALL";
    if (testsCovered) {
      // another profile's check
    } else if (p.scoped() && filters.length === 0) {
      p.planSelect(TESTS_LABEL, filters, "test projects");
    } else if (p.scoped() && !all) {
      // `dotnet test` runs once per project; one project stands for the check.
      if (p.checkCmd("tests", TESTS_LABEL, "narrowed", ["dotnet"], [filters.join("\n")]) !== undefined) p.planSelect(TESTS_LABEL, filters, "test projects");
    } else if (p.checkCmd("tests", TESTS_LABEL, "full", ["dotnet"]) !== undefined) {
      p.planSelect(TESTS_LABEL, filters, "test projects");
    }
    return p.exit(0);
  }

  if (testsCovered) {
    // another profile's check
  } else if (!p.scoped()) {
    await dotnetTest(v);
  } else {
    p.select(builtin);
    const filters = p.selection;
    if (filters.length === 0) {
      p.skip(TESTS_LABEL, "scope: no changed file maps to a test project");
    } else if (filters.length === 1 && filters[0] === "ALL") {
      if (!p.fullLeftToCi(TESTS_LABEL, "not narrowable")) await dotnetTest(`${v}, scope: not narrowable, ran full set`);
    } else {
      const missing = p.firstMissing(filters);
      if (missing !== undefined) {
        if (!p.fullLeftToCi(TESTS_LABEL, `filter '${missing}' selects no tests`)) await dotnetTest(`${v}, scope: filter '${missing}' selects no tests, ran full set`);
      } else {
        await dotnetTest(`${v}, scope: ${filters.length} test projects${p.selectionNote}`, filters);
      }
    }
  }

  return p.end();
};
