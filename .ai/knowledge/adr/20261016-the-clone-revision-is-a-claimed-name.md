---
id: adr-20261016-the-clone-revision-is-a-claimed-name
type: adr
status: accepted
date: 2026-10-16
domains:
  - task
  - scripts
paths:
  - schemas/json.md
summary: Why the clone revision is the highest name in the main checkout's .ai/runtime/revision/, raised by claiming the next one exclusively (jig_claim_file since adr-20261023; mkdir before) after every Jig write through jig_record_changed, read by --json before the data, seeded with the time.
reviewed_at: 2026-12-16
---
# The clone's revision is the highest name in one directory, raised by claiming the next with mkdir

## Context

The contract-extensions spec settled with the maintainer (2026-10-14) that every `--json` read
reports one revision of the clone: a counter raised by every Jig write — task state, artifacts,
specs, and the queue once it exists — which a consumer compares between reads and, from
`contract-queue` on, sends back with a write so that Jig can refuse one made against a stale
state. Accepted risk: a file edited by hand does not raise it.
adr-20261015-a-read-is-one-json-envelope reported `null` until the counter existed.

What was left open, and is decided here: where the counter lives so that every worktree of a clone
shares it; how two writers raise it at once without losing an increment, with no new dependency
(ADR-0002) and in Git Bash as well (ADR-0037); which writes raise it and how a forgotten writer is
caught; and when a read takes it relative to its data.

## Decision

- **One counter per clone, in the main checkout**: `.ai/runtime/revision/` under
  `jig_config_clone_root`, the third user of ADR-0008's per-clone runtime exception (after the
  status page and the verify run record). Every worktree raises and reads the same one; a worktree
  keeps none of its own.
- **The value is the highest numeric name in that directory**, and raising it claims the next one:
  read the highest `<n>`, then `mkdir <n+1>`. mkdir is atomic on POSIX (`mkdir(2)`, EEXIST when
  the name exists) and on NTFS under Git Bash (`CreateDirectoryW`, ERROR_ALREADY_EXISTS): of two
  writers that saw `<n>`, exactly one creates `<n+1>` and the other reads again and claims `<n+2>`.
  With the stale-claim check below, no increment is lost, and there is no lock — nothing to go stale, wait for or break. It is the
  primitive the housekeeping lock and the verify record already stand on. A reader lists names
  with the shell's glob and never opens one; a claim never removes the highest name, so a listing
  always holds it.
- **A claim can succeed stale, and is checked for it.** A writer that read `<n>` (or found the
  directory empty and is about to seed) and stalled while others claimed far past it and cleared the
  low names would create `<n+1>` again — below the counter, counting nothing. A name is cleared
  only by a claim more than 16 above it, and the highest name never goes down, so after every
  successful `mkdir`, seed included, the writer reads again: a highest name more than 16 above its
  own claim makes the claim stale, and it is withdrawn (`rmdir`) and made again. The test reads
  the maximum, not whether some lower name is still there, so a leftover, another writer's
  short-lived stale claim or the order names sort in cannot fool it.
- **After a claim, only names more than 16 below it are cleared** (`rmdir`, or `rm -f` for a file;
  at most 16 a time, best effort, never a failure). The margin is what keeps the stale test right:
  it misjudges a fresh claim only if 16 other raises land between one writer's `mkdir` and its next
  read, microseconds apart — and then it counts once too often, never too few. A reader takes the
  highest name, so a leftover is clutter, not a wrong answer.
- **A file is a name too.** The first version of this decision kept the counter as one file renamed
  by `mv`; a clone that ran it holds such a file. Files and directories are read alike, the highest
  wins, and the next claim clears the file.
- **The first write claims the time in seconds**, not 1. A counter lost with `.ai/runtime` starts
  again above the value a consumer still holds, as long as there were fewer writes than seconds
  since the seed. Two first writers in one second contend for one name like any claim; in two
  different seconds they make two names, and the higher one is read.
- **A read before any write reports `0`** — a fact (Jig has written nothing in this clone), not
  "unknown", so never `null`.
- **Every writer calls one funnel right after its write lands**: `jig_record_changed` (common.sh)
  raises the revision now and marks the status page for its one redraw at the command's end
  (`jig_status_page_dirty`). Per write, not once per command: a write inside `$(...)`, or in a
  command that dies after it, is still counted. The writers: the eight state, journal, findings
  and receipt writers of `task.sh` plus `task.md`'s; every `mv` of a spec's files in `spec.sh`
  (new, epic, done, close, remove, link, unlink); `knowledge new` and every frontmatter write
  (`_fm_replace`, except on the file `knowledge new` is still building); `jig config set|unset`
  (`_config_set`, `_config_unset`), because a setting can change what a read reports — the git
  level and unattended mode decide the legal actions a read will list; and the pull request and CI
  cache (`forgecache_write`), which `task list --json` reads; and the knowledge counts a full
  `jig status` saves (`_status_counts_save`), which `jig status --json` reports — raised with
  `jig_revision_bump` (the page's own redraw must not mark the page again), and only when a count
  changed, not for the `at:` every redraw moves. `config.yaml` edited by hand
  (where `git.base_branch`, which `base_branch` falls back to, lives) is the accepted risk. A housekeeping run, which appends its log line by line, raises it once when it
  ends (`jig_on_exit`), registered before its first write; a dry run does not.
- **What does not raise it** is what no read reports: the context cache and ledger, the checkout
  record, the status page, the verify run record, notify's records (the Telegram settings).
- **Accepted risk, wider than hand edits**: a tracked file changed by git raises nothing, whoever
  ran it — a person's `pull` or `checkout`, but also Jig's own git steps: the checkout and
  fast-forward of the base after a ship merges (`jig_ship_leave`), a spec's branch switch,
  `upgrade` and `init` placing files. Those change specs and knowledge as git sees them, not as
  records Jig writes; a consumer that must see them watches the files.
- **A `--json` read takes the revision before the producer runs.** Data is then never older than
  the revision reported: a write landing during the read raises the counter past it, and the next
  read sees that. Taken after, a revision could cover a write the data missed, forever.
- **A counter that cannot be raised warns and the command goes on**: the write it follows has
  landed, and failing then would misreport it.
- **The test that no writer is forgotten is static and behavioural.** `tests/json.t.sh` lists
  every function in `config.sh`, `forgecache.sh`, `task.sh`, `spec.sh`, `knowledge.sh` and `frontmatter.sh` that moves a file
  into place without reaching `jig_record_changed`, transitively, and only two named exceptions
  may appear; a planted writer proves the guard sees one. Every record Jig writes is a temporary
  file and an `mv` (conventions/shell.md), which is why `mv` is where a writer shows. A second test
  runs each writing command in a fixture and requires the revision to rise, and each read to leave
  it.

> **Amendment (2026-10-23).** The claim is no longer a `mkdir`: uutils' `mkdir` (Ubuntu 25.10 and
> later) lets two makers both succeed. The name `<n+1>`, a file, is created exclusively by bash instead
> (adr-20261023-a-claim-is-an-exclusive-create).


## Alternatives

- **`mv <n> <n+1>` as the compare-and-swap** — this decision's first version (2026-10-15).
  Git Bash emulates rename, and on Windows CI (PR #258) three writers raising 30 times each lost
  three increments: two writers both "renamed" the same `<n>`. The owner chose the mkdir claim over
  accepting the loss on Windows, because contract-queue's stale-write check would then let two
  writers with one revision through.
- **`mv -n` or `ln` as the claim.** Neither is promised atomic under msys, and `ln -s` copies there
  (conventions/shell.md).
- **A number inside a file, under a `mkdir` lock** (the housekeeping and verify idiom). A lock
  needs a stale rule (pid, mtime, ttl), waiting for it means a retry loop with `sleep`, and a writer
  killed inside it blocks the rest until the ttl. The claim gives the same guarantee with none of
  those failure modes; the claim is that same `mkdir`, without the lock around it.
- **Append one byte per write; the revision is the file's size.** Lock-free on POSIX, but
  O_APPEND is emulated as seek-and-write under Git Bash, where concurrent writers overwrite each
  other; and the file grows for ever.
- **Raise once when the command exits** (`jig_on_exit`). The window to lose a write is then the
  whole command (SIGKILL under load is real here), and a write made inside `$(...)` registers in
  a subshell whose exit trap bash 3.2 skips. Kept only for housekeeping, whose many log lines are
  one change.
- **Start at 1.** After `.ai/runtime` is lost a value a consumer holds would come round again, and
  a stale write carrying it would pass contract-queue's check.
- **`null` before the first write.** Says "unknown" where the answer is known.
- **A revision per task and one for the queue.** Rejected by the spec: a consumer would track many.

## Consequences

- A new writer of a record calls `jig_record_changed` after its `mv`, or `tests/json.t.sh`
  fails; a new kind of write that is not an `mv` (an append) has to be covered by hand, as
  housekeeping's is.
- Each write costs two globs (the scan and the stale check after the claim), one `mkdir`, and
  usually one `rmdir` of the name 17 below its claim; a command writes a handful of times.
- A file edited by hand, or changed by git — a person's pull or checkout, or Jig's own branch
  switches and post-merge fast-forward — raises nothing. A consumer that needs to see those re-reads
  on file change as well.
- A leftover name (a claim whose clearing failed, an old-format file) is harmless and goes with a
  later claim.
- contract-queue can build its stale-write check on the same claim, but not on `mkdir <r+1>`
  alone: a cleared `<r+1>` can be created again. The check claims `<r+1>` and then requires no
  name above it — the stale test above, made exact.
- The revision directory sits in `.ai/runtime/`, gitignored with the rest; `upgrade` and
  housekeeping never touch it.

> **Amendment (2026-10-19).** The stale-write check contract-queue builds on this claim is
> `jig_revision_claim <E>` (common.sh; adr-20261019-the-queue-is-one-file-written-against-a-revision),
> and it is stricter than "claim `<r+1>`, then require no name above it": before the claim the highest
> name must be `<E>`, so a revision above the clone's, or from before a lost `.ai/runtime`, creates no
> name at all. Without that test a claim far above the counter would be the highest name until it was
> withdrawn, and the revision would go down — which "the highest name never goes down" above forbids.

> **Amendment (2026-11-05).** Where a clone's git common directory is not named `.git`, the names are
> claimed in `<git-common-dir>/jig/revision/`, because no main checkout is found there
> (adr-20261104-a-write-goes-in-jigs-own-tree). A revision a reader holds from before is simply stale.

> **Amendment (2026-11-10).** An idea draft is not a record a read reports, so its writers —
> `spec_draft_write`, `spec_draft_rename` and `_spec_draft_trash` — mark only the status page and
> raise nothing; the writer guard in `tests/json.t.sh` lists them with the two earlier exceptions
> (adr-20261110-an-idea-draft-waits-outside-git).

> **Amendment (2026-12-13).** The over-count above is not microseconds-rare: on a loaded runner a
> writer is preempted between its claim and its rescan long enough for two others to raise more than
> 16 times (macOS CI, epic run 49032565237: three writers × 30 raises read 191; locally about 1 run in
> 300). Names alone cannot tell that from a true stale re-creation — both are a stall of more than 16
> raises, before the claim or after it, and by the time of the rescan the other writers' raises have
> cleared the names next to the claim in both — so the protocol keeps withdrawing and counts once too
> often. The race test therefore asserts no loss, a bound on the over-count, and that every raise is
> seen by a reader, not an exact count. That a claim is owned once its exclusive open succeeds is
> adr-20261023's, amended the same day.

Amended 2026-12-16: a rewrite of the forge cache raises the revision only when a row changed beyond its
`fetched_at` and `reviewed_at` (adr-20261216-forge-facts-are-refreshed-without-housekeeping).
