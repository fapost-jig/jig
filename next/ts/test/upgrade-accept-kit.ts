// What the tests of a later run of Jig on an upgrade's branch share (upgrade-accept-kept*, -parted*, -restore*): the
// files and subjects of Jig's two runs, and a history that holds them, written by one `git fast-import`. It imports only
// kits, so a test file that imports it stays out of the dispatcher.

import { Hist } from "./promote-kit.ts";
import { BRANCH, FROM, LABEL, manifestText } from "./upgrade-kit.ts";

export const BUNDLE = ".ai/scripts/jig";
export const OTHER = ".ai/templates/AGENTS.md";
export const listing = (...paths: string[]): string => manifestText(LABEL, "copy", paths.map((p) => `abc ${p}`));

/** The subject of a later run of Jig. */
export const AGAIN = `Upgrade Jig ${LABEL} -> ${LABEL}`;
/** A later run that places one more file and leaves the others as they are. */
export const PLACED: Record<string, string> = { ".ai/manifest": listing(BUNDLE, OTHER), [OTHER]: "placed\n" };

/** The upgrade's branch with the commit Jig cut it with, on main. */
export const cut = (): Hist =>
  new Hist("none").exists("main").commit(BRANCH, `Upgrade Jig ${FROM} -> ${LABEL}`, { ".ai/manifest": listing(BUNDLE), [BUNDLE]: "jig\n" }, { from: "main" });

/** The cut, a person's change of the bundle, and a later run that kept it. */
export const reformatted = (): Hist => cut().commit(BRANCH, "reformat", { [BUNDLE]: "jig, formatted\n" }).commit(BRANCH, AGAIN, PLACED);
