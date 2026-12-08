// Custom profiles: the owner describes their own mail MCP server in config. A send tool asks unless every recipient
// it names is on the trusted-recipient list; an ask tool always asks; any other tool on that server passes. A
// recipient field that cannot be read, or a send that names no recipient, counts as unknown, so the call asks.

import {
  SUBJECT_MAX,
  approval,
  asObject,
  bodyText,
  clean,
  fieldAll,
  fit,
  isPlainObject,
  listed,
  messageSendScope,
  previewLine,
  shortText,
  truncate,
  ADDRESS_MAX,
  type Approval,
} from "../text.js";
import { allTrusted } from "../trusted.js";
import type { DecisionContext, McpProfile } from "./types.js";

/** A custom profile as it stands in config. */
export interface CustomProfileConfig {
  /** Tool name to the parameter paths that hold its recipients, such as ["to", "cc", "bcc"] or ["message.to"]. */
  sendTools?: Record<string, string[]>;
  /** Tools that always ask, such as a reply whose recipients the call does not carry, or a delete. */
  askTools?: string[];
  /** The parameter path of the subject, shown on the card. */
  subjectField?: string;
  /** The parameter path of the body, whose opening the card shows. */
  bodyField?: string;
}

/** What a path read gives when a name appears under two casings, such as To and to: the server may read either one. */
export const AMBIGUOUS = Symbol("ambiguous");

/**
 * The value at a dotted path such as "message.to", each name read under any casing; a JSON string is read as its
 * object. AMBIGUOUS when any name on the path appears more than once under different casings.
 */
export function valueAt(params: unknown, path: string): unknown {
  let value: unknown = params;
  for (const name of path.split(".")) {
    const object = asObject(value);
    if (object === undefined) return undefined;
    const values = fieldAll(object, name);
    if (values.length > 1) return AMBIGUOUS;
    value = values[0];
  }
  return value;
}

/** "Name <a@example.com>" gives a@example.com; a bare address stays as it is. */
function bareAddress(text: string): string {
  const match = /<([^<>]*)>\s*$/.exec(text);
  return (match ? match[1]! : text).trim();
}

const ADDRESS_KEYS = new Set(["address", "email", "emailaddress"]);

/**
 * The address of one recipient entry: a string, or an object with exactly one of address, email or emailAddress
 * (a string, or an object read the same way). Null when unreadable or when the entry carries more than one, because
 * the server may mail the other one.
 */
function entryAddress(entry: unknown): string | null {
  if (typeof entry === "string") return bareAddress(entry) || null;
  if (!isPlainObject(entry)) return null;
  const values = Object.entries(entry)
    .filter(([key]) => ADDRESS_KEYS.has(key.toLowerCase()))
    .map(([, value]) => value);
  if (values.length !== 1) return null;
  const value = values[0];
  if (typeof value === "string") return bareAddress(value) || null;
  return isPlainObject(value) ? entryAddress(value) : null;
}

/**
 * Every recipient in the listed fields: a string of addresses separated by commas or semicolons, or a list of
 * strings or recipient objects. A field the call leaves out is skipped. Null when any field cannot be read, or when
 * no field names a recipient, because then the profile cannot tell who the mail reaches.
 */
export function customRecipients(params: unknown, paths: string[]): string[] | null {
  const found: string[] = [];
  for (const path of paths) {
    const value = valueAt(params, path);
    if (value === AMBIGUOUS) return null;
    if (value === undefined || value === null) continue;
    const entries = typeof value === "string" ? value.split(/[,;]/).filter((part) => part.trim()) : value;
    if (!Array.isArray(entries)) return null;
    for (const entry of entries) {
      const address = entryAddress(entry);
      if (address === null) return null;
      found.push(address);
    }
  }
  return found.length > 0 ? found : null;
}

function lowerKeys<T>(record: Record<string, T> | undefined): Map<string, T> {
  return new Map(Object.entries(record ?? {}).map(([key, value]) => [key.trim().toLowerCase(), value]));
}

export function customProfile(config: CustomProfileConfig): McpProfile {
  const sendTools = lowerKeys(config.sendTools);
  const askTools = new Set((config.askTools ?? []).map((tool) => tool.trim().toLowerCase()));
  return {
    decide(server: string, tool: string, params: unknown, context: DecisionContext): Approval | undefined {
      const paths = sendTools.get(tool);
      if (paths === undefined && !askTools.has(tool)) return undefined;
      const recipients = paths === undefined ? null : customRecipients(params, paths);
      if (paths !== undefined && !askTools.has(tool) && allTrusted(recipients, context.trusted)) return undefined;
      const subject = config.subjectField ? shortText(valueAt(params, config.subjectField), SUBJECT_MAX) : undefined;
      const opening = config.bodyField ? bodyText(valueAt(params, config.bodyField)) : undefined;
      const description = fit((shown, preview) => {
        const lines = [`Mailbox: ${server}`];
        if (subject) lines.push(`Subject: ${subject}`);
        if (paths === undefined) lines.push("To: not read for this tool");
        else if (recipients === null) lines.push("To: not read from the call");
        else lines.push(`To: ${listed(recipients.map((value) => truncate(clean(value), ADDRESS_MAX)), shown)}`);
        lines.push(previewLine(opening, preview));
        return lines.join("\n");
      });
      const scope = recipients ? messageSendScope(`email (${server})`, recipients) : undefined;
      return approval(`Approve ${tool} from ${server}`, description, scope);
    },
  };
}
