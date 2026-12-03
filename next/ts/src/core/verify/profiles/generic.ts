// The generic profile (profiles/generic/verify.sh) as a module: the fallback that verifies nothing about the code. It fails when
// the project is not a git repository and otherwise ends 2 — nothing applicable was checked, which is this profile's ordinary
// answer. A line-by-line port: the same check, the same lines.
//
// It used to pass on the strength of one test — "is this a git repository" — that cannot be false anywhere jig runs, and that
// pass made a run green having examined not one line of the project (adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass).
// The git test stays, as the guard it is: it can fail, and it can no longer pass.

import { ProfileRun } from "../profile-lib.ts";
import type { ProfileModule } from "../profile-run.ts";

export const generic: ProfileModule = async (input, host) => {
  const p = new ProfileRun("generic", input, host);

  if (p.explain) {
    p.plan("repository", "skip", "this fallback profile verifies nothing about the code");
    return p.exit(0);
  }

  if ((await p.ask(["git", "rev-parse", "--show-toplevel"])).code !== 0) {
    p.fail("repository", "not a git repository");
    return p.end();
  }

  p.skip("repository", "no stack-specific checks: this profile verifies nothing about the code");
  return p.end();
};
