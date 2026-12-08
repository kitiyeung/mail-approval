// The built-in profiles, by the name an owner maps a server to. A new built-in profile is added here, with its tests
// (CONTRIBUTING.md, Add a profile).
import { ms365Softeria } from "./ms365-softeria.js";
import type { McpProfile } from "./types.js";

export const BUILT_IN_PROFILES: Readonly<Record<string, McpProfile>> = {
  "ms365-softeria": ms365Softeria,
};

/** The prefix of a server's profile that names a custom profile in config.profiles. */
export const CUSTOM_PREFIX = "custom:";
