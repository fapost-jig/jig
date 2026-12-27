// Whether a command an agent ran is a run of tests, and what its output says came of it. A command that only reads, lists or
// mentions tests is not one: the program in command position decides, never a word somewhere in the text.

import { bare, isShell, placed, programName, shellCommands } from "./commands.ts";
import type { Placed } from "./commands.ts";

/** What a run of tests said of itself. */
export interface Verdict {
  readonly passed: number;
  readonly failed: number;
}

/** How a run ended: `not finished` was cut off, or is a `jig verify` that asks to be run again, and is not red. */
export type RunResult = "passed" | "failed" | "not finished";

/** Programs that run tests whatever they are given. */
const RUNNERS: ReadonlySet<string> = new Set([
  "phpunit", "pest", "paratest", "pytest", "py.test", "tox", "nox", "vitest", "jest", "mocha", "ava", "tap", "rspec", "cypress", "ctest", "gotestsum", "nextest", "bats", "phpspec", "behat", "codecept",
]);
/** Programs whose first plain word says whether they run tests: the word, or the start of `test:unit`. */
const VERBS: Readonly<Record<string, RegExp>> = {
  npm: /^(test|t|tst)(:|$)/,
  pnpm: /^(test|t)(:|$)/,
  yarn: /^test(:|$)/,
  bun: /^test(:|$)/,
  composer: /^test(:|$)/,
  deno: /^test$/,
  go: /^test$/,
  cargo: /^(test|nextest)$/,
  dotnet: /^test$/,
  mvn: /^(test|verify)$/,
  mvnw: /^(test|verify)$/,
  gradle: /^(.*:)?(test|check)$/,
  gradlew: /^(.*:)?(test|check)$/,
  flutter: /^test$/,
  dart: /^test$/,
  swift: /^test$/,
  mix: /^test$/,
  rails: /^test(:|$)/,
  rake: /^(test|spec)(:|$)/,
  make: /^(test|check)([-_:]|$)/,
  xcodebuild: /^test$/,
  playwright: /^test$/,
  artisan: /^(test|dusk)$/,
};
/** Those that take several goals, any of which may run the tests: `mvn clean verify`. */
const GOALS: ReadonlySet<string> = new Set(["make", "mvn", "mvnw", "gradle", "gradlew", "rake", "xcodebuild"]);
/** The options that take the next word with them, before the verb: that word is no verb. */
const VALUED: Readonly<Record<string, RegExp>> = {
  npm: /^(--prefix|-C|--workspace|-w)$/,
  pnpm: /^(--dir|-C|--filter|-F)$/,
  yarn: /^--cwd$/,
  bun: /^(--cwd|--filter)$/,
  composer: /^(--working-dir|-d)$/,
  go: /^-C$/,
  cargo: /^(--manifest-path|--config|-C)$/,
  make: /^(-C|--directory|-f|--file|--makefile|-I|-o|-W)$/,
  mvn: /^(-f|--file|-pl|--projects|-s|--settings)$/,
  mvnw: /^(-f|--file|-pl|--projects|-s|--settings)$/,
  gradle: /^(-p|--project-dir|-b|--build-file|-x|--exclude-task)$/,
  gradlew: /^(-p|--project-dir|-b|--build-file|-x|--exclude-task)$/,
  rake: /^(-f|--rakefile|-C|--directory)$/,
  xcodebuild: /^-(project|scheme|workspace|target|destination|configuration|sdk|testPlan|arch|derivedDataPath|resultBundlePath)$/,
};
/** Asking a runner about itself or for its list runs no test, and so does telling it to build them alone. */
const ASKS = /^(--explain|--help|--version|--list|--list-tests|--listTests|--collect-only|--co|-h|--no-run|-DskipTests(=true)?|-Dmaven\.test\.skip=true)$/;

/** What a command runs of tests. */
export interface TestsRun {
  readonly test: boolean;
  /** `jig verify` is among it: the only run of tests, or beside others, of which its record says nothing. */
  readonly verify: false | "alone" | "beside";
  /** Every `jig verify` in it checks the whole task: none was told which files to check. False where there is none. */
  readonly whole: boolean;
  /** Nothing else in it ran tests before the first `jig verify`, as far as the command shows. */
  readonly leads: boolean;
  /** The command is one run of tests and nothing else, so its exit status is theirs. */
  readonly tells: boolean;
  /** The directory the first of them runs in; undefined where there is none, or the command does not say it. */
  readonly dir: string | undefined;
}

/** Whether the text of a command runs tests, and whether `jig verify` is what runs them. */
export function testsRunBy(command: string, commands: readonly Placed[] = placed(command).commands): TestsRun {
  const verifies: Array<readonly string[]> = [];
  const found = commands.map((c) => runs(c.words, 0, verifies));
  const all = together(found);
  const whole = verifies.length > 0 && !verifies.some((words) => words.some((w) => w === "--files"));
  return { test: all !== false, verify: all === "beside" ? "beside" : all === "verify" && "alone", whole, leads: (found.find((r) => r !== false) ?? true) !== true, tells: alone(command) && (found.at(-1) ?? false) !== false, dir: commands[found.findIndex((r) => r !== false)]?.dir };
}

/**
 * Whether a command is one simple command, after a `cd … &&` or none: no pipe, no list, no substitution, no shell given a text to
 * run, no comment, whose quotes are none. Whose exit status any other command ends with is not asked. Quoted texts and redirections to a
 * file are words of it.
 */
function alone(command: string): boolean {
  const flat = command.trim().replace(/'[^']*'|"(?:[^"`\\$]|\$(?!\())*"/g, "q").replace(/[0-9]?>&[0-9]|&>/g, ">");
  return !/[;&|()`!\n\\'"]|\s#/.test(flat.replace(/^cd [^\s;&|()`]+ && /, "")) && !/(?:^|[\s/])(?:ba|z|da)?sh (?:.* )?-[a-z]*c /.test(flat);
}

/** What a command runs of tests: `verify` for `jig verify`, `beside` for it and others. */
type Runs = boolean | "verify" | "beside";

const together = (all: readonly Runs[]): Runs => (all.includes("beside") || (all.includes("verify") && all.includes(true)) ? "beside" : all.includes("verify") ? "verify" : all.includes(true));

/** What the command of these words runs of tests; the arguments of each `jig verify` among it are added to `verifies`. */
function runs(words: readonly string[], depth: number, verifies: Array<readonly string[]>): Runs {
  const first = words[0];
  if (first === undefined || depth > 4 || words.some((w) => ASKS.test(w))) return false;
  const rest = words.slice(1);
  const name = programName(first);
  if (isShell(name)) {
    const c = rest.findIndex((w) => /^-[a-z]*c$/.test(w));
    if (c >= 0) return together(shellCommands(rest[c + 1] ?? "").map((x) => runs(bare(x), depth + 1, verifies)));
    const script = rest.findIndex((w) => !w.startsWith("-"));
    return script >= 0 && runs(rest.slice(script), depth + 1, verifies);
  }
  const inside = inContainer(name, rest);
  if (inside !== undefined) return runs(bare(inside), depth + 1, verifies);
  if (name === "npx" || name === "bunx" || name === "uv" || name === "poetry" || name === "pipenv" || name === "bundle" || name === "sail") {
    const i = rest.findIndex((w) => !w.startsWith("-") && w !== "run" && w !== "exec");
    return i >= 0 && (runs(rest.slice(i), depth + 1, verifies) || (name === "sail" && rest[i] === "test"));
  }
  const plain = rest.filter((w) => !w.startsWith("-"));
  if (name === "php" || name === "node" || name === "ruby" || /^python[0-9.]*$/.test(name)) {
    if (name === "node" && rest.includes("--test")) return true;
    if (name.startsWith("python") && rest[0] === "-m") return rest[1] === "pytest" || rest[1] === "unittest";
    const script = rest.findIndex((w) => !w.startsWith("-"));
    return script >= 0 && (isTestScript(rest[script] as string) || runs(rest.slice(script), depth + 1, verifies));
  }
  if (name === "jig" && plain[0] === "verify") {
    verifies.push(rest);
    return "verify";
  }
  if (name === "jig") return false;
  if (RUNNERS.has(name) || isTestScript(first)) return true;
  const verb = VERBS[name];
  if (verb === undefined) return false;
  const valued = VALUED[name];
  let goals = rest.filter((w, i) => !w.startsWith("-") && !(name === "cargo" && w.startsWith("+")) && valued?.test(rest[i - 1] ?? "") !== true);
  if (name === "yarn" && goals[0] === "workspace") goals = goals.slice(2);
  if (goals[0] === "run") goals = goals.slice(1);
  return (GOALS.has(name) ? goals : goals.slice(0, 1)).some((w) => verb.test(w));
}

/** A script that runs tests when it is the program: `tests/run.sh`, `run-tests.sh`, `tools/test.ts`, or a test file itself. */
const isTestScript = (word: string): boolean => /(^|\/)(tests?\/run|(run[-_])?tests?|[A-Za-z0-9._-]+[-_.](tests?|spec))\.(sh|[cm]?[jt]s|py|rb|php)$/.test(word.replaceAll("\\", "/"));

/** The command run in a container: `docker exec -i app php …`, `docker compose exec app …`, `ddev exec …`; undefined for any other. */
function inContainer(name: string, rest: readonly string[]): readonly string[] | undefined {
  if (name === "ddev" || name === "lando") return rest[0] === "exec" ? rest.slice(1) : rest;
  if (name !== "docker" && name !== "docker-compose" && name !== "podman") return undefined;
  const at = rest.findIndex((w) => w === "exec" || w === "run");
  if (at < 0) return undefined;
  let i = at + 1;
  while (/^-/.test(rest[i] ?? "")) i += /^(-[uwe]|--user|--workdir|--env|--env-file|--index)$/.test(rest[i] as string) ? 2 : 1;
  // The container or the service, then the command.
  return rest.slice(i + 1);
}

/** What stands at the start of a line about a test that failed; what `grep -n`, `uniq -c` or a frame put before it is left aside. */
const NAMED = /^[\s|]*(?:[0-9]+[:-]?\s*)?(?:✖(?! [0-9]+ problems?\b)|⨯|FAIL(?:ED)?(?:\s|$)|--- FAIL:|not ok [0-9]+\b(?!.*# (?:TODO|SKIP|todo|skip)))/;
/** The start of a line in which a runner counts its tests, each of which names what did not pass there too. */
const COUNTED = /^(?:\[\w+\] )?(?:(?:DONE|Executed) )?(?:[0-9]+ (?:tests?|doctests?|examples?|runs|scenarios) ?[,(c]|[0-9]+ tests? failed$|[0-9]+% tests passed|Tests run: |(?:Passed|Failed)! +- |FAILED \||Summary \[[^\]]*\] [0-9]+ tests? run: )/;
const NOT_PASSED = /\b[1-9][0-9]* (?:tests? )?(?:failed|failures?|errors?|broken|undefined|invalid|timed out)\b|\b(?:Failures|Errors|Failed): +[1-9]/;
/** Lines that say it by themselves: of the files, suites or tests of one runner, or of all that ran. */
const SAID: readonly RegExp[] = [
  // vitest, jest
  /\b(?:Test Files\s+|Tests:\s+|Test Suites:\s+)[1-9][0-9]* failed\b/,
  /^(?:Type )?Errors\s+[1-9][0-9]* errors?$|^Vitest caught [1-9]|^● Test suite failed to run/,
  // pytest: a file it could not load, or what a test needs that could not be made
  /^ERROR (?:at |\S+\.py\b)|^!+ .*\b[1-9][0-9]* errors?\b.* !+$|^INTERNALERROR>/,
  // cargo, of the programs of tests that failed
  /^error: (?:[1-9][0-9]* targets? failed:|(?:test|doctest) failed, to rerun pass )/,
  /^(?:FAILURES|ERRORS)!$|^\*\* TEST FAILED \*\*$/,
  // mocha, playwright; dart
  /^[1-9][0-9]* (?:failing|failed|interrupted|did not run)$|^[0-9:]+ \+[0-9]+(?: ~[0-9]+)? -[1-9]/,
];

/** bun's count of what failed is known by the lines beside it alone: `uniq -c` puts a number before any word. */
const BUN = /^ ?[0-9]+ (?:pass|skip|todo)\n(?: ?[0-9]+ (?:skip|todo)\n)* ?[1-9][0-9]* fail$|^ ?[1-9][0-9]* fail\n(?: ?[0-9]+ [a-z][a-z ()]*\n)*(?: ?[0-9]+ expect\(\) calls$|Ran [0-9]+ tests? across )/m;

/** Whether an output shows a test that failed: by its name, or counted in the summary of any runner. */
export function showsFailure(output: string): boolean {
  const plain = output.replace(COLOUR, "");
  return (
    BUN.test(plain) ||
    plain.split("\n").some((raw) => {
      const line = raw.trim();
      return NAMED.test(raw) || SAID.some((r) => r.test(line)) || (COUNTED.test(line) && NOT_PASSED.test(line));
    })
  );
}

/** What an output says of the wait of the `jig verify` in it. */
export interface Wait {
  /** How long it waited in all, as far as that was printed, in milliseconds. */
  readonly ms: number;
  /** The output shows that its checks began. Where it does not, they may have waited for their turn to the end. */
  readonly over: boolean;
}

export function waitOf(output: string): Wait {
  let ms = 0;
  // Of a wait that is not over, how long it was when it last said so.
  let still = 0;
  let waits = false;
  for (const [, word, x, unit] of output.matchAll(/^(?:jig: )?verify: (another run holds |still waiting \(|waited )(?:([0-9]+)([smh]))?/gm)) {
    const said = x === undefined ? 0 : Number(x) * { s: 1000, m: 60_000, h: 3_600_000 }[unit as "s" | "m" | "h"];
    waits = word !== "waited ";
    still = waits ? said : 0;
    if (!waits) ms += said;
  }
  const began = ms > 0 || /^(?:RESULT \S+: |verify: [0-9]+ profiles?, )/m.test(output) || summaryOf(output) !== undefined || showsFailure(output);
  return { ms: ms + still, over: began && !waits };
}

const COLOUR = /\u001b\[[0-9;]*[A-Za-z]/g;

/** What the summaries in an output say together. */
export interface Summary extends Verdict {
  /** Whether the run passed is not known by it: the line for what failed is not there, or it names what only some projects take for a failure. */
  readonly open: boolean;
  /** Tests that were called off before they ended, or were not reached. */
  readonly cancelled: boolean;
}

/**
 * What the output of a run of tests says of its tests; undefined when it says nothing this knows. A command may run tests several
 * times over, one file or package after another: what each says is added up, so that a failure is not hidden by what ran after it.
 */
export function summaryOf(output: string): Summary | undefined {
  let passed = 0;
  let failed = 0;
  let seen = false;
  let cancelled = false;
  let open = false;
  const add = (p: number, f: number): void => {
    seen = true;
    passed += p;
    failed += f;
  };
  // node says each number on a line of its own.
  const lines = { pass: 0, fail: 0 };
  for (const raw of output.replace(COLOUR, "").split("\n")) {
    const line = raw.trim();
    // `jig verify` counts checks, and vitest and jest count files and suites on lines of their own: neither is a number of tests.
    if (line === "" || /^(verify:|Test Files\b|Test Suites:|Snapshots:)/.test(line)) continue;
    let m = /^(?:ℹ|#) (pass|fail|cancelled) ([0-9]+)$/.exec(line);
    if (m !== null) {
      const n = Number(m[2]);
      if (m[1] === "cancelled") cancelled ||= n > 0;
      else if (m[1] === "pass") {
        lines.pass++;
        passed += n;
      } else {
        lines.fail++;
        failed += n;
      }
      continue;
    }
    // phpunit: `OK (12 tests, 30 assertions)`, and `Tests: 12, Assertions: 30, Errors: 1, Failures: 2, Skipped: 1.`
    m = /^OK \(([0-9]+) tests?,/.exec(line);
    if (m !== null) {
      add(Number(m[1]), 0);
      continue;
    }
    m = /^Tests: ([0-9]+), Assertions: /.exec(line);
    if (m !== null) {
      const of = (word: string): number => Number(new RegExp(`\\b${word}: ([0-9]+)`).exec(line)?.[1] ?? 0);
      const bad = of("Errors") + of("Failures");
      add(Math.max(0, Number(m[1]) - bad - of("Skipped") - of("Incomplete") - of("Risky")), bad);
      open ||= of("Risky") + of("Warnings") > 0;
      continue;
    }
    const sum = totals(line);
    if (sum === undefined) continue;
    add(sum.passed, sum.failed);
    open ||= sum.open;
    cancelled ||= sum.cancelled;
  }
  return seen || lines.pass + lines.fail > 0 ? { passed, failed, open: open || lines.pass > lines.fail, cancelled } : undefined;
}

/** One line that counts tests by what came of them, as `118 passed, 2 failed`: only such words may stand there up to the time it took. */
const TOTALS = /^(?:=+ |Tests:?\s+|test result: \w+\. )?(?:[0-9]+ (?:skipped|todos?|pending|incomplete|risky|warnings?|deprecated|notices?|deselected|xfailed|xpassed|rerun|flaky)(?:, | \| ))*[0-9]+ (?:(?:passed|failed)\b|errors? in [0-9])/;

/**
 * The summary line of the runners that name in one line all that did not pass: `Tests:  1 failed, 3 passed (9 assertions)`,
 * `3 passed, 1 error in 0.12s`, `test result: ok. 5 passed; 0 failed; …`.
 */
function totals(line: string): Summary | undefined {
  if (!TOTALS.test(line)) return undefined;
  const of = (words: string): number => Number(new RegExp(`\\b([0-9]+) (?:${words})\\b`).exec(line)?.[1] ?? 0);
  // Playwright's `3 passed (2.1s)` names what failed on a line above it. Pest ends a run red by the settings of the project alone here.
  const open = /^[0-9]+ passed \([0-9.]+(?:ms|s|m|h)\)$/.test(line) || (line.startsWith("Tests:") && of("risky|warnings?") > 0);
  return { passed: of("passed"), failed: of("failed") + of("errors?"), open, cancelled: of("not completed") > 0 };
}
