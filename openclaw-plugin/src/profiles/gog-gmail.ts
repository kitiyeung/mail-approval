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
import { shellWords } from "../shell.js";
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

interface Heredoc {
  delimiter: string;
  strip: boolean;
}

interface Frame {
  quote: string | null;
  parens: number;
}

// gog gmail subcommands that read, label, file or draft, and never mail anyone. Any other
// subcommand, such as send, trash, settings, forwarding or an unknown one, asks.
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
]);

// Within drafts, only send mails anyone.
const QUIET_DRAFT_ACTIONS = new Set(["create", "list", "get", "update", "delete"]);

function isGog(word: string): boolean {
  return word.split("/").pop() === "gog";
}

// Words that run the words after them as a command; gog may follow them after options.
const PREFIX_WORDS = new Set(["sudo", "env", "command", "exec", "nohup", "time", "nice", "doas"]);

// Words that run text given to them as a command or as code, so gog anywhere after one counts.
const WRAPPER_WORDS = new Set([
  "sh", "bash", "zsh", "dash", "ksh", "eval", "xargs", "ssh", "su", "timeout", "source", ".",
  "python", "python3", "node", "perl", "ruby", "deno", "bun", "awk", "osascript",
]);

// Characters that end a word where the shell reads it.
const WORD_END = /[\s;&|<>()`]/;

// Whether a command starts at index i of the raw text: after any VAR=value words and prefix
// words, the first word is gog. The word is read with its quotes and backslashes removed, as the
// shell removes them. After a prefix word, any later word of the same segment may be gog.
function startsGog(command: string, i: number): boolean {
  let prefixed = false;
  for (;;) {
    while (i < command.length && /[ \t]/.test(command[i])) i += 1;
    const start = i;
    let word = "";
    let quote: string | null = null;
    for (; i < command.length; i += 1) {
      const char = command[i];
      if (quote !== null) {
        if (char === quote) quote = null;
        else word += char;
      } else if (char === "'" || char === '"') quote = char;
      else if (char === "\\") {
        i += 1;
        word += command[i] ?? "";
      } else if (WORD_END.test(char)) break;
      else word += char;
    }
    if (word === "") return false;
    if (isGog(word)) return true;
    if (WRAPPER_WORDS.has(word.split("/").pop() ?? "")) {
      return /\bgog\b/.test(command.slice(i).replace(/['"\\]/g, ""));
    }
    // A command word that is an expansion is unknown until it runs, and its value may be set
    // anywhere earlier, so gog anywhere in the command counts.
    if (command[start] === "$") return /\bgog\b/.test(command.replace(/['"\\]/g, ""));
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) continue;
    if (PREFIX_WORDS.has(word.split("/").pop() ?? "")) prefixed = true;
    else if (!prefixed && !word.startsWith("-")) return false;
  }
}

// The delimiter of a heredoc opening at index i, just after "<<", and whether it is "<<-", which
// lets the terminator line carry leading tabs; else null.
function heredocOpening(command: string, i: number): Heredoc | null {
  const match = /^(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|([A-Za-z_][A-Za-z0-9_]*))/.exec(command.slice(i));
  return match ? { delimiter: match[2] ?? match[3] ?? match[4], strip: match[1] === "-" } : null;
}

// The index of the last character of a heredoc's terminator line, searched from index i, or -1
// when the text holds no terminator.
function heredocEnd(command: string, i: number, heredoc: Heredoc): number {
  const escaped = heredoc.delimiter.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`\\n${heredoc.strip ? "\\t*" : ""}${escaped}(?=\\n|$)`, "g");
  pattern.lastIndex = i;
  const match = pattern.exec(command);
  return match ? match.index + match[0].length - 1 : -1;
}

// Whether the raw command runs gog, read without parsing, so that a command the parser rejects is
// still recognised. gog counts only where a shell would run it: first word of the command or of a
// segment after | & ; a newline, ( or a backtick, or inside $( ), which opens a nesting level of
// its own. Text in single quotes, in double quotes outside a substitution, and in a heredoc body is
// data, so an agent writing about gog is not asked about. The gmail subcommand is not looked for
// here, because a command can build it at run time ($G, $(printf ...), xargs), so any command
// that runs gog and is not one plain call asks.
export function runsGog(command: unknown): boolean {
  if (typeof command !== "string") return false;
  if (!/\bgog\b/.test(command.replace(/['"\\]/g, ""))) return false;
  // One frame per level of $( ) nesting, each with its own quote state and plain-paren depth, so
  // a heredoc or a quote inside a substitution is read as the shell reads it.
  const frames: Frame[] = [{ quote: null, parens: 0 }];
  let heredoc: Heredoc | null = null;
  for (let i = -1; i < command.length; i += 1) {
    const char = i < 0 ? ";" : command[i];
    const frame = frames[frames.length - 1]!;
    if (frame.quote === "'") {
      if (char === "'") frame.quote = null;
      continue;
    }
    let start = false;
    if (char === "$" && command[i + 1] === "(") {
      i += 1;
      frames.push({ quote: null, parens: 0 });
      start = true;
    } else if (frame.quote === '"') {
      if (char === '"') frame.quote = null;
      else if (char === "\\") i += 1;
      else if (char === "`") start = true;
    } else if (char === "'" || char === '"') frame.quote = char;
    else if (char === "\\") i += 1;
    else if (char === "<" && command[i + 1] === "<" && command[i + 2] === "<") {
      // A here-string reads one word as input; it opens no heredoc.
      i += 2;
    } else if (char === "<" && command[i + 1] === "<") {
      heredoc = heredocOpening(command, i + 2) ?? heredoc;
      i += 1;
    } else if (char === "\n" && heredoc !== null) {
      const end = heredocEnd(command, i, heredoc);
      heredoc = null;
      if (end === -1) return false;
      i = end;
    } else if (char === ")") {
      if (frame.parens > 0) frame.parens -= 1;
      else if (frames.length > 1) {
        frames.pop();
        // A substitution closed outside quotes may sit in an assignment word, and a command
        // follows: x=$(...) gog gmail send.
        start = frames[frames.length - 1]!.quote === null;
      }
    } else if (/[;&|\n(`{]/.test(char)) {
      if (char === "(") frame.parens += 1;
      start = true;
    }
    if (start && startsGog(command, i + 1)) return true;
  }
  return false;
}

// The gog gmail call in a plain command: the subcommand words and the options after them.
// Leading VAR=value words and gog's own global flags before gmail are skipped.
export function parseGogGmail(words: string[]): GogCall | null {
  let i = 0;
  while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]!)) i += 1;
  if (i >= words.length || !isGog(words[i]!)) return null;
  const gmail = words.indexOf("gmail", i + 1);
  if (gmail === -1) return null;
  const rest = words.slice(gmail + 1);
  const subcommand: string[] = [];
  while (subcommand.length < 2 && rest.length > 0 && !rest[0]!.startsWith("-")) {
    subcommand.push(rest.shift()!);
  }
  return { subcommand, options: rest, globals: words.slice(i + 1, gmail) };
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

/** A plain call whose command word, after any VAR=value words, is gog. */
function plainGogCall(words: string[]): boolean {
  const first = words.find((word) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word));
  return first !== undefined && isGog(first);
}

// The decision for one exec command: null when it passes, else what the card needs. A plain gog
// call with no gmail word cannot reach Gmail, so it passes. Any other command that runs gog but is
// not one plain call asks with nothing read from it, since its subcommand may be built at run time.
export function gmailDecision(
  command: unknown,
  list: TrustedList,
): { call: GogCall | null; recipients: string[] | null } | null {
  if (!runsGog(command)) return null;
  const words = shellWords(command);
  const call = words === null ? null : parseGogGmail(words);
  if (call === null) {
    if (words !== null && plainGogCall(words) && !words.includes("gmail")) return null;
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
