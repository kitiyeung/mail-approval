# ADR 0001: Profiles map mail servers to their rules

Status: accepted.

## Context

The plugin began as a private plugin for one owner. Its rules were fixed in code: two MCP server names, the tool
names of one Microsoft 365 MCP server, and a parser for `gog gmail` commands. Other owners use other mail servers
under other names, and some want to share rules for a server they use.

## Decision

- Config maps each mail MCP server, by its name in `mcp.servers`, to a **profile**. A profile knows which of the
  server's tools can mail someone and what the card shows.
- Built-in profiles ship with the plugin: `ms365-softeria` for `@softeria/ms-365-mcp-server`. Its rules moved from the
  private plugin unchanged, and so did their tests.
- A **custom profile** in config covers any other MCP server: send tools with the parameter paths of their
  recipients, and tools that always ask.
- The `gog gmail` parser is an **exec profile**, off by default (`exec.gogGmail`), because it reads every `exec` and
  `bash` call and only owners who use `gog` need it.
- The removal gate (deletes, Deleted Items, forwarding or deleting rules, writing `graph-batch` calls) is part of
  `ms365-softeria`, on by default, and `removal: false` turns it off.
- The manifest's schema accepts only a built-in name or `custom:<name>` for a server, so a typo fails validation. A
  `custom:` name with no profile makes every call on that server ask.
- New built-in profiles arrive by pull request with their tests (CONTRIBUTING.md).

## Consequences

- One `before_tool_call` hook with no matcher still gates every call, because a matcher takes exact tool ids and
  would let a call under the other runtime's name pass.
- The plugin reads its config from the gateway's runtime config on each call, so a profile change applies without a
  restart.
- A custom profile is only as complete as its tool lists: a tool left out passes. The README says so.
- A command-specific gate an owner needs for their own scripts stays in that owner's own plugin.
