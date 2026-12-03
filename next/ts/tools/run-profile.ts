// Test-only: run the module of one stock profile the way its `verify.sh` runs, from the `JIG_VERIFY_*` environment and the current
// directory. `node --no-warnings tools/run-profile.ts <name>`: its output goes to stdout (both streams, merged, as the input says),
// its exit status is the profile's (0 pass, 1 fail, 2 nothing ran, 3 incomplete), and 2 with a message on stderr when the profile
// has no module. The parity replay of a profile's bash test recordings (tests/lib/parity-profile.sh) runs this; it is not shipped.

import { inputFromEnv } from "../src/core/verify/profile-env.ts";
import { profileModule } from "../src/core/verify/profile-run.ts";

const name = process.argv[2] ?? "";
const module = profileModule(name);
if (module === undefined) {
  process.stderr.write(`run-profile: no TypeScript module for profile '${name}'\n`);
  process.exitCode = 2;
} else {
  const result = await module(inputFromEnv(name, "", process.env), {
    root: process.cwd(),
    env: process.env,
    tmpDir: process.env["TMPDIR"] || "/tmp",
  });
  process.stdout.write(result.output);
  process.stderr.write(result.errors);
  process.exitCode = result.code;
}
