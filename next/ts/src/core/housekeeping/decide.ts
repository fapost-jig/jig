// The housekeeping policy (`housekeeping_decide` of scripts/lib/housekeeping.sh; domains/housekeeping): what may happen to
// one task workspace, as a pure function of its strings. No file system, no git, no config: the destructive decision is
// kept apart from the destructive act, and the whole policy table is testable without a repository.

export interface DecideInput {
  readonly status: string;
  /** merged, open, closed or unknown. */
  readonly remote: string;
  /** "true" when the task is paused. */
  readonly paused: string;
  readonly age: number;
  readonly abandonedTtl: number;
  readonly staleAfter: number;
  /** False for a task merged into a base that has not reached the default branch yet (ADR-0040). */
  readonly released?: boolean | undefined;
  readonly archivedFrom?: string | undefined;
  readonly archivedReason?: string | undefined;
  /** False for a closed task that never had a branch. */
  readonly started?: boolean | undefined;
}

export interface Decision {
  /** purge, preserve or archive. */
  readonly action: "purge" | "preserve" | "archive";
  /** Comma-separated: needs-consolidation, abandoned?, base-unreleased, STALE_CANDIDATE; "" for none. */
  readonly flags: string;
}

/** `housekeeping_decide`. */
export function housekeepingDecide(d: DecideInput): Decision {
  const released = d.released ?? true;
  const started = d.started ?? true;
  let action: Decision["action"] = "preserve";
  let flags = "";
  // An archived task whose fate a person already decided has nothing to consolidate, like an abandoned one.
  const settled = d.archivedFrom === "abandoned" || d.archivedReason === "absorbed";
  const key = `${d.status}:${d.remote}`;
  if (key === "consolidated:merged") {
    if (released) action = "purge";
    else flags = "base-unreleased";
  } else if (key === "consolidated:unknown") {
    if (!started) action = "purge";
  } else if (key === "active:merged" || key === "ready:merged") {
    flags = "needs-consolidation";
  } else if (key === "abandoned:closed") {
    // Already abandoned: "abandoned?" would ask a question that has been answered.
  } else if (key === "archived:merged") {
    if (!settled) flags = "needs-consolidation";
  } else if (key === "archived:closed") {
    // A closed pull request is no question to ask of a task already set aside.
  } else if (d.remote === "closed") {
    flags = "abandoned?";
  }

  // Pause is orthogonal to status (ADR-0012) and never suppresses a flag; an abandoned task has nothing to consolidate.
  if (d.paused === "true" && d.remote === "merged") {
    if (d.status === "consolidated" || d.status === "abandoned") {
      // nothing
    } else if (d.status === "archived") {
      if (!settled) flags = "needs-consolidation";
    } else flags = "needs-consolidation";
  }

  // An abandoned task past its TTL goes to the archive, not to the trash.
  if (d.status === "abandoned" && d.age > d.abandonedTtl) {
    action = "archive";
    flags = "";
  }

  // An unfinished task untouched past stale_after, with nothing else to say about it, is set aside the same way.
  if (action === "preserve" && flags === "" && d.age > d.staleAfter) {
    if (key === "active:unknown" || key === "ready:unknown") action = "archive";
  }

  // Reported, never acted on: age is a hint. An archived task is already set aside.
  if (d.age > d.staleAfter && action === "preserve" && d.status !== "archived") {
    flags = flags !== "" ? `${flags},STALE_CANDIDATE` : "STALE_CANDIDATE";
  }
  return { action, flags };
}
