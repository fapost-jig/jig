// The generation of the outside world, as a run of Jig can tell it changed: a counter moved by everything that may change
// a repository behind the back of a remembered git or forge answer (core/exec.ts runExec) — a git command that is not a read,
// any other program this process starts (a gate hook, a profile's script, another Jig, an installer, a forge call that is
// not a read: a merge, a comment), and a directory this process removes. The forge's reads (`gh pr view`, `glab mr view`)
// move nothing: they are remembered like git's. A remembered answer is good only while the counter has not moved since it
// was asked.
// Process-wide and only ever increased, so two runs in one process (the tests) can only forget more than they need to.

let current = 0;

/** The generation now. */
export function generation(): number {
  return current;
}

/** Something may have changed a repository: every answer remembered before now is stale. */
export function moved(): void {
  current++;
}
