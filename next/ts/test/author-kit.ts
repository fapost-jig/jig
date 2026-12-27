// What the tests of who signed a review receipt share (receipt-author.test.ts, receipt-author-*.test.ts; convention-test-layers): the
// lines of a Claude Code transcript that say who edited, who started whom and who signed, over the synthetic transcripts of
// metrics-helpers.ts, and a reviewed task whose receipt names such a session. No test reads a real transcript. It imports only
// helpers and src/core/, so a test file that imports it stays out of the dispatcher.

import fs from "node:fs";
import path from "node:path";
import { tmpDir } from "./helpers.ts";
import { writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { T0, configDir, iso, writeMain, writeSub } from "./metrics-helpers.ts";
import type { Transcripts } from "./metrics-helpers.ts";
import { RECEIPT, receipt, receiptRepo, receiptText } from "./receipt-kit.ts";
import type { RunOpts } from "./receipt-kit.ts";

/** The pinned clock (2026-11-27T14:03:00Z) as an offset from T0, and so the `signed_at` of a receipt. */
export const SIGNED = 180;
export const SESSION = "sess-1";
export const SIGN = "cd /work && .ai/scripts/jig task receipt T-1 --stage review";

const line = (type: string, offset: number, message: Record<string, unknown>): string =>
  JSON.stringify({ type, timestamp: new Date((T0 + offset) * 1000).toISOString(), sessionId: SESSION, message });

/** One assistant line carrying one tool_use block. */
export const use = (offset: number, id: string, name: string, input: Record<string, unknown>): string =>
  line("assistant", offset, { id: `msg-${id}`, model: "<synthetic>", role: "assistant", content: [{ type: "tool_use", id, name, input }] });
export const edit = (offset: number, id: string, file: string, tool = "Edit"): string => use(offset, id, tool, { file_path: file, old_string: "a", new_string: "b" });
export const bash = (offset: number, id: string, command: string): string => use(offset, id, "Bash", { command });
export const agent = (offset: number, id: string): string => use(offset, id, "Agent", { prompt: "do it" });

/** One user line carrying the result of a tool call, as a string or as an array of text blocks. */
export const result = (offset: number, id: string, text: string, asArray = false): string =>
  line("user", offset, { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: asArray ? [{ type: "text", text }] : text }] });

/** A subagent of the session, of the type its meta file names, started by the tool call `by`. */
export function subagent(tr: Transcripts, id: string, by: string, type: string, lines: readonly string[]): void {
  const meta = writeSub(tr, id, by, lines).replace(/\.jsonl$/, ".meta.json");
  const v = JSON.parse(fs.readFileSync(meta, "utf8")) as Record<string, unknown>;
  fs.writeFileSync(meta, JSON.stringify({ ...v, agentType: type }));
}

const repo = receiptRepo({ reviewed: true });

/**
 * T-1 reviewed, its receipt naming SESSION, and that session's transcripts (none yet); `o` is a checker with no session of its own.
 * The two lines are written by hand: they are not part of what the receipt pins, and a review costs about 20 git processes.
 */
export async function signedTask(t: TestCtx): Promise<{ dir: string; work: string; tr: Transcripts; o: RunOpts }> {
  const dir = await repo(t);
  writeFile(dir, RECEIPT, receiptText(dir).replace(/^review_session:.*$/m, `review_session: claude-code ${SESSION}`).replace(/^signed_at:.*$/m, `signed_at: ${iso(SIGNED)}`));
  const tr = configDir(tmpDir(t));
  return { dir, work: path.join(dir, "work.txt"), tr, o: { env: { CLAUDE_CONFIG_DIR: tr.config } } };
}

/** The main thread edited the task's file and signed. */
export const byAuthor = (tr: Transcripts, work: string): string => writeMain(tr, [edit(10, "tu-1", work), bash(SIGNED - 2, "tu-2", SIGN)]);

/** `--check` whole: its exit code and what it printed. */
export async function checked(dir: string, o: RunOpts): Promise<[number, string]> {
  const r = await receipt(dir, ["T-1", "--check"], o);
  return [r.code, r.out];
}
