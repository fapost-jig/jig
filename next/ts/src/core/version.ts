// The version `jig --version` prints, worked out as scripts/jig and scripts/lib/common.sh work it out.
//
// In a framework source checkout the version names unreleased code, `X.Y.Z+<short sha>`; at a
// release tag it is the plain `X.Y.Z`. A project's installed copy names the build its manifest
// records (`X.Y.Z+<sha>` when it was taken from unreleased code with --unreleased), else the plain
// `X.Y.Z` (adr-20261106-copy-mode-projects-take-released-code-only). Git goes through the executor;
// the files are read by the storage layer.

import type { Ctx } from "./context.ts";
import { git, runFact, text } from "./exec.ts";
import { JigError } from "./errors.ts";
import { paths } from "./os/paths.ts";
import { outputLines } from "./os/lines.ts";
import { manifestHeader } from "./storage/adapters.ts";
import { declaredVersion, isSourceRoot, loadedVersion, realPath } from "./storage/framework.ts";

/** `jig_release_version`: `X.Y.Z` of tag `vX.Y.Z`, nothing for anything else. */
export function releaseVersion(tag: string): string | undefined {
  const m = /^v(\d+\.\d+\.\d+)$/.exec(tag);
  return m?.[1];
}

/** `_jig_source_git`: `dir` is the top of a git checkout of its own, not a folder inside somebody else's. */
async function isOwnCheckout(ctx: Pick<Ctx, "exec">, dir: string): Promise<boolean> {
  const r = await git(ctx, dir, ["rev-parse", "--show-toplevel"]);
  if (r.code !== 0) return false;
  try {
    return paths.same(realPath(paths.fromOs(text(r.stdout).replace(/\n$/, ""))), realPath(dir));
  } catch {
    return false;
  }
}

async function shortSha(ctx: Pick<Ctx, "exec">, dir: string): Promise<string | undefined> {
  const r = await git(ctx, dir, ["rev-parse", "--short=7", "HEAD"]);
  const sha = text(r.stdout).replace(/\n$/, "");
  return r.code === 0 && sha !== "" ? sha : undefined;
}

/** `jig_source_release`: `v<declared>` points at HEAD. */
export async function atReleaseTag(ctx: Pick<Ctx, "exec">, dir: string, declared: string): Promise<boolean> {
  if (releaseVersion(`v${declared}`) === undefined) return false;
  if (!(await isOwnCheckout(ctx, dir))) return false;
  const r = await git(ctx, dir, ["tag", "--points-at", "HEAD"]);
  if (r.code !== 0) return false;
  return outputLines(r.stdout).includes(`v${declared}`);
}

/** `jig_source_version`: the declared `X.Y.Z` at its release tag, else `X.Y.Z+<sha>`, else `X.Y.Z+unknown`. */
export async function sourceVersion(ctx: Ctx, sourceRoot: string): Promise<string | undefined> {
  const declared = declaredVersion(paths.join(sourceRoot, "scripts"));
  if (declared === undefined) return undefined;
  if (await atReleaseTag(ctx, sourceRoot, declared)) return declared;
  if (await isOwnCheckout(ctx, sourceRoot)) {
    const sha = await shortSha(ctx, sourceRoot);
    if (sha !== undefined) return `${declared}+${sha}`;
  }
  return `${declared}+unknown`;
}

/**
 * What `jig --version` prints after `jig `. `scriptsLib` is the framework's `scripts/lib` directory
 * this process runs from; the checkout (or project) it belongs to is two levels above its physical path. A framework
 * source names its build; a project's copy (`<project>/.ai/scripts`) names the build its manifest records when that is
 * a build of the number the copy declares; anything else is the plain declared number.
 */
export async function jigVersion(ctx: Ctx, scriptsLib: string): Promise<string> {
  const fallback = loadedVersion(paths.dirname(scriptsLib));
  if (fallback === undefined) throw new JigError("failed", `cannot read JIG_VERSION from ${paths.join(paths.dirname(scriptsLib), "VERSION")}`);
  let root: string;
  try {
    root = paths.resolve(realPath(paths.dirname(scriptsLib)), "..");
  } catch {
    return fallback;
  }
  if (isSourceRoot(root)) {
    const v = await sourceVersion(ctx, root);
    if (v !== undefined && v !== "") return v;
  } else if (paths.basename(root) === ".ai") {
    const recorded = manifestHeader({ root: paths.dirname(root) }, "jig.version");
    if (recorded !== undefined && recorded.includes("+") && versionCore(recorded) === fallback) return recorded;
  }
  return fallback;
}

/**
 * `jig_source_clean`: the checkout has no tracked, staged or untracked change. Asked without taking the checkout's index
 * lock (GIT_OPTIONAL_LOCKS=0): it is somebody's framework checkout, and their own git may be at work in it.
 */
export async function sourceClean(ctx: Ctx, dir: string): Promise<boolean> {
  const ask = async (): Promise<boolean> => {
    const r = await git(ctx, dir, ["status", "--porcelain", "--untracked-files=all"], { env: { GIT_OPTIONAL_LOCKS: "0" } });
    return r.code === 0 && text(r.stdout) === "";
  };
  // A source outside the project is a tree this run never writes into: its answer holds for the run, as a git read's does
  // (exec.ts runFact). The project itself, a framework checkout working on itself, is asked every time.
  if (paths.same(dir, ctx.root) || paths.inside(dir, ctx.root) || paths.inside(ctx.root, dir)) return ask();
  return runFact(ctx.exec, `source-clean\0${dir}`, ask);
}

/** `jig_source_taken_version`: `jig_source_version`, with `.dirty` (and the sha, at a tag) for a checkout with changes. */
export async function sourceTakenVersion(ctx: Ctx, dir: string): Promise<string | undefined> {
  const v = await sourceVersion(ctx, dir);
  if (v === undefined) return undefined;
  if (!(await isOwnCheckout(ctx, dir)) || (await sourceClean(ctx, dir))) return v;
  if (v.includes("+")) return `${v}.dirty`;
  return `${v}+${(await shortSha(ctx, dir)) ?? "unknown"}.dirty`;
}

/** `jig_source_where`: where an unreleased checkout stands, in words. */
export async function sourceWhere(ctx: Pick<Ctx, "exec">, dir: string): Promise<string> {
  if (!(await isOwnCheckout(ctx, dir))) return "not a git checkout";
  const r = await git(ctx, dir, ["rev-parse", "--short=7", "HEAD"]);
  const sha = r.code === 0 ? text(r.stdout).replace(/\n$/, "") : "?";
  const b = await git(ctx, dir, ["symbolic-ref", "-q", "--short", "HEAD"]);
  if (b.code === 0) return `on branch ${text(b.stdout).replace(/\n$/, "")} at ${sha}`;
  return `detached at ${sha}`;
}

/**
 * `jig_require_released_source <cmd> <source> <unreleased>`: refuse, as `unreleased-source`, to take a copy-mode project's
 * files from a checkout that is not a release, unless `--unreleased` was given.
 */
export async function requireReleasedSource(ctx: Ctx, cmd: string, source: string, unreleased: boolean): Promise<void> {
  if (unreleased) return;
  const declaredRaw = declaredVersion(paths.join(source, "scripts"));
  if (declaredRaw !== undefined && (await atReleaseTag(ctx, source, declaredRaw))) {
    if (await sourceClean(ctx, source)) return;
    const taken = (await sourceTakenVersion(ctx, source)) ?? declaredRaw;
    throw new JigError(
      "unreleased-source",
      `${cmd}: the source is not a release: ${source} is at its release tag with uncommitted changes (${taken}). A copy-mode project takes released code only; see the changes with \`git -C ${source} status --short\` and commit them elsewhere or stash them (\`git -C ${source} stash -u\`); or take this code on purpose: jig ${cmd} --unreleased`,
    );
  }
  const declared = declaredRaw ?? "?";
  let back = "use a released Jig: install.sh without --ref, or check out a release tag (git tag -l 'v*')";
  if (await isOwnCheckout(ctx, source)) {
    const t = await git(ctx, source, ["rev-parse", "-q", "--verify", `refs/tags/v${declared}`]);
    if (t.code === 0) back = `return it to a release: git -C ${source} checkout v${declared}`;
  }
  const v = (await sourceVersion(ctx, source)) ?? declared;
  throw new JigError(
    "unreleased-source",
    `${cmd}: the source is not a release: ${source} is ${await sourceWhere(ctx, source)} (${v}). A copy-mode project takes released code only; ${back}; or take this code on purpose: jig ${cmd} --unreleased`,
  );
}

/** `jig_source_released`: the checkout is at the release tag it declares, with no change of any kind. */
export async function sourceReleased(ctx: Ctx, dir: string): Promise<boolean> {
  const declared = declaredVersion(paths.join(dir, "scripts"));
  if (declared === undefined) return false;
  return (await atReleaseTag(ctx, dir, declared)) && (await sourceClean(ctx, dir));
}

/** `jig_version_newer <a> <b>`: both release numbers (a `+<build>` part ignored) and `a` the newer. */
export function versionNewer(a: string, b: string): boolean {
  const pa = /^(\d+)\.(\d+)\.(\d+)$/.exec(a.split("+")[0] as string);
  const pb = /^(\d+)\.(\d+)\.(\d+)$/.exec(b.split("+")[0] as string);
  if (pa === null || pb === null) return false;
  for (let i = 1; i <= 3; i++) {
    const x = Number(pa[i]);
    const y = Number(pb[i]);
    if (x !== y) return x > y;
  }
  return false;
}

/** `jig_version_core <v>`: the release number, a `+<build>` part left out. */
export function versionCore(v: string): string {
  const i = v.indexOf("+");
  return i < 0 ? v : v.slice(0, i);
}
