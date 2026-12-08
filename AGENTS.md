# AGENTS.md

## Read the official docs first

- OpenClaw plugins: `docs/plugins/` in https://github.com/openclaw/openclaw (start with `building-plugins.md`,
  `manifest.md` and `hooks/tool-policy.md`). The same docs ship in `openclaw-plugin/node_modules/openclaw/docs/`
  after `npm ci`.
- Plugin approvals: `docs/tools/exec-approvals-advanced.md` in the same repository.
- ClawHub publishing: https://docs.openclaw.ai/clawhub/publishing

## Rules for this repository

- Fail closed. A call that can mail someone and that a profile cannot read in full asks. Never let an unknown shape
  pass.
- Only a call that names every recipient may skip the card, and only when every recipient is trusted.
- The plugin sends nothing anywhere and logs no address, subject or body. Logs carry counts only.
- No real addresses, message text, hostnames or tokens in code, tests or docs. Use example.com.
- Platform neutral: no hardcoded host, OS, path or network.
- English only in code, docs and commits.
- Before finishing, run `npm run typecheck` and `npm run test:coverage` in `openclaw-plugin/`, and
  `tools/real-gateway/run.sh` for a change to the hook, the manifest or the package.
