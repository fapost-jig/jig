# Roadmap — Metrics DB

Destination: a clone's `.ai/runtime/jig.db` holds every metric Jig collects about its tasks,
history from the JSON Lines journal included, and one release brings it all.

Epic: epic/metrics-db

## Phase 1 — The store

Goal: Jig writes and reads its metrics in the database. Done when: `jig metrics` answers from
`jig.db` with the history imported from `extract.jsonl`, and `jig context` gives past findings from it.

- [x] `metrics-store` — SQLite `.ai/runtime/jig.db` with a table per kind of fact and an `event` table, migrations by `PRAGMA user_version`, a one-time import of `extract.jsonl`, a stable project id; `jig metrics`, `jig context` and housekeeping on it

## Phase 2 — Every metric

Goal: each metric the filed tasks describe lands in its table. Done when: `jig metrics --json` for a
week of tasks carries every field below, and what was not recorded is empty with its reason.

- [x] `metrics-db-test-layers` — Epic tests in the three test layers — main merged into the epic: the ship metrics moved into the phases of `Shipment`, the epic's test files rewritten so the ratchet list and the time budget hold
- [x] `metrics-finding-finder` — who found each finding (agent review, verify, CI, a colleague on the pull request, a person after merge) and in which review round (after: `metrics-store` — it writes into the finding table)
- [x] `metrics-external-review` — reviews by people and bots on the pull request: how many, by whom, their findings, review-and-push rounds, the wait for the first review (after: `metrics-store` — it writes into the review-round table)
- [x] `metrics-attended-stages` — stage times and the agent / person / CI split for tasks run without autopilot; sessions, subagents, effort, tool calls, Jig refusals (after: `metrics-store` — it writes into the stage table)
- [ ] `metrics-codex-tokens` — tokens, model and effort per stage from Codex session logs (after: `metrics-store` — it writes into the usage table)
- [x] `metrics-cost-after-pr` — cost and time before the pull request and after it until merge; repeated ships and what caused each (after: `metrics-store` — it writes into the ship table)
- [x] `metrics-forge-ci` — CI runs on the pull request: reruns, run time, runner wait, red jobs, time to the pull request and to merge (after: `metrics-store` — it writes into the CI-run table)
- [x] `metrics-verify-runs` — every `jig verify` run: task, result, duration (after: `metrics-store` — it writes into the verify-run table)
- [ ] `metrics-unattributed-spend` — the project's whole spend per day and model, and the part no task carries (after: `metrics-store` — it reads every transcript into the usage table)
- [ ] `metrics-model-by-stage` — model × stage tokens and cost, repeated edits per stage and model, first-round P0–P2 by the model of implement (after: `metrics-finding-finder` — the first-round link needs each finding's review round)

## Waves

1. `metrics-store`
2. `metrics-finding-finder`; `metrics-external-review`; `metrics-attended-stages`; `metrics-codex-tokens`; `metrics-cost-after-pr`; `metrics-forge-ci`; `metrics-verify-runs`; `metrics-unattributed-spend`
3. `metrics-model-by-stage`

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
