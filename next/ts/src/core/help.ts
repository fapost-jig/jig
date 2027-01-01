// `-h` and `--help` right after a command, or right after one of its subcommands: the usage, before any project is looked
// for, so that nothing is run or written. Anywhere else the word is an argument like any other: a text, a `--reason`,
// a word for gh. Commands whose own parser already answers are left to it.

import { KM_USAGE } from "./knowledge/usage.ts";
import { WRITES_USAGE } from "./owntree/writes.ts";
import { REFRESH_USAGE } from "./owntree/refresh.ts";
import { PR_USAGE } from "./pr/common.ts";
import { CHECKOUT_USAGE, CTX_USAGE, NOTIFY_USAGE, QUEUE_USAGE, SPEC_USAGE, USAGE_BODY, VERIFY_USAGE, subcommands } from "./usage.ts";

/** The commands whose usage is their lines of `jig help`. */
const LISTED: readonly string[] = ["init", "upgrade", "self-update", "version", "doctor", "measure", "metrics", "status", "housekeeping", "monitor"];

/** The commands whose subcommands answer with the command's whole usage, and the subcommands that have actions. */
const WHOLE: Readonly<Record<string, { text: string; actions?: readonly string[] }>> = {
  queue: { text: QUEUE_USAGE },
  spec: { text: SPEC_USAGE, actions: ["draft", "item"] },
  checkout: { text: CHECKOUT_USAGE },
  writes: { text: WRITES_USAGE },
  pr: { text: PR_USAGE, actions: ["comments"] },
  notify: { text: NOTIFY_USAGE.replace(/\n$/, "") },
};

const isHelp = (w: string | undefined): boolean => w === "-h" || w === "--help";

/** The lines of `jig help` for `cmd`, each form as `jig <cmd> …` with the text beside and below it. */
function listed(cmd: string): string {
  let mine = false;
  const lines: string[] = [];
  for (const line of USAGE_BODY.split("\n")) {
    const name = /^ {2}(\S+)/.exec(line)?.[1];
    if (name !== undefined) mine = name === cmd;
    else if (!line.startsWith("   ")) mine = false;
    if (mine) lines.push(name === undefined ? line : `  jig ${line.slice(2)}`);
  }
  return `usage:\n${lines.join("\n")}\n`;
}

function contextHelp(sub: string): string {
  const [first = "", ...rest] = CTX_USAGE.split("\n");
  const line = [first.replace(/^usage: /, ""), ...rest.map((l) => l.trimStart())].find((l) => l.split(/\s+/)[2] === sub) as string;
  const selectors = line.includes("[selectors]") ? `\n\n${rest.at(-1) as string}` : "";
  return `usage: ${line}${selectors}\n`;
}

/** The forms of `jig knowledge <sub>`, or of its `add` or `remove`. */
function knowledgeHelp(sub: string, action?: string): string | undefined {
  const forms = KM_USAGE.split("\n")
    .map((l) => l.replace(/^(usage:| {6}) /, ""))
    .filter((l) => {
      const words = l.split(" ");
      return words[2] === sub && (action === undefined || (words[3] ?? "").split("|").includes(action));
    });
  return forms.length === 0 ? undefined : `usage: ${forms.join("\n       ")}\n`;
}

/** The usage the command line `args` asks for, or undefined when it asks for none here. */
export function commandHelp(args: readonly string[]): string | undefined {
  const [cmd = "", a = "", b, c] = args;
  if (LISTED.includes(cmd)) return isHelp(a) ? listed(cmd) : undefined;
  if (cmd === "verify") return isHelp(a) ? VERIFY_USAGE : undefined;
  if (cmd === "context") {
    if (isHelp(a)) return `${CTX_USAGE}\n`;
    return subcommands(CTX_USAGE, "context").includes(a) && isHelp(b) ? contextHelp(a) : undefined;
  }
  if (cmd === "knowledge") {
    if (isHelp(a)) return `${KM_USAGE}\n`;
    if (isHelp(b)) return knowledgeHelp(a);
    return (b === "add" || b === "remove") && isHelp(c) ? knowledgeHelp(a, b) : undefined;
  }
  const whole = Object.prototype.hasOwnProperty.call(WHOLE, cmd) ? WHOLE[cmd] : undefined;
  // `--json` beside it: the usage is plain text, never inside the envelope those commands would put it in.
  const json = args.includes("--json");
  if (cmd === "refresh") return isHelp(a) && json ? `${REFRESH_USAGE}\n` : undefined;
  if (whole === undefined) return undefined;
  const text = `${whole.text}\n`;
  // `jig pr --help` needs no repository; the others already answer it themselves.
  if (isHelp(a)) return cmd === "pr" || (json && (cmd === "queue" || cmd === "writes" || cmd === "checkout")) ? text : undefined;
  if (!subcommands(whole.text, cmd).includes(a)) return undefined;
  if (isHelp(b)) return text;
  return whole.actions?.includes(a) === true && subcommands(whole.text, `${cmd} ${a}`).includes(b ?? "") && isHelp(c) ? text : undefined;
}
