// Where a project's checks run (adr-20261001-checks-run-where-the-project-runs): scripts/lib/runenv.sh. `jig verify` decides once,
// before any profile starts, whether the project's commands run on this machine or through a command prefix that reaches the
// environment the project lives in (`docker compose exec -T -w <dir> <service>`): `run.exec` (`auto`, `host` or the prefix's
// words), the detectors (Laravel Sail, DDEV, Lando, a devcontainer, one compose service, Devilbox, Laravel Herd's PATH), the signs
// of a container no detector reads (a refusal), and `run.path`. A prefix is probed before anything runs through it; the processes
// a run leaves in the environment are found and ended by the run token (adr-20261125-verify-ends-the-processes-it-started).

import type { JigCtx } from "../context.ts";
import { hostName, programOnPath, runInEnvironment, text } from "../exec.ts";
import type { EnvironmentFn, ExecResult } from "../exec.ts";
import { paths } from "../os/paths.ts";
import { cloneRoot } from "../storage/revision.ts";
import { cfg } from "../storage/config.ts";
import { lines } from "../storage/flat.ts";
import { sortBytes } from "../storage/bytes.ts";
import * as vfs from "../storage/verify-files.ts";

/** What `runenv_resolve` decided, for a run on the host. */
export interface RunEnv {
  /** What to tell a person: `host`, `host (CI is set)`, ... */
  readonly where: string;
  /** A directory to put first on PATH (Herd, or `run.path`); "" for none. */
  readonly path: string;
  /** Non-empty: do not run anything, and say this. */
  readonly refusal: string;
}

// --- the compose file ----------------------------------------------------------------

function composeFile(root: string): string {
  for (const f of ["compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"]) {
    if (vfs.isFile(`${root}/${f}`)) return f;
  }
  return "";
}

interface Compose {
  readonly services: string[];
  /** `[service, target]` of every short-syntax volume that mounts the project root. */
  readonly mounts: Array<readonly [string, string]>;
  /** Services with a volume that seems to mount it in a form this reader does not take apart. */
  readonly unread: string[];
}

function strip(s: string): string {
  return s.replace(/^[ \t]+|[ \t]+$/g, "");
}

function unquote(s: string): string {
  let r = strip(s);
  if (/^["']/.test(r)) r = r.slice(1);
  if (/["']$/.test(r)) r = r.slice(0, -1);
  return r;
}

/**
 * `_runenv_compose_read`: what the detectors need from a compose file. A reader of the subset compose files are written in, not a
 * YAML parser: what it cannot read becomes a sign rather than a detection, the cautious side.
 */
export function composeRead(text: string): Compose {
  const services: string[] = [];
  const mounts: Array<readonly [string, string]> = [];
  const unread: string[] = [];
  let insvc = false;
  let svcind = -1;
  let svc = "";
  let keyind = -1;
  let invol = false;
  for (const raw of lines(text)) {
    const full = raw.replace(/\r$/, "");
    if (/^[ \t]*(#|$)/.test(full)) continue;
    const ind = (/^ */.exec(full) as RegExpExecArray)[0].length;
    let line = full.slice(ind);
    if (ind === 0) {
      insvc = /^services:[ \t]*(#.*)?$/.test(line);
      svcind = -1;
      svc = "";
      keyind = -1;
      invol = false;
      continue;
    }
    if (!insvc) continue;
    if (svcind < 0) svcind = ind;
    if (ind < svcind) continue;
    if (ind === svcind) {
      svc = unquote(line.replace(/:.*$/, ""));
      services.push(svc);
      keyind = -1;
      invol = false;
      continue;
    }
    if (keyind < 0) keyind = ind;
    if (ind === keyind && !/^- /.test(line)) {
      invol = /^volumes:/.test(line);
      if (invol && /^volumes:[ \t]*\[/.test(line) && /(["[, ]\.\/?:|PWD)/.test(line)) unread.push(svc);
      continue;
    }
    if (ind < keyind || !invol) continue;
    if (/^- /.test(line)) {
      const v = unquote(line.slice(2));
      const p = v.split(":");
      if ((p[0] === "." || p[0] === "./") && p.length >= 2 && p[1] !== "") {
        mounts.push([svc, p[1] as string]);
        continue;
      }
      if (/PWD/.test(p[0] as string)) {
        unread.push(svc);
        continue;
      }
      line = v;
    }
    line = line.replace(/^- /, "");
    if (/^source:/.test(line)) {
      const v = unquote(line.replace(/^source:/, ""));
      if (v === "." || v === "./" || /PWD/.test(v)) unread.push(svc);
    }
  }
  return { services, mounts, unread };
}

/** `_runenv_dotenv`: the value of `key` in the project's .env, quotes stripped; the last assignment wins. */
function dotenv(root: string, key: string): string {
  const text = vfs.readText(`${root}/.env`);
  if (text === undefined) return "";
  const re = new RegExp(`^[ \\t\\n\\v\\f\\r]*${key}[ \\t\\n\\v\\f\\r]*=[ \\t\\n\\v\\f\\r]*`);
  let last: string | undefined;
  for (const line of lines(text)) {
    const m = re.exec(line);
    if (m !== null) last = line.slice(m[0].length);
  }
  if (last === undefined) return "";
  return last.replaceAll("\r", "").replace(/^["']/, "").replace(/["']$/, "");
}

/** `_runenv_signs`: the reasons to believe the project lives in a container that no detector recognised, joined with `; `. */
function signs(root: string): string {
  let out = "";
  const file = composeFile(root);
  if (file !== "") {
    const data = composeRead(vfs.readText(`${root}/${file}`) ?? "");
    const mounted = sortBytes([...new Set(data.mounts.map((m) => m[0]))]);
    const unread = sortBytes([...new Set(data.unread)]);
    if (mounted.length > 1) out += `; ${mounted.length} services in ${file} mount the project (${mounted.join(",")})`;
    if (unread.length > 0) out += `; ${unread.join(",")} in ${file} mounts the project in a form jig does not read (long syntax, $PWD or a flow list)`;
    const db = dotenv(root, "DB_HOST");
    if (db !== "" && data.services.includes(db)) out += `; .env sets DB_HOST=${db}, a service in ${file}`;
  }
  if (vfs.isDir(`${root}/.devcontainer`) || vfs.isFile(`${root}/.devcontainer.json`)) out += "; a devcontainer is defined";
  if (vfs.isDir(`${root}/.ddev`)) out += "; a DDEV project (.ddev/)";
  return out.startsWith("; ") ? out.slice(2) : out;
}

// --- Herd -----------------------------------------------------------------------------------

/** `_runenv_herd_paths`: the directories in the `paths` array of Valet's config, JSON escapes of `/` and `\` undone. */
function herdPaths(conf: string): string[] {
  const text = (vfs.readText(conf) ?? "").replace(/[\r\n]/g, "");
  const m = /.*"paths"[ \t\n\v\f\r]*:[ \t\n\v\f\r]*\[([^\]]*)\].*/.exec(text);
  if (m === null) return [];
  return (m[1] as string)
    .split(",")
    .map((s) => s.replace(/^[ \t\n\v\f\r]*"/, "").replace(/"[ \t\n\v\f\r]*$/, "").replaceAll("\\/", "/").replaceAll("\\\\", "\\"));
}

/** `_runenv_herd`: Laravel Herd's bin directory when the project (or the main checkout of its clone) is one of Herd's sites; "" otherwise. */
function herd(ctx: JigCtx): string {
  const home = ctx.env["HOME"] ?? "";
  for (const h of [`${home}/Library/Application Support/Herd`, `${home}/.config/herd`]) {
    const bin = `${h}/bin`;
    const conf = `${h}/config/valet/config.json`;
    const hasPhp = ["php", "php.exe", "php.bat"].some((f) => vfs.isFile(`${bin}/${f}`) || vfs.isDir(`${bin}/${f}`) || vfs.isSymlink(`${bin}/${f}`));
    if (!hasPhp) continue;
    if (!vfs.isFile(conf)) continue;
    const roots = [ctx.root, cloneRoot(ctx.root)];
    for (const p of herdPaths(conf)) {
      if (p === "") continue;
      const preal = vfs.physicalDir(p);
      if (preal === undefined) continue;
      for (const root of roots) {
        if (root === "") continue;
        const rreal = vfs.physicalDir(root);
        if (rreal === undefined) continue;
        if (paths.dirname(rreal) === preal) return bin;
        for (const e of vfs.dirEntries(p)) {
          if (e.name.startsWith(".") || e.kind !== "symlink") continue;
          if (vfs.physicalDir(`${p}/${e.name}`) === rreal) return bin;
        }
      }
    }
  }
  return "";
}

// --- containers -------------------------------------------------------------------------------

/** What the decision reaches the machine through: docker's answers, a prefix run, and whether a program is on PATH. */
export interface RunEnvIo {
  readonly exec: JigCtx["exec"];
  readonly environment: EnvironmentFn;
  readonly onPath: (cmd: "docker" | "devcontainer") => boolean;
}

export function realRunEnvIo(ctx: JigCtx): RunEnvIo {
  return { exec: ctx.exec, environment: runInEnvironment, onPath: (cmd) => programOnPath(cmd, ctx.env) };
}

async function docker(io: RunEnvIo, args: readonly string[]): Promise<ExecResult | undefined> {
  try {
    return await io.exec("docker", args);
  } catch {
    return undefined;
  }
}

/** The ids `docker ps <args>` prints, split as a shell splits them; empty when docker does not answer. */
async function dockerIds(io: RunEnvIo, args: readonly string[]): Promise<string[]> {
  const r = await docker(io, ["ps", ...args]);
  if (r === undefined || r.code !== 0) return [];
  return text(r.stdout).split(/[ \t\n]+/).filter((w) => w !== "");
}

/**
 * `_runenv_container <label>`: a running container that carries the label and mounts the project root, as `[name, target]`;
 * undefined when there is none (or docker does not answer).
 */
async function container(io: RunEnvIo, root: string, label: string): Promise<readonly [string, string] | undefined> {
  const here = root;
  const real = vfs.physicalDir(root) ?? here;
  const ids = await dockerIds(io, ["-q", "--filter", `label=${label}`]);
  if (label.startsWith("devcontainer.local_folder=") && real !== here) ids.push(...(await dockerIds(io, ["-q", "--filter", `label=devcontainer.local_folder=${real}`])));
  for (const id of ids) {
    const r = await docker(io, ["inspect", "-f", '{{.Name}}{{"\\n"}}{{range .Mounts}}{{.Source}}{{"\\t"}}{{.Destination}}{{"\\n"}}{{end}}', id]);
    if (r === undefined) continue;
    const ls = lines(text(r.stdout));
    if (ls.length === 0) continue;
    const name = (ls[0] as string).split("\t")[0]?.replace(/^\//, "") ?? "";
    for (const l of ls.slice(1)) {
      const f = l.split("\t");
      if ((f[0] === here || f[0] === real) && (f[1] ?? "") !== "") return [name, f[1] as string];
    }
  }
  return undefined;
}

/** What a detector decided: a prefix, or a refusal, with what to tell a person and how to start the environment. */
interface Placed {
  exec: string;
  where: string;
  up: string;
  refusal: string;
  path: string;
}

/** `_runenv_container_env`: the prefix of the container found by the label, or the refusal of an environment that is not running. */
async function containerEnv(io: RunEnvIo, root: string, what: string, label: string, up: string, d: Placed): Promise<void> {
  const found = await container(io, root, label);
  if (found !== undefined) {
    d.exec = `docker exec -i -w ${found[1]} ${found[0]}`;
    d.where = `${d.exec} (${what}, detected)`;
    d.up = up;
  } else {
    d.where = `${what}, detected`;
    d.refusal = `the environment is not running (${what}: no running container mounts the project); start it with: ${up}`;
  }
}

/** `_runenv_unix_path`: a Windows path (`C:\\Users\\x`) as Git Bash spells it (`/c/Users/x`); anything else unchanged. */
export function unixPath(p: string): string {
  const m = /^([A-Za-z]):[\\/](.*)$/.exec(p);
  if (m === null) return p;
  return `/${(m[1] as string).toLowerCase()}/${(m[2] as string).replaceAll("\\", "/")}`;
}

/**
 * `_runenv_devilbox`: Devilbox's PHP container (the compose service `php`, the data directory bind-mounted at /shared/httpd) whose
 * mount source is the project root or an ancestor of it; stopped containers count too, and one that mounts only the main checkout
 * of this worktree is a refusal. False when there is none, or no docker.
 */
async function devilbox(io: RunEnvIo, ctx: JigCtx, d: Placed): Promise<boolean> {
  if (!io.onPath("docker")) return false;
  const r = await docker(io, ["ps", "-aq", "--filter", "label=com.docker.compose.service=php"]);
  if (r === undefined || r.code !== 0) return false;
  const ids = text(r.stdout).split(/[ \t\n]+/).filter((w) => w !== "");
  if (ids.length === 0) return false;
  const here = ctx.root;
  const real = vfs.physicalDir(ctx.root) ?? here;
  let main = vfs.physicalDir(cloneRoot(ctx.root)) ?? "";
  if (main === real) main = "";
  const rows: string[] = [];
  for (const id of ids) {
    const q = await docker(io, [
      "inspect",
      "-f",
      '{{.Name}}{{"\\t"}}{{.State.Running}}{{"\\t"}}{{index .Config.Labels "com.docker.compose.project.working_dir"}}{{"\\n"}}{{range .Mounts}}M{{"\\t"}}{{.Source}}{{"\\t"}}{{.Destination}}{{"\\n"}}{{end}}{{range .Config.Env}}E{{"\\t"}}{{.}}{{"\\n"}}{{end}}',
      id,
    ]);
    if (q === undefined) continue;
    const ls = lines(text(q.stdout).replaceAll("\r", ""));
    if (ls.length === 0) continue;
    const head = (ls[0] as string).split("\t");
    const name = (head[0] ?? "").replace(/^\//, "");
    const running = head[1] ?? "";
    const wd = head[2] ?? "";
    let user = "";
    let src = "";
    for (const l of ls.slice(1)) {
      const f = l.split("\t");
      if (f[0] === "E" && /^MY_USER=/.test(f[1] ?? "")) user = (f[1] as string).replace(/^MY_USER=/, "");
      if (f[0] === "M" && f[2] === "/shared/httpd") src = f[1] ?? "";
    }
    if (src === "") continue;
    src = src.replace(/^\/host_mnt\//, "/").replace(/^\/run\/desktop\/mnt\/host\//, "/");
    if (src !== "/") src = src.replace(/\/+$/, "");
    let rel = "";
    if (here === src || real === src) rel = ".";
    else if (here.startsWith(`${src}/`)) rel = here.slice(src.length + 1);
    else if (real.startsWith(`${src}/`)) rel = real.slice(src.length + 1);
    else if (main !== "" && (main === src || main.startsWith(`${src}/`))) rel = "!";
    if (rel === "") continue;
    if (user === "") user = "devilbox";
    const state = rel === "!" ? 2 : running === "true" ? 0 : 1;
    rows.push(`${state}\t${name}\t${user}\t${rel}\t${wd}`);
  }
  if (rows.length === 0) return false;
  const found = (sortBytes(rows)[0] as string).split("\t");
  const [state, name, user, rel, wd] = [found[0], found[1] ?? "", found[2] ?? "", found[3] ?? "", found[4] ?? ""];
  const dir = rel === "." ? "/shared/httpd" : `/shared/httpd/${rel}`;
  d.up = wd !== "" ? `cd ${unixPath(wd)} && docker compose up -d` : `docker start ${name}`;
  d.where = "Devilbox, detected";
  if (state === "2") {
    d.refusal = `the environment does not see this checkout (Devilbox, detected): its PHP container ${name} mounts the main checkout's folder but not this worktree's, so its verdict would be about other code; put the worktree under Devilbox's data folder (git.worktree_root), or run jig verify in the main checkout`;
    return true;
  }
  if (/[ \t\n\v\f\r]/.test(dir)) {
    d.refusal = `the project's folder inside Devilbox (${dir}) holds a blank, which a command prefix of plain words cannot reach; rename the folder, or set run.exec host to run the checks on this machine`;
    return true;
  }
  if (state !== "0") {
    d.refusal = `the environment is not running (Devilbox: its PHP container ${name} is stopped); start it with: ${d.up}`;
    return true;
  }
  d.exec = `docker exec -i -u ${user} -w ${dir} ${name}`;
  d.where = `${d.exec} (Devilbox, detected)`;
  return true;
}

// --- the decision -----------------------------------------------------------------------------

/** `_runenv_detect`: the first detector that recognises the project sets the prefix (or a refusal); false when none does. */
async function detect(io: RunEnvIo, ctx: JigCtx, herdOn: boolean, d: Placed): Promise<boolean> {
  const root = ctx.root;
  const file = composeFile(root);
  const data = file !== "" ? composeRead(vfs.readText(`${root}/${file}`) ?? "") : { services: [], mounts: [], unread: [] };
  if (data.mounts.length > 0 && vfs.isFile(`${root}/vendor/bin/sail`)) {
    const svc = dotenv(root, "APP_SERVICE") || "laravel.test";
    const target = data.mounts.find((m) => m[0] === svc)?.[1] ?? "";
    if (target !== "") {
      d.exec = `docker compose exec -T -u sail -w ${target} ${svc}`;
      d.where = `${d.exec} (Laravel Sail, detected)`;
      d.up = "./vendor/bin/sail up -d";
      return true;
    }
  }
  if (vfs.isFile(`${root}/.ddev/config.yaml`)) {
    d.exec = "ddev exec --raw";
    d.where = `${d.exec} (DDEV, detected)`;
    d.up = "ddev start";
    return true;
  }
  if (vfs.isFile(`${root}/.lando.yml`)) {
    await containerEnv(io, root, "Lando", "io.lando.container=TRUE", "lando start", d);
    return true;
  }
  if (vfs.isFile(`${root}/.devcontainer/devcontainer.json`) || vfs.isFile(`${root}/.devcontainer.json`)) {
    if (io.onPath("devcontainer")) {
      d.exec = "devcontainer exec --workspace-folder .";
      d.where = `${d.exec} (devcontainer, detected)`;
      d.up = "devcontainer up --workspace-folder .";
    } else {
      await containerEnv(io, root, "devcontainer", `devcontainer.local_folder=${root}`, "devcontainer up --workspace-folder . (or reopen the folder in the container from your editor)", d);
    }
    return true;
  }
  if (data.unread.length > 0) return false;
  if (data.mounts.length > 0) {
    const names = new Set(data.mounts.map((m) => m[0]));
    if (names.size !== 1) return false;
    const [svc, target] = data.mounts[0] as readonly [string, string];
    d.exec = `docker compose exec -T -w ${target} ${svc}`;
    d.where = `${d.exec} (docker compose service ${svc}, detected)`;
    d.up = "docker compose up -d";
    return true;
  }
  if (signs(root) !== "") return false;
  if (await devilbox(io, ctx, d)) return true;
  if (!herdOn) return false;
  const bin = herd(ctx);
  if (bin === "") return false;
  d.path = bin;
  d.where = `host, with ${bin} first on PATH (Laravel Herd, detected)`;
  return true;
}

/** The words of a prefix as `read -r -a` splits its first line: on blanks, nothing quoted, nothing expanded. */
export function prefixWords(exec: string): string[] {
  const first = exec.split("\n")[0] ?? "";
  return first.split(/[ \t]+/).filter((w) => w !== "");
}

/** The last line of an error output that is not blank, as `sed '/^[[:space:]]*$/d' | sed -n '$p'` finds it. */
function lastLine(s: string): string {
  const ls = lines(s).filter((l) => !/^[ \t\n\v\f\r]*$/.test(l));
  return ls.length === 0 ? "" : (ls[ls.length - 1] as string);
}

/** A prefix run in the project's directory with nothing on stdin; a program that cannot be started answers as a shell does: 127. */
async function throughPrefix(io: RunEnvIo, root: string, exec: string, args: readonly string[]): Promise<ExecResult> {
  const words = prefixWords(exec);
  try {
    return await io.environment(words, args, { cwd: root, input: "" });
  } catch {
    return { code: 127, stdout: Buffer.alloc(0), stderr: Buffer.from(`${words[0] ?? ""}: command not found\n`) };
  }
}

/** `_runenv_probe`: the environment answers and shows this checkout; otherwise the refusal. */
async function probe(io: RunEnvIo, ctx: JigCtx, d: Placed): Promise<void> {
  const r = await throughPrefix(io, ctx.root, d.exec, ["sh", "-c", "cat .git 2>/dev/null; exit 0"]);
  if (r.code !== 0) {
    const last = lastLine(text(r.stderr));
    d.refusal = `the environment is not running (${d.where})${last !== "" ? `: ${last}` : ""}`;
    d.refusal += d.up !== "" ? `; start it with: ${d.up}` : "; start it, then run jig verify again";
    return;
  }
  const own = `${ctx.root}/.git`;
  if (vfs.isFile(own)) {
    const mine = (vfs.readText(own) ?? "").replaceAll("\r", "").replace(/\n+$/, "");
    const out = text(r.stdout).replaceAll("\r", "").replace(/\n+$/, "");
    if (out !== mine) {
      d.refusal = `the environment does not see this checkout (${d.where}): it mounts another copy of the project, so its verdict would be about other code; give this worktree an environment of its own, or run jig verify in the checkout the environment mounts`;
    }
  }
}

/** What `runenv_resolve` decided. */
export interface RunEnv {
  /** The prefix the checks run through (`JIG_RUN_EXEC`); "" for the host. */
  readonly exec: string;
  /** What to tell a person: `host`, `host (CI is set)`, `<prefix> (DDEV, detected)`, ... */
  readonly where: string;
  /** A directory to put first on PATH (Herd, or `run.path`); "" for none. */
  readonly path: string;
  /** Non-empty: do not run anything, and say this. */
  readonly refusal: string;
}

/** `_runenv_place`: the host, a prefix, or a refusal, from `run.exec` and the detectors; a prefix is probed. */
async function place(io: RunEnvIo, ctx: JigCtx, herdOn: boolean): Promise<Placed> {
  const d: Placed = { exec: "", where: "host", up: "", refusal: "", path: "" };
  const value = cfg(ctx, ctx.keys, "run.exec", "auto");
  const env = ctx.env;
  if (value === "host") {
    d.where = "host (run.exec: host)";
    return d;
  }
  if (value === "auto") {
    if ((env["CI"] ?? "") !== "") {
      d.where = "host (CI is set)";
      return d;
    }
    if (env["REMOTE_CONTAINERS"] === "true" || env["CODESPACES"] === "true" || env["IS_DDEV_PROJECT"] === "true" || env["LANDO"] === "ON") {
      d.where = "host (this shell is already inside the project's environment)";
      return d;
    }
    if (!(await detect(io, ctx, herdOn, d))) {
      const s = signs(ctx.root);
      if (s !== "") {
        d.refusal = `this project looks like it runs in a container (${s}), and jig does not know how to run its checks there — run the jig-setup skill, or set the command prefix yourself: jig config set run.exec '<prefix>' --local (run.exec host runs them on this machine)`;
      }
      return d;
    }
    if (d.refusal !== "" || d.exec === "") return d;
  } else {
    d.exec = value;
    d.where = `${value} (run.exec)`;
  }
  await probe(io, ctx, d);
  return d;
}

/** `runenv_resolve`: where the project's checks run, decided once for every profile. */
export async function resolveRunEnv(ctx: JigCtx, io: RunEnvIo = realRunEnvIo(ctx)): Promise<RunEnv> {
  const path = cfg(ctx, ctx.keys, "run.path", "auto");
  const d = await place(io, ctx, path === "auto");
  if (d.refusal !== "" || d.exec !== "" || path === "auto") return { exec: d.exec, where: d.where, path: d.exec === "" ? d.path : "", refusal: d.refusal };
  const p = unixPath(path);
  if (!p.startsWith("/")) {
    return { exec: "", where: d.where, path: "", refusal: `run.path is ${p}, not an absolute path; set the full path of the folder with jig config set run.path '<dir>' --local` };
  }
  // The directory is asked as this machine spells it: Node reads Git Bash's `/c/...` as `\c\...` of the current drive.
  if (!vfs.isDir(paths.fromOs(p))) {
    return {
      exec: "",
      where: d.where,
      path: "",
      refusal: `run.path names ${p}, which is not a directory on this machine; fix it with jig config set run.path '<dir>' --local, or remove it with jig config unset run.path --local`,
    };
  }
  return { exec: "", where: `${d.where}, with ${p} first on PATH (run.path)`, path: p, refusal: "" };
}

/**
 * `runenv_shared_key`: the name of the container the checks run in when it can be shared between projects, else "". Only a
 * `docker exec` prefix names a container by itself: the first word after its options, quotes stripped.
 */
export function sharedKey(exec: string): string {
  let rest: string;
  if (exec.startsWith("docker exec ")) rest = exec.slice("docker exec ".length);
  else if (exec.startsWith("docker container exec ")) rest = exec.slice("docker container exec ".length);
  else return "";
  let skip = false;
  for (const word of rest.split(/[ \t\n]+/).filter((w) => w !== "")) {
    if (skip) {
      skip = false;
      continue;
    }
    if (["-e", "-u", "-w", "--env", "--user", "--workdir", "--env-file", "--detach-keys"].includes(word)) {
      skip = true;
      continue;
    }
    if (word.startsWith("--") || word.includes("=")) continue;
    if (word.startsWith("-")) {
      // In a group of short flags the first value-taking letter takes the rest of the word, or the next word when it is the last.
      const group = word.slice(1);
      const i = group.search(/[euw]/);
      if ((i < 0 ? group : group.slice(0, i)) === group.slice(0, -1)) skip = true;
      continue;
    }
    const w = word.replace(/^'/, "").replace(/^"/, "").replace(/'$/, "").replace(/"$/, "");
    return w;
  }
  return "";
}

// --- processes a run leaves in the environment -------------------------------------------------

/** `_verify_run_host_v`: this machine's name for a run token, letters, digits and dots; `JIG_VERIFY_RUN_HOST` is a test seam. */
export function runHost(ctx: JigCtx): string {
  let h = ctx.env["JIG_VERIFY_RUN_HOST"] ?? "";
  if (h === "") h = hostName();
  h = h.replace(/[^A-Za-z0-9.]/g, "");
  return h === "" ? "host" : h;
}

/** A new run's token, `<host>-<pid>-<digits>`: what the sweep looks for, and what a later run judges the leftovers by. */
export function runToken(ctx: JigCtx, pid: number): string {
  return `${runHost(ctx)}-${pid}-${Math.floor(Math.random() * 32768)}${Math.floor(Math.random() * 32768)}`;
}

/**
 * `_runenv_sweep_script`: the POSIX sh program the helpers run in the environment. `end` mode asks with TERM, waits out the
 * grace, sends KILL to what is left, then waits up to about a second for the KILL to take (kill returns when the signal is
 * queued, not when the process has exited) before it counts what is gone. A process whose state cannot be read counts as gone.
 */
export const SWEEP_SCRIPT = `mode=$1; tok=$2; grace=\${3:-5}
me=$$
case $mode in
  list)
    for f in /proc/[0-9]*/environ; do
      tr '\\0' '\\n' 2>/dev/null < "$f" | grep '^JIG_VERIFY_RUN=[A-Za-z0-9.][A-Za-z0-9.]*-[0-9][0-9]*-[0-9][0-9]*$'
    done | sed 's/^JIG_VERIFY_RUN=//' | sort -u
    exit 0 ;;
  end) ;;
  *) exit 2 ;;
esac
alive() {
  [ -d "/proc/$1" ] || return 1
  st=$(sed -n 's/^State:[[:space:]]*//p' "/proc/$1/status" 2>/dev/null)
  case $st in
    ""|Z*|X*) return 1 ;;
  esac
  return 0
}
want="JIG_VERIFY_RUN=$tok"
pids=
for d in /proc/[0-9]*; do
  p=\${d#/proc/}
  [ "$p" != "$me" ] || continue
  tr '\\0' '\\n' 2>/dev/null < "$d/environ" | grep -Fx -- "$want" >/dev/null || continue
  pids="$pids $p"
done
[ -n "$pids" ] || { echo 0; exit 0; }
for p in $pids; do kill -TERM "$p" 2>/dev/null; done
step=0.2; n=$((grace * 5)); n_kill=5
sleep 0.2 2>/dev/null || { step=1; n=$grace; n_kill=1; }
i=0
while [ "$i" -lt "$n" ]; do
  left=
  for p in $pids; do alive "$p" && left="$left $p"; done
  [ -n "$left" ] || break
  sleep "$step"
  i=$((i + 1))
done
for p in $pids; do alive "$p" && kill -KILL "$p" 2>/dev/null; done
i=0
while [ "$i" -lt "$n_kill" ]; do
  left=
  for p in $pids; do alive "$p" && left="$left $p"; done
  [ -n "$left" ] || break
  sleep "$step"
  i=$((i + 1))
done
gone=0
for p in $pids; do alive "$p" || gone=$((gone + 1)); done
echo "$gone"`;

/** The sweep, run through the environment's prefix: one per run says it could not, and nothing here fails `jig verify`. */
export class Sweeper {
  private warned = false;
  private readonly io: RunEnvIo;
  private readonly ctx: JigCtx;
  private readonly env: RunEnv;
  private readonly say: (line: string) => void;
  constructor(io: RunEnvIo, ctx: JigCtx, env: RunEnv, say: (line: string) => void) {
    this.io = io;
    this.ctx = ctx;
    this.env = env;
    this.say = say;
  }

  private async sweep(mode: string, tok: string, grace: string): Promise<string | undefined> {
    const r = await throughPrefix(this.io, this.ctx.root, this.env.exec, ["sh", "-c", SWEEP_SCRIPT, "sh", mode, tok, grace]);
    if (r.code !== 0) {
      if (!this.warned) {
        this.warned = true;
        const last = lastLine(text(r.stderr));
        this.say(`verify: could not check ${this.env.where} for leftover processes: ${last !== "" ? last : `exit ${r.code}`}`);
      }
      return undefined;
    }
    return text(r.stdout).replace(/\n+$/, "");
  }

  /** `runenv_end_token_v`: end the processes that carry the token; how many are gone, undefined when it could not ask. */
  async end(tok: string, grace = "2"): Promise<number | undefined> {
    const out = await this.sweep("end", tok, grace);
    if (out === undefined) return undefined;
    return /^[0-9]+$/.test(out) ? Number(out) : 0;
  }

  /** `runenv_list_tokens_v`: the distinct run tokens of processes in the environment; undefined when it could not ask. */
  async list(): Promise<string[] | undefined> {
    const out = await this.sweep("list", "", "5");
    if (out === undefined) return undefined;
    return lines(out).filter((l) => l !== "");
  }
}
