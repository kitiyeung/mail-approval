# Plugin tests

Tests for `openclaw-plugin/`. They use Node's own test runner, with no extra dependencies, and run in CI with a
coverage gate.

```sh
cd openclaw-plugin
npm test                 # all tests
npm run test:coverage    # fails under 90% lines, 85% branches, 90% functions
```

| Layer | Files | What it fakes |
|---|---|---|
| Unit | `profiles`, `custom`, `config` | Nothing: the hook and its profiles are pure functions |
| Plugin entry | `plugin` | A stand-in for OpenClaw's plugin API |
| Integration | `tools/real-gateway/run.sh` ([real-gateway-run.md](real-gateway-run.md)) | Telegram, the model and the mail server; the gateway is real |

## What is covered

**ms365-softeria and gog-gmail** (`test/profiles.test.ts`)
- Every send tool asks on both name forms (`<server>__<tool>`, `mcp__<server>__<tool>`), with recipients, subject,
  deferred send time and the body's opening on the card. Reads and drafts pass.
- Calendar: a create asks only with attendees; update, delete, cancel and forward always ask; a response asks unless
  it sets `sendResponse` to false and carries nothing else.
- The trusted list: domains and addresses, case, subdomains, malformed addresses. A send or forward passes only
  when every recipient is trusted. Replies, reply-alls and draft sends always ask. Hidden or garbled recipients ask.
- The message-send scope: present only when the call names every recipient, at most five shown.
- Card limits for long lists, subjects and HTML bodies.
- `gog gmail`: sends to strangers ask, trusted sends pass, reads, labels and drafts pass, commands that cannot be
  read ask, and any command that mentions gog and is not one plain call asks: conditionals, loops, functions,
  substitutions, `xargs`, `eval`, a pager or alias that runs gog. Text that only names gog passes when every
  command on the line is a data command: issue bodies, quoted heredocs, notes and `echo`.
- Removal: deletes and moves to Deleted Items ask; other moves pass; rules that forward, redirect or delete ask;
  `graph-batch` asks unless every request is a GET, with removal on or off.

**Config** (`test/config.test.ts`)
- A server not in `servers` passes; names compare without case; no config gates nothing.
- A missing profile asks on every call and is reported.
- `exec.gogGmail` off lets `gog gmail send` pass; `removal: false` lets deletes pass while sends still ask.
- The reader follows the runtime config, falls back to the registration config, and trusts nothing it cannot read.

**Custom profiles** (`test/custom.test.ts`)
- A send to trusted recipients passes, from strings, lists, `Name <address>` and nested paths.
- One recipient off the list asks, with the card and scope.
- A missing or unreadable recipient field asks with no scope. An `askTools` call always asks. Other tools pass.

**Plugin entry** (`test/plugin.test.ts`)
- One `before_tool_call` hook; the start log has counts, never an entry.
- The entry, manifest and package agree; the manifest's server pattern admits exactly the built-in profiles and
  `custom:` names.
