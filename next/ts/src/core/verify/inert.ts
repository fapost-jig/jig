// Whether a change is inert: no check of any profile reads what changed (adr-20261213-verify-passes-a-change-no-check-reads). Decided from two
// plans of the same profiles, one narrowed to the change and one not, in the `PLAN <profile>: <check>: <state> (<reason>)` lines the
// explain protocol (ADR-20260925) gives. A pure function of their text and exit codes; `jig verify` runs the plans (verify.ts).
//
// The two plans are compared, and a skip's reason is never read: a check the narrowed plan skips but the full plan would run is
// skipped by the scope, while one skipped in both (no tool, covered by another profile, dropped by a layer) is neutral — a full run
// would not have started it either. The reasons of a skip are not marked in the plan, so the comparison is the only way that holds
// for the stock modules and a project's own `verify.sh` alike.

/** What one plan pass answered: the exit code of the explain loop and everything it printed. */
export interface PlanPass {
  readonly code: number;
  readonly output: string;
}

export interface InertVerdict {
  /** True when nothing blocks the verdict and at least one check was skipped by the scope. */
  readonly inert: boolean;
  /** The checks (`<profile>: <check>`) the scope skipped. */
  readonly scoped: readonly string[];
  /** Why the verdict is not inert; empty when it is. */
  readonly why: string;
}

interface PlanLine {
  readonly profile: string;
  readonly check: string;
  readonly state: string;
  readonly reason: string;
}

/**
 * The check lines of a plan. A check's label may itself hold `: ` and parentheses (`tests (phpunit)`), so the profile ends at the
 * first `: ` and the state is the last `: <state> (` of the rest, the reason being what follows up to the closing parenthesis.
 * Lines that are not plan lines (the layers' notes, the summary) are left out.
 */
export function parsePlan(output: string): PlanLine[] {
  const lines: PlanLine[] = [];
  for (const line of output.split("\n")) {
    if (!line.startsWith("PLAN ") || !line.endsWith(")")) continue;
    const body = line.slice("PLAN ".length);
    const cut = body.indexOf(": ");
    if (cut <= 0) continue;
    const rest = body.slice(cut + 2);
    const found = [...rest.matchAll(/: (full|filtered|skip|conditional) \(/g)].pop();
    if (found === undefined || found.index === 0) continue;
    const at = found.index + found[0].length;
    lines.push({
      profile: body.slice(0, cut),
      check: rest.slice(0, found.index),
      state: found[1] as string,
      reason: rest.slice(at, -1),
    });
  }
  return lines;
}

const no = (why: string): InertVerdict => ({ inert: false, scoped: [], why });

/** Whether the narrowed plan shows the change reaches no check, judged against the plan of the same profiles run unnarrowed. */
export function classifyInert(narrowed: PlanPass, unnarrowed: PlanPass): InertVerdict {
  if (narrowed.code !== 0) return no("the narrowed plan is not complete");
  if (unnarrowed.code !== 0) return no("the full plan is not complete");
  const full = new Map<string, PlanLine>();
  for (const l of parsePlan(unnarrowed.output)) full.set(`${l.profile}\n${l.check}`, l);

  const scoped: string[] = [];
  const seen = new Set<string>();
  for (const l of parsePlan(narrowed.output)) {
    seen.add(`${l.profile}\n${l.check}`);
    const name = `${l.profile}: ${l.check}`;
    if (l.state !== "skip") return no(`${name} would run (${l.state})`);
    if (l.reason.includes("full set left to")) return no(`${name} leaves its full set to another run`);
    const whole = full.get(`${l.profile}\n${l.check}`);
    if (whole === undefined) return no(`${name} is not in the full plan`);
    if (whole.state !== "skip") scoped.push(name);
  }
  // A check the full plan names and the narrowed one does not is a plan that says less than its run: nothing is proven.
  for (const [k, l] of full) if (!seen.has(k)) return no(`${l.profile}: ${l.check} is not in the narrowed plan`);
  if (scoped.length === 0) return no("no check was skipped by the scope");
  return { inert: true, scoped, why: "" };
}
