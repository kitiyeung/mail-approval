# mail-approval

An [OpenClaw](https://openclaw.ai) plugin that asks you before an agent mails someone.

When an agent calls a mail tool that would send, reply, forward, invite or respond, the plugin pauses the call and
shows you a card on your usual approval surface (Telegram, Slack, the Control UI and the others OpenClaw supports).
The card names the mailbox, the recipients, the subject and how the body opens. You allow it once or deny it.
A send whose every recipient is on your trusted-recipient list goes through with no card.

It works with any mail MCP server: map the server to a built-in profile, or describe its tools in a custom profile.
It can also read `gog gmail` commands that agents run through `exec`.

```mermaid
flowchart TD
    A[Agent tool call] --> H{mail-approval<br/>before_tool_call}
    H -->|MCP tool: server in config.servers| P[Profile of that server<br/>ms365-softeria or custom]
    H -->|exec or bash| E{exec.gogGmail on?}
    H -->|anything else| PASS[No decision: call runs]
    E -->|no, or not a gog gmail call| PASS
    E -->|yes| G[gog-gmail parser]
    P --> K{Call can mail someone?}
    G --> K
    K -->|no| PASS
    K -->|yes| T{Every recipient on<br/>trustedRecipients?}
    T -->|yes, send or forward only| PASS
    T -->|no, or recipients unknown| R[requireApproval<br/>title, recipients, subject, opening<br/>message-send scope, allow-once or deny]
    R --> O[Your approval surface]
    O -->|allow-once| RUN[Call runs with the shown parameters]
    O -->|deny or timeout| DENY[Denied tool result]
```

## Why

OpenClaw can ask before an MCP tool runs, but that card does not show who a mail goes to, and it has no trusted list. This
plugin uses OpenClaw's documented plugin hook: a `before_tool_call` handler that returns `requireApproval` with a
`message-send` scope ("`requireApproval` pauses the agent run and asks the user through plugin approvals",
[docs.openclaw.ai/plugins/hooks/tool-policy](https://docs.openclaw.ai/plugins/hooks/tool-policy)). The decision
stays with OpenClaw's own approval flow. The plugin only decides which calls ask and what the card says.

## Install

```sh
openclaw plugins install @kitiyeung/openclaw-mail-approval@0.1.6
```

OpenClaw installs package names from ClawHub by default. Pin the version.

## Configure

Set the plugin's config under `plugins.entries.mail-approval.config`, in the Control UI or with
`openclaw config set`:

```json5
{
  // Domains and addresses, separated by commas, semicolons or spaces. Or a SecretRef to a secrets-store entry.
  trustedRecipients: "example.com, me@example.org",
  // Each mail MCP server, by its name in mcp.servers, mapped to a profile.
  servers: {
    "outlook-work": "ms365-softeria",
    "my-mail": "custom:my-mail",
  },
  // Custom profiles, for servers no built-in profile covers.
  profiles: {
    "my-mail": {
      sendTools: { send: ["to", "cc", "bcc"] }, // tool -> parameter paths that hold its recipients
      askTools: ["reply", "delete-message"],    // always ask
      subjectField: "subject",                  // optional: shown on the card
      bodyField: "body",                        // optional: the card shows how it opens
    },
  },
  exec: { gogGmail: false }, // true: read gog gmail commands run through exec or bash
  removal: true,             // built-in profiles also ask before permanent removal and forwarding or deleting rules
}
```

```sh
openclaw config set plugins.entries.mail-approval.config \
  '{"trustedRecipients":"example.com","servers":{"outlook-work":"ms365-softeria"}}' --strict-json
```

A server mapped to a profile name that does not exist fails config validation, so a typo never leaves a server
ungated. A `custom:` name with no matching entry under `profiles` makes every call on that server ask, and the
gateway log says why.

The plugin reads its config from the gateway's live config on each call, so a change applies without a restart.

### Where the cards go

The cards are OpenClaw plugin approvals. They reach you the same way as OpenClaw's other approvals: on a channel
with native approval support (Telegram, Slack and others, for the owners in `commands.ownerAllowFrom`), or by
`approvals.plugin` forwarding. See [docs.openclaw.ai/tools/exec-approvals-advanced](https://docs.openclaw.ai/tools/exec-approvals-advanced).
A run with no approval surface, such as a cron job with no chat, gets "Plugin approval unavailable", so the mail is
not sent.

## Profiles

| Profile | For | Asks before |
|---|---|---|
| `ms365-softeria` | [`@softeria/ms-365-mcp-server`](https://github.com/Softeria/ms-365-mcp-server) (Microsoft 365 through Microsoft Graph) | send, reply, reply-all, forward and draft-send, in the mailbox and shared mailboxes; calendar create with attendees, update, delete, cancel, forward; meeting responses that notify the organizer; `graph-batch` calls that write. With `removal` on: delete, move to Recoverable Items, mail rules that forward, redirect or delete (a move to Deleted Items passes) |
| `gog-gmail` (exec) | the `gog` CLI's Gmail commands, run through `exec` or `bash`, when `exec.gogGmail` is true | `gog gmail send` (also as `gog send` and `gog mail send`), draft send, reply-all, batch delete, forwarding settings, filters that forward or trash (`gog gmail trash` passes: Gmail keeps trashed mail for 30 days), and any command whose text holds the word `gog` but is not one plain `gog` call (a pipe, a conditional, a substitution, a variable, `xargs`), because shell has too many forms for a text check to follow. A command line that runs only data commands (`gh issue`, `gh pr`, `gh api`, `echo`, `printf`, `cat`, `tee` and a few others) passes, so an issue body or a note that names gog raises no card |
| `custom:<name>` | any other mail MCP server | the tools in `sendTools` (unless every recipient is trusted) and the tools in `askTools` |

Only a send or forward can skip the card, and only when the call names every recipient and each one is on your
list. A reply goes to the original sender and a draft send to the draft's saved recipients, so those always ask.

A custom send tool asks when it cannot read the recipients: a listed field that is not a string or a list of
addresses, or a call that names no recipient at all. A tool on a custom server that is in neither list passes, so
list every tool that can mail someone.

New built-in profiles are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).

## The card

```text
Approve send-mail from outlook-work
Mailbox: outlook-work
Subject: Quarterly figures
To: alex@example.com
Cc: sam@example.org
Opens: Hi Alex, the figures for the quarter are attached…
Scope: Send to 2 recipients via email (outlook-work) (external)
```

Long recipient lists and bodies are cut to fit OpenClaw's card limits. Recipients keep their room before the body
opening does.

## Where it does not hold

- A call that does not go through the gateway's tools, such as `curl` to an MCP server's HTTP endpoint from `exec`.
- Mail sent from `exec` without `gog`: another mail CLI, a script, or `curl` to a mail API. The gog-gmail profile
  reads commands; it is not a sandbox. Keep agents that should not mail freely away from `exec`, or gate `exec`
  with OpenClaw's exec approvals.
- A mail tool on a server you did not list in `servers`.
- A custom server's tool that you left out of `sendTools` and `askTools`.

## Development

```sh
cd openclaw-plugin
npm ci --ignore-scripts
npm run typecheck
npm run test:coverage            # fails under 90% lines, 85% branches, 90% functions
cd .. && tools/real-gateway/run.sh   # the packed plugin on a throwaway OpenClaw gateway
```

- [docs/plugin-tests.md](docs/plugin-tests.md): what the tests cover.
- [docs/real-gateway-run.md](docs/real-gateway-run.md): the integration test on a real gateway.
- [docs/design/README.md](docs/design/README.md) and [docs/adr/](docs/adr): how it is built and why.

## Licence

[MIT](LICENSE). Privacy: [PRIVACY.md](PRIVACY.md).
