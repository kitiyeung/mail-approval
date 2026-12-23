# The integration test on a real gateway

The unit tests call the hook directly. This test runs the packed plugin in a real OpenClaw gateway and checks what an
owner sees.

```sh
cd openclaw-plugin && npm ci --ignore-scripts && cd ..
tools/real-gateway/run.sh            # or: tools/real-gateway/run.sh <folder for the logs>
```

It needs Node 24, `jq` and `curl`. CI runs it on every pull request (job `real-gateway`).

## What is real and what is faked

| Part | In this test |
|---|---|
| OpenClaw gateway | Real: the version in `openclaw-plugin/package.json` devDependencies, `openclaw gateway run`, in a temporary state folder |
| The plugin | Real: `npm pack`, then `openclaw plugins install <tgz>`, configured with `openclaw config set` from `plugin-config.json` |
| Plugin approvals, MCP client, exec tool, Telegram channel | Real |
| Telegram Bot API | Faked by `fakes.mjs`, pointed at with `channels.telegram.apiRoot`. The owner is the test user in `commands.ownerAllowFrom` |
| Model | A scripted OpenAI-compatible server in `fakes.mjs`: `mail: <address>` calls the mail server's `send`, `run: <command>` calls `exec` |
| Mail server | `test-mail-mcp.mjs`, a stdio MCP server with one `send` tool that writes each call to `test-mail.jsonl` and mails no one |

## Checks

`scenario.sh` prints PASS or FAIL for each:

1. The gateway loads the packed plugin.
2. A send to an address off the list shows an approval card on Telegram, and the card names the recipient.
3. Deny gives the agent a denied tool result, and the mail server never sees the send.
4. A send to a trusted address runs with no card and reaches the mail server.
5. A `gog gmail send` through `exec` to an address off the list shows a card naming the command; deny gives a denied
   result.
6. A `gog gmail trash` through `exec` runs with no card.
7. A `gog send` through `exec` to an address off the list shows a card, and deny holds it.

The schema check is a separate step in the same setup: `openclaw config set` with a server mapped to
`ms365-softerai` is declined with `must match pattern "^(ms365-softeria|custom:[A-Za-z0-9._-]+)$"`.

## The card, as the owner saw it

```text
🛡️ Plugin approval required
Title: Approve send from test-mail
Description: Mailbox: test-mail
Subject: Test from the scripted model
To: stranger@example.test
Opens: Hello from the real-gateway run.
Scope: Send to 1 recipient via email (test-mail) (external): stranger@example.test
Tool: test-mail__send
Plugin: mail-approval
Agent: main
ID: plugin:<id>
Expires in: 600s
Reply with: /approve plugin:<id> allow-once|deny
```

with Allow Once and Deny buttons. After `/approve plugin:<id> deny` the agent's tool result starts
`Denied by user. The tool call did not run.`

Logs stay in the run folder: `gateway.log`, `telegram.jsonl` (what the owner saw), `telegram-api.jsonl`,
`model.jsonl` and `test-mail.jsonl`.
