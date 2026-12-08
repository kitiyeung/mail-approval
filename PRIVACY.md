# Privacy

mail-approval is open-source software that you run in your own OpenClaw gateway. Nobody behind this project runs a
server, and the plugin sends nothing to us or to any third party.

- The plugin reads the parameters of an agent's tool call inside your gateway, to decide whether it asks.
- The recipients, subject and the opening of the body appear only on the approval card, which OpenClaw shows you on
  your own approval surface.
- The plugin stores nothing. It keeps no copy of any call, card or decision.
- The gateway log gets counts only (how many trusted domains and addresses, how many servers), never an address,
  subject or body.
- Your trusted-recipient list stays in your gateway's config or secrets store.
- No analytics or telemetry.

## Contact

Open an issue at https://github.com/kitiyeung/mail-approval/issues.
