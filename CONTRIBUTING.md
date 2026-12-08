# Contributing to mail-approval

Thanks for helping. Issues and pull requests are welcome: bug reports, fixes, docs, tests and new profiles.

Develop here: fork the repository, branch, and open a pull request against `main`.

## Layout

- `openclaw-plugin/`: the OpenClaw plugin (id `mail-approval`), published on ClawHub as
  `@kitiyeung/openclaw-mail-approval`.
  - `src/policy.ts`: the hook. It sends each call to its server's profile.
  - `src/profiles/`: one file per built-in profile, plus `custom.ts` for profiles from config.
  - `src/config.ts`: the settings; the schema the gateway validates is in `openclaw.plugin.json`.
- `tools/real-gateway/`: the integration test on a throwaway OpenClaw gateway.
- `docs/`: tests, design, decisions.

## Build and test

```sh
cd openclaw-plugin && npm ci --ignore-scripts && npm run typecheck && npm run test:coverage
tools/real-gateway/run.sh
```

The plugin needs Node 24.22.1 or later. CI runs the same checks on every pull request; keep it green.

## Add a profile

A built-in profile is for a mail MCP server or mail command that many owners use. If a `custom:` profile in config
already covers your server, share that config in an issue instead.

1. Add `openclaw-plugin/src/profiles/<name>.ts`. It exports an `McpProfile` (`src/profiles/types.ts`): `decide`
   returns the approval for a call that asks and `undefined` for a call that passes. Use the helpers in `src/text.ts`
   for the card, so it stays within OpenClaw's limits.
2. Register it in `src/profiles/index.ts`, and add its name to the `servers` pattern in `openclaw.plugin.json`.
3. Add `openclaw-plugin/test/<name>.test.ts`. Cover every tool that can mail someone, a call whose recipients
   cannot be read (it must ask), a trusted send if the profile allows one, and the read and draft tools that pass.
4. Add a row to the profile table in `README.md`, with a link to the server and the version you tested.

Rules for every profile:

- List the tools by what the server's API does, with a link to its docs in a comment.
- A tool that may mail someone asks. When you cannot tell from the call, it asks.
- Only a call that names every recipient may skip the card.

## Releases

Maintainers publish. A release bumps `version` in `openclaw-plugin/package.json` and pushes a tag `plugin-v<version>`.
The release workflow checks the tag, runs the tests, packs the plugin and adds a GitHub release with the `.tgz`. The
maintainer then publishes it to ClawHub:

```sh
cd openclaw-plugin && clawhub package publish . --family code-plugin
```

By contributing you agree that your contribution is licensed under the [MIT License](LICENSE).
