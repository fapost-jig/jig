---
name: jig-review
description: Review a Jig task's diff against the project's knowledge, rules and conventions before it ships. Use after implementation for T2 and above, or when the user says "review", "check this change", "is this ready", "why did review find what we missed".
---

# jig-review — review against the project, not against taste

When the person asks why review found what the work missed, follow
[missed findings](references/missed-findings.md) instead of the stages below.

## 1. Load what the change must satisfy

```
.ai/scripts/jig task changes <id> --base <ref>
files=$(.ai/scripts/jig task changes <id> --base <ref> --format paths)
printf '%s\n' "$files" | .ai/scripts/jig context resolve --task <id> --stage review --files -
printf '%s\n' "$files" | .ai/scripts/jig context guard --task <id> --stage review --files -
```

The list lives in a shell variable, not in a file: it is read twice and is not a document of the task.

Establish ownership and inspect all patches/new contents using
[change scope](references/change-scope.md), adding an explicit allowlist for unrelated work.
The context lists the ADRs, invariants and feature knowledge that bind these files.
Review against those, plus correctness. Style opinions with no rule behind them are noise; the
[baseline of code smells](references/code-smells.md) is the one written rule every project has.

Resolve against the *actual* diff, not the task's original file list — the change reaches
files nobody planned. If the guard reports pending documents, read and acknowledge them
(`jig context acknowledge --task <id> --stage review --files -`) before reviewing: a review
that has not read the rules it is reviewing against is a formality. A passing guard says at
which stages the acknowledgements it took were made; `none acknowledged at review` means it
passed on the implementer's claims, not yours — read what binds the diff yourself. Never
acknowledge what you did not read; withdraw such a claim with `--revoke`.

At a review stage the guard also lists the rule documents nobody has acknowledged at one:
`RULES.md` and the bound documents of type `rule` or `convention`. The list is of the task's whole
diff, even where an allowlist narrowed yours. Before the diff, the Standards reader reads the ones it
names and runs the `acknowledge` command it prints; the Behaviour reader leaves them to Standards
and does not acknowledge them, pending or not: an acknowledged rule is no longer on the list.
The receipt warns about any still unread.

Rules also live outside what `jig context` resolves: `AGENTS.md`, `CLAUDE.md`,
`CONTRIBUTING.md`, `.ai/guidelines/`, and linter and formatter configuration. A file git does not
track — `CLAUDE.local.md`, say — is absent from a task worktree: read it in the main checkout, the
first `worktree` of `git worktree list --porcelain`. A `*.local.md` file is one person's rules: a
finding against it goes in your report, never in the ledger, which reaches the pull request.

Every review is done by a reader who has not seen the implementation: a subagent or a fresh
process, not the session that wrote the change — attended or on autopilot, at every class whose
route has a review. Brief a subagent with the task id, worktree, base, this skill, `task.md` and
the design or plan, and nothing else: no implementer's report, no account of what was done. It
gathers the change and the knowledge itself, with the commands above; an external process gets
the brief [delegation](../jig-task/references/delegation.md) names. Each re-review is a new
reviewer. Who reviews is chosen as delegation says: an `executor: review` line selecting another
runtime, else a `delegate: review` line for this session's runtime, else a subagent on the
session's model. A reviewer subagent starts as the reader agent Jig places, `jig-reviewer`
(delegation, "The reader agent"). When a selected model or runtime cannot start, do what delegation says for that
runtime — a Codex model or another runtime stops the stage, a model Claude Code refuses falls
back to a subagent on the session's model — and never let this session sign its own review in
its place. In Claude Code a subagent can always start (the Agent tool) and its transcripts show where a
receipt was signed, so the session's own review is refused there; only a runtime without subagents,
which gives no session id and so reads as not known, reviews here and says so in the pull request.

**Two axes, two readers, one after the other.** A first review reads the change on the two axes
of §2, each by its own fresh reader chosen as above: **Behaviour** first, recording its findings;
then **Standards**, briefed the same way plus its axis and without the first reader's report,
which records its own and writes the receipt. Not side by side: two readers writing the ledger at
once can lose a finding, so the second starts after the first has recorded. In a `narrow`
re-review (§5) one reader takes both axes in turn; `depth: lean` keeps both readers. External
processes may run side by side, since the coordinator enters their findings.

**A whole epic is not two readers.** The review of a task that finishes an epic (`finishes_epic` in `jig task show`)
reads the epic's whole diff — its base is the base branch — at any class: at T3, whose route has only an architecture
review, run this one too, since the epic's finish asks for a `review` receipt. Behaviour is one fresh reader per guarantee the epic declares:
its spec (`git show <epic>:.ai/specs/<spec>/spec.md`, removed on this branch) and the goals of its items; then Standards;
then each P0–P2 goes to a new reader with its file and line but not who found it, who confirms it, drops it or moves its
severity, as `jig-pr-review` §3 does. A finding the second reader cannot confirm is not fixed blind: its note goes on the
finding, decided as [findings](references/findings.md) says. One after another on the ledger, as above. An epic whose items
had no review — "no human reviewer on each item" read as no review — is finished only through this one.

**T4 is reviewed further.** The reviewer runs on another model or runtime than the
implementation when the person configured one; delegation's T4 section says how the two are
compared. Never pick one yourself. Without it, a fresh reviewer on the same model, and the pull
request says the review ran on the implementation's model; that does not stop the ship. Every
acceptance criterion is checked with evidence, and every P0 or P1 marked `fixed` is re-reviewed
by reverting the fix and watching its test go red (§3). Revert through the shell (git), never with
the Edit or Write tools: an edit of the task's files marks the reader as one who wrote the change.

## 2. Look for these, in order

**Behaviour** — does the change do what was asked, and nothing that breaks:

- **Requirements.** Check every criterion in the [acceptance map](../jig-task/references/requirements-and-planning.md),
  including omitted functionality. For UI work, a terminal screen included, open it in
  its [applicable states](../jig-task/references/ui-states.md), not only the evidence listed.
  Name the case where the behaviour differs from what was written, or it is not a finding. A
  requirement that reads two ways is a question for the author, in your report, not a finding.
  A promise of behaviour in UI text, release notes or an existing pull request description gets a verdict
  ([likely findings](../jig-task/references/likely-findings.md), question 1): its code, or a finding (none, or a case it misses).
- **Correctness.** Wrong results, unhandled failure paths, race conditions, boundary
  cases. State a concrete input that breaks it, or it is not a finding.
- **How a guarantee is bypassed.** For each guarantee the requirements make — a prohibition, an
  order of steps, an access limit, a new state — list every path to the state it guards, code outside
  the diff included, and check that it holds on each. For a new state that is every path into it and
  out of it, checked against the transition table beside the plan's or design's *what can break* table
  ([likely findings](../jig-task/references/likely-findings.md#a-new-state-the-transition-table)): a
  path the table misses is a finding, and so is a new state with no table. Ask whether the server
  trusts what the client sent as proof.
- **Contract drift.** Callers, tests and docs that the change invalidated.
- **Evidence gaps.** Behaviour claimed but not covered by a check, and a row of the *what can
  break* table beside the acceptance map whose test does not exist or passes without the change:
  run `jig task red <id>`, read the log of each red run (red for the risk, not for an import or a typo),
  weigh each skip's reason, and treat a `changed since its proof` file or a weak red as a P2 evidence gap.
  A case shown only on a fake that allows what the real side refuses is an evidence gap too: ask for
  a test on the real adapter, a recorded answer of the real side, or a fake that refuses the same way.
- **Scope creep.** Changes unrelated to the task. A fix of wrong behaviour found on the way, listed
  in `plan.md` under `## Found and fixed outside the scope` with its test, is part of the task
  ([jig-implement](../jig-implement/SKILL.md) §3): review it like the rest of the change.

**Standards** — does the change keep the project's written rules:

- **Each rule in turn.** List every written rule (§1) that applies to the changed files and give
  each a verdict in your report: broken (where), kept, or not applicable. Reading the rules is not
  checking the diff against them. Quote the rule a finding breaks.
- **ADRs, invariants, boundaries.** An accepted ADR contradicted silently is a
  blocking finding: either the change is wrong or the ADR is stale, and both need saying.
  A MUST NOT in a resolved [boundary document](../jig-task/references/component-boundaries.md)
  is a rule: an implementation that does it is a blocking finding.
- **Code smells.** The [baseline](references/code-smells.md), in the code the task added or
  changed: an assessment, P3, P2 at most, never blocking; a project rule that allows it wins.

## 3. What you run

A check belongs to a review when it tests a finding. Run `jig verify` once without flags —
the project's setting decides how wide it goes, so it needs none — and targeted filters on
the files a finding names. The run that earns its time is reverting the fix and watching the
new test go red: a test that passes either way proves nothing. Revert and restore through the shell
(git), never with the Edit or Write tools: an edit of the task's files marks the reader as an author. Never `jig verify --full` and
never the raw runner over everything (`php artisan test`, `phpunit`, `pytest`, `npm test`
without a filter); the full set is CI's job, and a rerun of a suite that
already passed cannot see the two things that actually get through it
([what a reviewer runs](references/what-to-run.md)).

## 4. Report

Findings ordered by severity, each with file and line, one line of description, and a
concrete fix. Say plainly when there are none. Record every finding in the task's ledger, as
[findings](references/findings.md) says: a finding only said here is lost. Before recording, read
`jig task findings <id>` and skip one already there for the same place and reason. On a
re-review, close each `fixed` finding that is fixed and reopen the rest.

**Only a P0 or P1 blocks** ([findings](references/findings.md), "Only a defect blocks"). Record
each P0 and P1 as `open` for the fix. A P2 or P3 is recorded too, but blocks nothing: **at most 5
of them per pass, P2 and P3 together, the most important first** — leave the rest unsaid. The
author fixes a P2 only when it is cheap ([findings](references/findings.md) says what that is), in
the same pass; a P3 and the rest are `deferred` and fixed later, together, in a sweep. The last
reader of the round writes the review's receipt (`jig task receipt <id> --stage review`), which
pins what was read: the task's own change, the knowledge that applies to it, the design and the
ledger. The first of two readers writes none: the second one's findings would make it stale.
The receipt records the session that signed it, and the gates refuse one signed where the change was written.

Then either apply the fixes or hand them back, depending on what the user asked. A review
that ends without a decision on every finding is unfinished.

A gap in durable knowledge — something `.ai/knowledge/` should now say about this change and does
not, such as a new module `ARCHITECTURE.md` does not name — is not a finding. List it last, under
**For consolidation**: consolidation writes knowledge after the review, before the commit, and
that leaves the receipt current. A mismatch in a document the task itself changed is no gap: it is
a finding, fixed in this task.

A P2 or P3 needs no review round. The author fixes a P2 only when it is cheap and in the same pass
as the rest: sets it `fixed`, runs the task's tests on the change, and closes it with
`jig task receipt <id> --fixes <F-id>[,...] --evidence "<what ran green>"`, which signs the receipt
again over the fix and names the findings. Any other, and every P3, is left `deferred`
(`jig task finding set <id> <F-id> deferred`), and `jig task ship` defers whatever is still `open`
itself and lists every deferred finding in the commit and the pull request. Of the findings, only a
fix of a P0 or P1 asks for a re-review; what a colleague asks for on the pull request has its own rule
([findings](references/findings.md), "What a colleague asks for on the pull request"). The same holds at `depth: lean` (`jig task route <id>`), where a review is
one round.

A task that took an existing branch (`branch_adopted` in its state: a round of fixes on an open pull
request) is reviewed over its own change only: the receipt measures from the tip it took, so the pull
request's earlier commits are not yours to review again.

## 5. Re-review

Start with `.ai/scripts/jig task receipt <id> --since-review`; it says whether the re-review may
be narrow, and the script decides, not you. Then read the ledger, `jig task findings <id>`: what an
earlier round `closed` or `dismissed` is decided. Record no finding that undoes such a decision —
asks for the opposite of a fix that was asked for, or for what a dismissal declined — unless it is a
P0 or P1, with the reason in its summary. A resolved or deferred P2 or P3 is never raised again; a
resolved P0 or P1
only with `jig task finding set <id> <F-id> open --reason "<why>"` (the port's; the bash of 0.51.2
takes a plain `open`).

**A re-review reads the fix, and only the fix**: is each `fixed` P0/P1 fixed, and did the fix
break anything. In code the fix did not touch it records a P0 or P1 only: a P2 or P3 there was the
first review's to find. In the fix itself a P2 or P3 is recorded as in a first review, within the
cap of 5, and is deferred like any other.

- **`narrow`** — one reader takes both axes. Read the interdiff it prints (what changed since the reviewed state), every
  `fixed` finding against the new code, the `## Repair <F-id>` list `plan.md` keeps for each (each
  place named fixed is fixed, each place left is not the same mistake), and the surrounding code only
  as far as judging the interdiff needs: callers of a changed function yes, the rest of the task's
  diff no. Record what the interdiff introduced, and a P0 or P1 you notice anywhere. When it also
  prints `knowledge changed since review`, read each global document's diff too and judge the
  reviewed change against what it added or removed; a finding that diff exposes counts as
  introduced.
- **`full`** (exit 1, with the reason) — no usable receipt, the design moved, or the knowledge for
  the task's files did: review as for a first one, from §1, with two readers.
- **`none`** — the receipt is current; there is nothing to re-review.

The receipt at the end is the same: `jig task receipt <id> --stage review`.
