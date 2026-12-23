# mail-approval for OpenClaw

Asks you before an agent mails someone. A send, reply, forward, meeting invitation or response on your mail MCP
servers pauses until you allow it once or deny it, on your usual OpenClaw approval surface. The card shows the
mailbox, recipients, subject and how the body opens. A send whose every recipient is on your trusted list goes
through with no card.

```sh
openclaw plugins install @kitiyeung/openclaw-mail-approval@0.1.6
openclaw config set plugins.entries.mail-approval.config \
  '{"trustedRecipients":"example.com","servers":{"outlook-work":"ms365-softeria"}}' --strict-json
```

| Setting | Meaning |
|---|---|
| `trustedRecipients` | Domains and addresses, separated by commas, semicolons or spaces, or a SecretRef |
| `servers` | MCP server name to profile: `ms365-softeria` or `custom:<name>` |
| `profiles` | Custom profiles: `sendTools` (tool to recipient paths), `askTools`, `subjectField`, `bodyField` |
| `exec.gogGmail` | Also read `gog gmail` commands run through `exec` or `bash` (default off) |
| `removal` | Built-in profiles also ask before permanent removal and forwarding or deleting rules (default on) |

Full guide, profiles and limits: https://github.com/kitiyeung/mail-approval#readme

MIT licence. The plugin stores nothing and sends nothing anywhere.
