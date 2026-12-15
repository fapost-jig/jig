// Shared by the hk-run-*.test.ts files (task bash-tests-to-ts-5, block HK2: what a housekeeping run reports and decides,
// moved from tests/housekeeping.t.sh): what the bash tests' `hk_tick` did, as the clock the ancestry
// tests move on. The project builders, `fixtureTask` and the fake forge are hk-policy-helpers.ts.

import fs from "node:fs";
import path from "node:path";
import { cleanEnv, proc } from "./helpers.ts";
import { gitEnv, git as plainGit } from "./task-helpers.ts";

/**
 * `hk_tick`: git's clock moved ten seconds past the previous tick, starting from now. Ancestry tells a branch's own commit
 * from one the base already had by when each ref moved, and a tie goes to the base (ADR-0032), so a test that commits and
 * merges within one second would read its own work as foreign. The date stays set, as the bash test's exported variables
 * did, until the next tick.
 */
export class Clock {
  private now = 0;
  private date: string | undefined;

  /** Move the clock ten seconds on. */
  tick(): void {
    this.now = this.now === 0 ? Math.floor(Date.now() / 1000) + 10 : this.now + 10;
    this.date = `@${this.now} +0000`;
  }

  /** `git <args>` in `dir` at the clock's date (the real time before the first tick); its stdout. */
  git(dir: string, ...args: string[]): string {
    if (this.date === undefined) return plainGit(dir, ...args);
    const env = cleanEnv({ ...gitEnv(dir), GIT_COMMITTER_DATE: this.date, GIT_AUTHOR_DATE: this.date });
    const r = proc("git", args, { cwd: dir, env });
    if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout;
  }
}

/** `printf > file; git add file; hk_tick; git commit`: a file written and committed, the clock ticked before the commit. */
export function commitFile(c: Clock, dir: string, file: string, text: string, message: string): void {
  fs.writeFileSync(path.join(dir, file), text);
  c.git(dir, "add", file);
  c.tick();
  c.git(dir, "commit", "-q", "-m", message);
}
