// The go profile (profiles/go/verify.sh) as a module: `go vet` and `go test`, narrowed to the packages the changed files belong to
// — and, for `go test`, every package that imports one of them — with the full set where a change can touch the whole module.
// A line-by-line port: the same checks, the same notes, the same lines; the comments of the script carry over.
//
// go itself is the stack toolchain (adr-20260918-profiles-narrow-per-check-with-project-tools): resolved from PATH.
//
// Narrowing (ADR-0041): a changed .go file, or another changed file inside a package directory (its own testdata/ subtree, or an
// embedded file sitting beside the .go source), narrows to that package, expressed as the `./<dir>` pattern `go` itself accepts on
// its command line (`.` for the repository root package). `go vet` runs on exactly those packages. `go test` runs on them plus every
// package that imports one of them, directly or through another package — `go list`'s own `.Deps` is already the transitive
// closure, so one pass finds every affected importer. A changed go.mod, go.sum, go.work or go.work.sum affects the whole module
// and sends both checks to their full set (left to CI under `verify.full_run: ci`, where a package list beside it still runs); so
// does a package directory that no longer has any .go file (a deleted package), a filter naming one (built in or from the
// project map), or `go list` itself failing to answer.

import * as vfs from "../../storage/verify-files.ts";
import { sortBytes } from "../../storage/bytes.ts";
import { ProfileRun } from "../profile-lib.ts";
import type { ProfileModule } from "../profile-run.ts";

const ALL_GLOBS = "go.mod go.sum go.work go.work.sum";

// The checks' labels: role and tool.
const VET_LABEL = "static (go vet)";
const TESTS_LABEL = "tests (go test)";

/** `_go_pkg_dir <path>`: the package directory a changed path belongs to: the directory before a `testdata/` component (go's own convention, and where golden files live), else the path's own directory; "." for a file at the repository root. */
function pkgDir(f: string): string {
  const td = f.lastIndexOf("/testdata/");
  if (td >= 0) return f.slice(0, td);
  if (f.startsWith("testdata/")) return ".";
  const slash = f.lastIndexOf("/");
  return slash >= 0 ? f.slice(0, slash) : ".";
}

/** `_go_pkg_pattern <dir>`: a package directory as the pattern `go` accepts on its command line; the root package is `.`, never `./.`. */
function pkgPattern(dir: string): string {
  return dir === "." ? "." : `./${dir}`;
}

/** `_go_dir_of_pattern <pattern>`: the inverse of `pkgPattern`. */
function dirOfPattern(p: string): string {
  if (p === ".") return ".";
  return p.startsWith("./") ? p.slice(2) : p;
}

/** Fields as awk splits a line by its default separator. */
function fields(line: string): string[] {
  return line.split(/[ \t]+/).filter((w) => w !== "");
}

export const go: ProfileModule = async (input, host) => {
  const p = new ProfileRun("go", input, host);

  // `_go_builtin <path>`: the packages a changed path affects: ALL for a module-wide file, nothing for documentation and knowledge
  // (ADR-0041: they affect no test), else the pattern of the package that contains it (D4).
  const builtin = (f: string): string[] => {
    if (p.pathMatches(f, ALL_GLOBS)) return ["ALL"];
    if (f.endsWith(".md") || f.endsWith(".rst") || f.startsWith("docs/") || f.startsWith(".ai/")) return [];
    return [pkgPattern(pkgDir(f))];
  };

  // `_go_pkg_has_go_files <dir>`: a package directory that still has at least one .go file (`"$dir"/*.go`, no hidden name). A
  // deleted package (D4) fails this even though the directory itself still exists.
  const hasGoFiles = (dir: string): boolean => {
    const at = dir === "." ? host.root : `${host.root}/${dir}`;
    return vfs.dirEntries(at).some((e) => !e.name.startsWith(".") && e.name.endsWith(".go") && vfs.isFile(`${at}/${e.name}`));
  };

  // `_go_first_missing_pkg <pattern>...`: the first pattern whose directory does not exist or has no .go file; undefined when every
  // pattern names a real package.
  const firstMissingPkg = (patterns: readonly string[]): string | undefined =>
    patterns.find((pt) => {
      const dir = dirOfPattern(pt);
      return !vfs.isDir(dir === "." ? host.root : `${host.root}/${dir}`) || !hasGoFiles(dir);
    });

  // `_go_root`: the project root as `go list` prints it: this directory on the host, and the environment's own working directory
  // under one (a container mounts the project somewhere else, `/app`). On the host the script compares `go list`'s directories with
  // `$PWD` as strings; a module started without the shell's `$PWD` compares them as the directories they name, so a root reached
  // through a link (`/var` on macOS) still matches the physical path `go list` may print, and the logical one alike. Under an
  // environment its paths are not this machine's: they are compared as strings, as the script does.
  const physical = (dir: string): string => (p.inEnvironment ? dir : (vfs.physicalDir(dir) ?? dir));
  /** The root `go list` paths are relative to; undefined when the environment cannot say (the caller falls back to the full set). */
  const goRoot = async (): Promise<string | undefined> => {
    if (!p.inEnvironment) return physical(host.root);
    const lines = (await p.ask(["sh", "-c", "pwd"])).stdout.split("\n");
    if (lines[lines.length - 1] === "") lines.pop();
    const r = (lines[lines.length - 1] ?? "").replaceAll("\r", "");
    return r === "" ? undefined : r;
  };
  /** The package pattern of a directory `go list` printed: `.` for the root, `./<rel>` below it, `./<dir>` otherwise. */
  const patternOfListed = (rootDir: string, dir: string): string => {
    const d = physical(dir);
    if (d === rootDir) return ".";
    if (d.startsWith(`${rootDir}/`)) return `./${d.slice(rootDir.length + 1)}`;
    return `./${dir}`;
  };

  // `_go_test_packages <patterns>`: the packages `go test` narrows to: the packages a changed path affects directly (D4) union
  // every package that imports one of them, directly or transitively; sorted and deduplicated. Undefined when `go list` cannot answer.
  const testPackages = async (base: readonly string[]): Promise<string[] | undefined> => {
    const rootDir = await goRoot();
    if (rootDir === undefined) return undefined;
    const imp = await p.ask(["go", "list", "-f", "{{.ImportPath}} {{.Dir}}", "./..."]);
    if (imp.code !== 0 || imp.stdout === "") return undefined;
    const dep = await p.ask(["go", "list", "-f", "{{.Dir}} {{join .Deps \" \"}}", "./..."]);
    if (dep.code !== 0 || dep.stdout === "") return undefined;
    const impLines = imp.stdout.split("\n");
    if (impLines[impLines.length - 1] === "") impLines.pop();
    const depLines = dep.stdout.split("\n");
    if (depLines[depLines.length - 1] === "") depLines.pop();
    // `_go_importpath_for_dir <dir>`: the import path of the package whose directory is <dir>; nothing when `go list` never listed it.
    const targets: string[] = [];
    for (const pt of base) {
      if (pt === "") continue;
      const want = pkgPattern(dirOfPattern(pt));
      for (const l of impLines) {
        const fl = fields(l);
        if (fl[1] !== undefined && patternOfListed(rootDir, fl[1]) === want) {
          if (fl[0] !== undefined && fl[0] !== "") targets.push(fl[0]);
          break;
        }
      }
    }
    const result = [...base];
    if (targets.length > 0) {
      // `_go_reverse_dependents`: the package patterns whose Deps include a target import path.
      const want = new Set(targets.map((t) => fields(t)[0] ?? ""));
      for (const l of depLines) {
        const fl = fields(l);
        const dir = fl[0] ?? "";
        if (!fl.slice(1).some((d) => want.has(d))) continue;
        result.push(patternOfListed(rootDir, dir));
      }
    }
    return sortBytes([...new Set(result.filter((r) => r !== ""))]);
  };

  // `_go_plan_test <patterns>`: the explain line for `test` in a scoped run with something to run.
  const planTest = (patterns: readonly string[]): void => {
    if (patterns.length === 1 && patterns[0] === "ALL") {
      if (p.ciRunsFull() || p.checkCmd("tests", TESTS_LABEL, "full", ["go"]) !== undefined) p.planFull(TESTS_LABEL, "module-wide change");
      return;
    }
    const missing = patterns.find((pt) => pt !== "" && !hasGoFiles(dirOfPattern(pt)));
    if (missing !== undefined) {
      if (p.ciRunsFull() || p.checkCmd("tests", TESTS_LABEL, "full", ["go"]) !== undefined) p.planFull(TESTS_LABEL, `package ${missing} has no .go files`);
    } else if (p.checkCmd("tests", TESTS_LABEL, "narrowed", ["go"]) !== undefined) {
      // Under `ci` a full set is never run here: the cases that would are skips.
      const possible = p.ciRunsFull() ? "" : "; full set possible";
      p.plan(TESTS_LABEL, "conditional", `changed packages: ${patterns.join(",")}${p.selectionNote}; importers require go list${possible}`);
    }
  };

  // --- tool --------------------------------------------------------------------

  // A check another profile took over (`covered`) prints its own skip line and is left out of everything below, before any tool is
  // looked for.
  const vetCovered = p.covered("static", VET_LABEL);
  const testsCovered = p.covered("tests", TESTS_LABEL);

  if (p.explain) {
    if (!(await p.have("go"))) {
      if (!vetCovered) p.plan(VET_LABEL, "skip", "go not found in PATH");
      if (!testsCovered) p.plan(TESTS_LABEL, "skip", "go not found in PATH");
      return p.exit(0);
    }
    p.select(builtin);
    const pkgPatterns = p.selection;
    const testPatterns = p.selection;
    const isAll = pkgPatterns.length === 1 && pkgPatterns[0] === "ALL";
    if (!p.scoped()) {
      if (vetCovered) {
        // another profile's check
      } else if (p.checkCmd("static", VET_LABEL, "full", ["go"]) !== undefined) {
        p.plan(VET_LABEL, "full", "full scope");
      }
      if (testsCovered) {
        // another profile's check
      } else if (p.checkCmd("tests", TESTS_LABEL, "full", ["go"]) !== undefined) {
        p.plan(TESTS_LABEL, "full", "full scope");
      }
    } else if (pkgPatterns.length === 0) {
      if (!vetCovered) p.plan(VET_LABEL, "skip", "no changed file maps to a package");
      if (!testsCovered) p.plan(TESTS_LABEL, "skip", "no changed file maps to a package");
    } else if (isAll) {
      if (vetCovered) {
        // another profile's check
      } else if (p.ciRunsFull() || p.checkCmd("static", VET_LABEL, "full", ["go"]) !== undefined) {
        p.planFull(VET_LABEL, "module-wide change");
      }
      if (!testsCovered) planTest(testPatterns);
    } else {
      const missing = pkgPatterns.find((pt) => pt !== "" && !hasGoFiles(dirOfPattern(pt)));
      if (missing !== undefined) {
        if (vetCovered) {
          // another profile's check
        } else if (p.ciRunsFull() || p.checkCmd("static", VET_LABEL, "full", ["go"]) !== undefined) {
          p.planFull(VET_LABEL, `package ${missing} has no .go files`);
        }
        if (!testsCovered) planTest(testPatterns);
      } else {
        if (vetCovered) {
          // another profile's check
        } else if (p.checkCmd("static", VET_LABEL, "narrowed", ["go"]) !== undefined) {
          p.planSelect(VET_LABEL, pkgPatterns, "packages");
        }
        if (!testsCovered) planTest(testPatterns);
      }
    }
    return p.exit(0);
  }

  if (!(await p.have("go"))) {
    if (!vetCovered) p.skip(VET_LABEL, "go not found in $PATH");
    if (!testsCovered) p.skip(TESTS_LABEL, "go not found in $PATH");
    return p.end();
  }

  const v = await p.version("go", "version");

  // The packages the changed files affect directly (D4); shared by vet, which runs on exactly them, and test, which adds their
  // importers. Empty outside a scoped run. Under `verify.full_run: ci` an ALL beside packages is dropped: the packages run and the
  // whole module is left to CI, for vet as for test.
  p.select(builtin);
  const pkgPatterns = p.selection;
  const pkgNote = p.selectionNote;
  const isAll = pkgPatterns.length === 1 && pkgPatterns[0] === "ALL";

  // --- go vet --------------------------------------------------------------------

  if (vetCovered) {
    // another profile's check
  } else if (!p.scoped()) {
    const cmd = p.checkCmd("static", VET_LABEL, "full", ["go"]);
    if (cmd !== undefined) await p.run(VET_LABEL, v, cmd);
  } else if (pkgPatterns.length === 0) {
    p.skip(VET_LABEL, "scope: no changed file maps to a package");
  } else if (isAll) {
    if (!p.fullLeftToCi(VET_LABEL, "module-wide file changed, whole project")) {
      const cmd = p.checkCmd("static", VET_LABEL, "full", ["go"]);
      if (cmd !== undefined) await p.run(VET_LABEL, `${v}, scope: module-wide file changed, whole project`, cmd);
    }
  } else {
    const missing = firstMissingPkg(pkgPatterns);
    if (missing !== undefined) {
      if (!p.fullLeftToCi(VET_LABEL, `package '${missing}' has no .go files`)) {
        const cmd = p.checkCmd("static", VET_LABEL, "full", ["go"]);
        if (cmd !== undefined) await p.run(VET_LABEL, `${v}, scope: package '${missing}' has no .go files, ran full set`, cmd);
      }
    } else {
      const cmd = p.checkCmd("static", VET_LABEL, "narrowed", ["go"], pkgPatterns);
      if (cmd !== undefined) await p.run(VET_LABEL, `${v}, scope: ${pkgPatterns.length} packages${pkgNote}`, cmd);
    }
  }

  // --- go test -------------------------------------------------------------------

  // `_go_test_run <note> [<pkg>...]`: go test, in full when no package is named.
  const testRun = async (note: string, pkgs: readonly string[] = []): Promise<void> => {
    const cmd = pkgs.length === 0 ? p.checkCmd("tests", TESTS_LABEL, "full", ["go"]) : p.checkCmd("tests", TESTS_LABEL, "narrowed", ["go"], pkgs);
    if (cmd !== undefined) await p.run(TESTS_LABEL, note, cmd);
  };

  if (testsCovered) {
    // another profile's check
  } else if (!p.scoped()) {
    await testRun(v);
  } else if (pkgPatterns.length === 0) {
    p.skip(TESTS_LABEL, "scope: no changed file maps to a package");
  } else if (isAll) {
    if (!p.fullLeftToCi(TESTS_LABEL, "module-wide file changed, whole project")) await testRun(`${v}, scope: module-wide file changed, whole project`);
  } else {
    const expanded = await testPackages(pkgPatterns);
    if (expanded === undefined) {
      if (!p.fullLeftToCi(TESTS_LABEL, "go list failed")) await testRun(`${v}, scope: go list failed, ran full set`);
    } else {
      const missing = firstMissingPkg(expanded);
      if (missing !== undefined) {
        if (!p.fullLeftToCi(TESTS_LABEL, `package '${missing}' has no .go files`)) await testRun(`${v}, scope: package '${missing}' has no .go files, ran full set`);
      } else {
        await testRun(`${v}, scope: ${expanded.length} packages${pkgNote}`, expanded);
      }
    }
  }

  return p.end();
};
