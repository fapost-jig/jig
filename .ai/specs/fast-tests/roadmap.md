# Roadmap — Fast tests

Destination: every test file of `next/ts/test` is of the new kind, the ratchet list is empty, a typical source change is
checked locally in 3 minutes or less and the whole suite runs serially in 15 minutes or less.

## Phase 1 — The base

Goal: from this task on, every new test is of the new kind, and the old kind cannot grow. Done when: the rule of test
layers is in knowledge and `jig context --files next/ts/test/x.test.ts` gives it; the helpers exist and one test file
uses them; the architecture check refuses a new test importing the CLI dispatcher; the ratchet list and the duration
budget are checked in CI; the baseline numbers are recorded.

- [x] `test-layers-base` — The base for tests of the new kind: the rule of test layers in knowledge; helpers (a core context wrapping
  `runExec`, one repository per file copied, the fake forge, a pinned clock); the ratchet list; the per-file duration
  budget in CI; the baseline (local verify, whole suite, git processes per test)

## Phase 2 — The heaviest files

Goal: the files that cost the most are rewritten first, each one making verify and CI faster by itself. Done when: each
listed file is off the ratchet list, its old tests deleted only after the new ones showed the same result (case map, both green, planted faults), its command keeping one or two
real-git scenarios.

- [x] `tests-promote` — Promotion tests of the new kind — `task-promote`, `task-promote-several` (346 s today) (after: `test-layers-base` — needs its helpers and rule)
- [x] `tests-land` — Landing tests of the new kind — `task-land`, `task-land-human` (350 s today) (after: `test-layers-base` — needs its helpers and rule)
- [x] `tests-upgrade` — Upgrade tests of the new kind — `upgrade-merge`, `upgrade-land`, `upgrade-handoff` (338 s today) (after: `test-layers-base` — needs its helpers and rule)
- [x] `tests-ship` — Ship tests of the new kind — `task-ship-git`, `task-release-ship`, `task-receipt` (313 s today) (after: `test-layers-base` — needs its helpers and rule)
- [ ] fog: a repository facade — only if one of these files cannot be rewritten without it; its shape waits for that file

## Phase 3 — The rest

Goal: the ratchet list is empty. Done when: no file is listed, and the targets of the destination hold on the baseline's
measures.

- [x] `tests-drop-redundant` — Tests that repeat another test are gone: each is deleted only after planted faults that a test which stays catches
- [ ] fog: the remaining files — cut into items by domain once Phase 2 shows what a file costs to rewrite
- [x] `tests-drop-redundant-b` — The same for status, housekeeping, verify, profiles, knowledge, config, context and notifications
- [ ] `tests-ten-slowest` — The ten slowest test files are rewritten in the test layers: a fifth of the suite's time (measured 2026-12-26)

## Waves

1. test-layers-base
2. Promotion tests of the new kind; Landing tests of the new kind; Upgrade tests of the new kind; Ship tests of the new kind

<!--
Rules (jig-idea §8):
- An item is a finished slice that makes the product noticeably better, never a layer.
- A dependency without a one-line reason is not a dependency.
- A `task-id` appears when the item's task is filed; `[x]` is set when that task is closed.
- `fog:` items are not split or sized; they become real items once the fog lifts.
- No dates, no point estimates: order is the priority.
- `jig spec list` counts checkbox lines only: `[x]` done, a leading backticked task id
  followed by a dash (`—` or `-`) filed, a leading `fog:` fog. Keep waves as a numbered list.
- A wave entry names an item by its title (the text before its first ` — `) or its task id,
  entries separated by `;` — `jig spec plan` reports an entry that names no item or several.
-->
