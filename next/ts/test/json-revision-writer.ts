// A writer for json-revision.test.ts: raises the clone's revision <count> times in its own process, so that several of
// them race for the same names. Not a test (no .test.ts in its name).

import { systemClock } from "../src/core/clock.ts";
import { revisionBump } from "../src/core/storage/revision.ts";

const [root, count] = process.argv.slice(2) as [string, string];
const clock = systemClock({});
for (let i = 0; i < Number(count); i++) {
  const r = revisionBump(root, clock);
  if (!r.raised) {
    process.stderr.write(`${r.warning ?? "not raised"}\n`);
    process.exit(1);
  }
}
