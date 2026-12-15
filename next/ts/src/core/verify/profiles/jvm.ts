// The jvm profile (profiles/jvm/verify.sh) as a module: Gradle's `check` and Maven's `test`, each where the project has that build
// system, narrowed to the subprojects or modules the changed files belong to, with the full set where a change can touch the whole
// build. A line-by-line port: the same checks, the same notes, the same lines; the comments of the script carry over.
//
// One role, `tests` (`checks:` in profile.yaml), run by whichever build systems the project has; the tool is in the label:
// `tests (gradle check)`, `tests (mvn test)`. Two build systems, each optional and independent
// (adr-20260918-profiles-narrow-per-check-with-project-tools): Gradle, when a Gradle build file sits at the repository root — the
// project's own `./gradlew` first, `gradle` from PATH otherwise; Maven, when a root `pom.xml` exists — `./mvnw` first, `mvn` from
// PATH otherwise. `gradlew`/`mvnw` are run through `sh`, never through their own executable bit: a checkout that lost +x (common
// coming from Windows) must not turn into "command not found".
//
// Narrowing (ADR-0041), per check: a changed file maps to the nearest ancestor directory *below the repository root* that holds a
// build.gradle(.kts) (Gradle) or a pom.xml (Maven). Gradle turns that directory into the task `:<dir, / replaced by :>:check`;
// Maven turns it into `-pl <dir> -am test`. A path with no such ancestor runs the full set, with a reason. A root build/settings
// file, `gradle/**`, `gradlew*` or `gradle.properties` sends Gradle's check to its full set; a root `pom.xml`, `.mvn/**` or `mvnw*`
// sends Maven's. A project map's filters, like the built-in ones, are subproject or module *paths*.

import * as vfs from "../../storage/verify-files.ts";
import { ProfileRun } from "../profile-lib.ts";
import type { ProfileModule } from "../profile-run.ts";

// The label of each build system's check: the role, the tool in parentheses.
const GRADLE_LABEL = "tests (gradle check)";
const MVN_LABEL = "tests (mvn test)";

/** `dirname`: the directory part of a relative path, "." for a bare name. */
function dirname(p: string): string {
  const t = p.replace(/\/+$/, "");
  const i = t.lastIndexOf("/");
  if (i < 0) return ".";
  const d = t.slice(0, i).replace(/\/+$/, "");
  return d === "" ? "/" : d;
}

/** `_jvm_gradle_always_all <path>`: a root build/settings file, the wrapper's own files, or gradle.properties. */
function gradleAlwaysAll(f: string): boolean {
  return ["build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts", "gradle.properties"].includes(f) || f.startsWith("gradlew") || f.startsWith("gradle/");
}

/** `_jvm_maven_always_all <path>`: the root pom.xml, `.mvn/**` or the wrapper's own files. */
function mavenAlwaysAll(f: string): boolean {
  return f === "pom.xml" || f.startsWith("mvnw") || f.startsWith(".mvn/");
}

export const jvm: ProfileModule = async (input, host) => {
  const p = new ProfileRun("jvm", input, host);
  const at = (f: string): string => `${host.root}/${f}`;

  const hasGradle = ["build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"].some((f) => vfs.isFile(at(f)));
  const hasMaven = vfs.isFile(at("pom.xml"));

  // The one role covers both build systems: when another profile took `tests` over, the label of each build system the project has
  // prints its own skip line and is left out of everything below. A project with neither asks with both labels.
  let gradleCovered = false;
  let mvnCovered = false;
  if (hasGradle || !hasMaven) gradleCovered = p.covered("tests", GRADLE_LABEL);
  if (hasMaven || !hasGradle) mvnCovered = p.covered("tests", MVN_LABEL);

  if (!hasGradle && !hasMaven) {
    if (p.explain) {
      if (!gradleCovered) p.plan(GRADLE_LABEL, "skip", "no root Gradle build");
      if (!mvnCovered) p.plan(MVN_LABEL, "skip", "no root pom.xml");
      return p.exit(0);
    }
    if (!gradleCovered) p.skip(GRADLE_LABEL, "no build.gradle(.kts) or settings.gradle(.kts) at the repository root");
    if (!mvnCovered) p.skip(MVN_LABEL, "no pom.xml at the repository root");
    return p.end();
  }

  // --- module/subproject resolution, shared shape for both build systems -----

  // `_jvm_dir_has <marker> <dir>`: <dir> directly contains a build.gradle(.kts) (`gradle`) or a pom.xml (`maven`).
  const dirHas = (marker: "gradle" | "maven", dir: string): boolean =>
    marker === "gradle" ? vfs.isFile(at(`${dir}/build.gradle`)) || vfs.isFile(at(`${dir}/build.gradle.kts`)) : vfs.isFile(at(`${dir}/pom.xml`));

  // `_jvm_nearest_module <marker> <path>`: the nearest ancestor directory of <path>, strictly below the repository root, that
  // directly contains the marker; undefined when there is none.
  const nearestModule = (marker: "gradle" | "maven", f: string): string | undefined => {
    let dir = dirname(f);
    while (dir !== ".") {
      if (dirHas(marker, dir)) return dir;
      const up = dirname(dir);
      if (up === dir) return undefined;
      dir = up;
    }
    return undefined;
  };

  // `_jvm_gradle_builtin <path>`: the subproject directory a changed path belongs to (D4), or ALL for an always-ALL file or a path
  // outside every subproject.
  const gradleBuiltin = (f: string): string[] => {
    if (p.isDoc(f)) return [];
    if (gradleAlwaysAll(f)) return ["ALL"];
    const dir = nearestModule("gradle", f);
    return dir !== undefined ? [dir] : ["ALL"];
  };

  // `_jvm_maven_builtin <path>`: the module directory a changed path belongs to (D4), or ALL.
  const mavenBuiltin = (f: string): string[] => {
    if (p.isDoc(f)) return [];
    if (mavenAlwaysAll(f)) return ["ALL"];
    const dir = nearestModule("maven", f);
    return dir !== undefined ? [dir] : ["ALL"];
  };

  // `_jvm_explain_cmd <label> <filters> <default-cmd>...`: under explain, whether the check table can build the command line the
  // planned run would use: `narrowed` for a selection of subprojects or modules, `full` otherwise.
  const explainCmd = (label: string, filters: readonly string[], defaults: readonly string[]): boolean => {
    const all = filters.length === 1 && filters[0] === "ALL";
    return p.scoped() && !all ? p.checkCmd("tests", label, "narrowed", defaults, [filters.join("\n")]) !== undefined : p.checkCmd("tests", label, "full", defaults) !== undefined;
  };

  const existingOrAll = (filters: string[]): string[] => {
    if (filters.length > 0 && !(filters.length === 1 && filters[0] === "ALL") && filters.some((f) => f !== "" && !p.exists(f))) return ["ALL"];
    return filters;
  };

  if (p.explain) {
    if (gradleCovered) {
      // another profile's check
    } else if (!hasGradle) {
      p.plan(GRADLE_LABEL, "skip", "no root Gradle build");
    } else if (!vfs.isFile(at("gradlew")) && !(await p.have("gradle"))) {
      p.plan(GRADLE_LABEL, "skip", "gradlew not found and gradle not found on PATH");
    } else {
      p.select(gradleBuiltin);
      const filters = existingOrAll(p.selection);
      if (p.scoped() && filters.length === 0) p.planSelect(GRADLE_LABEL, filters, "Gradle subprojects");
      else if (explainCmd(GRADLE_LABEL, filters, ["gradle", "check"])) p.planSelect(GRADLE_LABEL, filters, "Gradle subprojects");
    }
    if (mvnCovered) {
      // another profile's check
    } else if (!hasMaven) {
      p.plan(MVN_LABEL, "skip", "no root pom.xml");
    } else if (!vfs.isFile(at("mvnw")) && !(await p.have("mvn"))) {
      p.plan(MVN_LABEL, "skip", "mvnw not found and mvn not found on PATH");
    } else {
      p.select(mavenBuiltin);
      const filters = existingOrAll(p.selection);
      if (p.scoped() && filters.length === 0) p.planSelect(MVN_LABEL, filters, "Maven modules");
      else if (explainCmd(MVN_LABEL, filters, ["mvn", "test"])) p.planSelect(MVN_LABEL, filters, "Maven modules");
    }
    return p.exit(0);
  }

  // --- Gradle ------------------------------------------------------------------

  if (!gradleCovered && hasGradle) {
    // The command as words: the wrapper via sh (+x-independent), or gradle from the PATH.
    const gradleCmd = vfs.isFile(at("gradlew")) ? ["sh", "./gradlew"] : (await p.have("gradle")) ? ["gradle"] : [];

    if (gradleCmd.length === 0) {
      p.skip(GRADLE_LABEL, "gradlew not found and gradle not found on PATH");
    } else {
      // Not `version`: the real Gradle CLI's `--version` banner starts with a blank line, so a plain first-line capture always
      // reports "unknown" for it. Same guarantee: a tool that cannot answer this way never fails the check it only annotates.
      let gv = "";
      const r = await p.ask([...gradleCmd, "--version"]);
      if (r.code === 0) {
        const line = r.stdout.split("\n").find((l) => l.startsWith("Gradle "));
        gv = line === undefined ? "" : line.slice("Gradle ".length);
      }
      if (gv === "") gv = "unknown";

      // `_jvm_gradle_run <note> [<task>...]`: `check`, or the given tasks. The table holds no tool words for Gradle (the wrapper is
      // chosen above), so the full run's default is `<gradle> check` and the narrowed run's is `<gradle>` alone, followed by the
      // tasks the table's `{selection}` places.
      const gradleRun = async (note: string, tasks: readonly string[] = []): Promise<void> => {
        const cmd = tasks.length === 0 ? p.checkCmd("tests", GRADLE_LABEL, "full", [...gradleCmd, "check"]) : p.checkCmd("tests", GRADLE_LABEL, "narrowed", gradleCmd, tasks);
        if (cmd !== undefined) await p.run(GRADLE_LABEL, note, cmd);
      };

      if (!p.scoped()) {
        await gradleRun(gv);
      } else {
        p.select(gradleBuiltin);
        const filters = p.selection;
        if (filters.length === 0) {
          p.skip(GRADLE_LABEL, "scope: no changed file maps to a subproject");
        } else if (filters.length === 1 && filters[0] === "ALL") {
          if (!p.fullLeftToCi(GRADLE_LABEL, "not narrowable")) await gradleRun(`${gv}, scope: not narrowable, ran full set`);
        } else {
          const missing = p.firstMissing(filters);
          if (missing !== undefined) {
            if (!p.fullLeftToCi(GRADLE_LABEL, `filter '${missing}' selects no tests`)) await gradleRun(`${gv}, scope: filter '${missing}' selects no tests, ran full set`);
          } else {
            // One subproject directory -> one Gradle task, `:` for `/`, ":check" appended.
            const tasks = filters.map((d) => `:${d.replaceAll("/", ":")}:check`);
            await gradleRun(`${gv}, scope: ${filters.length} subprojects${p.selectionNote}`, tasks);
          }
        }
      }
    }
  }

  // --- Maven -------------------------------------------------------------------

  if (!mvnCovered && hasMaven) {
    const mvnCmd = vfs.isFile(at("mvnw")) ? ["sh", "./mvnw"] : (await p.have("mvn")) ? ["mvn"] : [];

    if (mvnCmd.length === 0) {
      p.skip(MVN_LABEL, "mvnw not found and mvn not found on PATH");
    } else {
      const mv = await p.version(mvnCmd[0] as string, ...mvnCmd.slice(1), "--version");

      // `_jvm_maven_run <note> [-pl <modules> -am]`: `test`, narrowed or not. The full run's default is `<mvn> test`; the narrowed
      // run's is `<mvn>` followed by the selection, and `test` goes after the selection, because Maven reads its goal last.
      const mavenRun = async (note: string, sel: readonly string[] = []): Promise<void> => {
        if (sel.length === 0) {
          const cmd = p.checkCmd("tests", MVN_LABEL, "full", [...mvnCmd, "test"]);
          if (cmd !== undefined) await p.run(MVN_LABEL, note, cmd);
        } else {
          const cmd = p.checkCmd("tests", MVN_LABEL, "narrowed", mvnCmd, sel);
          if (cmd !== undefined) await p.run(MVN_LABEL, note, [...cmd, "test"]);
        }
      };

      if (!p.scoped()) {
        await mavenRun(mv);
      } else {
        p.select(mavenBuiltin);
        const filters = p.selection;
        if (filters.length === 0) {
          p.skip(MVN_LABEL, "scope: no changed file maps to a module");
        } else if (filters.length === 1 && filters[0] === "ALL") {
          if (!p.fullLeftToCi(MVN_LABEL, "not narrowable")) await mavenRun(`${mv}, scope: not narrowable, ran full set`);
        } else {
          const missing = p.firstMissing(filters);
          if (missing !== undefined) {
            if (!p.fullLeftToCi(MVN_LABEL, `filter '${missing}' selects no tests`)) await mavenRun(`${mv}, scope: filter '${missing}' selects no tests, ran full set`);
          } else {
            await mavenRun(`${mv}, scope: ${filters.length} modules${p.selectionNote}`, ["-pl", filters.join(","), "-am"]);
          }
        }
      }
    }
  }

  return p.end();
};
