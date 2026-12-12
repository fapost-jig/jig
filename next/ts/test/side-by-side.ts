// The init and upgrade suites run their tests side by side within each file (task ci-ts-suite, the owner's rule that a
// TypeScript suite is faster than the bash it replaced): a test there spends most of its time waiting for git and for the
// port it runs in-process, and every test builds its own repositories, so nothing is shared but the prototypes, which
// are built once whoever asks first (fixture-helpers.ts `prototype`). A file opts in by putting its tests in
// `describe(<name>, SIDE_BY_SIDE, ...)`; a test that changes process state (the environment, the working directory, a
// mock) must not be in one.

import os from "node:os";

/** How many tests of one file run at once: the machine's parallelism, at least 2 and at most 6. */
export const SIDE_BY_SIDE = { concurrency: Math.max(2, Math.min(6, os.availableParallelism())) };
