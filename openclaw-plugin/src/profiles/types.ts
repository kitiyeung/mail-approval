import type { Approval } from "../text.js";
import type { TrustedList } from "../trusted.js";

/** What a profile needs besides the call itself. */
export interface DecisionContext {
  trusted: TrustedList;
  /** Whether calls that remove mail, or set a rule that forwards or deletes it, ask. */
  removal: boolean;
}

/**
 * A profile knows the tools of one kind of mail MCP server: which calls can mail someone, and what the owner's
 * card shows for each. It returns the approval for a call that asks, and undefined for a call that passes.
 */
export interface McpProfile {
  decide(server: string, tool: string, params: unknown, context: DecisionContext): Approval | undefined;
}
