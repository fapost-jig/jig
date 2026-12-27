// The places of a clone: which task a folder is of, and what a path in a command may be called on the screen.
//
// A folder is of a task when it lies in the task's worktree. The main checkout is of none: everybody runs things there. Nor is a folder
// outside the clone, a copy somebody made to try a thing in.

import { paths } from "../os/paths.ts";
import { isDir, isFile, physicalDir } from "../storage/monitor-files.ts";
import { validTaskId } from "../storage/state-read.ts";
import { oneLine } from "./words.ts";

export interface Clone {
  /** The main checkout. */
  readonly root: string;
  /** The folder task worktrees are made in. */
  readonly treeRoot: string;
  /** The checkouts by the branch each is on, the main one among them. */
  readonly trees: ReadonlyMap<string, string>;
  /** The task of a branch; undefined for a branch of none, or of several. */
  readonly taskOf: (branch: string) => string | undefined;
}

/** The scratch folder a runtime gives a session: `<temporary folder>/claude-501/…/scratchpad`. */
const SCRATCH = /^.*?[\\/]claude(?:-[0-9]+)?[\\/](?:[^\\/]+[\\/])+?scratchpad(?=[\\/]|$)/;

export class Places {
  private readonly clone: Clone;
  private readonly root: readonly string[];
  private readonly treeRoot: readonly string[];
  private readonly trees: ReadonlyArray<readonly [path: string, branch: string]>;
  private readonly known = new Map<string, string | undefined>();

  constructor(clone: Clone) {
    this.clone = clone;
    // Git names a folder by its real path, a person by the links that lead to it.
    const both = (dir: string): string[] => [...new Set([paths.resolve(dir), physicalDir(dir) ?? paths.resolve(dir)])];
    this.root = both(clone.root);
    this.treeRoot = both(clone.treeRoot);
    const main = (path: string): boolean => this.root.some((r) => paths.same(r, path));
    this.trees = [...clone.trees].map(([branch, path]) => [paths.resolve(path), branch] as const).filter(([path]) => !main(path));
  }

  /** The task whose worktree `folder` lies in. A tree that was removed since is told by its name, which is its task's. */
  taskOf(folder: string): string | undefined {
    if (!this.known.has(folder)) this.known.set(folder, this.ask(paths.resolve(folder)));
    return this.known.get(folder);
  }

  private ask(folder: string): string | undefined {
    const base = this.treeRoot.find((r) => paths.inside(r, folder));
    const below = base === undefined ? undefined : paths.relTo(base, folder);
    const real = below === undefined ? folder : paths.join(this.treeRoot.at(-1) as string, below);
    const tree = this.trees.find(([path]) => paths.inside(path, folder) || paths.inside(path, real));
    if (tree !== undefined) return this.clone.taskOf(tree[1]);
    const name = below?.split("/")[0];
    return name !== undefined && validTaskId(name) ? name : undefined;
  }

  /** Whether a folder lies in a checkout of the clone. */
  has(folder: string): boolean {
    return this.bases().some((r) => paths.inside(r, paths.resolve(folder)));
  }

  private bases(): string[] {
    return [...this.trees.map(([path]) => path), ...this.treeRoot, ...this.root];
  }

  /**
   * What a path is called on the screen: a file by its last part, a folder by its last two; undefined for one that is not there, or lies
   * neither in the clone nor in a runtime's scratch folder. A word that is no path is so never shown, whatever it holds.
   */
  nameOf(path: string): string | undefined {
    const base = this.bases().find((r) => paths.inside(r, path)) ?? SCRATCH.exec(path)?.[0];
    if (base === undefined) return undefined;
    if (isFile(path)) return oneLine(paths.basename(path));
    if (!isDir(path)) return undefined;
    const parts = (paths.relTo(base, path) ?? "").split("/").filter((p) => p !== "" && p !== ".");
    return oneLine(parts.length === 0 ? paths.basename(path) : parts.slice(-2).join("/"));
  }
}
