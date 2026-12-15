// `jig gh <args>...` (cmd_gh in scripts/lib/gh.sh): gh as the GitHub account of this clone. What an agent runs instead
// of plain `gh` when it asks GitHub about the project's repository. Jig adds nothing to gh's output and returns gh's
// exit status; a refusal — `github.account` names an account gh does not hold, or several accounts may push and none
// was named — is exit 1 before gh runs.

import type { LooseProject, Output } from "../core/context.ts";
import { JigError } from "../core/errors.ts";
import { programOnPath } from "../core/exec.ts";
import { resolveGh, tokenOverlay } from "../core/gh/resolve.ts";

export async function runGh(args: readonly string[], project: LooseProject, _io: Output): Promise<number> {
  const { base } = project;
  if (!programOnPath("gh", base.env)) throw new JigError("failed", "gh: the GitHub CLI is not installed (https://cli.github.com)");
  const dir = project.root ?? base.root;
  const found = await resolveGh({ base, dir, keys: project.keys });
  if (!found.ok) throw new JigError("failed", `gh: ${found.why}`);
  // The token goes into the child's environment and nowhere else: not an argument, not a file, not output.
  const env = found.token !== "" && found.origin !== undefined ? tokenOverlay(found.origin.host, found.token) : undefined;
  const r = await base.exec("gh", args, { ...(env === undefined ? {} : { env }), inherit: true });
  return r.code;
}
