// The before_tool_call policy. An MCP call on a server named in config goes to that server's profile; an exec call
// goes to the gog-gmail profile when the owner turned it on. Every other tool call passes.

import type { ResolvedConfig } from "./config.js";
import { gogGmailApproval, isExecTool } from "./profiles/gog-gmail.js";
import { ID_MAX, approval, clean, truncate, type Approval } from "./text.js";

/**
 * The embedded runtime names an MCP tool <server>__<tool>; the claude-cli runtime names it mcp__<server>__<tool>.
 * The last two segments are the server and the tool in both.
 */
export function parseToolName(toolName: unknown): { server: string; tool: string } | null {
  if (typeof toolName !== "string") return null;
  const parts = toolName.trim().toLowerCase().split("__");
  if (parts.length < 2) return null;
  return { server: parts[parts.length - 2]!, tool: parts[parts.length - 1]! };
}

/** The approval a call needs, or undefined when it passes. */
export function beforeToolCall(event: { toolName?: unknown; params?: unknown } | undefined, config: ResolvedConfig): Approval | undefined {
  // An exec call that is not a gog gmail command that asks still goes on to the server check, so a mail server's
  // own tool that happens to be named exec or bash is gated by its profile.
  if (config.gogGmail && isExecTool(event?.toolName)) {
    const gmail = gogGmailApproval(event?.params, config.trusted);
    if (gmail !== undefined) return gmail;
  }
  const parsed = parseToolName(event?.toolName);
  if (parsed === null || !config.servers.has(parsed.server)) return undefined;
  const { server, tool } = parsed;
  const profile = config.servers.get(server);
  if (!profile) {
    return approval(
      `Approve ${tool} from ${server}`,
      `Mailbox: ${server}\nProfile: "${truncate(clean(config.profileNames.get(server) ?? ""), ID_MAX)}" is not set up, so every call on this server asks.`,
    );
  }
  return profile.decide(server, tool, event?.params, { trusted: config.trusted, removal: config.removal });
}
