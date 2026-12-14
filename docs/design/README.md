# Design

## One gate

OpenClaw's plugin approvals are the gate. The plugin registers one `before_tool_call` hook. For a call that can mail
someone it returns `requireApproval`; OpenClaw pauses the run, shows the card on the owner's approval surface, and
runs the call only after allow-once. Deny, a timeout or no approval surface gives the agent a denied tool result.
The plugin adds no approval flow, store or credential of its own.

## Flow of one call

1. `policy.ts` reads the tool name. MCP tools arrive as `<server>__<tool>` (embedded runtime) or
   `mcp__<server>__<tool>` (claude-cli runtime); the last two segments are the server and the tool. `exec` and
   `bash` are the exec tool on either runtime.
2. An exec call goes to `profiles/gog-gmail.ts` when `exec.gogGmail` is on, and passes otherwise.
3. An MCP call on a server in `servers` goes to that server's profile. A call on any other server passes.
4. The profile returns the approval or `undefined`.

## Modules

| File | Does |
|---|---|
| `src/index.ts` | The plugin entry: logs counts at start, registers the hook |
| `src/config.ts` | Resolves settings into profiles; re-reads them from the runtime config when they change |
| `src/policy.ts` | Tool-name parsing and routing |
| `src/trusted.ts` | The trusted-recipient list: parsing and matching |
| `src/text.ts` | Reading parameters under any casing, and building cards within OpenClaw's limits |
| `src/shell.ts` | Splitting a plain shell command into words |
| `src/profiles/ms365-softeria.ts` | Microsoft 365 tools: sends, calendar, removal |
| `src/profiles/gog-gmail.ts` | `gog gmail` commands through exec |
| `src/profiles/custom.ts` | Profiles from config |

## Card limits

OpenClaw rejects a title over 80 code points and a description over 512 after its own escaping. Cards keep under
80 and 500. When a card is too long, recipient lists shrink first to 8, 4, 2, then 1 address with a count, and the
body opening shrinks from 240 to 160, 80, then none. Invisible and control characters become spaces, because the
gateway would escape them and lengthen the text.

## Fail closed

- A send whose recipients are hidden or garbled (a MIME string body, a recipient with no address, a list that is not
  a list) asks, and shows no scope.
- A command whose text holds the word `gog` and that is not one plain call asks, with nothing read from it. The
  profile does not try to tell where a shell would run gog, because shell has too many forms (conditionals, loops,
  functions, substitutions, `xargs`) for a text check to follow. A plain `gog` call with no `gmail` word passes.
- A command line whose every command, those inside `$( )` included, is a data command passes, because it hands
  any gog text over as an argument or input and never runs it. The data commands print, read or write text: `cat`,
  `cd`, `date`, `echo`, `grep`, `head`, `ls`, `mkdir`, `printf`, `tail`, `tee`, `true`, `wc`, and `gh` with
  `api`, `issue`, `label`, `pr` or `search`. `shellCommands` in `src/shell.ts` reads the line; a leading
  `VAR=value`, a command named by a variable, and syntax it does not follow (backticks, `${ }`, subshells, process
  substitution, an open quote or heredoc) fail, so the rule above applies.
- A server mapped to a missing custom profile asks on every call.
- A trusted-recipient list that does not resolve to a string, such as a SecretRef that failed, trusts nothing.
