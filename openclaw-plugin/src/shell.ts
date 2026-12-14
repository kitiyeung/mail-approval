// Splitting a plain shell command into words, for the profiles that read commands run through exec.

/** Shell syntax that chains, substitutes or redirects. A command carrying any of it outside single quotes is not one plain call. */
const SHELL_SYNTAX = /[;&|<>`$()\n\\]/;

/** Inside double quotes a shell still expands $, ` and \. */
const DOUBLE_QUOTED_SYNTAX = /[`$\\]/;

/**
 * Splits a command into words the way a shell does for plain words and quoted strings, or returns null when the
 * command holds shell syntax outside single quotes, or an open quote.
 */
export function shellWords(command: unknown): string[] | null {
  if (typeof command !== "string") return null;
  const words: string[] = [];
  let word = "";
  let inWord = false;
  let quote: string | null = null;
  for (const char of command) {
    if (quote === "'") {
      if (char === "'") quote = null;
      else word += char;
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = null;
      else if (DOUBLE_QUOTED_SYNTAX.test(char)) return null;
      else word += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      inWord = true;
    } else if (/\s/.test(char)) {
      if (inWord) words.push(word);
      word = "";
      inWord = false;
    } else if (SHELL_SYNTAX.test(char)) {
      return null;
    } else {
      word += char;
      inWord = true;
    }
  }
  if (quote !== null) return null;
  if (inWord) words.push(word);
  return words;
}

/** A word of a command: its text, or null when the shell would build part of it at run time. */
export type CommandWord = string | null;

interface Heredoc {
  delimiter: string;
  quoted: boolean;
  stripTabs: boolean;
}

interface Word {
  text: string;
  literal: boolean;
  quoted: boolean;
}

/** Characters that end a word outside quotes. */
const WORD_END = /[\s;&|<>()]/;

/** In a heredoc whose delimiter is not quoted, the shell still expands $, ` and \. */
const HEREDOC_EXPANSION = /[$`\\]/;

/** How deep $( ) may nest before the reader gives up, so a crafted line cannot exhaust the stack. */
const MAX_DEPTH = 16;

/** A $ that starts a parameter expansion: $name, $1, $@ and the like. */
const PARAMETER = /[A-Za-z0-9_@*#?$!-]/;

// Reads a command line into its simple commands the way a shell would, so a profile can tell which words the shell
// runs as commands and which it only hands over as arguments or input. Commands inside $( ) count as commands. It
// follows only plain shapes: quotes, escapes, $( ), parameters, pipes, lists, redirections and heredocs. Anything
// else (backticks, ${ }, $(( )), $' ', subshells, process substitution, an open quote or heredoc) gives null.
class CommandReader {
  private i = 0;
  private depth = 0;
  private readonly pending: Heredoc[] = [];
  readonly commands: CommandWord[][] = [];

  constructor(private readonly text: string) {}

  /** Reads commands to the end of the text, or, when nested, to the ) that closes a $(. */
  list(nested: boolean): boolean {
    let words: CommandWord[] = [];
    const end = () => {
      if (words.length > 0) this.commands.push(words);
      words = [];
    };
    while (this.i < this.text.length) {
      const char = this.text[this.i]!;
      if (char === "\n") {
        this.i += 1;
        end();
        if (!this.heredocs()) return false;
      } else if (char === " " || char === "\t") {
        this.i += 1;
      } else if (char === "#") {
        while (this.i < this.text.length && this.text[this.i] !== "\n") this.i += 1;
      } else if (char === ")") {
        if (!nested) return false;
        this.i += 1;
        end();
        return true;
      } else if (char === ";" || char === "&" || char === "|") {
        this.i += 1;
        end();
      } else if (char === "(") {
        return false;
      } else if (char === "<" || char === ">") {
        if (!this.redirect()) return false;
      } else {
        const word = this.word();
        if (word === null) return false;
        if (word.text !== "" || word.quoted || !word.literal) words.push(word.literal ? word.text : null);
      }
    }
    end();
    return !nested && this.pending.length === 0;
  }

  /** A redirection and its target. A heredoc's body is read at the next newline. */
  private redirect(): boolean {
    const rest = this.text.slice(this.i);
    if (/^[<>]\(/.test(rest)) return false;
    let heredoc: { stripTabs: boolean } | null = null;
    if (rest.startsWith("<<<")) {
      this.i += 3;
    } else if (rest.startsWith("<<")) {
      heredoc = { stripTabs: rest[2] === "-" };
      this.i += heredoc.stripTabs ? 3 : 2;
    } else {
      while (this.i < this.text.length && /[<>&|]/.test(this.text[this.i]!)) this.i += 1;
    }
    while (this.text[this.i] === " " || this.text[this.i] === "\t") this.i += 1;
    if (this.i >= this.text.length || WORD_END.test(this.text[this.i]!)) return false;
    const target = this.word();
    if (target === null) return false;
    if (heredoc !== null) {
      if (!target.literal) return false;
      this.pending.push({ delimiter: target.text, quoted: target.quoted, stripTabs: heredoc.stripTabs });
    }
    return true;
  }

  /** The bodies of the heredocs opened on the line just ended. */
  private heredocs(): boolean {
    while (this.pending.length > 0) {
      const { delimiter, quoted, stripTabs } = this.pending.shift()!;
      for (;;) {
        if (this.i >= this.text.length) return false;
        const newline = this.text.indexOf("\n", this.i);
        const stop = newline === -1 ? this.text.length : newline;
        const line = this.text.slice(this.i, stop);
        this.i = stop + 1;
        if ((stripTabs ? line.replace(/^\t+/, "") : line) === delimiter) break;
        if (!quoted && HEREDOC_EXPANSION.test(line)) return false;
      }
    }
    return true;
  }

  /** A $ outside single quotes: a $( ) is read as commands, a parameter makes the word not literal. */
  private dollar(word: Word): boolean {
    const next = this.text[this.i + 1];
    if (next === "(") {
      if (this.text[this.i + 2] === "(" || this.depth >= MAX_DEPTH) return false;
      this.i += 2;
      this.depth += 1;
      if (!this.list(true)) return false;
      this.depth -= 1;
      word.literal = false;
      return true;
    }
    if (next === "{" || next === "'" || next === '"') return false;
    if (next !== undefined && PARAMETER.test(next)) word.literal = false;
    word.text += "$";
    this.i += 1;
    return true;
  }

  private word(): Word | null {
    const word: Word = { text: "", literal: true, quoted: false };
    while (this.i < this.text.length) {
      const char = this.text[this.i]!;
      if (WORD_END.test(char)) break;
      if (char === "`") return null;
      if (char === "'") {
        const close = this.text.indexOf("'", this.i + 1);
        if (close === -1) return null;
        word.text += this.text.slice(this.i + 1, close);
        word.quoted = true;
        this.i = close + 1;
      } else if (char === '"') {
        word.quoted = true;
        if (!this.doubleQuoted(word)) return null;
      } else if (char === "\\") {
        const next = this.text[this.i + 1];
        if (next === undefined) return null;
        if (next !== "\n") {
          word.text += next;
          word.quoted = true;
        }
        this.i += 2;
      } else if (char === "$") {
        if (!this.dollar(word)) return null;
      } else {
        word.text += char;
        this.i += 1;
      }
    }
    return word;
  }

  private doubleQuoted(word: Word): boolean {
    this.i += 1;
    while (this.i < this.text.length) {
      const char = this.text[this.i]!;
      if (char === '"') {
        this.i += 1;
        return true;
      }
      if (char === "`") return false;
      if (char === "\\") {
        const next = this.text[this.i + 1];
        if (next === undefined) return false;
        if (next === "\n") {
          // A line continuation: both characters go.
        } else if (/[$`"\\]/.test(next)) {
          word.text += next;
        } else {
          word.text += char + next;
        }
        this.i += 2;
      } else if (char === "$") {
        if (!this.dollar(word)) return false;
      } else {
        word.text += char;
        this.i += 1;
      }
    }
    return false;
  }
}

/**
 * The simple commands of a command line, each as its words, with the commands inside $( ) among them. Null when
 * the line holds shell syntax the reader does not follow, so a caller fails closed.
 */
export function shellCommands(command: unknown): CommandWord[][] | null {
  if (typeof command !== "string") return null;
  const reader = new CommandReader(command);
  return reader.list(false) ? reader.commands : null;
}
