// `jig self-update [--version <X.Y.Z>]` (scripts/lib/self-update.sh `cmd_self_update`, with the machine-wide install of
// adr-20261208-the-machine-wide-install-keeps-one-directory-per-version): move the global jig to the newest release, or to
// the release named, and keep one directory per version.
//
// The port does not copy what the installer knows (the clone beside the others, the check against the tag, the one rename
// that switches the link, the undo, what is kept and what is removed, the migration of an old single checkout, the global
// skill). It works out what the installer cannot: where the install is, which release is wanted, and WHOSE installer
// runs, then takes that installer from the repository with `git show` and runs it with explicit arguments. Only new code
// knows a new layout, so the installer of the NEWER of the current and the target version runs: forward, the one of the
// release being installed; backward (`--version`), the one of the current version, because 0.51.2's installer refuses a
// root with `versions/` in it. A current version that is a branch (the development channel) uses its upstream's.
//
// A run whose code is older than the global jig hands the whole run to that jig's port, as `jig upgrade --land` does
// (core/install/handoff.ts), and only to a port: the bash `self-update` of 0.51.2 knows neither `--version` nor `versions/`.
//
// A machine still on 0.51.2's layout — one checkout at the install root, no `versions/` — is moved in place, as 0.51.2's
// own `self-update` moves it: `git checkout --detach <tag>` (or `git pull --ff-only` on a branch), the release asked
// `jig version`, and the old commit checked out again when it answers anything else. The root is never renamed: on
// Windows its `runtime\node.exe` may be the Node running this very process, and its `scripts` is the entry on PATH. Then
// the release's installer places Node in `<root>/runtime` and nothing else (`--runtime-only`), where the system's is too
// old (adr-20261208-the-machine-wide-install-keeps-one-directory-per-version, amendment of machine-upgrade-0512).

import type { Env } from "../clock.ts";
import { JigError } from "../errors.ts";
import { git, jigVersion, runInstaller, text } from "../exec.ts";
import type { ExecFn, InstallerFn, InstallerShell, JigVersionFn } from "../exec.ts";
import { batchSsh } from "../git/ssh.ts";
import { hostPlatform, installerHome, paths, tempRoot } from "../os/paths.ts";
import type { Platform } from "../os/paths.ts";
import { globalJigLinkDir, globalSource } from "../storage/adapters.ts";
import * as fsi from "../storage/install.ts";
import { placeGlobalSkill } from "./global-skill.ts";
import { handOver, portLauncher } from "./handoff.ts";
import { logicalCwd, sourceDeclared } from "./init.ts";
import { versionNewer } from "./upgrade.ts";
import { atReleaseTag, sourceWhere } from "../version.ts";

/** The environment variable that marks a run handed over by another jig's `self-update`, holding that jig's version. */
export const SELF_UPDATE_HANDED_OFF = "JIG_SELF_UPDATE_HANDED_OFF";

const INSTALL_HINT = "curl -fsSL https://raw.githubusercontent.com/fapost-jig/jig/main/install.sh | bash";

// --- arguments and versions (pure) ---------------------------------------------------------------------------------

/** `jig_release_version <tag>`: the `X.Y.Z` of release tag `vX.Y.Z`; undefined for anything else. */
export function releaseVersion(tag: string): string | undefined {
  const m = /^v(\d+\.\d+\.\d+)$/.exec(tag);
  return m?.[1];
}

/** `jig_newest_release`: the newest release tag among `lines` (tag names; `refs/tags/` and `^{}` are stripped). */
export function newestRelease(lines: readonly string[]): string | undefined {
  let best: string | undefined;
  let bestVersion = "";
  for (const raw of lines) {
    let tag = raw.slice(raw.lastIndexOf("refs/tags/") < 0 ? 0 : raw.lastIndexOf("refs/tags/") + "refs/tags/".length);
    if (tag.endsWith("^{}")) tag = tag.slice(0, -3);
    const v = releaseVersion(tag);
    if (v === undefined) continue;
    if (best === undefined || versionNewer(v, bestVersion)) {
      best = tag;
      bestVersion = v;
    }
  }
  return best;
}

export interface SelfUpdateArgs {
  /** The release asked for, `X.Y.Z`; undefined for the newest. */
  readonly version: string | undefined;
}

/** The words of `jig self-update`: `--version <X.Y.Z>` (a leading `v` is accepted) and nothing else. */
export function parseSelfUpdateArgs(args: readonly string[]): SelfUpdateArgs {
  let version: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    let value: string | undefined;
    if (a === "--version") {
      value = args[i + 1] ?? "";
      i++;
    } else if (a.startsWith("--version=")) value = a.slice("--version=".length);
    else throw new JigError("failed", `self-update: unknown argument: ${a}`);
    const v = releaseVersion(value.startsWith("v") ? value : `v${value}`);
    if (v === undefined) throw new JigError("failed", "self-update: --version needs a release version X.Y.Z");
    version = v;
  }
  return { version };
}

/**
 * `_self_update_repoint_origin`: the address an install made before Jig moved to the fapost-jig organisation still fetches
 * from (fapost-lab/jig, through GitHub's redirect), as the same transport of the new one; undefined for any other remote.
 */
export function repointedOrigin(old: string): string | undefined {
  switch (old) {
    case "https://github.com/fapost-lab/jig":
    case "https://github.com/fapost-lab/jig.git":
    case "https://github.com/fapost-lab/jig/":
    case "https://github.com/fapost-lab/jig.git/":
      return "https://github.com/fapost-jig/jig.git";
    case "git@github.com:fapost-lab/jig":
    case "git@github.com:fapost-lab/jig.git":
    case "ssh://git@github.com/fapost-lab/jig":
    case "ssh://git@github.com/fapost-lab/jig.git":
      return "git@github.com:fapost-jig/jig.git";
    default:
      return undefined;
  }
}

/** `_install_dir_name <ref>`: the directory a ref is installed under: `X.Y.Z` for a release tag, else the ref with `/` made `-`. */
export function installDirName(ref: string): string {
  return releaseVersion(ref) ?? ref.split("/").join("-");
}

/** What the global jig is now: a release (the newest release tag at HEAD) or a branch (the development channel). */
export type Current = { readonly kind: "release"; readonly tag: string; readonly version: string } | { readonly kind: "branch"; readonly name: string };

/** What the run makes current: a release tag, or the branch the current version is on (fast-forwarded by the installer). */
export type Target = { readonly kind: "release"; readonly tag: string; readonly version: string } | { readonly kind: "branch"; readonly name: string };

/**
 * The target of a run. `wanted` (`--version`) names a release, which must be among `tags`. Without it: a branch stays on
 * its branch; a release goes to the newest release, never backwards (the current one stays when it is newer still).
 */
export function chooseTarget(current: Current, tags: readonly string[], wanted: string | undefined, origin: string): Target {
  if (wanted !== undefined) {
    if (!tags.includes(`v${wanted}`)) throw new JigError("failed", `self-update: no release v${wanted} at ${origin}`);
    return { kind: "release", tag: `v${wanted}`, version: wanted };
  }
  if (current.kind === "branch") return { kind: "branch", name: current.name };
  const newest = newestRelease(tags);
  const v = newest === undefined ? undefined : releaseVersion(newest);
  if (newest === undefined || v === undefined || !versionNewer(v, current.version)) return { kind: "release", tag: current.tag, version: current.version };
  return { kind: "release", tag: newest, version: v };
}

/**
 * The ref whose installer runs: the newer of the current and the target release (the current one on a tie); for a current
 * branch, its upstream, or its own HEAD when it has none (only with `--version`).
 */
export function installerRef(current: Current, target: Target, upstream: string | undefined): string {
  if (current.kind === "branch") return upstream ?? "HEAD";
  if (target.kind === "release" && versionNewer(target.version, current.version)) return target.tag;
  return current.tag;
}

export interface InstallerLine {
  readonly shell: InstallerShell;
  /** The arguments after the interpreter's name: the script first. */
  readonly args: string[];
}

export interface InstallerInput {
  readonly platform: Platform;
  /** The installer script, `install.sh` (and on Windows the one `install.ps1` is given). */
  readonly installSh: string;
  readonly installPs1: string;
  /** The repository installed from; unused by `runtimeOnly`. */
  readonly repository?: string | undefined;
  readonly ref: string;
  /** The install root, only when it is not `$HOME/.local/share/jig`. */
  readonly installDir?: string | undefined;
  /** The directory of the `jig` link, only when it is not `$HOME/.local/bin`. */
  readonly binDir?: string | undefined;
  /** Only the Node step, on the default root that is there (0.51.2's layout, moved in place): `--runtime-only`. */
  readonly runtimeOnly?: boolean | undefined;
}

/**
 * The installer's command line. install.sh: `--repository`, `--ref` and `--no-path` always (the target is already
 * worked out, and a run of self-update does not touch the files a shell starts with); `--install-dir` and `--bin-dir` only
 * when they are not the defaults, since either one turns off the installer's relative link and its global skill. Windows:
 * install.ps1 of the same release, which switches the PATH entry (`-NoInit -NoGitInstall -Yes`: no project, no Git, no
 * question).
 */
/** The word of the Node step alone in the installer a platform runs: what an installer that knows it carries. */
export function runtimeOnlyWord(platform: Platform): { readonly script: "install.sh" | "install.ps1"; readonly word: string } {
  return platform === "win32" ? { script: "install.ps1", word: "-RuntimeOnly" } : { script: "install.sh", word: "--runtime-only" };
}

export function installerCommand(i: InstallerInput): InstallerLine {
  if (i.runtimeOnly === true) {
    const { word } = runtimeOnlyWord(i.platform);
    if (i.platform === "win32") return { shell: "powershell", args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", i.installPs1, word] };
    return { shell: "sh", args: [i.installSh, word] };
  }
  if (i.platform === "win32") {
    return { shell: "powershell", args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", i.installPs1, "-Ref", i.ref, "-Repository", i.repository ?? "", "-InstallSh", i.installSh, "-NoInit", "-NoGitInstall", "-Yes"] };
  }
  const args = [i.installSh, "--repository", i.repository ?? "", "--ref", i.ref, "--no-path"];
  if (i.installDir !== undefined) args.push("--install-dir", i.installDir);
  if (i.binDir !== undefined) args.push("--bin-dir", i.binDir);
  return { shell: "sh", args };
}

/**
 * The refusal on Windows of an install outside the default directories, or undefined: install.ps1 takes no root or bin
 * directory, so it would install at the default root and move the PATH entry there.
 */
export function windowsElsewhere(platform: Platform, g: string, installDir: string | undefined, binDir: string | undefined): string | undefined {
  if (platform !== "win32" || (installDir === undefined && binDir === undefined)) return undefined;
  return `self-update: the global jig at ${g} is not installed in the default directories; on Windows run install.ps1 again instead`;
}

// --- the installer's last step ------------------------------------------------------------------------------------

/**
 * `jig self-update --place-skill <source> <version>`: the installer's last step, run with the code of the version it has
 * just installed at <source> (adr-20261112-the-pr-review-skill-is-installed-per-user). It places the per-user
 * jig-pr-review and prints only its `pr-review skill:` lines; it never runs an installer, so it cannot loop back into one.
 */
export const PLACE_SKILL = "--place-skill";

/** The lines of a `--place-skill` run; a relative <source> is taken against <cwd>. */
export function placeSkillRun(args: readonly string[], env: Env, cwd: string): string[] {
  if (args.length !== 2 || (args[0] ?? "") === "" || (args[1] ?? "") === "") {
    throw new JigError("failed", "self-update: --place-skill needs <source> <version>");
  }
  const source = paths.resolve(cwd, paths.fromOs(args[0] as string));
  return placeGlobalSkill(source, args[1] as string, { env });
}

// --- the run -----------------------------------------------------------------------------------------------------

export interface SelfUpdateOpts {
  readonly args: readonly string[];
  readonly env: Env;
  /** The directory the command was run in. */
  readonly cwd: string;
  readonly exec: ExecFn;
  /** The `scripts/lib` of the framework this run is the code of; undefined when it has none. */
  readonly lib: string | undefined;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  /** The installer runner; the real one when absent. */
  readonly install?: InstallerFn | undefined;
  /** What a Jig directory answers to `jig version`; the real question when absent. */
  readonly version?: JigVersionFn | undefined;
}

async function gitText(ctx: Pick<SelfUpdateOpts, "exec">, dir: string, args: readonly string[], env?: Record<string, string>): Promise<string | undefined> {
  const r = await git(ctx, dir, args, env === undefined ? undefined : { env });
  return r.code === 0 ? text(r.stdout).replace(/\n+$/, "") : undefined;
}

function nonEmptyLines(s: string): string[] {
  return s.split("\n").filter((l) => l !== "");
}

/** Where the install is: its root, and whether the global jig is 0.51.2's single checkout at the root, which is moved in place. */
function installRoot(g: string, defaultRoot: string | undefined, isGitRoot: boolean): { root: string; legacy: boolean } | undefined {
  const parent = paths.dirname(g);
  if (paths.basename(parent) === "versions") return { root: paths.dirname(parent), legacy: false };
  if (defaultRoot !== undefined && paths.same(g, defaultRoot) && isGitRoot) return { root: g, legacy: true };
  return undefined;
}

/** Whether physical directory `p` is `other` (undefined when `other` does not exist). */
function samePlace(p: string, other: string | undefined): boolean {
  return other !== undefined && paths.same(p, other);
}

/** `jig self-update <args>`; answers the exit status. A refusal that changed nothing is a thrown `JigError`. */
export async function cmdSelfUpdate(o: SelfUpdateOpts): Promise<number> {
  if (o.args[0] === PLACE_SKILL) {
    for (const line of placeSkillRun(o.args.slice(1), o.env, o.cwd)) o.out(`${line}\n`);
    return 0;
  }
  const parsed = parseSelfUpdateArgs(o.args);
  const ctx = { exec: o.exec, env: o.env };

  const g = globalSource(o.env);
  if (g === undefined) throw new JigError("failed", `self-update: no global jig on PATH; install it with: ${INSTALL_HINT}`);

  // A newer jig is given the run, never an older one: only a port that knows `--version` and `versions/` is fit for it.
  if (o.lib !== undefined && (o.env[SELF_UPDATE_HANDED_OFF] ?? "") === "") {
    const running = paths.resolve(o.lib, "..", "..");
    if (!paths.same(fsi.physicalDir(running) ?? running, g)) {
      const mine = sourceDeclared(running);
      const theirs = sourceDeclared(g);
      const launcher = portLauncher(g);
      if (launcher !== undefined && versionNewer(theirs, mine)) {
        o.err(`self-update: this jig is ${mine}; handing the run to ${theirs} from ${g}\n`);
        return handOver(launcher, ["self-update", ...o.args], logicalCwd(o.env, o.cwd), o.env, mine, SELF_UPDATE_HANDED_OFF);
      }
    }
  }

  // Where the install is. A global jig that is a checkout of someone's own is theirs to update with git.
  const home = installerHome(o.env);
  const defaultRoot = home === "" ? undefined : fsi.physicalDir(paths.join(home, ".local", "share", "jig"));
  const defaultBin = home === "" ? undefined : fsi.physicalDir(paths.join(home, ".local", "bin"));
  let isGitRoot = false;
  if (defaultRoot !== undefined && paths.same(g, defaultRoot)) {
    const top = await gitText(ctx, g, ["rev-parse", "--show-toplevel"]);
    const topPhysical = top === undefined ? undefined : fsi.physicalDir(paths.fromOs(top));
    isGitRoot = topPhysical !== undefined && paths.same(topPhysical, g);
  }
  const layout = installRoot(g, defaultRoot, isGitRoot);
  if (layout === undefined) {
    throw new JigError("failed", `self-update: the global jig at ${g} is not a machine-wide install; update that checkout with git, or install a release with install.sh`);
  }
  const root = layout.root;
  const linkDir = globalJigLinkDir(o.env);
  const installDir = samePlace(root, defaultRoot) ? undefined : root;
  const binDir = linkDir === undefined || samePlace(linkDir, defaultBin) ? undefined : linkDir;
  // install.ps1 takes no root or bin directory of its own: a Windows install elsewhere would be put at the default
  // root instead, and its PATH entry moved there.
  const elsewhere = windowsElsewhere(hostPlatform(), g, installDir, binDir);
  if (elsewhere !== undefined) throw new JigError("failed", elsewhere);

  // What is current: the branch, else the newest release tag at HEAD. A branch first, as the installer asks
  // (_install_choose_version, _install_migrate): the development channel stays on its branch even when its head is
  // a tagged commit.
  const branch = await gitText(ctx, g, ["symbolic-ref", "-q", "--short", "HEAD"]);
  const atHead = branch === undefined || branch === "" ? newestRelease(nonEmptyLines((await gitText(ctx, g, ["tag", "--points-at", "HEAD"])) ?? "")) : undefined;
  let current: Current;
  if (branch !== undefined && branch !== "") current = { kind: "branch", name: branch };
  else if (atHead !== undefined) current = { kind: "release", tag: atHead, version: releaseVersion(atHead) as string };
  else throw new JigError("failed", `self-update: detached at a commit that is not a release tag: ${g}`);

  // A folder of versions/ carries the name the installer gave it (installDirName), or a release's name that 0.51.2's own
  // self-update moved forward in place (the installer accepts that one): a checkout of someone's own that merely sits
  // in a directory called versions/ is not taken for an install.
  const folder = paths.basename(g);
  if (!layout.legacy && folder !== installDirName(current.kind === "release" ? current.tag : current.name) && releaseVersion(`v${folder}`) === undefined) {
    throw new JigError("failed", `self-update: the global jig at ${g} is not a machine-wide install; update that checkout with git, or install a release with install.sh`);
  }


  // origin: the old organisation's address moves to the new one, then the installer is given the address that is left.
  const rawOrigin = await gitText(ctx, g, ["config", "--get", "remote.origin.url"]);
  if (rawOrigin !== undefined) {
    const moved = repointedOrigin(rawOrigin);
    if (moved !== undefined) {
      if ((await git(ctx, g, ["remote", "set-url", "origin", moved])).code === 0) o.out(`self-update: origin moved: ${rawOrigin} -> ${moved}\n`);
      else o.err(`jig: warning: self-update: could not repoint origin from ${rawOrigin} to ${moved}; set it by hand: git -C ${g} remote set-url origin ${moved}\n`);
    }
  }
  const repository = await gitText(ctx, g, ["remote", "get-url", "origin"]);
  if (repository === undefined || repository === "") throw new JigError("failed", `self-update: cannot read origin of ${g}`);

  // The network, without a prompt nobody answers (fetch-never-waits-for-a-prompt). Only refs in .git change.
  const net = { GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: await batchSsh(ctx, g) };
  const fetched = await git(ctx, g, ["fetch", "--tags", "origin"], { env: net });
  if (fetched.code !== 0) {
    o.err("jig: error: self-update: git fetch --tags origin failed\n");
    return fetched.code;
  }

  let upstream: string | undefined;
  if (current.kind === "branch") {
    upstream = await gitText(ctx, g, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
    if (upstream === "") upstream = undefined;
    if (upstream === undefined && parsed.version === undefined) throw new JigError("failed", `self-update: branch has no upstream; nothing to update from: ${g}`);
  }
  const tags = nonEmptyLines((await gitText(ctx, g, ["tag", "-l"])) ?? "");
  const target = chooseTarget(current, tags, parsed.version, repository);
  const ref = installerRef(current, target, upstream);
  const targetRef = target.kind === "release" ? target.tag : target.name;

  const beforeSha = (await gitText(ctx, g, ["rev-parse", "--short", "HEAD"])) ?? "";
  const beforeLabel = current.kind === "release" ? current.version : sourceDeclared(g) || current.name;

  if (layout.legacy) return inPlace(o, ctx, { g, current, target, net, beforeSha, beforeLabel });

  const code = await runReleaseInstaller(o, ctx, g, ref, { repository, ref: targetRef, installDir, binDir }, net);
  if (code !== 0) {
    o.err(`jig: error: self-update: the installer of ${ref} failed; it put back what it had changed\n`);
    return code;
  }

  // What the link selects now.
  if (target.kind === "release") {
    if (current.kind === "release" && current.version === target.version) o.out(`self-update: already current at ${target.version}\n`);
    else if (current.kind === "release" && !versionNewer(target.version, current.version)) o.out(`self-update: moved back ${current.version} -> ${target.version}\n`);
    else o.out(`self-update: updated ${beforeLabel} -> ${target.version}\n`);
    return 0;
  }
  const after = paths.join(root, "versions", installDirName(target.name));
  o.out(`${await branchMessage(ctx, after, target.name, beforeSha, beforeLabel)}\n`);
  await warnDevelopmentChannel(o, after);
  return 0;
}

/**
 * A branch is the development channel: a pull there is not a release, and copy-mode projects say so when asked to take it
 * (adr-20261106-copy-mode-projects-take-released-code-only; `cmd_self_update`'s closing `jig_warn`). On standard error, so
 * what reads the update line is not handed it; nothing when the directory's code is the release it declares.
 */
async function warnDevelopmentChannel(o: SelfUpdateOpts, dir: string): Promise<void> {
  const ctx = { root: dir, exec: o.exec, clock: { epoch: () => 0 }, env: o.env };
  if (await atReleaseTag(ctx, dir, sourceDeclared(dir))) return;
  o.err(`jig: warning: self-update: the global jig is on the development channel (${await sourceWhere(ctx, dir)}), not a release; copy-mode projects will not take files from it without --unreleased\n`);
}

/** What a run that kept a version on its branch says, read from the directory `dir` the branch is checked out in. */
async function branchMessage(ctx: { exec: ExecFn }, dir: string, branch: string, beforeSha: string, beforeLabel: string): Promise<string> {
  const afterSha = (await gitText(ctx, dir, ["rev-parse", "--short", "HEAD"])) ?? "";
  const afterLabel = sourceDeclared(dir) || branch;
  if (afterSha === "" || afterSha === beforeSha) return `self-update: already current at ${afterLabel} (${beforeSha})`;
  if (afterLabel === beforeLabel) return `self-update: source updated, version unchanged at ${afterLabel} (${beforeSha} -> ${afterSha})`;
  return `self-update: updated ${beforeLabel} -> ${afterLabel} (${afterSha})`;
}

/**
 * Run the installer of `ref` (install.sh, and install.ps1 on Windows), taken from the repository with `git show` into a
 * `jig-self-update.*` directory of its own under the temporary directory, removed whatever happens; resolves with its
 * exit status.
 */
async function runReleaseInstaller(
  o: SelfUpdateOpts,
  ctx: { exec: ExecFn },
  g: string,
  ref: string,
  line: Pick<InstallerInput, "repository" | "ref" | "installDir" | "binDir" | "runtimeOnly">,
  net: Record<string, string>,
): Promise<number> {
  const platform = hostPlatform();
  const tmp = tempRoot(o.env, platform);
  const dir = fsi.makeTempDir(`${tmp}/jig-self-update.`);
  if (dir === undefined) throw new JigError("failed", `self-update: cannot make a temporary directory in ${tmp}`);
  try {
    for (const name of platform === "win32" ? ["install.sh", "install.ps1"] : ["install.sh"]) {
      const shown = await git(ctx, g, ["show", `${ref}:${name}`]);
      if (shown.code !== 0) throw new JigError("failed", `self-update: ${ref} has no ${name}`);
      // A release older than the Node step alone (0.51.2) has nothing to place: nothing runs.
      const only = runtimeOnlyWord(platform);
      if (line.runtimeOnly === true && name === only.script && !text(shown.stdout).includes(only.word)) return 0;
      fsi.writeFile(paths.join(dir, name), shown.stdout);
    }
    const cmd = installerCommand({
      platform,
      installSh: paths.toOs(paths.join(dir, "install.sh")),
      installPs1: paths.toOs(paths.join(dir, "install.ps1")),
      ...line,
    });
    return await (o.install ?? runInstaller)(cmd.shell, cmd.args, { cwd: logicalCwd(o.env, o.cwd), env: net });
  } finally {
    fsi.removeTree(dir);
  }
}

/**
 * 0.51.2's layout, moved in place as 0.51.2's `self-update` moves it (`_self_update_detached`, `_self_update_branch`):
 * the root `g` is checked out at the target release and asked `jig version`, which must be the release's, else the old
 * commit is checked out again and the run fails; a branch is fast-forwarded. Never renamed, so a process that started
 * on the old version reads the new one's files from then on — as with 0.51.2 itself. Going forward (or staying), the
 * release's installer then places Node in `<root>/runtime` where the system's is too old (`--runtime-only`): a failure
 * there is said and leaves the update standing. Last, the per-user jig-pr-review, which links into the same root.
 */
interface InPlaceRun {
  /** The root: 0.51.2's single checkout. */
  readonly g: string;
  readonly current: Current;
  readonly target: Target;
  /** The environment of git's network calls. */
  readonly net: Record<string, string>;
  readonly beforeSha: string;
  readonly beforeLabel: string;
}

async function inPlace(o: SelfUpdateOpts, ctx: { exec: ExecFn; env: Env }, run: InPlaceRun): Promise<number> {
  const { g, current, target, net, beforeSha, beforeLabel } = run;
  // Refused with changes, as 0.51.2 refuses them (`_self_update_validate_source`): a checkout would carry them into the
  // release. `runtime/` is ignored, by the release's .gitignore and the checkout's info/exclude.
  const status = await git(ctx, g, ["status", "--porcelain", "--untracked-files=all"]);
  if (status.code !== 0) throw new JigError("failed", `self-update: cannot read git status: ${g}`);
  if (text(status.stdout).trim() !== "") throw new JigError("failed", `self-update: framework checkout has uncommitted changes; commit or stash before self-update: ${g}`);
  const oldCommit = (await gitText(ctx, g, ["rev-parse", "HEAD"])) ?? "";
  let message: string;
  let forward = true;
  if (target.kind === "release") {
    if (current.kind === "release" && current.version === target.version) {
      message = `self-update: already current at ${target.version}`;
    } else {
      // Not a branch any more once a release is asked for: detached at its tag, as 0.51.2 keeps a release.
      if ((await git(ctx, g, ["checkout", "-q", "--detach", target.tag])).code !== 0) {
        throw new JigError("failed", `self-update: checkout of ${target.tag} failed: ${g}`);
      }
      const reported = await (o.version ?? jigVersion)(g, { env: {} });
      if (reported !== target.version) {
        // Back where it was: on its branch, or detached at the release it was on.
        const back = await git(ctx, g, current.kind === "branch" ? ["checkout", "-q", current.name] : ["checkout", "-q", "--detach", oldCommit]);
        const staying = back.code === 0 ? `staying at ${beforeLabel}` : `and could not go back to ${beforeSha}: ${g}`;
        o.err(`jig: error: self-update: ${target.tag} reports version ${reported ?? "unknown"} (expected ${target.version}); ${staying}\n`);
        return 1;
      }
      forward = current.kind === "branch" || versionNewer(target.version, current.version);
      message = forward ? `self-update: updated ${beforeLabel} -> ${target.version}` : `self-update: moved back ${beforeLabel} -> ${target.version}`;
    }
  } else {
    const pulled = await git(ctx, g, ["pull", "--ff-only"], { env: net });
    if (pulled.code !== 0) {
      o.err("jig: error: self-update: git pull --ff-only failed\n");
      return pulled.code;
    }
    message = await branchMessage(ctx, g, target.name, beforeSha, beforeLabel);
  }
  o.out(`${message}\n`);
  if (target.kind === "branch") await warnDevelopmentChannel(o, g);

  // Node, with the code of the release now in the root; an older release (0.51.2) knows no --runtime-only and needs no Node.
  if (forward) {
    const ref = target.kind === "release" ? target.tag : "HEAD";
    let code: number;
    try {
      code = await runReleaseInstaller(o, ctx, g, ref, { ref, runtimeOnly: true }, net);
    } catch (e) {
      code = 1;
      o.err(`jig: warning: self-update: ${e instanceof Error ? e.message : String(e)}\n`);
    }
    if (code !== 0) o.err(`jig: warning: self-update: the installer of ${ref} could not place Node in ${g}/runtime; run self-update again, or install Node 22.18 or later\n`);
  }
  for (const line of placeGlobalSkill(g, target.kind === "release" ? target.version : sourceDeclared(g) || target.name, { env: o.env })) o.out(`${line}\n`);
  return 0;
}
