// The paths a `jig context` call names. A document's `paths:` globs are matched against repository-relative paths, so a
// file spelled another way (`./src/a.ts`, an absolute path) would bind nothing and `guard` would pass over its documents.
// The paths are read as `jig verify` reads its own (core/verify/scope.ts, `rootRelative`), but for a folder's trailing `/` (`one`).

import type { JigCtx } from "../context.ts";
import { isFileAt } from "../storage/knowledge.ts";
import { rootRelative } from "../verify/scope.ts";

/** A folder's trailing `/` stays: the glob `src/**` matches `src/` and not `src`. A file's goes, as no glob expects it. */
function one(ctx: JigCtx, word: string): string {
  const path = rootRelative(ctx, word, "context");
  return path !== "" && !isFileAt(ctx, path) && /[/\\](\.[ \t\r]*)?$|[/\\][ \t\r]*$/.test(word) ? `${path}/` : path;
}

/**
 * The call's words and standard input with every listed path made root-relative. Only a list a person gave: the core's
 * own callers pass paths git printed, which are taken as they are.
 */
export function rootedList<O extends { readonly filesArg: string; readonly filesStdin: boolean }>(
  ctx: JigCtx,
  options: O,
  stdin: () => Promise<string>,
): [O, () => Promise<string>] {
  const list = (text: string, separator: RegExp): string[] => text.split(separator).map((w) => one(ctx, w));
  const filesArg = options.filesArg === "" ? "" : list(options.filesArg, /[,\n]/).join(",");
  return [{ ...options, filesArg }, async () => list(await stdin(), /\n/).join("\n")];
}
