// Content hashes of files, as `jig_hash_list` and the ledger's `_ctx_hash_paths` take them: one
// `git hash-object --no-filters --stdin-paths` per directory, in the project's own hash space. Bytes the process holds are
// hashed in it (`blobHash`, `stdinHash`): what `git hash-object --stdin` would answer, with no process started.

import { createHash } from "node:crypto";
import type { Ctx } from "../context.ts";
import { die } from "../errors.ts";
import { git, text } from "../exec.ts";
import { sortBytes } from "../storage/bytes.ts";

type GitCtx = Pick<Ctx, "root" | "exec">;

/** `jig_hash_git_dir`: the project's absolute git directory, or undefined when git cannot say. */
async function gitDirOf(ctx: GitCtx): Promise<string | undefined> {
  const r = await git(ctx, ctx.root, ["rev-parse", "--absolute-git-dir"]);
  if (r.code !== 0) return undefined;
  const d = text(r.stdout).replace(/\n+$/, "");
  return d === "" ? undefined : d;
}

/**
 * `jig_hash_list <base> <file>`: the blob hash of every path, in order, from one git process run in `base`.
 * The paths are relative to `base`. Nothing for an empty list; throws when git refuses the batch. Bash lets git's own
 * message through on its standard error; a caller that does the same hands `onGitStderr`, which is told what git said.
 */
export async function hashList(ctx: GitCtx, base: string, paths: readonly string[], onGitStderr?: (said: string) => void): Promise<string[]> {
  if (paths.length === 0) return [];
  const gitDir = await gitDirOf(ctx);
  const r = await git(ctx, base, ["hash-object", "--no-filters", "--stdin-paths"], {
    input: `${paths.join("\n")}\n`,
    ...(gitDir === undefined ? {} : { env: { GIT_DIR: gitDir } }),
  });
  if (r.code !== 0) {
    onGitStderr?.(text(r.stderr));
    throw die(`cannot hash ${paths.length} file(s) in ${base}`);
  }
  return text(r.stdout).split("\n").filter((l) => l !== "");
}

/** git's object id of a blob with these bytes, in the hash `format` names. */
export function blobHash(format: "sha1" | "sha256", bytes: Buffer): string {
  return createHash(format).update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

/**
 * What `git hash-object --stdin` answers in the project for `input` (stdin takes no filters): the repository's object hash
 * over `blob <length>\0<bytes>`, worked out here, since a process each is what a Windows user waits for
 * (adr-20261212-a-run-remembers-gits-answers-to-reads). A repository whose object format this does not know still asks git.
 */
export async function stdinHash(ctx: GitCtx, input: string | Buffer): Promise<string> {
  const f = await git(ctx, ctx.root, ["rev-parse", "--show-object-format"]);
  // Outside a repository git hashes as SHA-1, and so does a git too old to name the format.
  const format = f.code === 0 ? text(f.stdout).trim() : "sha1";
  if (format === "sha1" || format === "sha256") return blobHash(format, typeof input === "string" ? Buffer.from(input, "utf8") : input);
  const r = await git(ctx, ctx.root, ["hash-object", "--stdin"], { input });
  return text(r.stdout).replace(/\n+$/, "");
}

/**
 * Whether `p` is an absolute path: bash tests a leading `/`, which is every absolute path Git Bash prints
 * (`/c/...`); under Node on Windows the same document is spelled `C:\\...` or `C:/...`, so a drive letter
 * followed by a separator counts too. A document a `Linked:` line reaches is the only absolute path here.
 */
export function isAbsolutePath(p: string): boolean {
  return p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p);
}

export interface HashedPath {
  readonly hash: string;
  readonly path: string;
}

/**
 * `_ctx_hash_paths`: `{hash, path}` for every path. Repository-relative paths are hashed by one process from the
 * project root; absolute ones (documents a `Linked:` line reaches) by one process per directory, on bare file names.
 */
export async function hashPaths(ctx: GitCtx, paths: readonly string[]): Promise<HashedPath[]> {
  const rel = paths.filter((p) => p !== "" && !isAbsolutePath(p));
  const abs = paths.filter((p) => isAbsolutePath(p));
  const out: HashedPath[] = [];
  if (rel.length > 0) {
    const hashes = await hashList(ctx, ctx.root, rel);
    rel.forEach((p, i) => out.push({ hash: hashes[i] ?? "", path: p }));
  }
  // The directory is what comes before the last separator, `/` or (Windows) `\\`; the name, what follows it.
  const split = (p: string): [string, string] => {
    const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
    return [p.slice(0, i), p.slice(i + 1)];
  };
  const dirs = sortBytes([...new Set(abs.map((p) => split(p)[0]))]).filter((d) => d !== "");
  for (const dir of dirs) {
    const inDir = abs.filter((p) => split(p)[0] === dir);
    const hashes = await hashList(ctx, dir, inDir.map((p) => split(p)[1]));
    inDir.forEach((p, i) => out.push({ hash: hashes[i] ?? "", path: p }));
  }
  return out;
}
