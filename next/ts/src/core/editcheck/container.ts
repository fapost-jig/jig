// The edit hook in the project's environment (core/editcheck/hook.ts), as functions of data: which prefix may be started
// at an edit, what is run behind it, and what its output says.
//
// An edit never starts an environment, so only a prefix whose shape cannot start one is run: `docker exec`,
// `docker container exec` and `docker compose … exec`, with options this file knows and no word after the container's name.
// `ddev exec` starts a stopped project, and a wrapper script may do anything: both stay silent.
//
// The status of the client is never read: a stopped container answers 1, which a linter answers for a finding. The tool
// runs inside a `sh` script that writes a begin marker, compares the sha256 of the edited files, runs the tool and writes an
// end marker with its status; only what is between the markers counts.

/** The flags of `exec` that take no value, the short letters as they group, and the options that take one. */
interface ExecFlags {
  readonly flags: readonly string[];
  readonly letters: string;
  readonly valued: readonly string[];
}

const DOCKER_EXEC: ExecFlags = { flags: ["--interactive", "--tty"], letters: "it", valued: ["-e", "-u", "-w", "--env", "--user", "--workdir", "--env-file", "--detach-keys"] };
const COMPOSE_EXEC: ExecFlags = { flags: ["--interactive", "--tty", "--no-tty", "--no-TTY"], letters: "itT", valued: [...DOCKER_EXEC.valued, "--index"] };

/** The options of `docker compose` before its `exec`, each with a value. */
const COMPOSE_OPTIONS = ["-f", "--file", "-p", "--project-name", "--project-directory", "--env-file", "--profile"];

/** Whether the words after `exec` are known options and then the name of the container or service, nothing more. */
function namesOnly(words: readonly string[], known: ExecFlags): boolean {
  let i = 0;
  while (i < words.length) {
    const word = words[i] as string;
    if (!word.startsWith("-")) return i === words.length - 1;
    const equals = word.indexOf("=");
    if (word.startsWith("--") && equals > 0) {
      if (!known.valued.includes(word.slice(0, equals))) return false;
    } else if (known.valued.includes(word)) {
      i++;
    } else if (!known.flags.includes(word)) {
      // A group of short flags: the first letter that takes a value takes the rest of the word, or the next word.
      if (word.startsWith("--") || word === "-") return false;
      for (let j = 1; j < word.length; j++) {
        const letter = word[j] as string;
        if (known.valued.includes(`-${letter}`)) {
          if (j === word.length - 1) i++;
          break;
        }
        if (!known.letters.includes(letter)) return false;
      }
    }
    i++;
  }
  return false;
}

/** Whether running a command behind the prefix `words` can start nothing: the only shapes an edit may run. */
export function startsNothing(words: readonly string[]): boolean {
  if (words[0] !== "docker") return false;
  if (words[1] === "exec") return namesOnly(words.slice(2), DOCKER_EXEC);
  if (words[1] === "container") return words[2] === "exec" && namesOnly(words.slice(3), DOCKER_EXEC);
  if (words[1] !== "compose") return false;
  let i = 2;
  while (i < words.length && words[i] !== "exec") {
    const word = words[i] as string;
    const equals = word.indexOf("=");
    if (word.startsWith("--") && equals > 0 && COMPOSE_OPTIONS.includes(word.slice(0, equals))) i += 1;
    else if (COMPOSE_OPTIONS.includes(word)) i += 2;
    else return false;
  }
  return words[i] === "exec" && namesOnly(words.slice(i + 1), COMPOSE_EXEC);
}

/**
 * A prefix `startsNothing` accepts, as the agent is shown it: the command and the container's or service's name. Its options
 * are left out, since the value of an `-e` may be a secret.
 */
export function shownPrefix(words: readonly string[]): string {
  return `docker ${words[1] === "compose" ? "compose " : ""}exec ${words.at(-1) as string}`;
}

/**
 * What runs in the environment, in POSIX sh, needing only `sh`, `env` and `sha256sum`. Its words: the token, the check's
 * folder, the number of files and each as `<sha256> <path>` from the project's folder, the number of candidates for the tool
 * and each, then the tool's arguments. A file that differs, or no `sha256sum`, is status 125. Of several candidates the
 * first that answers `--version` runs, as `jig verify` picks a virtualenv's tool.
 */
export const GUARD_SCRIPT = `t=$1; dir=$2; n=$3; shift 3
printf '\\njig-begin %s %s\\n' "$t" "$(pwd)"
finish() { printf '\\njig-end %s %s\\n' "$t" "$1"; exit 0; }
while [ "$n" -gt 0 ]; do
  sum=$(sha256sum < "$2" 2>/dev/null) || finish 125
  [ "\${sum%% *}" = "$1" ] || finish 125
  shift 2; n=$((n - 1))
done
cd -- "./$dir" 2>/dev/null || finish 125
k=$1; shift
tool=$1
if [ "$k" -gt 1 ]; then
  tool=
  while [ "$k" -gt 0 ]; do
    if [ -z "$tool" ] && "$1" --version >/dev/null 2>&1; then tool=$1; fi
    shift; k=$((k - 1))
  done
  [ -n "$tool" ] || finish 127
else
  shift
fi
"$tool" "$@" 2>&1
finish $?`;

/** What one guarded run is given. */
export interface GuardSpec {
  /** The run's token, `JIG_VERIFY_RUN`: what the sweep ends, and what tells this run's markers from text. */
  readonly token: string;
  /** The check's folder from the project's, `.` for the project's own. */
  readonly dir: string;
  /** `[sha256, path from the project's folder]` of every edited file. */
  readonly files: ReadonlyArray<readonly [string, string]>;
  /** The candidates for the tool, from the check's folder or on the environment's PATH. */
  readonly tools: readonly string[];
  readonly args: readonly string[];
}

/** The words after the prefix. Everything the tool's tree is told travels in its environment, through `env`. */
export function guardArgs(spec: GuardSpec): string[] {
  return [
    "env", "NO_COLOR=1", "FORCE_COLOR=0", `JIG_VERIFY_RUN=${spec.token}`,
    "sh", "-c", GUARD_SCRIPT, "sh", spec.token, spec.dir,
    String(spec.files.length), ...spec.files.flat(),
    String(spec.tools.length), ...spec.tools,
    ...spec.args,
  ];
}

/** The markers found: none, a begin with no end, or both with the status and the text between. `cwd` is the project's folder there. */
export type Reading =
  | { readonly kind: "none" }
  | { readonly kind: "cut" }
  | { readonly kind: "ended"; readonly cwd: string; readonly code: number; readonly text: string };

export function readGuarded(output: string, token: string): Reading {
  const lines = output.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
  const opening = `jig-begin ${token} `;
  const closing = `jig-end ${token} `;
  const begin = lines.findIndex((l) => l.startsWith(opening));
  if (begin < 0) return { kind: "none" };
  const end = lines.findLastIndex((l) => l.startsWith(closing));
  const code = Number((lines[end] ?? "").slice(closing.length));
  if (end <= begin || !Number.isInteger(code)) return { kind: "cut" };
  const body = lines.slice(begin + 1, end);
  // The end marker starts with a newline of its own, for a tool that ends without one.
  if (body.at(-1) === "") body.pop();
  return { kind: "ended", cwd: (lines[begin] as string).slice(opening.length), code, text: body.join("\n") };
}

/**
 * What a run came to. `slow`: stopped at the limit with the check begun. `unanswered`: it never began, limit or not, so the
 * environment did not answer. `cut`: begun, not ended and not stopped by us, the container went from under it.
 */
export type Outcome =
  | { readonly kind: "slow" | "unanswered" | "cut" }
  | { readonly kind: "answered"; readonly cwd: string; readonly code: number; readonly text: string };

export function outcomeOf(code: number | "timeout", output: string, token: string): Outcome {
  const read = readGuarded(output, token);
  if (read.kind === "none") return { kind: "unanswered" };
  if (code === "timeout") return { kind: "slow" };
  if (read.kind === "cut") return { kind: "cut" };
  return { kind: "answered", cwd: read.cwd, code: read.code, text: read.text };
}
