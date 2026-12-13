// The bundle check of a copy-mode install: a copy-mode project runs its own `.ai/scripts/jig`, whose launcher only finds
// `.ai/scripts/jig.mjs`, the single-file bundle of the port (a release carries it as `scripts/jig.mjs`). A source without
// it would give the project a jig that does not start, so `jig init` and `jig upgrade` refuse before they change anything.

import { JigError } from "../errors.ts";
import * as fsi from "../storage/install.ts";

/** Refuse, as `source-without-bundle`, to install in copy mode from a source that carries no `scripts/jig.mjs`. */
export function requireBundledSource(cmd: "init" | "upgrade", source: string): void {
  if (fsi.isFile(`${source}/scripts/jig.mjs`)) return;
  throw new JigError(
    "source-without-bundle",
    `${cmd}: ${source} carries no scripts/jig.mjs, the bundle a copy-mode project runs, so the project's jig would not start; nothing was changed. ` +
      `Take a release: run the installer or \`jig self-update\`, then \`jig ${cmd}\`. ` +
      "To take this code on purpose, bundle it in a copy that is not your working checkout " +
      "(in the copy's next/ts: `npm ci --ignore-scripts && npm run bundle`, then copy next/ts/dist/jig.mjs to the copy's scripts/jig.mjs) " +
      `and run \`jig ${cmd} --from <that copy>\` (with --unreleased as needed).`,
  );
}
