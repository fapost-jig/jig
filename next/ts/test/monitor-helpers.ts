// Shared by the monitor-*.test.ts files: the lines of a runtime's transcript that say what an agent does. `at` is seconds from T0
// (metrics-helpers.ts). No test reads a real transcript.

import { T0 } from "./metrics-helpers.ts";

export { T0 };

const line = (at: number, type: string, more: Record<string, unknown>): string => JSON.stringify({ type, timestamp: new Date((T0 + at) * 1000).toISOString(), sessionId: "sess-1", ...more });

/** The agent uses a tool; `more` is put beside the tool's use, as `isSidechain` is. */
export const use = (at: number, id: string, name: string, input: Record<string, unknown>, more: Record<string, unknown> = {}): string =>
  line(at, "assistant", { message: { role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id, name, input }] }, ...more });

/** The agent runs a command, with the words it gave it. */
export const bash = (at: number, id: string, command: string, description?: string): string => use(at, id, "Bash", { command, ...(description === undefined ? {} : { description }) });

/** What came back of a tool's use; `facts` is the runtime's own record of it. */
export const back = (at: number, id: string, content = "done", facts?: unknown, isError = false): string =>
  line(at, "user", { message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }] }, ...(facts === undefined ? {} : { toolUseResult: facts }) });

/** The command returned and what it started goes on as process `process`, which prints to `output`. */
export const sentBack = (at: number, id: string, process: string, output?: string): string =>
  back(at, id, `Command running in background with ID: ${process}. Output is being written to: /x`, { stdout: "", backgroundTaskId: process, ...(output === undefined ? {} : { backgroundOutputPath: output }) });

/** The same of an agent another one started: the runtime keeps no facts there, and says it itself under what the command had printed. */
export const movedBack = (at: number, id: string, process: string, output: string, printed = ""): string =>
  back(at, id, `${printed === "" ? "" : `${printed}\n`}Command was moved to the background (ID: ${process}) after running for 120s. Output is being written to: ${output}. You will be notified when it completes.\nSession cwd remains /x; directory changes made by the backgrounded command do not apply to subsequent commands.`);

/** The agent is told something: a request, or a notice. */
export const told = (at: number, text: string): string => line(at, "user", { message: { role: "user", content: text } });

/** The agent's turn is over: its last words. */
export const endTurn = (at: number): string => line(at, "assistant", { message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "Done." }] } });

export const notice = (id: string, status: string): string => `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n<summary>x</summary>\n</task-notification>`;

/** How the runtime says that a background command ended: the status and the sentence. */
export const ENDS = {
  passed: ["completed", "completed (exit code 0)"],
  failed: ["failed", "failed with exit code 1"],
  signal: ["failed", "failed with exit code 143"],
  stopped: ["killed", "was stopped"],
  timeout: ["failed", "failed with exit code 124"],
  urgent: ["failed", "failed with exit code 144"],
  again: ["failed", "failed with exit code 3"],
  lost: ["stopped", "Background shell command didn't finish before the previous session ended"],
} as const;

/** The runtime's notice of a background command that ended, word for word as it stands in real transcripts but for the description. */
export const over = (process: string, more = "", [status, how]: readonly [string, string] = ENDS.passed): string =>
  `<task-notification>\n<task-id>${process}</task-id>\n<tool-use-id>toolu_1</tool-use-id>\n${more}<status>${status}</status>\n<summary>${how.startsWith("Background") ? how : `Background command "Runs the tests" ${how}`}</summary>\n</task-notification>`;

/** A notice put in the queue of the agent's messages, or a stored copy of it taken out. */
export const queued = (at: number, operation: string, content: string): string => line(at, "queue-operation", { operation, content });

export const ms = (at: number): number => (T0 + at) * 1000;
