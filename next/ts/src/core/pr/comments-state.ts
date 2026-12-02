// What `jig pr comments` keeps while it runs: bash's _PR_D_*, _PR_F_*, _PR_C_*, _PR_LANDED… globals (scripts/lib/pr.sh,
// "comments") as the fields of one object, and the string helpers its parsing shares.

import type { FollowupThreads } from "./shared.ts";
import type { Pr, PrEnv } from "./common.ts";
import type { GlMr } from "./gitlab.ts";

/** `${s%%sep*}`. */
export function beforeFirst(s: string, sep: string): string {
  const i = s.indexOf(sep);
  return i < 0 ? s : s.slice(0, i);
}

/** `${s#*sep}`: s itself when there is no sep. */
export function afterFirst(s: string, sep: string): string {
  const i = s.indexOf(sep);
  return i < 0 ? s : s.slice(i + sep.length);
}

/** `$(...)`: trailing newlines dropped. */
export function chomp(s: string): string {
  return s.replace(/\n+$/, "");
}

/** The kept draft (_PR_D_*): the head's login and follows, the summary, and the blocks by index (0 is the summary). */
export interface Draft {
  login: string;
  follows: string;
  summary: string;
  kind: string[];
  pos: string[];
  path: string[];
  level: string[];
  body: string[];
}

/** The pull request's files as the forge's diff has them (_PR_F_*); `hunks[i]` are `[a, b, c, d]` per hunk. */
export interface Files {
  name: string[];
  old: string[];
  shown: number[];
  hunks: Array<Array<[number, number, number, number]>>;
  /** GitLab: per hunk, a letter per line of it (c context, a added, d deleted). */
  kinds: string[][];
}

/** Everything a check or a post builds on and builds. */
export interface Cm {
  readonly p: PrEnv;
  readonly pr: Pr;
  /** _PR_DIR. */
  dir: string;
  head: string;
  mb: string;
  changed: string;
  d: Draft;
  ft: FollowupThreads;
  f: Files;
  /** _PR_UNSHOWN: newline-terminated names. */
  unshown: string;
  /** _pr_place's answer (_PR_PLACED, _PR_PLACED_F, _PR_PLACED_H). */
  placed: string;
  placedF: number;
  placedH: number;
  /** GitLab's merge request as read (_PR_GL_*), and the line pair of the last _pr_gl_lines. */
  mr: GlMr | undefined;
  glOld: string;
  glNew: string;
  // The review built:
  levelNum: Map<number, number>;
  levelIndex: string;
  shown: string;
  h: string;
  payload: string;
  summaryFields: string;
  moved: number;
  personal: number;
  nc: number;
  np: number;
  cFields: string[];
  cDesc: string[];
  cWant: string[];
  cLabel: string[];
  rThread: string[];
  rVerdict: string[];
  // The read-back:
  landed: Set<number>;
  landedAt: string[];
  misplaced: Set<number>;
  misplacedAt: string[];
  reviewUrl: string;
  other: string;
  ghSeen: Set<string>;
  glSeen: Set<string>;
  /** _PR_OUT: the id of a new object, or the forge's complaint. */
  out: string;
}

export function newCm(p: PrEnv, pr: Pr): Cm {
  return {
    p,
    pr,
    dir: "",
    head: "",
    mb: "",
    changed: "",
    d: { login: "", follows: "", summary: "", kind: [], pos: [], path: [], level: [], body: [] },
    ft: { n: 0, id: new Map(), desc: new Map() },
    f: { name: [], old: [], shown: [], hunks: [], kinds: [] },
    unshown: "",
    placed: "",
    placedF: -1,
    placedH: -1,
    mr: undefined,
    glOld: "",
    glNew: "",
    levelNum: new Map(),
    levelIndex: "",
    shown: "",
    h: "",
    payload: "",
    summaryFields: "",
    moved: 0,
    personal: 0,
    nc: 0,
    np: 0,
    cFields: [],
    cDesc: [],
    cWant: [],
    cLabel: [],
    rThread: [],
    rVerdict: [],
    landed: new Set(),
    landedAt: [],
    misplaced: new Set(),
    misplacedAt: [],
    reviewUrl: "",
    other: "",
    ghSeen: new Set(),
    glSeen: new Set(),
    out: "",
  };
}
