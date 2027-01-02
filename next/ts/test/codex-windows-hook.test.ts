// The Windows command of Codex's check-on-edit hook (core/install/hook-entries.ts), run the way Codex runs it: PowerShell
// with `-NoProfile -Command <string>`, or `cmd.exe /C "<string>"` when Codex finds no PowerShell (codex 0.167.0,
// core/src/session/mod.rs and hooks/src/engine/command_runner.rs). The project holds the real scripts/jig-check-hook and a
// stand-in `jig` that records which shell and folder ran it and what it read on stdin. Each scene is a subtest of its own,
// and a failure prints the shell, the status, both streams and the record. The same string runs under `sh` elsewhere.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { HOOK_ENTRIES } from "../src/core/install/hook-entries.ts";
import { commitAll, git, writeFile } from "./kit.ts";
import { repoRoot, tmpDir } from "./helpers.ts";

const GROUP = HOOK_ENTRIES.find((e) => e.runtime === "codex")?.group;
const HOOK = GROUP?.hooks[0] ?? {};
const NOW = String(HOOK["commandWindows"]);
/** The string of releases up to 1.8: the controls show that the scenes catch what was wrong with it. */
const OLD = "bash .ai/scripts/jig-check-hook";

const windows = process.platform === "win32";
/** tools/test.ts drops `CI`, not this one. */
const inCi = (process.env["GITHUB_ACTIONS"] ?? "") !== "";

// Cyrillic in the stream: a shell that re-encoded it would change these bytes.
const PAYLOAD = '{"cwd":".","tool_name":"apply_patch","tool_input":{"command":"*** Update File: папка/файл.ts"}}';
const CONTEXT = '{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"read this"}}';

const STAND_IN = `#!/usr/bin/env bash
d=\${0%/*}
{
  printf 'ostype=%s\\n' "$OSTYPE"
  printf 'uname=%s\\n' "$(uname -s)"
  m=""
  read -r m 2>/dev/null < ./jig-root
  printf 'root=%s\\n' "$m"
} > "$d/record"
cat > "$d/stdin"
if [ "\${JIG_SCENE:-}" = context ]; then printf '%s\\n' '${CONTEXT}'; exit 0; fi
printf 'a finding\\n' >&2
exit 2
`;

interface Roots {
  /** The project's folder and a worktree of it, each with its own `jig-root` marker. */
  readonly main: string;
  readonly worktree: string;
  /** A folder whose `bash.exe` is a program that is not bash (Windows). */
  readonly foreign: string;
}

function build(dir: string): Roots {
  const main = path.join(dir, "jig проект");
  const worktree = path.join(dir, "wt дерево");
  fs.mkdirSync(main);
  git(main, "init", "-q", "-b", "main", ".");
  fs.mkdirSync(path.join(main, ".ai", "scripts"), { recursive: true });
  fs.copyFileSync(path.join(repoRoot, "scripts", "jig-check-hook"), path.join(main, ".ai", "scripts", "jig-check-hook"));
  writeFile(main, ".ai/scripts/jig", STAND_IN);
  writeFile(main, "sub/deeper/keep", "");
  commitAll(main, "init");
  git(main, "worktree", "add", "-q", "-b", "wt", worktree);
  writeFile(main, "jig-root", "main\n");
  writeFile(worktree, "jig-root", "worktree\n");
  return { main, worktree, foreign: path.join(dir, "foreign") };
}

interface Seen {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  /** What the stand-in recorded, per root that has a record; empty when the hook never reached it. */
  readonly records: ReadonlyArray<{ readonly at: string; readonly text: string; readonly stdin: string }>;
  /** Everything above in words, for a failure. */
  readonly report: string;
}

function run(roots: Roots, shell: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, verbatim = false): Seen {
  const all = [roots.main, roots.worktree];
  for (const root of all) {
    for (const name of ["record", "stdin"]) fs.rmSync(path.join(root, ".ai", "scripts", name), { force: true });
  }
  const r = spawnSync(shell, [...args], { cwd, env, input: PAYLOAD, encoding: "utf8", timeout: 60_000, windowsVerbatimArguments: verbatim });
  const records = all.flatMap((at) => {
    const file = path.join(at, ".ai", "scripts", "record");
    if (!fs.existsSync(file)) return [];
    const stdin = path.join(at, ".ai", "scripts", "stdin");
    return [{ at, text: fs.readFileSync(file, "utf8"), stdin: fs.existsSync(stdin) ? fs.readFileSync(stdin, "utf8") : "" }];
  });
  const seen = { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", records };
  const report = JSON.stringify({ shell, args, cwd, PATH: env["PATH"], signal: r.signal, error: r.error?.message, ...seen }, null, 2);
  return { ...seen, report };
}

/** The finding reached the runtime: status 2 and stderr, from the stand-in of `root`, which read the payload as it was sent. */
function assertFinding(seen: Seen, marker: "main" | "worktree", bash: RegExp): void {
  assert.equal(seen.records.length, 1, `the hook did not reach the stand-in\n${seen.report}`);
  const record = seen.records[0]!;
  assert.match(record.text, new RegExp(`^root=${marker}$`, "m"), `the wrong folder\n${seen.report}`);
  assert.match(record.text, bash, `the wrong bash\n${seen.report}`);
  assert.equal(record.stdin, PAYLOAD, `stdin did not arrive as sent\n${seen.report}`);
  assert.equal(seen.status, 2, `the status was lost\n${seen.report}`);
  assert.ok(seen.stderr.includes("a finding"), `stderr was lost\n${seen.report}`);
}

/** The knowledge reached the runtime: status 0 and the JSON on stdout. */
function assertContext(seen: Seen): void {
  assert.equal(seen.status, 0, seen.report);
  assert.equal(seen.stdout.replaceAll("\r", "").trim(), CONTEXT, `stdout did not arrive\n${seen.report}`);
}

/** The environment without git's variables, and on Windows without `MSYSTEM` and with `PATH` as given. */
function hookEnv(extra: Record<string, string>, dirs?: readonly string[]): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    const upper = name.toUpperCase();
    // Windows names are case-insensitive, and CI's job runs under Git Bash, which sets MSYSTEM and a PATH with bash.
    if (upper.startsWith("GIT_") || (dirs !== undefined && (upper === "MSYSTEM" || upper === "PATH"))) continue;
    env[name] = value;
  }
  if (dirs !== undefined) env["PATH"] = dirs.join(path.delimiter);
  return { ...env, ...extra };
}

describe("codex check-on-edit: the Windows command", () => {
  let roots: Roots;
  const dir = tmpDir({ after: (fn) => after(fn) }, "jig-codex-win-");
  before(() => {
    roots = build(dir);
  });

  test("the group Codex hashes for approval: its matcher, command and time limit are those of the former group", () => {
    // `jig upgrade` tells macOS and Linux users their approval stands. If this fails, revisit that sentence
    // (core/install/hooks.ts, codexApproval): Codex hashes the matcher, the platform's command and the time limit.
    assert.deepEqual(
      [GROUP?.matcher, HOOK["type"], HOOK["command"], HOOK["timeout"]],
      ["apply_patch", "command", 'bash "$(git rev-parse --show-toplevel)/.ai/scripts/jig-check-hook"', 60],
      "revisit the approval words of codexApproval (core/install/hooks.ts): approval on macOS and Linux no longer stands",
    );
  });

  describe("under sh (the string is the same on every system)", { skip: windows ? "Windows runs the scenes below" : false }, () => {
    test("from a subfolder of the project: status 2, the finding, the folder and stdin", () => {
      const seen = run(roots, "/bin/sh", ["-c", NOW], path.join(roots.main, "sub", "deeper"), hookEnv({}));
      assertFinding(seen, "main", /^ostype=/m);
    });
    test("from a subfolder of a worktree: the worktree's own hook", () => {
      const seen = run(roots, "/bin/sh", ["-c", NOW], path.join(roots.worktree, "sub", "deeper"), hookEnv({}));
      assertFinding(seen, "worktree", /^ostype=/m);
    });
  });

  describe("on Windows", { skip: windows ? false : "cmd.exe and PowerShell are Windows programs" }, () => {
    const system = process.env["SystemRoot"] ?? "C:\\Windows";
    const system32 = path.join(system, "System32");
    const onPath = (name: string): string | undefined =>
      (process.env["PATH"] ?? "").split(";").filter((d) => d !== "").map((d) => path.join(d, name)).find((f) => fs.existsSync(f));

    /** Git for Windows' folder, the one with `cmd\\git.exe`, found from where git says its programs are. */
    const gitRoot = (): string => {
      const r = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
      assert.equal(r.status, 0, `no git on PATH: ${r.error?.message ?? r.stderr}`);
      for (let at = path.resolve(r.stdout.trim()); at !== path.dirname(at); at = path.dirname(at)) {
        if (fs.existsSync(path.join(at, "cmd", "git.exe"))) return at;
      }
      return assert.fail(`no cmd\\git.exe above ${r.stdout}`);
    };

    const SHELLS = {
      "Windows PowerShell 5.1": () => path.join(system32, "WindowsPowerShell", "v1.0", "powershell.exe"),
      "pwsh": () => onPath("pwsh.exe"),
      "cmd.exe": () => path.join(system32, "cmd.exe"),
    } as const;
    type Shell = keyof typeof SHELLS;

    /** The shell's program; a missing one fails in CI and skips its scene elsewhere. */
    const program = (t: { skip(reason: string): void }, shell: Shell): string | undefined => {
      const found = SHELLS[shell]();
      if (found !== undefined && fs.existsSync(found)) return found;
      assert.ok(!inCi, `${shell} is not on this machine, and CI may skip no scene`);
      t.skip(`${shell} is not on this machine`);
      return undefined;
    };

    /** One run of `command` as Codex starts it in that shell. */
    const codex = (file: string, shell: Shell, command: string, cwd: string, dirs: readonly string[], scene = ""): Seen => {
      const env = hookEnv({ JIG_SCENE: scene }, dirs);
      return shell === "cmd.exe" ? run(roots, file, ["/C", `"${command}"`], cwd, env, true) : run(roots, file, ["-NoProfile", "-Command", command], cwd, env);
    };

    const paths = () => {
      const git = gitRoot();
      const usual = [path.join(git, "cmd"), system32, system];
      return {
        usual,
        gitOnly: [path.join(git, "cmd")],
        withBash: [path.join(git, "bin"), ...usual],
        foreignFirst: [roots.foreign, ...usual],
      };
    };

    /** A small program of Windows under the name `bash.exe`: it runs, and it is no bash. */
    const plantForeignBash = (): void => {
      const fake = path.join(roots.foreign, "bash.exe");
      // Once for the file: Windows may refuse to overwrite a program that has just run.
      if (fs.existsSync(fake)) return;
      fs.mkdirSync(roots.foreign, { recursive: true });
      fs.copyFileSync(path.join(system32, "hostname.exe"), fake);
      const r = spawnSync(fake, [], { encoding: "utf8", timeout: 60_000 });
      assert.equal(r.status, 0, `the stand-in bash.exe does not start: ${r.error?.message ?? r.stderr}`);
    };

    const GIT_BASH = /^uname=(MINGW|MSYS)/m;
    const deeper = (root: string): string => path.join(root, "sub", "deeper");

    for (const shell of ["Windows PowerShell 5.1", "pwsh", "cmd.exe"] as const) {
      test(`${shell}: from the project's folder`, (t) => {
        const file = program(t, shell);
        if (file !== undefined) assertFinding(codex(file, shell, NOW, roots.main, paths().usual), "main", GIT_BASH);
      });
      test(`${shell}: from a subfolder`, (t) => {
        const file = program(t, shell);
        if (file !== undefined) assertFinding(codex(file, shell, NOW, deeper(roots.main), paths().usual), "main", GIT_BASH);
      });
      test(`${shell}: a bash.exe that is not Git's comes first on PATH`, (t) => {
        const file = program(t, shell);
        if (file === undefined) return;
        plantForeignBash();
        assertFinding(codex(file, shell, NOW, deeper(roots.main), paths().foreignFirst), "main", GIT_BASH);
      });
    }

    const five = "Windows PowerShell 5.1";
    test(`${five}: from a subfolder of a worktree`, (t) => {
      const file = program(t, five);
      if (file !== undefined) assertFinding(codex(file, five, NOW, deeper(roots.worktree), paths().usual), "worktree", GIT_BASH);
    });
    test(`${five}: only Git's cmd folder on PATH, no bash anywhere`, (t) => {
      const file = program(t, five);
      if (file !== undefined) assertFinding(codex(file, five, NOW, deeper(roots.main), paths().gitOnly), "main", GIT_BASH);
    });
    test(`${five}: status 0 and the JSON on stdout`, (t) => {
      const file = program(t, five);
      if (file !== undefined) assertContext(codex(file, five, NOW, deeper(roots.main), paths().usual, "context"));
    });
    test("cmd.exe: status 0 and the JSON on stdout", (t) => {
      const file = program(t, "cmd.exe");
      if (file !== undefined) assertContext(codex(file, "cmd.exe", NOW, deeper(roots.main), paths().usual, "context"));
    });

    test("control, the former string: cmd.exe from the project's folder with Git's bash on PATH works", (t) => {
      const file = program(t, "cmd.exe");
      if (file !== undefined) assertFinding(codex(file, "cmd.exe", OLD, roots.main, paths().withBash), "main", GIT_BASH);
    });
    test("control, the former string: from a subfolder it does not reach the hook", (t) => {
      const file = program(t, "cmd.exe");
      if (file === undefined) return;
      const seen = codex(file, "cmd.exe", OLD, deeper(roots.main), paths().withBash);
      assert.notEqual(seen.status, 2, seen.report);
      assert.equal(seen.records.length, 0, seen.report);
    });
    test("control, the former string: another bash.exe takes it", (t) => {
      const file = program(t, "cmd.exe");
      if (file === undefined) return;
      plantForeignBash();
      const seen = codex(file, "cmd.exe", OLD, roots.main, paths().foreignFirst);
      assert.notEqual(seen.status, 2, seen.report);
      assert.equal(seen.records.length, 0, seen.report);
    });
    test(`control, the former string: ${five} loses the status`, (t) => {
      const file = program(t, five);
      if (file === undefined) return;
      const seen = codex(file, five, OLD, roots.main, paths().withBash);
      assert.equal(seen.records.length, 1, `the hook was not reached\n${seen.report}`);
      assert.notEqual(seen.status, 2, seen.report);
    });
  });
});
