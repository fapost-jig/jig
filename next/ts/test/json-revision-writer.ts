// A writer for json-revision.test.ts: raises the clone's revision <count> times in its own process, so that several of
// them race for the same names. It also checks that every raise is seen by a reader: the revision read after a bump is above
// the one read before it, under any schedule. Not a test (no .test.ts in its name).

import { systemClock } from "../src/core/clock.ts";
import { revisionBump, revisionRead } from "../src/core/storage/revision.ts";

const [root, count] = process.argv.slice(2) as [string, string];
const clock = systemClock({});
for (let i = 0; i < Number(count); i++) {
  const before = revisionRead(root);
  const r = revisionBump(root, clock);
  if (!r.raised) {
    process.stderr.write(`${r.warning ?? "not raised"}\n`);
    process.exit(1);
  }
  const after = revisionRead(root);
  if (!(after > before)) {
    process.stderr.write(`revision did not rise: ${before} -> ${after}\n`);
    process.exit(1);
  }
}
