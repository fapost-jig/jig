---
name: jig-implement
description: Implement a Jig task — write the change against the project's rules and conventions, then prove it with evidence. Use after analysis or an approved design, or when the user says "implement", "write the code", "make the change", "continue implementation".
---

# jig-implement — make the change

When `jig task route <id>` prints `delegate: implement` for this session's runtime, a helper
on that model does this stage and follows this skill; you hand it over and check its report
([delegation](../jig-task/references/delegation.md)).
An `executor: implement` line selecting another runtime takes precedence: follow the
external-process contract in the same reference, then complete this stage's checks here.

## 1. Know what binds you

```
.ai/scripts/jig context resolve --task <id> --stage implement --catalog --files <the files the plan names, or those you are about to change>
```

Read every `required:` document before writing code. Conventions and invariants are not
suggestions: a change that violates one is wrong even when it works. A `catalog:` line is
metadata only — decide whether it matters, and pull it in with `--ids <id>` when it does.
A `finding:` line names what review found before, or a bug found after a merge, in a file you touch (only for files given with `--files` or already changed): re-check each against the plan's What can break table.
An `exemplar:` line names a file to write like: open it before you write a new file of that kind. A written rule outranks it.
A `staging:` line with no answer yet is answered first, as
[requirements guidance](../jig-task/references/requirements-and-planning.md#when-staging-already-changed-a-file) says, then the code is written.

Then say what you read:

```
.ai/scripts/jig context acknowledge --task <id> --stage implement --files <list>|-
.ai/scripts/jig context guard --task <id> --stage implement --files <the files the plan names>
```

Run the guard before the first edit, with the files the plan names, and again over the whole change
before handing over (§5); it names why each pending document is owed. Acknowledge only what you actually read — the ledger
records your claim, not your comprehension, so a guard you satisfied without reading buys
nothing and reports a check that did not happen. A claim you should not have made is
withdrawn with `--revoke` in place of `--stage`. When the task has no workspace the guard says so and exits 0;
that line is the honest result, not a pass to quote as one.

For T3 and T4, check that the human approved the design as it was shown to them, in this
conversation, and that `design.md` has not changed since. If there is no approval, or the
document changed after it, go back to the gate with the changed sections
([show the document](../jig-task/references/show-the-document.md)).

## 2. Follow the plan, one step at a time

Before editing, record starting HEAD and existing changes in the task artifact
(`jig task artifact append <id> plan --from -`, never your editing tools — see
[jig-task](../jig-task/SKILL.md) §3); distinguish pre-existing work using the
[scope reference](../jig-review/references/change-scope.md).
Use [requirements and planning](../jig-task/references/requirements-and-planning.md):
if `plan.md` exists, work through it and tick each step after its named check succeeds. If the plan
turns out wrong, fix the plan first and say what changed. Do not silently diverge.

Fixes a review asked of an open pull request are this stage too: in the live task of that branch, or,
when none leads it, in a task that took the branch (`jig-task`, "A round of fixes on an open pull
request"). They ship through `jig task ship`, never a bare `git commit` and `git push`.

## 3. Write like the codebase, not like yourself

Follow the project's written rules — accepted ADRs, `ARCHITECTURE.md`, `RULES.md`, the conventions,
the naming in `GLOSSARY.md` — and, where none of them speaks, the style and patterns of the
surrounding code. A written rule outranks neighbouring code: neighbouring code that breaks a rule is
legacy, not a pattern, so do not copy its approach. Within the rules, prefer the boring solution that
fits the existing shape over a better one that does not. Where you must introduce a pattern that
neither the rules nor the code have, say why.

Scope discipline: implement the task, not the improvements you notice on the way. A defect found
on the way — wrong behaviour, not an improvement — is fixed in this task: with a test that fails
without the fix (red first, §4), under the task's review when its route has one, and written down
for the pull request, in English: `jig task artifact append <id> plan --from -` with a
`## Found and fixed outside the scope` section — what was wrong, where (`path:line`), which test.
An improvement without wrong behaviour is not made and gets no task: record it for the sweep,
`jig task finding add <id> --severity P2|P3 --where <path:line> --summary "<one line>"` (in an
autopilot run Jig takes the finder from the stage).

A defect gets a task of its own only when its fix needs a person's decision, is riskier than the
task (rights, money, data — or it would raise the class), or is about as big as the task. When a
task in progress is changing that place (`jig status` lists them), hand the finding to it — its
session, its coordinator or the person — instead of fixing it in parallel.

## 4. Prove it as you go

Every change carries its evidence: a test for new behaviour, a failing-then-passing test
for a defect, a check that the build still runs. During implementation, run the smallest
relevant checks through Jig:

```
.ai/scripts/jig verify --files <the files this edit touched>
```

It runs only the tests the project maps to those files (name a test file to run just it),
where the project's checks run — a container included — with the profile's own flags, one
run at a time. It never starts a full set, so it is not the task's verification. It selects
by file, never by test name: for one test, use the runner the project's rules name for that
(`jig context` lists them), where those checks run; without such a rule, the test's file.
Run the checks `jig verify` runs once against the final change in `jig-verify`; do not run
the whole suite after each edit or start another copy while a run is still active.

An unproven claim is not done. If a check cannot run, say so plainly instead of
declaring success.

A new test for a row of the *what can break* table comes first: write it, run it alone with
`jig verify --files <test>` while it fails, read why it fails, then write the code. Jig records that
run, and `status ready` asks for it (T2 and up); a test that cannot fail is skipped with
`jig task red <id> --skip <file> --reason <text>`. A red run you chose is no repair.

On the hotfix route (`depth: hotfix` in `jig task route`) there is no red-first proof: write one test
that reproduces the bug, [through the user's entry point](../jig-task/references/likely-findings.md#in-the-plan-what-can-break-and-which-test-shows-it)
when there are steps — or, on a red `main`, take the test that failed in CI — and name it in
backticks in a *What can break* table (in `task.md`, `discovery.md`, `plan.md` or `design.md`), and
run it passing alone with `jig verify --files <test>`.
`status ready` refuses a hotfix without that run.

When the test of a bug found after the merge passes, close its finding: findings,
["A bug found after the merge"](../jig-review/references/findings.md#a-bug-found-after-the-merge).

For UI criteria, follow the [state inventory](../jig-task/references/ui-states.md) and
retain UI evidence for applicable failure states as well as the happy path.

## 5. Check it as the reviewer will

First, what binds the change you made, not the one you planned — tests and files outside the plan
included:

```
.ai/scripts/jig context guard --task <id> --stage implement
```

Without `--files` it reads the task's whole diff. Read and acknowledge what it names: `status ready`
refuses on the same list (adr-20261218-status-ready-waits-for-the-knowledge-the-change-binds).

Then, before handing the change to review (T2 and above) or to verify, read your own diff
(`jig task changes <id> --base <ref>`) against [jig-review](../jig-review/SKILL.md) §2 — both
axes, Behaviour then Standards, each written rule in turn — and against the *what can
break* rows beside the acceptance map: each named test exists and goes red without the change
(`jig task red <id>` lists what Jig saw).
Check every place where the new code repeated neighbouring code against the written rules: that the
neighbour does it is no proof that it is allowed.
Two more checks, questions 2 and 8 of [likely findings](../jig-task/references/likely-findings.md):
each path a test compares is normalised by the code's own helper, and each test pinning a shape
the change extends — grep a neighbouring key — is updated in the same change.
Fix what you find before the review starts.

This is not a stage and not a review: it records nothing in the findings ledger, signs no
receipt, marks no autopilot stage, and never replaces the fresh reader.

## 6. Report

Update the single acceptance map with real evidence and unresolved checks. Use the
[handoff](../jig-task/references/handoff.md) when the executor/session changes.
Say what changed, in which files, what the evidence is, and what the self-check found and
fixed.

**A P0 or P1 is fixed at its cause**, not only where the finding points: the same mistake often sits
elsewhere too. Before editing:

1. Name the cause in one line — the mistake, not the place ("runs git in another repository under
   that repository's config", not "status.ts:40").
2. Search the repository for every place it sits: other calls of the same function, copies of the
   same pattern, siblings missing the same check.
3. Fix them all, or route them through one helper and fix that. For a place you leave, say why it is
   not the same mistake.
4. Write it down for the re-review: `jig task artifact append <id> plan --from -` with
   `## Repair <F-id>`, the cause, the search you ran, and each place as `path:line` — fixed, or left
   and why.

For each review finding you fixed, set it `fixed`
(`jig task finding set <id> <F-id> fixed`): a P0 or P1 is closed by the re-review, a P2 by
you with `jig task receipt <id> --fixes`. Fix a P2 only when it is cheap
([findings](../jig-review/references/findings.md), "Only a defect blocks") and in the same pass;
set a P3, and any other P2, `deferred` for the sweep. Then move to
review for T2 and above, or straight to `jig-verify` for T0 and T1. Small fixes a colleague asked for
on the pull request need no new review: findings, "What a colleague asks for on the pull request".
