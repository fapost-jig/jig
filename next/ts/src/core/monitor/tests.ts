// Whether a command an agent ran is a run of tests, and what its output says came of it. A command that only reads, lists or
// mentions tests is not one: the program in command position decides, never a word somewhere in the text.

import { bare, isShell, programName, shellCommands } from "./commands.ts";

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
  /** The command is one run of tests and nothing else, so its exit status is theirs. */
  readonly tells: boolean;
}

/** Whether the text of a command runs tests, and whether `jig verify` is what runs them. */
export function testsRunBy(command: string): TestsRun {
  const found = shellCommands(command).map((c) => runs(bare(c), 0));
  const all = together(found);
  return { test: all !== false, verify: all === "beside" ? "beside" : all === "verify" && "alone", tells: alone(command) && (found.at(-1) ?? false) !== false };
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

/** What the command of these words runs of tests. */
function runs(words: readonly string[], depth: number): Runs {
  const first = words[0];
  if (first === undefined || depth > 4 || words.some((w) => ASKS.test(w))) return false;
  const rest = words.slice(1);
  const name = programName(first);
  if (isShell(name)) {
    const c = rest.findIndex((w) => /^-[a-z]*c$/.test(w));
    if (c >= 0) return together(shellCommands(rest[c + 1] ?? "").map((x) => runs(bare(x), depth + 1)));
    const script = rest.findIndex((w) => !w.startsWith("-"));
    return script >= 0 && runs(rest.slice(script), depth + 1);
  }
  const inside = inContainer(name, rest);
  if (inside !== undefined) return runs(bare(inside), depth + 1);
  if (name === "npx" || name === "bunx" || name === "uv" || name === "poetry" || name === "pipenv" || name === "bundle" || name === "sail") {
    const i = rest.findIndex((w) => !w.startsWith("-") && w !== "run" && w !== "exec");
    return i >= 0 && (runs(rest.slice(i), depth + 1) || (name === "sail" && rest[i] === "test"));
  }
  const plain = rest.filter((w) => !w.startsWith("-"));
  if (name === "php" || name === "node" || name === "ruby" || /^python[0-9.]*$/.test(name)) {
    if (name === "node" && rest.includes("--test")) return true;
    if (name.startsWith("python") && rest[0] === "-m") return rest[1] === "pytest" || rest[1] === "unittest";
    const script = rest.findIndex((w) => !w.startsWith("-"));
    return script >= 0 && (isTestScript(rest[script] as string) || runs(rest.slice(script), depth + 1));
  }
  if (name === "jig") return plain[0] === "verify" && "verify";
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

/**
 * Whether an output shows a test that failed: named as the runners do at the start of a line, what `grep -n`, `uniq -c` or a frame
 * put before it aside, or counted in a summary that has other words before it. The `✖ 3 problems` of a linter is not one.
 */
export const showsFailure = (output: string): boolean => /^[\s|]*(?:[0-9]+[:-]?\s*)?(?:✖(?! [0-9]+ problems?\b)|⨯|FAILED\s|FAIL\s|--- FAIL:)|\bTests:\s+[1-9][0-9]* failed\b/m.test(output.replace(COLOUR, ""));

const COLOUR = /\u001b\[[0-9;]*[A-Za-z]/g;

/**
 * What the output of a run of tests says of its tests; undefined when it says nothing this knows. A command may run tests several
 * times over, one file or package after another: what each says is added up, so that a failure is not hidden by what ran after it.
 */
export function verdictOf(output: string): Verdict | undefined {
  let seen = false;
  let passed = 0;
  let failed = 0;
  const add = (p: number, f: number): void => {
    seen = true;
    passed += p;
    failed += f;
  };
  for (const raw of output.replace(COLOUR, "").split("\n")) {
    const line = raw.trim();
    // `jig verify` counts checks, and vitest and jest count files and suites on lines of their own: neither is a number of tests.
    if (line === "" || /^(verify:|Test Files\b|Test Suites:|Snapshots:)/.test(line)) continue;
    let m = /^(?:ℹ|#) (pass|fail) ([0-9]+)$/.exec(line);
    if (m !== null) {
      if (m[1] === "pass") add(Number(m[2]), 0);
      else add(0, Number(m[2]));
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
      continue;
    }
    // A summary line of any other: `118 passed, 2 failed`, `Tests:  1 failed, 3 passed (9 assertions)`, `3 passed in 0.12s`,
    // `test result: ok. 5 passed; 0 failed; …`. The number of passed or failed tests must be all but the first thing it says: only
    // the tests that did not run may come before it.
    if (!/^(?:=+ |Tests:?\s+|test result: \w+\. )?(?:[0-9]+ (?:skipped|todo|pending|incomplete|risky|warnings?), )*[0-9]+ (?:passed|failed)\b/.test(line)) continue;
    const p = /\b([0-9]+) passed\b/.exec(line);
    const f = /\b([0-9]+) failed\b/.exec(line);
    add(p === null ? 0 : Number(p[1]), f === null ? 0 : Number(f[1]));
  }
  return seen ? { passed, failed } : undefined;
}
