// Where `jig gh` finds the repository it speaks of: the origin URL, read into a host and an `owner/repo`
// (_jig_gh_origin, _jig_forge_by_name, _jig_ssh_alias_hostname in scripts/lib/common.sh).

import type { Ctx } from "../context.ts";
import { git, programOnPath, text } from "../exec.ts";

export interface GhOrigin {
  readonly url: string;
  readonly host: string;
  readonly slug: string;
}

/** `_jig_forge_by_name`, as far as a GitHub question needs it: whether the name says GitHub. */
export function namesGithub(name: string): boolean {
  return name.includes("github.com");
}

/** `${s#*sep}`: s without its shortest prefix ending in sep; s itself when sep is not in it. */
function afterFirst(s: string, sep: string): string {
  const i = s.indexOf(sep);
  return i < 0 ? s : s.slice(i + sep.length);
}

/** `${s%%sep*}`: s up to its first sep. */
function beforeFirst(s: string, sep: string): string {
  const i = s.indexOf(sep);
  return i < 0 ? s : s.slice(0, i);
}

/**
 * `_jig_ssh_alias_hostname`: the host an SSH remote really reaches, as `ssh -G` resolves it from the user's ssh
 * config (it opens no connection); "" for a URL that is not SSH, or when ssh is missing or answers nothing.
 */
export async function sshAliasHostname(ctx: Pick<Ctx, "exec" | "env">, url: string): Promise<string> {
  let host: string;
  if (url.startsWith("ssh://")) {
    host = beforeFirst(url.slice("ssh://".length), "/");
    host = beforeFirst(afterFirst(host, "@"), ":");
  } else if (url.includes("://")) {
    return "";
  } else if (url.includes(":")) {
    // scp form, [user@]host:path. A path with a slash before the first colon is a local path, not a host.
    host = beforeFirst(url, ":");
    if (host.includes("/")) return "";
    host = afterFirst(host, "@");
  } else {
    return "";
  }
  if (host === "" || !programOnPath("ssh", ctx.env)) return "";
  try {
    const r = await ctx.exec("ssh", ["-G", host], { input: "" });
    const line = text(r.stdout)
      .split("\n")
      .filter((l) => l.startsWith("hostname "))
      .map((l) => l.slice("hostname ".length));
    return line.join("\n");
  } catch {
    return "";
  }
}

/**
 * `_jig_gh_origin`: the host and repository of the origin URL — https, ssh:// or scp form, `.git` or not. A host
 * that does not name GitHub is taken for an SSH alias and resolved; `ssh.github.com`, GitHub's SSH endpoint on port
 * 443, is github.com. Undefined when origin is missing or names no repository.
 */
export async function ghOrigin(ctx: Pick<Ctx, "exec" | "env">, dir: string): Promise<GhOrigin | undefined> {
  const r = await git(ctx, dir, ["remote", "get-url", "origin"]);
  if (r.code !== 0) return undefined;
  const url = text(r.stdout).replace(/\n+$/, "");
  if (url === "") return undefined;
  let host: string;
  let path: string;
  if (url.includes("://")) {
    const rest = afterFirst(url, "://");
    host = beforeFirst(rest, "/");
    path = afterFirst(rest, "/");
    host = beforeFirst(afterFirst(host, "@"), ":");
  } else if (url.includes(":")) {
    host = beforeFirst(url, ":");
    if (host.includes("/")) return undefined;
    host = afterFirst(host, "@");
    path = afterFirst(url, ":");
  } else {
    return undefined;
  }
  if (path.startsWith("/")) path = path.slice(1);
  if (path.endsWith("/")) path = path.slice(0, -1);
  if (path.endsWith(".git")) path = path.slice(0, -".git".length);
  // `*/*/*`, a leading or a trailing slash, or no slash at all: not an owner/repo.
  if (path.split("/").length !== 2 || path.startsWith("/") || path.endsWith("/")) return undefined;
  host = host.toLowerCase();
  if (!namesGithub(host)) {
    const alias = await sshAliasHostname(ctx, url);
    if (alias !== "") host = alias.toLowerCase();
  }
  if (host === "ssh.github.com") host = "github.com";
  if (host === "") return undefined;
  return { url, host, slug: path };
}
