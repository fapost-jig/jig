// A `docker` for the tests of the edit hook in an environment: it runs the words after the container on this machine, in the
// folder the "container" mounts, and writes down what it was asked. No test of them reaches the machine's own docker: this
// one is first on the PATH the hook is given.

import fs from "node:fs";
import { paths } from "../src/core/os/paths.ts";
import { tmpDir } from "./helpers.ts";
import { project } from "./editcheck-helpers.ts";
import type { Proj } from "./editcheck-helpers.ts";

const PREFIX = "docker compose exec -T app";
export const WARNING = 'WARN[0000] compose.yaml: the attribute `version` is obsolete';

export interface Fake {
  readonly p: Proj;
  /** The folder the container mounts (the project's root until changed). */
  mount(dir: string): void;
  /** The container stops running. */
  stop(): void;
  /** One line per call: `probe`, `check <token>`, `sweep <mode> <token>`. */
  log(): string[];
}

/** A project whose checks run through `docker compose exec -T app`, with the fake docker. */
export function inContainer(t: Parameters<typeof tmpDir>[0]): Fake {
  const here = paths.fromOs(tmpDir(t, "jig-fake-docker-"));
  const p = project(t, `git.base_branch: main\nrun.exec: ${PREFIX}\n`, { PATH: `${paths.toOs(here)}:${process.env["PATH"] ?? ""}` });
  const mount = (dir: string): void => fs.writeFileSync(`${here}/mount`, dir);
  mount(p.root);
  fs.writeFileSync(
    `${here}/docker`,
    `#!/bin/sh
here='${here}'
[ "$1 $2 $3 $4" = 'compose exec -T app' ] || { echo "unexpected: $*" >> "$here/log"; exit 2; }
shift 4
if [ "$4 $5" = 'sh end' ] || [ "$4 $5" = 'sh list' ]; then echo "sweep $5 $6" >> "$here/log"; echo 0; exit 0; fi
kind=probe
for a in "$@"; do case $a in JIG_VERIFY_RUN=*) kind="check \${a#*=}" ;; esac; done
echo "$kind" >> "$here/log"
[ ! -f "$here/stopped" ] || { echo 'Error response from daemon: container is not running' >&2; exit 1; }
echo '${WARNING}' >&2
cd "$(cat "$here/mount")" || exit 126
command -v sha256sum >/dev/null 2>&1 || { printf '#!/bin/sh\\nexec shasum -a 256 "$@"\\n' > "$here/sha256sum"; chmod +x "$here/sha256sum"; }
"$@" 2>"$here/err.$$"
c=$?
cat "$here/err.$$" >&2
exit $c
`,
  );
  fs.chmodSync(`${here}/docker`, 0o755);
  return {
    p,
    mount,
    stop: () => fs.writeFileSync(`${here}/stopped`, ""),
    log: () => (fs.existsSync(`${here}/log`) ? fs.readFileSync(`${here}/log`, "utf8").split("\n").filter((l) => l !== "") : []),
  };
}

/** A package with a fake eslint that reports on stderr, and one source file. */
export function eslint(t: Parameters<typeof inContainer>[0]): { f: Fake; file: string } {
  const f = inContainer(t);
  f.p.put("pkg/package.json", "{}\n");
  f.p.put("pkg/eslint.config.js", "");
  f.p.tool("pkg/node_modules/.bin/eslint", "echo '1:7 no-unused-vars' >&2\nexit 1");
  return { f, file: f.p.put("pkg/src/a.ts", "export const a = 1;\n") };
}

/** Another copy of the project, as a container that mounts another folder sees it. */
export function copyOf(t: Parameters<typeof inContainer>[0], f: Fake): string {
  const other = paths.fromOs(tmpDir(t, "jig-mount-"));
  fs.cpSync(f.p.root, other, { recursive: true, filter: (src) => !src.endsWith(".git") });
  return other;
}
