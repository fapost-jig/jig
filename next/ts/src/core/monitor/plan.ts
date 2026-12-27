// The plan an agent keeps of its own work, as its transcript has it: the list it set, moved on by each later call. The runtime answers a
// call with where the plan stands, but only in words, so it is reckoned here.

import { isObj } from "../metrics/transcripts.ts";
import { oneLine } from "./words.ts";

/** The tools that set such a list: `update_plan`, under whatever server offers it, and `TodoWrite`, whose list has the same form. */
export const isPlanCall = (tool: string): boolean => /(?:^|__)update_plan$/.test(tool) || tool === "TodoWrite";

interface PlanStep {
  readonly text: string;
  state: "open" | "now" | "done";
}

const STATES: Readonly<Record<string, PlanStep["state"]>> = { in_progress: "now", completed: "done" };

export class Plan {
  private steps: PlanStep[] = [];
  /** The person said something since the last call: the plan may be of what was asked before, and an agent does not close such a one. */
  private asked = false;

  /** The person said something. */
  told(): void {
    this.asked = true;
  }

  /** What a call did that was not refused. A whole list sets every step, and what is sent beside it changes nothing. */
  call(input: Readonly<Record<string, unknown>>): void {
    this.asked = false;
    const list = input["items"] ?? input["todos"];
    if (Array.isArray(list)) {
      this.steps = list.filter(isObj).map((i) => ({ text: typeof i["content"] === "string" ? oneLine(i["content"]) : "", state: STATES[String(i["status"])] ?? "open" }));
      return;
    }
    // The steps are counted from one.
    const set = (n: unknown, state: PlanStep["state"]): void => {
      const step = typeof n === "number" ? this.steps[n - 1] : undefined;
      if (step !== undefined) step.state = state;
    };
    if (Array.isArray(input["done"])) for (const n of input["done"]) set(n, "done");
    if (input["start"] !== undefined) set(input["start"], "now");
    else if (input["advance"] === true) {
      const at = this.steps.findIndex((s) => s.state === "now");
      set(at + 1, "done");
      const next = this.steps.findIndex((s, i) => i > at && s.state === "open");
      set((next < 0 ? this.steps.findIndex((s) => s.state === "open") : next) + 1, "now");
    }
  }

  /** The step the agent is at, `step 3 of 5: Mends the form`, of several that it left open the furthest; "" where it is at none, or that is not known. */
  get now(): string {
    const at = this.asked ? -1 : this.steps.findLastIndex((s) => s.state === "now");
    return at < 0 ? "" : `step ${at + 1} of ${this.steps.length}: ${this.steps[at]?.text}`;
  }
}
