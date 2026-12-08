// The plugin's settings. The gateway validates them against configSchema in openclaw.plugin.json; this file resolves
// them into what the hook uses, and reads them again from the gateway's runtime config so a change applies without a
// restart.

import { BUILT_IN_PROFILES, CUSTOM_PREFIX } from "./profiles/index.js";
import { customProfile, type CustomProfileConfig } from "./profiles/custom.js";
import type { McpProfile } from "./profiles/types.js";
import { isPlainObject } from "./text.js";
import { parseTrustedList, type TrustedList } from "./trusted.js";

export const PLUGIN_ID = "mail-approval";

export interface MailApprovalConfig {
  /** Domains and addresses separated by commas, semicolons or whitespace; a SecretRef arrives resolved. */
  trustedRecipients?: unknown;
  /** MCP server name, as in mcp.servers, to its profile: a built-in name or custom:<name>. */
  servers?: Record<string, string>;
  /** Custom profiles, by name. */
  profiles?: Record<string, CustomProfileConfig>;
  exec?: { gogGmail?: boolean };
  /** Whether a built-in profile's removal gate (deletes, Deleted Items, forwarding or deleting rules) asks. */
  removal?: boolean;
}

export interface ResolvedConfig {
  trusted: TrustedList;
  /** Lower-case server name to its profile; null when the profile it names does not exist. */
  servers: Map<string, McpProfile | null>;
  /** Lower-case server name to the profile name as configured, for the card of a missing profile. */
  profileNames: Map<string, string>;
  gogGmail: boolean;
  removal: boolean;
  /** Settings that cannot work as written. Each server they touch asks on every call. */
  problems: string[];
}

/** Only a profile the config itself holds counts, never one inherited from Object.prototype ("custom:__proto__"). */
function ownProfile(profiles: Record<string, unknown>, name: string): boolean {
  return Object.hasOwn(profiles, name) && isPlainObject(profiles[name]);
}

export function resolveConfig(raw: unknown): ResolvedConfig {
  const config: MailApprovalConfig = isPlainObject(raw) ? (raw as MailApprovalConfig) : {};
  const servers = new Map<string, McpProfile | null>();
  const profileNames = new Map<string, string>();
  const problems: string[] = [];
  const custom = isPlainObject(config.profiles) ? config.profiles : {};
  for (const [name, profileName] of Object.entries(isPlainObject(config.servers) ? config.servers : {})) {
    const server = name.trim().toLowerCase();
    const wanted = typeof profileName === "string" ? profileName.trim() : "";
    profileNames.set(server, wanted);
    let profile: McpProfile | null = null;
    if (Object.hasOwn(BUILT_IN_PROFILES, wanted)) {
      profile = BUILT_IN_PROFILES[wanted]!;
    } else if (wanted.startsWith(CUSTOM_PREFIX) && ownProfile(custom, wanted.slice(CUSTOM_PREFIX.length))) {
      profile = customProfile(custom[wanted.slice(CUSTOM_PREFIX.length)]!);
    } else {
      problems.push(`server ${server} names profile "${wanted}", which does not exist; every call on it asks`);
    }
    servers.set(server, profile);
  }
  return {
    trusted: parseTrustedList(config.trustedRecipients),
    servers,
    profileNames,
    gogGmail: config.exec?.gogGmail === true,
    removal: config.removal !== false,
    problems,
  };
}

/** The parts of the plugin API the reader uses. */
export interface ConfigSource {
  pluginConfig?: unknown;
  runtime?: { config?: { current?: () => unknown } };
}

/**
 * Reads the plugin's config from the gateway's current runtime config, which carries the resolved value of a
 * SecretRef in trustedRecipients, so a changed secret applies after a secrets reload and a config change applies at
 * once. Without a runtime config it falls back to the config captured at registration. The resolved config is kept
 * until the settings change.
 */
export function configReader(api: ConfigSource): () => ResolvedConfig {
  let lastKey: string | undefined;
  let last = resolveConfig(undefined);
  return () => {
    let raw: unknown;
    try {
      const current = api.runtime?.config?.current;
      const config = typeof current === "function" ? current() : undefined;
      raw = config
        ? (config as { plugins?: { entries?: Record<string, { config?: unknown }> } }).plugins?.entries?.[PLUGIN_ID]
            ?.config
        : api.pluginConfig;
    } catch {
      raw = undefined;
    }
    const key = JSON.stringify(raw ?? null);
    if (key !== lastKey) {
      lastKey = key;
      last = resolveConfig(raw);
    }
    return last;
  };
}
