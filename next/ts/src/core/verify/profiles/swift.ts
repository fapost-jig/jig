// The swift profile (profiles/swift/verify.sh) as a module: `swift build` and `swift test`, never narrowed — `swift test --filter`
// selects by test name, not by changed file — but skipped when every changed path is documentation or the project's map marks it
// `-`. A line-by-line port: the same checks, the same notes, the same lines; the comments of the script carry over.

import { ProfileRun } from "../profile-lib.ts";
import type { ProfileModule } from "../profile-run.ts";

const BUILD_LABEL = "build (swift build)";
const TESTS_LABEL = "tests (swift test)";

// `_swift_builtin <path>`: ALL for anything but documentation; nothing for a path that cannot affect a build or a test.
const builtin = (f: string): string[] => (f.endsWith(".md") || f.startsWith("docs/") ? [] : ["ALL"]);

export const swift: ProfileModule = async (input, host) => {
  const p = new ProfileRun("swift", input, host);

  // A check another profile took over prints its own skip line and is left out of everything below, before any tool is looked for.
  const buildCovered = p.covered("build", BUILD_LABEL);
  const testsCovered = p.covered("tests", TESTS_LABEL);

  if (p.explain) {
    if (!(await p.have("swift"))) {
      if (!buildCovered) p.plan(BUILD_LABEL, "skip", "swift not found on PATH");
      if (!testsCovered) p.plan(TESTS_LABEL, "skip", "swift not found on PATH");
    } else {
      const selection = p.decide(builtin);
      if (p.scoped() && selection.length === 0) {
        if (!buildCovered) p.plan(BUILD_LABEL, "skip", "only documentation changed");
        if (!testsCovered) p.plan(TESTS_LABEL, "skip", "only documentation changed");
      } else {
        if (!buildCovered && (p.ciRunsFull() || p.checkCmd("build", BUILD_LABEL, "full", ["swift"]))) p.planFull(BUILD_LABEL, "swift checks cannot narrow by file");
        if (!testsCovered && (p.ciRunsFull() || p.checkCmd("tests", TESTS_LABEL, "full", ["swift"]))) p.planFull(TESTS_LABEL, "swift checks cannot narrow by file");
      }
    }
    return p.exit(0);
  }

  if (!(await p.have("swift"))) {
    if (!buildCovered) p.skip(BUILD_LABEL, "swift not found on PATH");
    if (!testsCovered) p.skip(TESTS_LABEL, "swift not found on PATH");
    return p.end();
  }

  const v = !buildCovered || !testsCovered ? await p.version("swift", "--version") : "";

  let note = "";
  let skipReason = "";
  if (p.scoped()) {
    if (p.decide(builtin).length === 0) {
      skipReason = "scope: only documentation changed";
    } else {
      // Any non-empty decision forces the full run, `ALL` or otherwise: this profile declares no filters (D5), so a map token it
      // does not recognise still means "something may be affected", not "nothing is".
      note = ", scope: not narrowable, ran full set";
    }
  }

  if (skipReason !== "") {
    if (!buildCovered) p.skip(BUILD_LABEL, skipReason);
    if (!testsCovered) p.skip(TESTS_LABEL, skipReason);
  } else {
    if (!buildCovered && !p.fullLeftToCi(BUILD_LABEL, "not narrowable")) {
      const cmd = p.checkCmd("build", BUILD_LABEL, "full", ["swift"]);
      if (cmd !== undefined) await p.run(BUILD_LABEL, `${v}${note}`, cmd);
    }
    if (!testsCovered && !p.fullLeftToCi(TESTS_LABEL, "not narrowable")) {
      const cmd = p.checkCmd("tests", TESTS_LABEL, "full", ["swift"]);
      if (cmd !== undefined) await p.run(TESTS_LABEL, `${v}${note}`, cmd);
    }
  }

  return p.end();
};
