// `jig_git_batch_ssh <repo>`: the GIT_SSH_COMMAND a network call of git runs under, so that a prompt fails instead of
// waiting for an answer nobody gives. The one copy: origin through the forge (forge.ts gitOrigin), doctor's reach of
// origin and `jig pr`'s fetches all run under it.

import type { Ctx } from "../context.ts";
import { text } from "../exec.ts";

/** `_jig_ssh_first_word`: the first word of a command as git splits it. */
function sshFirstWord(s: string): string {
  let i = 0;
  const n = s.length;
  while (i < n && (s[i] === " " || s[i] === "\t" || s[i] === "\n")) i++;
  let q = "";
  let w = "";
  while (i < n) {
    const c = s[i] as string;
    i++;
    if (q !== "") {
      if (c === q) q = "";
      else if (c === "\\" && q === '"' && i < n) {
        w += s[i];
        i++;
      } else w += c;
      continue;
    }
    if (c === " " || c === "\t" || c === "\n") break;
    if (c === "'" || c === '"') q = c;
    else if (c === "\\") {
      if (i < n) {
        w += s[i];
        i++;
      }
    } else w += c;
  }
  return w;
}

/** One `git -C <repo> config --get <key> 2>/dev/null || true`, run under GIT_TERMINAL_PROMPT=0. */
async function configGet(ctx: Pick<Ctx, "exec">, repo: string, key: string): Promise<string> {
  try {
    const r = await ctx.exec("git", ["-C", repo, "config", "--get", key], { env: { GIT_TERMINAL_PROMPT: "0" } });
    return r.code === 0 ? text(r.stdout).replace(/\n+$/, "") : "";
  } catch {
    return "";
  }
}

/** `jig_git_batch_ssh <repo>`: GIT_SSH_COMMAND that fails a prompt instead of waiting for it. */
export async function batchSsh(ctx: Pick<Ctx, "exec" | "env">, repo: string): Promise<string> {
  const env = ctx.env;
  let base = env["GIT_SSH_COMMAND"] ?? "";
  let prog = "";
  if (base === "") base = await configGet(ctx, repo, "core.sshCommand");
  if (base === "") {
    const gitSsh = env["GIT_SSH"] ?? "";
    if (gitSsh !== "") {
      base = `'${gitSsh.split("'").join("'\\''")}'`;
      prog = gitSsh;
    } else base = "ssh";
  }
  let variant = env["GIT_SSH_VARIANT"] ?? "";
  if (variant === "") variant = await configGet(ctx, repo, "ssh.variant");
  if (variant === "" || variant === "auto") {
    if (prog === "") prog = sshFirstWord(base);
    prog = prog.slice(prog.lastIndexOf("/") + 1);
    prog = prog.slice(prog.lastIndexOf("\\") + 1).toLowerCase();
    if (prog === "plink" || prog === "plink.exe") variant = "plink";
    else if (prog === "tortoiseplink" || prog === "tortoiseplink.exe") variant = "tortoiseplink";
    else variant = "ssh";
  }
  if (variant === "plink" || variant === "putty") return ` ${base} `.includes(" -batch ") ? base : `${base} -batch`;
  if (variant === "tortoiseplink" || variant === "simple") return base;
  return `${base} -o BatchMode=yes`;
}
