// Fixtures of the verify-stack-run, verify-override-run, verify-files and verify-env-record test files (task bash-tests-to-ts-6, moved
// from tests/verify.t.sh at v0.51.2): project profiles written into an installed project, the way the bash tests' `_fixture_*`
// functions wrote them. A profile's verify.sh runs through bash, and the ones that source the profile library read the project's own
// `.ai/scripts/lib/profile.sh`.

import fs from "node:fs";
import path from "node:path";
import { exec, runProfile } from "../src/core/exec.ts";
import type { ProfileScriptFn } from "../src/core/exec.ts";
import type { BusyIo } from "../src/core/verify/busy.ts";
import type { RunEnvIo } from "../src/core/verify/runenv.ts";
import { systemClock } from "../src/core/clock.ts";
import { findScriptsLib, readLocalKeyLists } from "../src/core/storage/framework.ts";
import { cmdVerify } from "../src/core/verify/verify.ts";
import { cleanEnv, packageRoot } from "./helpers.ts";
import { NO_DOCKER_PATH, installedCopy, write } from "./verify-gate-helpers.ts";
import type { RunOpts, Verdict } from "./verify-gate-helpers.ts";
import { gitEnv } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";

/** A copy of a project installed with generic only, built once per process. */
export const genericProject = (t: TestCtx): Promise<string> => installedCopy(t, "verify3-generic", "generic");

/** `printf 'profiles: [generic, ...]\nadapters: [claude, codex]\n' > .ai/config.yaml`. */
export function setProfiles(root: string, ...names: string[]): void {
  write(root, ".ai/config.yaml", `profiles: [${["generic", ...names].join(", ")}]\nadapters: [claude, codex]\n`);
}

const ex = 0o755;

/** `_fixture_cover_profile <name> [<line>...]`: a profile that says which of its checks were covered and passes. */
export function coverProfile(root: string, name: string, ...lines: string[]): void {
  write(root, `.ai/profiles/${name}/profile.yaml`, `name: ${name}\ndescription: fixture profile reporting its covered checks.\n${lines.map((l) => `${l}\n`).join("")}`);
  write(root, `.ai/profiles/${name}/verify.sh`, `#!/usr/bin/env bash\necho "${name}: covered=\${JIG_VERIFY_COVERED-<unset>}"\necho "${name}: own: pass"\nexit 0\n`, ex);
}

/** `_fixture_table_profile <name> [<line>...]`: a verify.sh that asks the library for its `tests` check and runs `echo` with the table's line. */
export function tableProfile(root: string, name: string, ...lines: string[]): void {
  write(root, `.ai/profiles/${name}/profile.yaml`, `name: ${name}\ndescription: fixture profile reading its check table.\n${lines.map((l) => `${l}\n`).join("")}`);
  write(
    root,
    `.ai/profiles/${name}/verify.sh`,
    `#!/usr/bin/env bash
. "$(dirname "$0")/../../scripts/lib/profile.sh"
jp_begin tbl
if [ -n "\${JIG_VERIFY_CHECKS:-}" ]; then echo "checks-file=set"; else echo "checks-file=<unset>"; fi
jp_check_cmd tests "echoer" full echo base || jp_end
jp_run echoer "" "\${JP_CMD[@]}"
jp_end
`,
    ex,
  );
}

/** `_fixture_stack_base <name>`: a project profile that runs, answers a preview and leaves `<name>.ran` behind. */
export function stackBase(root: string, name: string): void {
  write(root, `.ai/profiles/${name}/profile.yaml`, `name: ${name}\nscope: [explain]\n`);
  write(
    root,
    `.ai/profiles/${name}/verify.sh`,
    `#!/usr/bin/env bash
if [ -n "\${JIG_VERIFY_EXPLAIN:-}" ]; then
  echo "PLAN ${name}: tests: full (fixture)"
  exit 0
fi
touch "${name}.ran"
echo "${name}: own: pass"
exit 0
`,
    ex,
  );
}

/** `_fixture_stack_layer <name> <base> [<line>...]`: a pure layer, a profile.yaml and nothing else (replacing one of that name). */
export function stackLayer(root: string, name: string, base: string, ...lines: string[]): void {
  fs.rmSync(path.join(root, ".ai", "profiles", name), { recursive: true, force: true });
  write(root, `.ai/profiles/${name}/profile.yaml`, `name: ${name}\nextends: ${base}\n${lines.map((l) => `${l}\n`).join("")}`);
}

/**
 * `_fixture_override_base <name> [<line>...]`: a profile with a check table of two roles that asks the library for each check's
 * command line and reports it as `<name>: <role>: pass (cmd <words>)` (`PLAN … full (cmd <words>)` under --explain). With
 * BASE_MODE=narrowed in the environment, `tests` asks for its narrowed line, with the selection `s1 s2`.
 */
export function overrideBase(root: string, name: string, ...lines: string[]): void {
  write(
    root,
    `.ai/profiles/${name}/profile.yaml`,
    `name: ${name}\nscope: [explain]\nchecks: [tests, lint]\nchecks.tests.command: run-tests\nchecks.tests.full: --all\nchecks.tests.narrowed: --some {selection}\nchecks.lint.command: lint\n${lines.map((l) => `${l}\n`).join("")}`,
  );
  write(
    root,
    `.ai/profiles/${name}/verify.sh`,
    `#!/usr/bin/env bash
. "$(dirname "$0")/../../scripts/lib/profile.sh"
jp_begin ${name}
for role in tests lint; do
  jp_covered "$role" "$role" && continue
  mode=full
  [ "$role" = tests ] && mode=\${BASE_MODE:-full}
  jp_check_cmd "$role" "$role" "$mode" -- s1 s2 || continue
  if [ -n "\${JIG_VERIFY_EXPLAIN:-}" ]; then
    jp_plan "$role" full "cmd \${JP_CMD[*]}"
  else
    jp_pass "$role" "cmd \${JP_CMD[*]}"
  fi
done
[ -z "\${JIG_VERIFY_EXPLAIN:-}" ] || exit 0
jp_end
`,
    ex,
  );
}

/** The number of lines of `out` that contain `needle` (`grep -c`). */
export const countLines = (out: string, needle: string): number => out.split("\n").filter((l) => l.includes(needle)).length;

export const exists = (root: string, rel: string): boolean => fs.existsSync(path.join(root, rel));

// --- a run whose profiles' own lines are captured -------------------------------------------------------------------------------

/**
 * `jig verify <args>` in-process like `verify()` of verify-gate-helpers, but with the lines of a profile run live (an unscoped run:
 * its verify.sh writes to this process's own stdout) collected into the output, in the order written: the `$OUT` of a bash test.
 * Only the script runner is wrapped: the profile's verify.sh still runs through bash.
 */
export async function verifyAll(
  root: string,
  args: readonly string[],
  opts: RunOpts & { readonly stdin?: string; readonly runEnvIo?: RunEnvIo; readonly busyIo?: BusyIo; readonly runScript?: ProfileScriptFn } = {},
): Promise<Verdict> {
  let out = "";
  let err = "";
  const env = { ...cleanEnv(gitEnv(root)), PWD: root, PATH: [...(opts.bin ?? []), NO_DOCKER_PATH].join(path.delimiter), ...(opts.env ?? {}) };
  // The framework the entry sits in, as `run()` finds it: what tells a stock profile from a project's own.
  const lib = findScriptsLib(path.join(packageRoot, "src", "cli"));
  const keys = readLocalKeyLists(lib === undefined ? "" : `${lib}/config.sh`);
  // What `run()` does with a refusal `cmdVerify` throws: `jig: error: <message>` on stderr, exit 1.
  const code = await cmdVerify({
    ctx: { root, exec, clock: systemClock(env), env, keys, lib },
    args,
    stdin: () => Promise.resolve(opts.stdin ?? ""),
    out: {
      out: (t) => (out += t),
      err: (t) => {
        out += t;
        err += t;
      },
    },
    ...(opts.runEnvIo !== undefined ? { runEnvIo: opts.runEnvIo } : {}),
    ...(opts.busyIo !== undefined ? { busyIo: opts.busyIo } : {}),
    pending: () => Promise.resolve({ code: 0, lines: [] }),
    runScript: async (script, o) => {
      if (opts.runScript !== undefined) return opts.runScript(script, o);
      if (o.mode !== "live") return runProfile(script, o);
      const r = await runProfile(script, { ...o, mode: "merge", onOutput: (c) => (out += c.toString()) });
      return { code: r.code, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
    },
  }).catch((e: unknown) => {
    const line = `jig: error: ${e instanceof Error ? e.message : String(e)}\n`;
    out += line;
    err += line;
    return 1;
  });
  return { code, out, err };
}
