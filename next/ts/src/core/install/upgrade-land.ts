// `jig upgrade --land` (scripts/lib/upgrade.sh `_upgrade_land_run`): bring an upgrade the forge has merged here — the
// base fast-forwarded to origin's, and the upgrade's branch let go — from the base, the upgrade's own branch, or any
// other branch, where only the base's ref moves. Everything that stands in the way is named at once, before anything
// moves.
//
// The command is cut in phases for its tests (convention-test-layers): `Land.run` is the checks and the choice, `stay` the landing
// from a checkout that is on neither the base nor the upgrade's branch, `letGo` what becomes of the branch; the choice of the
// pull request is `pickLanding` and the data object `landJson`, both of plain values.
//
// A newer global jig gets the command first (`_upgrade_land_handoff`, core/install/handoff.ts `landHandoff`, asked by
// cli/upgrade.ts before the arguments are read).

import type { JigCtx } from "../context.ts";
import { die, JigError } from "../errors.ts";
import { git, text } from "../exec.ts";
import { Forge } from "../forge/forge.ts";
import { branchIsJigs, branchVersion, checkedOut, versionAt } from "../housekeeping/branches.ts";
import { paths } from "../os/paths.ts";
import { manifestHeader } from "../storage/adapters.ts";
import { cfg } from "../storage/config.ts";
import { cloneRoot } from "../storage/revision.ts";
import { branchLeave, shipLeave } from "../task/shipsteps.ts";
import { versionCore, versionNewer } from "./upgrade.ts";
import type { UpgradeIo } from "./upgrade.ts";
import type { UpgradePrRow } from "./upgrade-forge.ts";
import { landPrs } from "./upgrade-forge.ts";

const BRANCH_PREFIX = "jig/upgrade-";

export interface Landed {
  outcome: string;
  from: string;
  to: string;
  branch: string;
  url: string;
  commit: string;
  level: string;
  base: string;
  onBase: boolean;
  deleted: boolean;
  deletedOrigin: boolean;
}

function chomp(s: string): string {
  return s.replace(/\n+$/, "");
}

function jq(s: string): string {
  return JSON.stringify(s);
}

function jqOrNull(s: string): string {
  return s === "" ? "null" : jq(s);
}

/**
 * Which upgrade to land of the forge's pull requests (newest first): the first merged one that has something left to do here —
 * the checkout stands on its branch, this clone still has the branch (`local`, the branches `jig/upgrade-*`), or its version is
 * newer than the base's `have`. Standing on an upgrade branch (`cur`), only that branch's own pull request counts. The first
 * open one is kept as well: with nothing to land it is what the refusal names.
 */
export function pickLanding(
  prs: readonly UpgradePrRow[],
  o: { cur: string; have: string; local: ReadonlySet<string>; isJigs: (branch: string) => boolean },
): { pick: UpgradePrRow | undefined; openHead: string; openUrl: string } {
  let openHead = "";
  let openUrl = "";
  for (const p of prs) {
    if (!o.isJigs(p.head)) continue;
    if (o.cur.startsWith(BRANCH_PREFIX) && p.head !== o.cur) continue;
    if (p.state === "open") {
      if (openHead === "") {
        openHead = p.head;
        openUrl = p.url;
      }
    } else if (p.state === "merged") {
      const to = branchVersion(p.head);
      if (o.cur === p.head || o.local.has(p.head) || (to !== "" && (o.have === "" || versionNewer(to, o.have)))) return { pick: p, openHead, openUrl };
    }
  }
  return { pick: undefined, openHead, openUrl };
}

/** `_upgrade_land_json_data`: the data object, in the shape of `jig upgrade --json` with `land` beside it; `mode` is the manifest's. */
export function landJson(l: Landed, mode: string): string {
  let o = `{"mode":${jqOrNull(mode)},"dry_run":false,"from":${jqOrNull(l.from)},"to":${jqOrNull(l.to)},"outcome":${jq(l.outcome)},"files":null`;
  if (l.outcome === "landed") {
    o += `,"git":{"level":${jq(l.level)},"branch":${jq(l.branch)},"commit":${jqOrNull(l.commit)},"pushed":true,"pull_request":${jqOrNull(l.url)},"merged":true}`;
    o += `,"land":{"base":${jq(l.base)},"checkout_on_base":${l.onBase ? "true" : "false"},"branch_deleted":${l.deleted ? "true" : "false"},"origin_branch_deleted":${l.deletedOrigin ? "true" : "false"}}`;
  } else {
    o += `,"git":null,"land":null`;
  }
  return `${o},"manual_steps":[],"would_stop":[]}`;
}

class Land {
  readonly ctx: JigCtx;
  readonly io: UpgradeIo;
  readonly quiet: boolean;
  readonly forge: Forge;
  readonly l: Landed = { outcome: "", from: "", to: "", branch: "", url: "", commit: "", level: "", base: "", onBase: true, deleted: false, deletedOrigin: false };

  constructor(ctx: JigCtx, io: UpgradeIo, quiet: boolean) {
    this.ctx = ctx;
    this.io = io;
    this.quiet = quiet;
    this.forge = new Forge(ctx, { at: undefined }, (t) => io.err(t));
  }

  say(line: string): void {
    if (!this.quiet) this.io.out(`${line}\n`);
  }

  async git(args: readonly string[]): Promise<{ code: number; out: string }> {
    const r = await git(this.ctx, this.ctx.root, args);
    return { code: r.code, out: text(r.stdout) };
  }

  async ok(args: readonly string[]): Promise<boolean> {
    return (await this.git(args)).code === 0;
  }

  async revOrEmpty(ref: string): Promise<string> {
    const r = await this.git(["rev-parse", "--verify", "--quiet", ref]);
    return r.code === 0 ? chomp(r.out) : "";
  }

  /** `_upgrade_land_label <branch> <head-commit>`: the jig.version the upgrade branch records, wherever this clone has it. */
  async label(head: string, sha: string): Promise<string> {
    for (const ref of [`refs/heads/${head}`, sha, `refs/remotes/origin/${head}`]) {
      if (ref === "") continue;
      if (!(await this.ok(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]))) continue;
      const v = await versionAt(this.ctx, ref);
      if (v !== "") return v;
    }
    return "";
  }

  async run(): Promise<void> {
    const base = cfg(this.ctx, this.ctx.keys, "git.base_branch", "main");
    this.l.base = base;
    if (!(await this.ok(["remote", "get-url", "origin"]))) {
      throw die("upgrade --land: no remote named origin, so there is no pull request to bring here; nothing was changed");
    }
    const kind = await this.forge.forgeKind();
    if (kind === "none") throw die("upgrade --land: no GitHub or GitLab CLI is signed in here, so whether the upgrade was merged cannot be asked; nothing was changed");
    if (kind === "github") await this.forge.ghRequire("upgrade --land");
    const prs = await landPrs(this.forge, kind, base);
    if (prs === undefined) throw die("upgrade --land: the forge did not answer; nothing was changed");
    await this.forge.fetchBranches("upgrade", [base]);
    const have = await versionAt(this.ctx, `refs/heads/${base}`);
    const cr = await this.git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
    const cur = cr.code === 0 ? chomp(cr.out) : "";

    // Which upgrade to land: the newest merged one that has something left to do here. Standing on an upgrade branch,
    // only that branch's own pull request. The upgrade branches this clone has are read once, for the choice.
    const local = new Set(
      (await this.git(["for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads/jig/upgrade-*"])).out.split("\n").filter((l) => l !== ""),
    );
    const { pick, openHead, openUrl } = pickLanding(prs, { cur, have, local, isJigs: (b) => branchIsJigs(this.ctx, b) });

    if (pick === undefined) {
      if (openHead !== "") {
        throw new JigError(
          "not-merged",
          `upgrade --land: the pull request of ${openHead} is not merged yet${openUrl !== "" ? ` (${openUrl})` : ""}; merge it, then run \`jig upgrade --land\` again. Nothing was changed`,
        );
      }
      this.l.outcome = "nothing-to-do";
      this.l.from = have;
      this.l.to = have;
      this.say("upgrade: no merged upgrade waits to be brought here");
      return;
    }
    const head = pick.head;
    const sha = /^[0-9a-f]+$/.test(pick.sha) ? pick.sha : "";
    const url = pick.url === "" || pick.url === "null" || pick.url === "-" ? "" : pick.url;
    this.l.branch = head;
    this.l.url = url;

    // On a third branch, or a detached HEAD, this checkout stays where it is: only the base's ref moves. A linked
    // worktree on the upgrade's branch is never switched to the base either.
    let stay = cur !== base && cur !== head;
    if (cur === head && !paths.same(cloneRoot(this.ctx.root), this.ctx.root)) stay = true;

    // Everything that stands in the way, all at once, before anything moves.
    const reasons: string[] = [];
    if (!stay) {
      const st = await this.git(["status", "--porcelain"]);
      if (st.out.split("\n").some((l) => l !== "" && !l.startsWith("??"))) {
        reasons.push("the working tree has uncommitted changes; commit them or finish the task they belong to, then run `jig upgrade --land` again");
      }
    }
    if (cur !== base && (await checkedOut(this.ctx, base))) {
      reasons.push(`${base} is checked out in another worktree; run \`jig upgrade --land\` there`);
    }
    if (!(await this.ok(["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${base}`]))) {
      reasons.push(`origin/${base} is not known here (the fetch failed, or origin has no ${base}); check the remote, then run \`jig upgrade --land\` again`);
    } else if (
      (await this.ok(["rev-parse", "--verify", "--quiet", `refs/heads/${base}`])) &&
      !(await this.ok(["merge-base", "--is-ancestor", `refs/heads/${base}`, `refs/remotes/origin/${base}`]))
    ) {
      reasons.push(`${base} here has commits origin/${base} does not have, so it cannot be fast-forwarded; push or reconcile them, then run \`jig upgrade --land\` again`);
    } else {
      // The forge said merged, but origin/<base> here is only as new as the last fetch that worked; a base that already
      // holds the merged head has the upgrade, whatever it records since.
      const to = branchVersion(head);
      if (to !== "") {
        const a = await versionAt(this.ctx, `refs/remotes/origin/${base}`);
        const label = await this.label(head, sha);
        const rebuilds = label !== "" && a !== "" && label !== a && versionCore(label) === versionCore(a);
        if (
          a === "" ||
          versionNewer(to, a) ||
          (rebuilds && !(sha !== "" && (await this.ok(["merge-base", "--is-ancestor", sha, `refs/remotes/origin/${base}`]))))
        ) {
          reasons.push(
            `origin/${base} here does not record Jig ${label !== "" ? label : to} yet (the fetch failed, or the merge has not reached it); check the remote, then run \`jig upgrade --land\` again`,
          );
        }
      }
    }
    if (reasons.length > 0) throw new JigError("upgrade-blocked", `upgrade --land: nothing was changed:\n${reasons.map((r) => `  - ${r}`).join("\n")}`);

    this.l.from = have;
    if (stay) {
      await this.stay(base, head, sha, url, cur);
      return;
    }
    if (cur !== base && !(await this.ok(["checkout", "-q", base]))) throw die(`upgrade --land: could not switch to ${base}; you are still on ${cur}`);
    if (!(await this.ok(["merge", "--ff-only", "-q", `refs/remotes/origin/${base}`]))) {
      throw die(`upgrade --land: on ${base}, which could not be fast-forwarded to origin/${base}`);
    }
    this.l.commit = await this.revOrEmpty("HEAD");
    this.l.to = await versionAt(this.ctx, "HEAD");
    this.l.outcome = "landed";
    this.say(
      `upgrade: landed ${head}${url !== "" ? ` (${url})` : ""}; on ${base} at ${this.l.commit.slice(0, 12)}, Jig ${this.l.to !== "" ? this.l.to : "unknown"}`,
    );
    await this.letGo(head, base, sha, false);
  }

  /**
   * `_upgrade_land_let_go <head> <base> <merged-head> <stayed>`: let the landed upgrade's branch go and report it.
   * Origin's copy goes only at a level that may push.
   */
  async letGo(head: string, base: string, sha: string, stayed: boolean): Promise<void> {
    const raw = cfg(this.ctx, this.ctx.keys, "agent.git", "none");
    const level = ["none", "commit", "push", "pr", "merge"].includes(raw) ? raw : "none";
    this.l.level = level;
    const rsha = ["push", "pr", "merge"].includes(level) ? sha : "";
    let said = "";
    const out = (t: string): void => {
      said += t;
    };
    if (stayed) await branchLeave(this.ctx, this.forge, "upgrade", head, rsha, out, sha);
    else await shipLeave(this.ctx, this.forge, "upgrade", head, base, rsha, out);
    const leave = chomp(said);
    if (leave !== "") {
      this.say(leave);
      const lines = leave.split("\n");
      if (lines.includes(`upgrade: deleted branch ${head}`)) this.l.deleted = true;
      if (lines.includes(`upgrade: deleted branch ${head} on origin`)) this.l.deletedOrigin = true;
    }
    if (!this.l.deleted && !(await this.ok(["show-ref", "--verify", "--quiet", `refs/heads/${head}`]))) this.l.deleted = true;
  }

  /**
   * `_upgrade_land_stay <base> <head> <merged-head> <url> <cur>`: the landing from a checkout on neither the base nor
   * the upgrade's branch: the base fast-forwarded to origin's without a checkout (`git fetch .`, which takes a
   * fast-forward only and refuses a branch in use), and the upgrade's branch let go.
   */
  async stay(base: string, head: string, sha: string, url: string, cur: string): Promise<void> {
    const had = await this.ok(["show-ref", "--verify", "--quiet", `refs/heads/${base}`]);
    const mine = await this.revOrEmpty(`refs/heads/${base}`);
    const theirs = await this.revOrEmpty(`refs/remotes/origin/${base}`);
    if (!had || theirs === "" || mine !== theirs) {
      if (!(await this.ok(["fetch", "-q", "--no-tags", "--no-recurse-submodules", ".", `refs/remotes/origin/${base}:refs/heads/${base}`]))) {
        throw die(`upgrade --land: ${base} could not be fast-forwarded to origin/${base} (another worktree uses it, or it moved while this ran); nothing was changed`);
      }
    }
    if (!had) await this.git(["branch", "-q", `--set-upstream-to=origin/${base}`, base]);
    this.l.onBase = false;
    this.l.commit = await this.revOrEmpty(`refs/heads/${base}`);
    this.l.to = await versionAt(this.ctx, `refs/heads/${base}`);
    this.l.outcome = "landed";
    this.say(
      `upgrade: landed ${head}${url !== "" ? ` (${url})` : ""}; ${base} at ${this.l.commit.slice(0, 12)}, Jig ${this.l.to !== "" ? this.l.to : "unknown"}; this checkout stays on ${cur !== "" ? cur : "a detached HEAD"}`,
    );
    await this.letGo(head, base, sha, true);
    const now = await versionAt(this.ctx, "HEAD");
    if (cur !== "" && now !== this.l.to) this.say(`next: ${cur} is still at Jig ${now !== "" ? now : "unknown"}; merge ${base} into it to take the upgrade`);
  }

  /** `_upgrade_land_json_data`: the data object (`landJson`) with the manifest's mode. */
  json(): string {
    return landJson(this.l, manifestHeader(this.ctx, "jig.mode") ?? "");
  }
}

/** `--land`'s own arguments: `--land` and `--quiet`, nothing else (`--json` taken off before). */
export function parseLandFlags(args: readonly string[]): { quiet: boolean } {
  let quiet = false;
  for (const a of args) {
    if (a === "--land") continue;
    if (a === "--quiet") quiet = true;
    else throw new JigError("usage", `upgrade: --land takes no other argument: ${a}`);
  }
  return { quiet };
}

/** `jig upgrade --land`: the landing, its text through `io`; returns the data object of `--json`. A refusal is thrown. */
export async function cmdUpgradeLand(ctx: JigCtx, io: UpgradeIo, quiet: boolean): Promise<string> {
  const land = new Land(ctx, io, quiet);
  await land.run();
  return land.json();
}
