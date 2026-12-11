// Shared by the spec-plan-cmd-*.test.ts files (moved from v0.51.2 tests/spec.t.sh, task bash-tests-to-ts-4): a spec
// written straight into a project, and the roadmap of `plan_roadmap`.

import { writeFile } from "./task-helpers.ts";

/** `plan_spec <id>`: a spec whose roadmap is `roadmap`. */
export function planSpec(dir: string, id: string, roadmap: string): void {
  writeFile(dir, `.ai/specs/${id}/spec.md`, `# ${id}\n`);
  writeFile(dir, `.ai/specs/${id}/roadmap.md`, roadmap.endsWith("\n") ? roadmap : `${roadmap}\n`);
}

/**
 * `plan_roadmap`: two phases, four waves: a checked item, a filed task, an unfiled item, fog, an item a later phase
 * shares a wave with, and one item in no wave at all.
 */
export function planRoadmap(): string {
  return [
    "# Roadmap — Plan",
    "",
    "Destination: things happen.",
    "",
    "## Phase 1 — First",
    "",
    "- [x] `T-done` — Shipped thing — already merged",
    "- [ ] `T-a` — Alpha work — goal",
    "- [ ] Beta work — not filed yet (after: `T-a` — needs it)",
    "- [ ] fog: Gamma area — unclear",
    "",
    "## Phase 2 — Second",
    "",
    "- [ ] `T-c` — Charlie — goal",
    "- [ ] Delta — goal",
    "- [ ] Echo — goal, in no wave",
    "",
    "## Waves",
    "",
    "1. Shipped thing; `T-a`; beta WORK",
    "2. Gamma area; Charlie",
    "3. Delta",
    "",
  ].join("\n");
}
