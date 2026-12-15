// `jig notify setup` and `jig notify test` (cmd_notify in scripts/lib/notify.sh), and the detached half of a phase run's
// send (`spec stop`), which the port starts as itself.
//
// `setup` is the person's: it asks for the bot token without showing it, so it runs only with a terminal on stdin and
// refuses at once without one, which keeps the token out of an agent's transcript. `test` is anybody's.

import { applyKey, NEW_FILE_HEADER } from "../core/config/text.ts";
import { MASK } from "../core/config/registry.ts";
import { chatId } from "../core/config/validate.ts";
import { displayPath } from "../core/config/command.ts";
import type { LooseProject, Output } from "../core/context.ts";
import { JigError, die } from "../core/errors.ts";
import { git, programOnPath } from "../core/exec.ts";
import { autopilotOff, latestFailure, post, sendPhase } from "../core/notify/send.ts";
import { projectName, tokenOk, trim } from "../core/notify/text.ts";
import type { Terminal } from "../core/os/terminal.ts";
import { bashTempDir, paths } from "../core/os/paths.ts";
import { cfg, localConfigFile } from "../core/storage/config.ts";
import { isDir, readText, removeTree, tempDirIn, writeSecretFile, writeText } from "../core/storage/notify.ts";
import { cloneRoot } from "../core/storage/revision.ts";

/** `_NOTIFY_ASK_SECONDS`: how long a read waits for a person who may never type. */
export const ASK_SECONDS = 300;

function requireRepo(project: LooseProject): string {
  if (project.root === undefined) throw new JigError("not-a-repository", "not inside a git repository");
  return project.root;
}

export async function runNotify(args: readonly string[], project: LooseProject, io: Output, terminal: Terminal | undefined, askSeconds = ASK_SECONDS): Promise<number> {
  const [sub = "", ...rest] = args;
  switch (sub) {
    case "setup":
      return await setup(rest, project, io, terminal, askSeconds);
    case "test":
      if (rest.length > 0) throw die(`notify test: unknown argument: ${rest[0]} (usage: jig notify test)`);
      return await testSend("notify test", project, requireRepo(project), io);
    case "help":
    case "-h":
    case "--help":
      io.out("usage: jig notify setup    ask for the Telegram bot token (hidden) and chat id in your\n");
      io.out("                           own terminal, write them to .ai/config.local.yaml, send a test\n");
      io.out("       jig notify test     send one test message now, the way autopilot sends its own\n");
      return 0;
    case "":
      throw die("notify: missing subcommand (usage: jig notify setup|test)");
    default:
      throw die(`notify: unknown subcommand: ${sub} (usage: jig notify setup|test)`);
  }
}

/** `_notify_test_send <label>`: send `🔔 <project> · notifications work` now, and report. */
async function testSend(label: string, project: LooseProject, root: string, io: Output): Promise<number> {
  const ctx = { ...project.base, root };
  const token = cfg(ctx, project.keys, "notify.telegram.token");
  const chat = cfg(ctx, project.keys, "notify.telegram.chat_id");
  if (token === "") throw die(`${label}: notify.telegram.token is not set; run .ai/scripts/jig notify setup in your own terminal`);
  if (chat === "") throw die(`${label}: notify.telegram.chat_id is not set; run .ai/scripts/jig notify setup in your own terminal`);
  if (!programOnPath("curl", project.base.env)) throw die(`${label}: curl is not installed or not on PATH; Jig sends Telegram messages with curl`);
  const tmp = paths.fromOs(bashTempDir(project.base.env)).replace(/\/$/, "");
  const dir = tempDirIn(tmp, "jig-notify");
  if (dir === undefined) throw die(`${label}: cannot create a temporary directory`);
  try {
    const msg = paths.join(dir, "text");
    writeText(msg, `🔔 ${await projectName(ctx, root)} · notifications work`);
    const r = await post(ctx, token, chat, msg, dir);
    if (!r.ok) throw die(`${label}: Telegram did not take the message: ${r.outcome.replace(/^failed: /, "")}`);
  } finally {
    removeTree(dir);
  }
  io.out(`notify: test message sent to chat ${chat}\n`);
  if (autopilotOff(cfg(ctx, project.keys, "notify.autopilot", "true"))) {
    io.out("notify: notify.autopilot is false, so autopilot runs send nothing until it is true\n");
  }
  const failing = latestFailure(root);
  if (failing !== undefined) {
    io.out(`notify: jig status still reports the failure of ${failing.who}; it clears with the next message that gets through\n`);
  }
  return 0;
}

/** `_notify_ask`: one line, or the refusal when nobody typed in time. */
async function ask(terminal: Terminal, hidden: boolean, seconds: number, io: Output): Promise<string> {
  const a = await terminal.readLine(hidden, seconds);
  if (a.kind === "timeout") {
    io.err("\n");
    throw die(`notify setup: nothing typed for ${seconds} s; run it yourself in your own terminal: .ai/scripts/jig notify setup`);
  }
  return a.text;
}

/** `_notify_setup`. The exit status is the test's: the settings stay written when it fails. */
async function setup(args: readonly string[], project: LooseProject, io: Output, terminal: Terminal | undefined, seconds: number): Promise<number> {
  // The argument is never echoed: the one a person is likeliest to pass here is the token.
  if (args.length > 0) throw die("notify setup: takes no arguments; it asks for the token itself, without showing it (usage: jig notify setup)");
  if (terminal === undefined) {
    throw die("notify setup: asks for the bot token without showing it, so it needs your terminal; run it yourself there: .ai/scripts/jig notify setup");
  }
  const root = requireRepo(project);
  const ctx = { ...project.base, root };
  const file = localConfigFile(ctx);
  const dir = paths.dirname(file);
  const shown = displayPath(root, file);
  if (!isDir(dir)) throw die(`notify setup: no .ai/ directory at ${paths.dirname(dir)}; run jig init there first`);
  const ignored = (await git(ctx, cloneRoot(root), ["check-ignore", "-q", ".ai/config.local.yaml"])).code === 0;
  if (!ignored) throw die(`notify setup: ${shown} is not ignored by git, and the token would be one commit away from being anyone's (fix: jig init)`);

  const oldToken = cfg(ctx, project.keys, "notify.telegram.token");
  const oldChat = cfg(ctx, project.keys, "notify.telegram.chat_id");

  io.err("The bot token comes from @BotFather in Telegram (/newbot). It is not shown as you type.\n");
  io.err(oldToken === "" ? "Bot token: " : "Bot token (Enter keeps the one set): ");
  let token = trim(await ask(terminal, true, seconds, io));
  io.err("\n");
  if (token === "") token = oldToken;
  if (token === "") throw die("notify setup: no token entered; nothing written");
  if (!tokenOk(token)) throw die("notify setup: that is not a bot token (<digits>:<letters>); nothing written");

  io.err("Your chat id: send your bot any message, then open\n");
  io.err('https://api.telegram.org/bot<token>/getUpdates and take "chat":{"id": ...}.\n');
  io.err(oldChat === "" ? "Chat id: " : `Chat id [${oldChat}]: `);
  let chat = trim(await ask(terminal, false, seconds, io));
  if (chat === "") chat = oldChat;
  if (chat === "") throw die("notify setup: no chat id entered; nothing written");
  if (!chatId(chat)) throw die("notify setup: not a chat id: digits (a group starts with -), or @name; nothing written");

  let text = readText(file) ?? NEW_FILE_HEADER;
  text = applyKey(text, "notify.telegram.token", token);
  text = applyKey(text, "notify.telegram.chat_id", chat);
  if (!writeSecretFile(file, text)) throw die(`notify setup: could not write ${file}`);
  io.out(`config: notify.telegram.token: ${MASK} (${shown})\n`);
  io.out(`config: notify.telegram.chat_id: ${chat} (${shown})\n`);
  return await testSend("notify setup", project, root, io);
}

/** The detached half of a phase run's send (NOTIFY_SENDER). */
export async function runNotifySender(args: readonly string[], project: LooseProject): Promise<void> {
  await sendPhase(project, args);
}
