// mail-approval for OpenClaw: a call that would mail someone waits for the owner's approval, unless every recipient
// is on the owner's trusted-recipient list. See README.md.
import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import { PLUGIN_ID, configReader, type ConfigSource } from "./config.js";
import { beforeToolCall } from "./policy.js";
import { describeTrustedList } from "./trusted.js";

export const DESCRIPTION =
  "Asks the owner before an agent's mail call mails someone: a send, reply or forward, a meeting invitation or " +
  "response, on the mail MCP servers the owner maps to a profile, and optionally gog gmail commands run through " +
  "exec. A send whose every recipient is on the owner's trusted-recipient list passes.";

interface Api extends ConfigSource {
  registrationMode?: string;
  logger?: { info?: (message: string) => void; error?: (message: string) => void };
  on(hook: "before_tool_call", handler: (event: { toolName: string; params: Record<string, unknown>; toolKind?: string }) => unknown): void;
}

/** Registers the hook. Exported so tests can register against a stand-in for the gateway. */
export function register(api: Api): void {
  const read = configReader(api);
  if (api.registrationMode === "full") {
    const config = read();
    api.logger?.info?.(
      `${describeTrustedList(config.trusted)}; ${config.servers.size} servers mapped; gog gmail ${config.gogGmail ? "on" : "off"}`,
    );
    for (const problem of config.problems) api.logger?.error?.(`mail-approval: ${problem}`);
  }
  // No matcher: a matcher takes exact canonical tool ids, and a call whose name it does not match skips the hook, so
  // a send would pass ungated. policy.ts matches both runtimes' names.
  api.on("before_tool_call", (event) => beforeToolCall(event, read()));
}

export default definePluginEntry({
  id: PLUGIN_ID,
  name: "Mail approval",
  description: DESCRIPTION,
  register: (api) => register(api as unknown as Api),
});
