---
id: convention-json-output
type: convention
status: active
domains:
  - scripts
  - task
paths:
  - scripts/lib/json.sh
  - scripts/lib/task.sh
  - scripts/lib/status.sh
  - scripts/lib/spec.sh
  - schemas/json.md
  - scripts/lib/forgecache.sh
  - scripts/lib/common.sh
  - scripts/lib/queue.sh
  - scripts/lib/knowledge.sh
  - scripts/lib/config.sh
  - scripts/lib/owntree.sh
  - scripts/lib/writes.sh
  - scripts/lib/pr.sh
  - scripts/lib/reviewers.sh
  - scripts/lib/prdo.sh
summary: "What a command offering --json may, must and must not do: one envelope through json_run, values from existing producers, no network, schema raised only on an incompatible change."
reviewed_at: 2026-11-19
---
# A command's `--json` output

The boundary every command that offers `--json` plugs into: `scripts/lib/json.sh` and the shape
pinned in `schemas/json.md` (adr-20261015-a-read-is-one-json-envelope). `jig task list` is the first
implementation; `jig spec list` and `jig status` (attention items) followed it, and legal actions
will. A read with no text form (`jig knowledge read <id> --json`) refuses the text form as `usage`; a text form added later is compatible, a removed one is not. A refusal says why in `error.code`, from the vocabulary in schemas/json.md ("Failure codes").

## Practice

```
A command with --json (scripts/lib/json.sh, json_run)

MAY:      add fields to an object (compatible, schema stays); print null for a fact it
          does not have; print warnings for a person on stderr
MUST:     look for --json among all its arguments before anything else runs, and run
          its whole body as the producer of json_run, so every refusal is an envelope;
          print exactly one JSON value on stdout from the producer; build every string
          with json_quote; read each value from the producer that already answers it
          for the text form, the status page or the gates; decide whether an action is
          offered by asking the command's own guard (_task_*_refusal), never a copy of
          its condition — it may withhold more than the guard refuses, never offer more;
          keep the text form's bytes; pin the whole shape of its data in its own test
          file and in schemas/json.md
MAY:      escape a long free text — a whole document, a diff — with json_quote_text instead
          of json_quote: json_quote is quadratic in the length on bash 3.2 (an 83 KB diff took
          minutes, a 37 KB spec 3.4 s), json_quote_text runs it one line at a time (0.3 s
          for the 37 KB spec; a 52 KB task document 6.1 s against 0.06 s) and prints the
          same bytes — spec read, the knowledge reads and task artifact read use it; it
          reads with the shell, which keeps a CR that awk drops under Git Bash. A list cleans its whole value once
          (json_utf8_clean), not once per record: the processes must not grow with them
MUST:     hand JSON only bytes that are valid UTF-8 where the text comes from a file a person
          committed (json_quote passes other bytes through, and one makes the line invalid):
          json.sh's json_utf8_clean drops them (iconv -c, else every non-ASCII byte becomes ?,
          one per byte) for knowledge.sh and spec.sh alike, and the object they were dropped
          from says so with its `lossy` field — a record whose file name lost a byte too, since
          that name may be another file's. A short field beside other data (`summary` in
          `spec list --json`) is cleaned without one. A reader that matches the text with `=~`
          first loses it silently under a UTF-8 locale; match with glob patterns, then clean
MUST NOT: touch the network on the read path (no gh, no fetch, no ls-remote) — the two
          exceptions are `jig pr reviewers` and `jig task pr-status --json`, reads of the forge
          itself, refused as forge-unavailable when it cannot be asked; print
          to stdout outside the producer; rename or remove a field, or change its type,
          without raising schema; write anything but what the dispatcher already records;
          change jig_die to print JSON; read the revision itself — json_run takes it,
          before the producer runs; give an object a nullable field where the same read
          already prints an object of that name with the field always a string — a
          consumer reads the name, not the record kind it sits on (Jig UI 0.7.0 refused
          every `jig status --json` over an attention item's `pull_request.state: null`):
          print the whole object as null instead, or raise schema

A refusal a program could act on (scripts/lib/common.sh, jig_fail)

MUST:     refuse with jig_fail <code> <message> when one of the codes in schemas/json.md
          says why — usage for an argument, not-a-repository, not-initialised; pin the
          code in the command's --json test; add a new code to that table (and to
          docs/reading-jig-as-data.mdx) in the change that first prints it
MAY:      leave a refusal no program would act on as jig_die: it reads `failed`
MUST NOT: rename a code or give it another meaning without raising schema; put the
          code in the message a person reads; reuse a code for a different reason

A command that writes a record a read reports (scripts/lib/common.sh, jig_record_changed)

MUST:     call jig_record_changed right after the mv that lands the write, or call a
          writer that does (tests/json.t.sh lists every function with an mv that
          reaches neither)
MUST NOT: raise the revision before the write lands — except a write checked against the
          caller's revision, which claims the next one first (jig_revision_claim), moves its
          file into place right after, and then calls jig_record_changed (`jig queue`,
          `task resume`, `task pause`, `task set <id> status consolidated`, `task gate`,
          `task abandon`, `task archive`, `task unarchive`;
          adr-20261019-the-queue-is-one-file-written-against-a-revision) — or once at the command's end
          instead of after each write — except a batch whose many writes are one
          change and that runs only as its own command, never inside $(...):
          housekeeping registers jig_on_exit 'jig_revision_bump' before its first
          write, and only a run that writes (not --dry-run) registers it; call
          jig_record_changed from the status page's own redraw — the saved
          knowledge counts (_status_counts_save) raise with jig_revision_bump, and
          only when a count changed, so the redraw does not mark itself again

A write a program sends with the revision it read (scripts/lib/common.sh, jig_revision_claim)

MUST:     take --revision <n>, validated by jig_revision_valid (common.sh), and, without it,
          check against the revision the command reads itself before it reads what it
          changes; build the new file before the claim — several key changes to a task's
          state as one file (_task_state_without), never one _task_rewrite_state per key;
          refuse a claim that does not stand with jig_fail stale-revision, having written
          nothing
MAY:      leave the check off in the text form of a write that is also offered with --json
          (`jig config set|unset`: --revision is optional there, and only a JSON write
          without it checks against the revision it reads itself)
MAY:      make a side effect outside Jig's records between the claim and the move (`task
          resume` applies a stash there), refusing with its own code and leaving the record
          as it was: a refusal after the claim costs one raise, never a half-landed write
MUST NOT: write anything before the claim stands; land a second write under one claim

A write made in Jig's own tree (scripts/lib/owntree.sh, ot_*)

MUST:     answer with ot_answer_json's object as `write`; validate against the tree, not the
          checkout it ran in; refuse only what wrote nothing — once the commit stands, a failed
          push or pull request is an answer (`pushed: false` and `note`)
MUST NOT: run in a read: `waiting` in a read comes from the record and local refs (ot_waiting)
```

## Example

`task_list` (scripts/lib/task.sh) finds `--json` anywhere in its arguments, sources `json.sh` and
calls `json_run _task_list "$@"`; `_task_list` parses the same flags as the text form, shares
`_task_list_select` with it, and prints `{"tasks":[...],"hidden":n,"housekeeping":...}` built from
`task_state_get`, `_task_gate_state`, `_task_autopilot_facts`, `_task_autopilot_mode` and
`hklog_flagged_ids`; each task's `actions` come from `_task_actions`, whose rows ask the commands'
own refusal functions (adr-20261015-one-table-of-what-a-person-may-do); a pull request's state and
checks come from the forge cache housekeeping wrote (`forgecache_read`, `forgecache_entry`), never
from the forge. Its whole shape is compared in `next/ts/test/task-list-facts.test.ts`.

A read that answers what a page already shows renders the page's own records. `jig status --json`
prints the items `_status_attention` (scripts/lib/status.sh) produces, and `_status_html_needs`
draws the same records as cards: a new "Needs you" card is a new item kind, added there once and
listed in schemas/json.md, and `next/ts/test/status-out-json.test.ts` compares every card with its item. Run in a task
worktree, such a read switches `JIG_PROJECT` to the main checkout inside its producer, so it reads
the runtime the page reads, answered by the jig that was asked.

## Rationale

Consumers re-read on every file change, in several projects at once: one parser, one envelope and
no network call keep them working and clear of forge rate limits. A second computation of an answer
is how a report and the command it summarises come to disagree (ARCHITECTURE.md, reporting
commands); the architecture review of the first implementation found exactly that, a mode
recomputed beside `_task_autopilot_mode`. JSON printed from `jig_die` would be lost inside `$(...)`
and doubled by the caller's own refusal, which is why the envelope is built around the producer. The
revision is taken before the data because a write landing during a read must leave the revision
behind the data, never ahead of it; and it is raised after every write, not once per command,
because a write inside `$(...)` or in a command that dies after it must still count
(adr-20261016-the-clone-revision-is-a-claimed-name).
