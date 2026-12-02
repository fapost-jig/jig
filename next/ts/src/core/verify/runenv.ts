// Where a project's checks run (adr-20261001-checks-run-where-the-project-runs): ported from scripts/lib/runenv.sh as far as the
// host goes. The host is decided exactly as bash decides it (`run.exec`, `run.path`, CI, the markers of a shell that is already
// inside the project's environment, the signs of a container that no detector reads, Herd's PATH). An environment the checks
// would run in through a command prefix (a container, a compose service, `run.exec <prefix>`) is not ported: it is refused
// by name, never run on the host. Devilbox is found through `docker`, which the port does not start, so it is not detected.

import type { JigCtx } from "../context.ts";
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

// --- the decision -----------------------------------------------------------------------------

/** What would run the checks elsewhere than on the host, by the name of its detector; undefined when no detector reads the project. */
function detected(ctx: JigCtx): string | undefined {
  const root = ctx.root;
  const file = composeFile(root);
  const data = file !== "" ? composeRead(vfs.readText(`${root}/${file}`) ?? "") : { services: [], mounts: [], unread: [] };
  if (data.mounts.length > 0 && vfs.isFile(`${root}/vendor/bin/sail`)) {
    const svc = dotenv(root, "APP_SERVICE") || "laravel.test";
    if (data.mounts.some((m) => m[0] === svc)) return "Laravel Sail";
  }
  if (vfs.isFile(`${root}/.ddev/config.yaml`)) return "DDEV";
  if (vfs.isFile(`${root}/.lando.yml`)) return "Lando";
  if (vfs.isFile(`${root}/.devcontainer/devcontainer.json`) || vfs.isFile(`${root}/.devcontainer.json`)) return "a devcontainer";
  if (data.unread.length > 0) return undefined;
  if (data.mounts.length > 0) {
    const names = new Set(data.mounts.map((m) => m[0]));
    return names.size === 1 ? "a docker compose service" : undefined;
  }
  return undefined;
}

function notPorted(what: string): string {
  return `the checks of this project would run in ${what}, and the TypeScript jig does not run checks anywhere but on this machine yet; run jig verify with the bash jig, or set run.exec host to run them here`;
}

/**
 * `runenv_resolve` for the host: `run.exec`, then (with `auto`) CI, the markers of a shell inside the project's environment and the
 * detectors; then `run.path`. Where bash would run the checks through a prefix, the refusal says it is not ported.
 */
export function resolveRunEnv(ctx: JigCtx): RunEnv {
  const path = cfg(ctx, ctx.keys, "run.path", "auto");
  let where = "host";
  let herdPath = "";
  const exec = cfg(ctx, ctx.keys, "run.exec", "auto");
  const env = ctx.env;
  if (exec === "host") {
    where = "host (run.exec: host)";
  } else if (exec === "auto") {
    const root = ctx.root;
    if ((env["CI"] ?? "") !== "") {
      where = "host (CI is set)";
    } else if (env["REMOTE_CONTAINERS"] === "true" || env["CODESPACES"] === "true" || env["IS_DDEV_PROJECT"] === "true" || env["LANDO"] === "ON") {
      where = "host (this shell is already inside the project's environment)";
    } else {
      const found = detected(ctx);
      if (found !== undefined) return { where, path: "", refusal: notPorted(found) };
      const s = signs(root);
      if (s !== "") {
        return {
          where,
          path: "",
          refusal: `this project looks like it runs in a container (${s}), and jig does not know how to run its checks there — run the jig-setup skill, or set the command prefix yourself: jig config set run.exec '<prefix>' --local (run.exec host runs them on this machine)`,
        };
      }
      // Devilbox is found through docker, which this port does not start.
      if (path === "auto") {
        herdPath = herd(ctx);
        if (herdPath !== "") where = `host, with ${herdPath} first on PATH (Laravel Herd, detected)`;
      }
    }
  } else {
    return { where, path: "", refusal: notPorted(`the command prefix run.exec names (${exec})`) };
  }
  if (path === "auto") return { where, path: herdPath, refusal: "" };
  if (!path.startsWith("/")) {
    return { where, path: "", refusal: `run.path is ${path}, not an absolute path; set the full path of the folder with jig config set run.path '<dir>' --local` };
  }
  if (!vfs.isDir(path)) {
    return {
      where,
      path: "",
      refusal: `run.path names ${path}, which is not a directory on this machine; fix it with jig config set run.path '<dir>' --local, or remove it with jig config unset run.path --local`,
    };
  }
  return { where: `${where}, with ${path} first on PATH (run.path)`, path, refusal: "" };
}
