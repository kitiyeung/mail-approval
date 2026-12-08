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
