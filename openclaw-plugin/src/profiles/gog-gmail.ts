// Built-in exec profile for the gog CLI's Gmail commands (gog gmail ...), run through the exec or bash tool. A gog
// gmail command that could mail someone asks, unless it is a plain send whose every recipient is on the
// trusted-recipient list. A command the profile cannot read in full asks too, so an unknown shape fails closed. It
// is off unless the owner turns it on with exec.gogGmail.

import {
  ADDRESS_MAX,
  SUBJECT_MAX,
  approval,
  asObject,
  bodyText,
  clean,
  field,
  fit,
  listed,
  messageSendScope,
  previewLine,
  shortText,
  truncate,
  type Approval,
} from "../text.js";
import { shellCommands, shellWords } from "../shell.js";
import { allTrusted, type TrustedList } from "../trusted.js";

/** The exec tool on the embedded runtime, and the claude-cli runtime's native shell tool. */
export const EXEC_TOOLS = new Set(["exec", "bash"]);

const RECIPIENT_FLAGS = new Set(["--to", "--cc", "--bcc"]);

/** The gog gmail call in a plain command. */
export interface GogCall {
  subcommand: string[];
  options: string[];
  globals: string[];
}

// gog gmail subcommands that read, label, file, draft or move to Trash. They never mail anyone and delete
// nothing for good: Gmail keeps trashed mail for 30 days. Any other subcommand, such as send, batch delete,
// settings, forwarding or an unknown one, asks.
const QUIET_SUBCOMMANDS = new Set([
  "search",
  "messages",
  "get",
  "thread",
  "threads",
  "labels",
  "label",
  "attachment",
  "attachments",
  "history",
  "url",
  "archive",
  "mark-read",
  "read-messages",
  "unread",
  "mark-unread",
  "trash",
]);

// Within drafts, only send mails anyone.
const QUIET_DRAFT_ACTIONS = new Set(["create", "list", "get", "update", "delete"]);

function isGog(word: string): boolean {
  return word.split("/").pop() === "gog";
}

// Whether the command's text holds the word gog anywhere, once the quotes and backslashes a shell
// removes are gone. This alone does not tell where a shell would run gog: shell syntax has too many
// forms (if, while, case, functions, eval, xargs) for a text check to follow, so any mention counts
// unless the command is one plain gog call or runs only commands that cannot run gog (onlyDataCommands).
export function runsGog(command: unknown): boolean {
  return typeof command === "string" && /\bgog\b/.test(command.replace(/['"\\]/g, ""));
}

// Commands that only print, read or write text, and never run a word of their input or arguments as a
// command. A gog mention in a command line made only of these is text the shell hands over, such as an
// issue body, a note or a message. Interpreters, eval, xargs, env, sudo, ssh, find, sed and awk are left
// out on purpose, because each can run text as a command.
const DATA_COMMANDS = new Set(["cat", "cd", "date", "echo", "grep", "head", "ls", "mkdir", "printf", "tail", "tee", "true", "wc"]);

// gh subcommands that send text to GitHub and run nothing local. gh alias and gh extension can run a
// shell command, so gh passes only with one of these first.
const GH_DATA_SUBCOMMANDS = new Set(["api", "issue", "label", "pr", "search"]);

// Whether every command the shell would run, those inside $( ) included, is a data command named by a
// literal word. A leading VAR=value word fails, since it can set a pager or an editor that runs a command.
// A line the reader cannot follow fails, so the wide rule applies.
export function onlyDataCommands(command: unknown): boolean {
  const commands = shellCommands(command);
  if (commands === null) return false;
  return commands.every(([name, subcommand]) => {
    if (name === null || name === undefined) return false;
    if (DATA_COMMANDS.has(name)) return true;
    return name === "gh" && typeof subcommand === "string" && GH_DATA_SUBCOMMANDS.has(subcommand);
  });
}

// gog's other names for the gmail group, and its top-level alias for gmail send.
const GMAIL_ALIASES = new Set(["mail", "email"]);

// gog's global flags, so the command word after them can be found.
const GLOBAL_SWITCHES = new Set(
  (
    "-h --help -j --json --machine -p --plain --tsv -n --dry-run --dryrun --noop --preview -y --force --assume-yes " +
    "--yes -v --verbose --version --no-input --non-interactive --noninteractive --results-only --wrap-untrusted " +
    "--readonly --gmail-no-send"
  ).split(" "),
);
const GLOBAL_VALUE_FLAGS = new Set(
  (
    "-a --account --acct --client --color --select --pick --project --quota-project --access-token --home " +
    "--enable-commands --enable-commands-exact --disable-commands"
  ).split(" "),
);

/** Where the command word after gog stands: its index, words.length when there is none, null when a flag hides it. */
function commandAt(words: string[], from: number): number | null {
  for (let i = from; i < words.length; i += 1) {
    const word = words[i]!;
    if (!word.startsWith("-")) return i;
    const name = word.split("=")[0]!;
    if (GLOBAL_VALUE_FLAGS.has(name)) {
      if (name === word) i += 1;
    } else if (!GLOBAL_SWITCHES.has(name)) {
      return null;
    }
  }
  return words.length;
}

/** The index of the first word after any leading VAR=value words. */
function programAt(words: string[]): number {
  let i = 0;
  while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]!)) i += 1;
  return i;
}

// The gog gmail call in a plain command: the subcommand words and the options after them. The command is gmail,
// one of its aliases, or gog's own send. Leading VAR=value words and gog's global flags before it are skipped.
export function parseGogGmail(words: string[]): GogCall | null {
  const i = programAt(words);
  if (i >= words.length || !isGog(words[i]!)) return null;
  const at = commandAt(words, i + 1);
  const command = at === null ? undefined : words[at];
  const send = command === "send";
  const group = send || (command !== undefined && GMAIL_ALIASES.has(command)) ? at! : words.indexOf("gmail", i + 1);
  if (group === -1) return null;
  const rest = words.slice(group + 1);
  const subcommand: string[] = send ? ["send"] : [];
  while (!send && subcommand.length < 2 && rest.length > 0 && !rest[0]!.startsWith("-")) {
    subcommand.push(rest.shift()!);
  }
  return { subcommand, options: rest, globals: words.slice(i + 1, group) };
}

// Within settings filters, a filter that forwards or trashes asks, because it mails someone or
// removes mail unseen; one that only labels, archives, marks or stars passes, as do list, get and
// delete. An unknown action asks.
const QUIET_FILTER_ACTIONS = new Set(["list", "ls", "get", "show", "delete", "remove", "rm"]);
const FILTER_CREATE_ACTIONS = new Set(["create", "add", "new"]);
function filterMails(options: string[]): boolean {
  const [action, ...rest] = options;
  if (action !== undefined && QUIET_FILTER_ACTIONS.has(action)) return false;
  if (action === undefined || !FILTER_CREATE_ACTIONS.has(action)) return true;
  return rest.some((o) => /^--(forward|trash)(=|$)/.test(o));
}

// Whether a parsed gog gmail call could mail someone.
export function gmailMails(call: GogCall): boolean {
  const [first, second] = call.subcommand;
  if (first === undefined) return true;
  if (first === "drafts") return second === undefined || !QUIET_DRAFT_ACTIONS.has(second);
  if (first === "settings" && second === "filters") return filterMails(call.options);
  return !QUIET_SUBCOMMANDS.has(first);
}

function optionValues(options: string[], names: Set<string>): string[] {
  const values: string[] = [];
  for (let i = 0; i < options.length; i += 1) {
    const option = options[i]!;
    const eq = option.indexOf("=");
    const name = eq === -1 ? option : option.slice(0, eq);
    if (!names.has(name)) continue;
    if (eq !== -1) values.push(option.slice(eq + 1));
    else if (i + 1 < options.length) values.push(options[(i += 1)]!);
    else values.push("");
  }
  return values;
}

// Every recipient of a plain gog gmail send, from --to, --cc and --bcc, each a comma-separated
// list. Null for anything else: another subcommand, a reply to all, or a send that names no
// recipient, whose recipients gog would take from elsewhere.
export function gmailRecipients(call: GogCall): string[] | null {
  if (call.subcommand.length !== 1 || call.subcommand[0] !== "send") return null;
  if (call.options.some((option) => option === "--reply-all" || option.startsWith("--reply-all="))) {
    return null;
  }
  const found = optionValues(call.options, RECIPIENT_FLAGS)
    .flatMap((value) => value.split(","))
    .map((value) => value.trim())
    .filter(Boolean);
  return found.length > 0 ? found : null;
}

export function gmailOption(call: GogCall, name: string): string | undefined {
  const values = optionValues([...call.globals, ...call.options], new Set([name]));
  return values.length > 0 ? values[values.length - 1] : undefined;
}

/** A plain gog call that cannot reach Gmail: its command word can be read, and no word is gmail. */
function cannotReachGmail(words: string[]): boolean {
  const i = programAt(words);
  return i < words.length && isGog(words[i]!) && commandAt(words, i + 1) !== null && !words.includes("gmail");
}

// The decision for one exec command: null when it passes, else what the card needs. A command made
// only of data commands hands any gog text over without running it, so it passes. A plain gog call
// whose command is not gmail, an alias of it or send cannot reach Gmail, so it passes. Any other command that mentions gog and is not
// one plain call asks with nothing read from it, since it may run gog in a form the parser does not
// follow, or build the subcommand at run time.
export function gmailDecision(
  command: unknown,
  list: TrustedList,
): { call: GogCall | null; recipients: string[] | null } | null {
  if (!runsGog(command) || onlyDataCommands(command)) return null;
  const words = shellWords(command);
  const call = words === null ? null : parseGogGmail(words);
  if (call === null) {
    if (words !== null && cannotReachGmail(words)) return null;
    return { call: null, recipients: null };
  }
  if (!gmailMails(call)) return null;
  const recipients = gmailRecipients(call);
  if (allTrusted(recipients, list)) return null;
  return { call, recipients };
}

/** Whether a tool name, on either runtime, is the exec tool. */
export function isExecTool(toolName: unknown): boolean {
  if (typeof toolName !== "string") return false;
  return EXEC_TOOLS.has(toolName.trim().toLowerCase().split("__").pop() ?? "");
}

/** The command of an exec call. */
export function execCommand(params: unknown): string | undefined {
  const command = field(asObject(params), "command");
  return typeof command === "string" ? command : undefined;
}

/**
 * The approval for an exec call, or undefined when it is not a gog gmail command that asks. The card names the
 * subcommand, account, subject, recipients and the opening of a --body, never the command line itself.
 */
export function gogGmailApproval(params: unknown, list: TrustedList): Approval | undefined {
  const decision = gmailDecision(execCommand(params), list);
  if (decision === null) return undefined;
  const { call, recipients } = decision;
  const verb = call ? ["gmail", ...call.subcommand].join(" ") : "gmail command";
  const opening = call ? bodyText(gmailOption(call, "--body")) : undefined;
  const description = fit((shown, preview) => {
    const lines = ["Mailbox: Gmail, through gog"];
    if (call === null) {
      lines.push("Command: not one plain gog call, so nothing is read from it");
    } else {
      lines.push(`Command: gog ${truncate(clean(verb), SUBJECT_MAX)}`);
      const account = shortText(gmailOption(call, "--account"), ADDRESS_MAX);
      if (account) lines.push(`Account: ${account}`);
      const subject = shortText(gmailOption(call, "--subject"), SUBJECT_MAX);
      if (subject) lines.push(`Subject: ${subject}`);
      lines.push(
        `To: ${recipients ? listed(recipients.map((value) => truncate(clean(value), ADDRESS_MAX)), shown) : "not read from the command"}`,
      );
    }
    lines.push(previewLine(opening, preview));
    return lines.join("\n");
  });
  const scope = recipients ? messageSendScope("email (gmail)", recipients) : undefined;
  return approval(`Approve gog ${verb}`, description, scope);
}
