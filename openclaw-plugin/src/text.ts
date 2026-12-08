// Reading tool parameters and writing approval cards. Shared by every profile.

/** The Gateway rejects a title over 80 code points. */
export const TITLE_MAX = 80;
/** The Gateway rejects a description over 512 code points; this keeps a margin for its own escaping. */
export const DESCRIPTION_MAX = 500;
export const ADDRESS_MAX = 64;
export const SUBJECT_MAX = 150;
export const ID_MAX = 48;
export const TIME_MAX = 40;
/** How much of a body's opening a card shows, longest first, before the card is cut down to fit. */
const PREVIEW_STEPS = [240, 160, 80, 0];
/** How long a card waits for the owner before the call is denied. */
export const TIMEOUT_MS = 600_000;
/** The Gateway shows at most five recipients of a message-send scope. */
export const SCOPE_RECIPIENTS_MAX = 5;

/** Characters the Gateway escapes as \u{...} in approval text, which lengthens it. */
const INVISIBLE =
  /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}   -   　ᅟᅠㅤﾠ]/gu;

export type Json = Record<string, unknown>;

export function isPlainObject(value: unknown): value is Json {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** An object, or a JSON string that holds one. */
export function asObject(value: unknown): Json | undefined {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  return isPlainObject(value) ? value : undefined;
}

/** A property under any casing of its name: Microsoft Graph reads names case-insensitively. */
export function field(object: Json | undefined, name: string): unknown {
  if (!object) return undefined;
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(object)) {
    if (key.toLowerCase() === wanted) return value;
  }
  return undefined;
}

/** Every value under any casing of a property name, so a call carrying both sendResponse and SendResponse is read in full. */
export function fieldAll(object: Json | undefined, name: string): unknown[] {
  if (!object) return [];
  const wanted = name.toLowerCase();
  return Object.entries(object)
    .filter(([key]) => key.toLowerCase() === wanted)
    .map(([, value]) => value);
}

export function clean(text: unknown): string {
  return String(text).replace(INVISIBLE, " ").replace(/\s+/g, " ").trim();
}

export function truncate(text: string, max: number): string {
  const points = Array.from(text);
  return points.length <= max ? text : `${points.slice(0, max - 1).join("")}…`;
}

export function shortText(value: unknown, max: number): string | undefined {
  return typeof value === "string" && clean(value) ? truncate(clean(value), max) : undefined;
}

/** The first `shown` values and a count of the rest. */
export function listed(values: string[], shown: number): string {
  const more = values.length - shown;
  const head = values.slice(0, shown).join(", ");
  return more > 0 ? `${head} and ${more} more` : head;
}

/** Display addresses from a recipient list: strings, or Graph recipients ({ emailAddress: { address, name } }). */
export function addresses(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const recipient of list) {
    if (typeof recipient === "string") {
      if (clean(recipient)) out.push(clean(recipient));
      continue;
    }
    const entry = asObject(recipient);
    const email = asObject(field(entry, "emailAddress")) ?? entry;
    const address = field(email, "address");
    const name = field(email, "name");
    const shown = typeof address === "string" && clean(address) ? address : name;
    if (typeof shown === "string" && clean(shown)) out.push(truncate(clean(shown), ADDRESS_MAX));
  }
  return out;
}

/**
 * Builds a card that fits: a long recipient list shows fewer addresses and a count, and a long body a shorter
 * opening, so every line still fits. Recipients keep their room before the opening does.
 */
export function fit(build: (shown: number, preview: number) => string): string {
  for (const shown of [8, 4, 2, 1]) {
    for (const preview of PREVIEW_STEPS) {
      const text = build(shown, preview);
      if (Array.from(text).length <= DESCRIPTION_MAX) return text;
    }
  }
  return truncate(build(1, 0), DESCRIPTION_MAX);
}

const ENTITIES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/**
 * The text of a mail body: HTML loses its style and script blocks, tags and entities, and whitespace collapses.
 * Undefined when nothing readable is left.
 */
export function bodyText(content: unknown): string | undefined {
  if (typeof content !== "string") return undefined;
  const text = content
    .replace(/<(style|script|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, name: string) => {
      if (name[0] === "#") {
        const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
        return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
      }
      return ENTITIES[name.toLowerCase()] ?? whole;
    });
  return clean(text) || undefined;
}

/** The card line that shows how the body opens, or says it is not shown. */
export function previewLine(text: string | undefined, max: number): string {
  if (!text || max <= 0) return "Body not shown.";
  return `Opens: ${truncate(text, max)}`;
}

/** The typed scope OpenClaw shows beside the card's text. Display only: it never changes the decision. */
export interface MessageSendScope {
  kind: "message-send";
  target: string;
  recipientCount: number;
  recipients: string[];
  audience: "external";
}

/** A message-send scope for recipients the call names in full. A send that asks has one recipient off the list, so its audience is external. */
export function messageSendScope(target: string, recipients: string[]): MessageSendScope {
  return {
    kind: "message-send",
    target,
    recipientCount: recipients.length,
    recipients: recipients.slice(0, SCOPE_RECIPIENTS_MAX).map((address) => truncate(clean(address), ADDRESS_MAX)),
    audience: "external",
  };
}

export interface Approval {
  requireApproval: {
    title: string;
    description: string;
    scope?: MessageSendScope;
    severity: "warning";
    allowedDecisions: Array<"allow-once" | "deny">;
    timeoutMs: number;
  };
}

/** A card the owner answers with allow-once or deny. A card no one answers denies the call when it times out. */
export function approval(title: string, description: string, scope?: MessageSendScope): Approval {
  return {
    requireApproval: {
      title: truncate(clean(title), TITLE_MAX),
      description: truncate(description, DESCRIPTION_MAX),
      ...(scope ? { scope } : {}),
      severity: "warning",
      allowedDecisions: ["allow-once", "deny"],
      timeoutMs: TIMEOUT_MS,
    },
  };
}
