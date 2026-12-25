// Built-in profile for @softeria/ms-365-mcp-server (Microsoft 365 through Microsoft Graph). A call that has Graph
// mail someone (a send, reply or forward, a meeting invitation, update, cancellation or response), and a graph-batch
// that writes, asks. A send or forward whose every recipient is on the trusted-recipient list passes. With removal on,
// a call that deletes mail, moves it to Recoverable Items, or sets a rule that forwards or deletes asks too.

import {
  ADDRESS_MAX,
  ID_MAX,
  SUBJECT_MAX,
  TIME_MAX,
  addresses,
  approval,
  asObject,
  bodyText,
  clean,
  fieldAll,
  field,
  fit,
  isPlainObject,
  listed,
  messageSendScope,
  previewLine,
  shortText,
  truncate,
  type Approval,
  type Json,
  type MessageSendScope,
} from "../text.js";
import { allTrusted, type TrustedList } from "../trusted.js";
import type { DecisionContext, McpProfile } from "./types.js";

/**
 * The tools that deliver mail: each one posts to a Graph sendMail, reply, replyAll, forward or send action. Draft
 * tools only save a draft, so they pass; send-draft-message is the call that delivers a draft.
 */
export const SEND_TOOLS = new Set([
  "send-mail",
  "reply-mail-message",
  "reply-all-mail-message",
  "forward-mail-message",
  "send-draft-message",
  "send-shared-mailbox-mail",
  "reply-shared-mailbox-mail",
  "reply-all-shared-mailbox-mail",
  "forward-shared-mailbox-mail",
  "send-shared-mailbox-draft",
]);

/**
 * The calendar tools whose Graph call mails the attendees whenever the event is a meeting. The call does not say
 * whether the stored event is a meeting, so each one always asks: an update to a meeting mails its attendees, the
 * organizer's delete of a meeting mails each attendee a cancellation, cancel mails every attendee, and forward mails
 * the new recipients and, from an attendee, the organizer.
 */
export const EVENT_TOOLS = new Set([
  "update-calendar-event",
  "update-specific-calendar-event",
  "delete-calendar-event",
  "delete-specific-calendar-event",
  "cancel-calendar-event",
  "forward-calendar-event",
]);

/** Creating an event mails an invitation to each attendee, so a create asks only when the call names attendees. */
export const INVITE_TOOLS = new Set(["create-calendar-event", "create-specific-calendar-event"]);

/** A response mails the organizer unless the call sets sendResponse to false, whose Graph default is true. */
export const RESPONSE_TOOLS = new Set([
  "accept-calendar-event",
  "decline-calendar-event",
  "tentatively-accept-calendar-event",
]);

/**
 * The mail tools whose parameters carry every recipient: a new message and a forward. A reply goes to the original
 * message's sender, or its reply-to addresses, besides any recipient the call adds, and a draft send goes to the
 * recipients saved on the draft, so neither can be checked against the trusted-recipient list.
 */
export const LISTED_RECIPIENT_TOOLS = new Set([
  "send-mail",
  "send-shared-mailbox-mail",
  "forward-mail-message",
  "forward-shared-mailbox-mail",
]);

export const DELETE_TOOLS = new Set(["delete-mail-message", "delete-shared-mailbox-message"]);
export const MOVE_TOOLS = new Set(["move-mail-message", "move-shared-mailbox-message"]);
export const RULE_TOOLS = new Set(["create-mail-rule", "update-mail-rule"]);
// A move here is a delete the owner cannot see in the mailbox.
const PURGE_FOLDER = "recoverableitemsdeletions";
// A rule that files here removes mail unseen, on every message it matches.
const REMOVED_FOLDERS = new Set(["deleteditems", PURGE_FOLDER]);
const FORWARDING_ACTIONS = ["forwardTo", "forwardAsAttachmentTo", "redirectTo"];
const REMOVING_ACTIONS = ["delete", "permanentDelete"];
const RECIPIENT_FIELDS = ["toRecipients", "ccRecipients", "bccRecipients"];

function isDraftSend(tool: string): boolean {
  return tool === "send-draft-message" || tool === "send-shared-mailbox-draft";
}

function defaultRecipients(tool: string): string {
  if (isDraftSend(tool)) return "as saved on the draft";
  if (tool.startsWith("reply-all-")) return "everyone on the original message";
  if (tool.startsWith("reply-")) return "the sender of the original message";
  return "none given";
}

function defaultSubject(tool: string): string {
  if (isDraftSend(tool)) return "as saved on the draft";
  if (tool.startsWith("reply-") || tool.startsWith("forward-")) return "from the original message";
  return "none given";
}

export function buildTitle(server: string, tool: string): string {
  return `Approve ${tool} from ${server}`;
}

/**
 * Outlook's deferred send time, PidTagDeferredSendTime, set on a message as the extended property SystemTime 0x3FEF:
 * Exchange holds the message in the mailbox until that UTC time.
 */
const DEFERRED_SEND_ID = /^systemtime\s+0x3fef$/i;

export function deferredSendTime(message: Json | undefined): string | undefined {
  for (const list of fieldAll(message, "singleValueExtendedProperties")) {
    if (!Array.isArray(list)) continue;
    for (const property of list) {
      const id = field(asObject(property), "id");
      const value = field(asObject(property), "value");
      if (typeof id === "string" && DEFERRED_SEND_ID.test(id.trim()) && typeof value === "string") {
        return clean(value) || undefined;
      }
    }
  }
  return undefined;
}

/** Recipients, subject, any deferred send time and the opening of the body or comment, from the call's parameters. */
export function buildDescription(server: string, tool: string, params: unknown): string {
  if (!SEND_TOOLS.has(tool)) return buildCalendarDescription(server, tool, params);
  const call = asObject(params) ?? {};
  const body = asObject(field(call, "body")) ?? {};
  const message = asObject(field(body, "message")) ?? {};
  const comment = field(body, "comment") ?? field(call, "comment");
  const opening = bodyText(comment) ?? bodyText(field(asObject(field(message, "body")), "content"));
  const sendAt = deferredSendTime(message);
  const to = [...addresses(field(message, "toRecipients")), ...addresses(field(body, "toRecipients"))];
  const cc = addresses(field(message, "ccRecipients"));
  const bcc = addresses(field(message, "bccRecipients"));
  const subject = field(message, "subject");
  const sharedMailbox = field(call, "userId");
  const messageId = field(call, "messageId");

  return fit((shown, preview) => {
    const lines = [`Mailbox: ${server}`];
    if (typeof sharedMailbox === "string" && clean(sharedMailbox)) {
      lines.push(`Shared mailbox: ${truncate(clean(sharedMailbox), ADDRESS_MAX)}`);
    }
    lines.push(
      `Subject: ${typeof subject === "string" && clean(subject) ? truncate(clean(subject), SUBJECT_MAX) : defaultSubject(tool)}`,
    );
    lines.push(`To: ${to.length > 0 ? listed(to, shown) : defaultRecipients(tool)}`);
    if (cc.length > 0) lines.push(`Cc: ${listed(cc, shown)}`);
    if (bcc.length > 0) lines.push(`Bcc: ${listed(bcc, shown)}`);
    if (typeof messageId === "string" && clean(messageId)) {
      lines.push(`Message id: ${truncate(clean(messageId), ID_MAX)}`);
    }
    if (sendAt) {
      const zoned = /(z|[+-]\d{2}:?\d{2})$/i.test(sendAt);
      lines.push(`Sends at: ${truncate(sendAt, TIME_MAX)}${zoned ? "" : " UTC"}`);
    }
    lines.push(previewLine(opening, preview));
    return lines.join("\n");
  });
}

/** The server merges a top-level parameter named like a request-body property into the body, so an event property is read from both. */
function eventFields(params: unknown, name: string): unknown[] {
  const call = asObject(params) ?? {};
  const bodies = fieldAll(call, "body")
    .map(asObject)
    .filter((body): body is Json => body !== undefined);
  return [...bodies.flatMap((body) => fieldAll(body, name)), ...fieldAll(call, name)];
}

function eventField(params: unknown, name: string): unknown {
  return eventFields(params, name).find((value) => value !== undefined && value !== null);
}

/** Attendees are named when any value is given other than an empty list. */
function namesAttendees(params: unknown): boolean {
  return eventFields(params, "attendees").some(
    (value) => value !== undefined && value !== null && !(Array.isArray(value) && value.length === 0),
  );
}

/**
 * A response stays silent only when the body is an object that sets sendResponse to false and carries nothing else
 * but a text comment. The server passes such a body to Graph as it is; a body string, or a body its schema rejects,
 * reaches Graph wrapped or without the flag, and Graph then sends the response.
 */
function silentResponse(params: unknown): boolean {
  const call = isPlainObject(params) ? params : {};
  const bodies = fieldAll(call, "body");
  if (bodies.length === 0 || !bodies.every(isPlainObject)) return false;
  const objects = bodies as Json[];
  const flags = [...objects.flatMap((body) => fieldAll(body, "sendResponse")), ...fieldAll(call, "sendResponse")];
  if (flags.length === 0 || !flags.every((flag) => flag === false)) return false;
  return objects.every((body) =>
    Object.entries(body).every(([key, value]) => {
      const name = key.toLowerCase();
      if (name === "sendresponse") return true;
      return name === "comment" && (typeof value === "string" || value === null);
    }),
  );
}

/**
 * Every recipient address of a send or forward, read from the call, its body and the message in either, under any
 * casing of each property name. Null when the call hides or garbles any of them: a body or message that is not an
 * object, such as a MIME string, a recipient list that is not an array, or a recipient without an address.
 */
export function sendRecipients(tool: string, params: unknown): string[] | null {
  if (!LISTED_RECIPIENT_TOOLS.has(tool) || !isPlainObject(params)) return null;
  const bodies = fieldAll(params, "body");
  if (!bodies.every(isPlainObject)) return null;
  const holders = [params, ...(bodies as Json[])];
  const messages = holders.flatMap((holder) => fieldAll(holder, "message"));
  if (!messages.every(isPlainObject)) return null;
  const found: string[] = [];
  for (const holder of [...holders, ...(messages as Json[])]) {
    for (const name of RECIPIENT_FIELDS) {
      for (const list of fieldAll(holder, name)) {
        if (!Array.isArray(list)) return null;
        for (const recipient of list) {
          if (!isPlainObject(recipient)) return null;
          const emails = fieldAll(recipient, "emailAddress");
          if (emails.length === 0 || !emails.every(isPlainObject)) return null;
          for (const email of emails as Json[]) {
            const values = fieldAll(email, "address");
            if (values.length === 0 || !values.every((value) => typeof value === "string")) return null;
            found.push(...(values as string[]));
          }
        }
      }
    }
  }
  return found.length > 0 ? found : null;
}

/** A send or forward skips approval only when the call names at least one recipient and every one is trusted. */
export function isTrustedSend(tool: string, params: unknown, list: TrustedList): boolean {
  return allTrusted(sendRecipients(tool, params), list);
}

/** Whether a call has Graph mail someone. */
export function asksApproval(tool: string, params: unknown): boolean {
  if (SEND_TOOLS.has(tool) || EVENT_TOOLS.has(tool)) return true;
  if (INVITE_TOOLS.has(tool)) return namesAttendees(params);
  if (RESPONSE_TOOLS.has(tool)) return !silentResponse(params);
  return false;
}

type CalendarKind = "create" | "update" | "delete" | "cancel" | "forward" | "respond";

function calendarKind(tool: string): CalendarKind {
  return RESPONSE_TOOLS.has(tool) ? "respond" : (tool.split("-")[0] as CalendarKind);
}

const CALENDAR_TO: Record<CalendarKind, string> = {
  create: "Attendees: as given in the call",
  update: "Attendees: as saved on the event",
  delete: "To: every attendee, if the owner organizes the meeting",
  cancel: "To: every attendee of the meeting",
  forward: "To: none given",
  respond: "To: the meeting's organizer",
};

function timeSpan(start: unknown, end: unknown, missing: string): string | undefined {
  const at = (value: unknown) => {
    const slot = asObject(value);
    const dateTime = shortText(field(slot, "dateTime"), TIME_MAX);
    const timeZone = shortText(field(slot, "timeZone"), TIME_MAX);
    return dateTime ? truncate([dateTime, timeZone].filter(Boolean).join(" "), TIME_MAX) : undefined;
  };
  const from = at(start);
  const to = at(end);
  return from || to ? `${from ?? missing} to ${to ?? missing}` : undefined;
}

/**
 * The event's subject, time and recipients from the call's parameters, never its body or the response's comment.
 * What the call does not carry, such as a stored meeting's attendees, is named instead of listed.
 */
export function buildCalendarDescription(server: string, tool: string, params: unknown): string {
  const call = asObject(params) ?? {};
  const kind = calendarKind(tool);
  const subject = shortText(eventField(params, "subject"), SUBJECT_MAX);
  const when = timeSpan(eventField(params, "start"), eventField(params, "end"), kind === "update" ? "unchanged" : "not given");
  const proposed = asObject(eventField(params, "proposedNewTime"));
  const proposedWhen = proposed ? timeSpan(field(proposed, "start"), field(proposed, "end"), "not given") : undefined;
  const recipients = eventFields(params, kind === "forward" ? "toRecipients" : "attendees").flatMap(addresses);
  const calendarId = shortText(field(call, "calendarId"), ID_MAX);
  const eventId = shortText(field(call, "eventId"), ID_MAX);

  return fit((shown) => {
    const lines = [`Mailbox: ${server}`];
    if (calendarId) lines.push(`Calendar id: ${calendarId}`);
    lines.push(`Subject: ${subject ?? (kind === "create" ? "none given" : "as saved on the event")}`);
    if (when) lines.push(`When: ${when}`);
    if (proposedWhen) lines.push(`Proposed time: ${proposedWhen}`);
    if (recipients.length > 0) {
      const label = kind === "create" || kind === "update" ? "Attendees" : "To";
      lines.push(`${label}: ${listed(recipients, shown)}`);
    } else {
      lines.push(CALENDAR_TO[kind]);
    }
    if (eventId) lines.push(`Event id: ${eventId}`);
    if (kind === "create" || kind === "update") lines.push("Body not shown.");
    else if (kind !== "delete") lines.push("Comment not shown.");
    return lines.join("\n");
  });
}

/** The typed scope of a send or forward. Only a call that names every recipient has one. */
export function buildScope(server: string, tool: string, params: unknown): MessageSendScope | undefined {
  const recipients = sendRecipients(tool, params);
  return recipients === null ? undefined : messageSendScope(`email (${server})`, recipients);
}

// Removal: deleting mail, moving it to Recoverable Items, and rules that forward or delete.
// Moving mail to Deleted Items or any other folder, a rule that only files, marks or categorises, and a Focused Inbox override pass,
// because each is visible afterwards and undone in one step.

function shortAddresses(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  return list
    .map((entry) => {
      const e = asObject(entry);
      const email = asObject(field(e, "emailAddress")) ?? e;
      return field(email, "address") ?? (typeof entry === "string" ? entry : undefined);
    })
    .filter((a): a is string => typeof a === "string" && a.trim() !== "")
    .map((a) => truncate(clean(a), ADDRESS_MAX));
}

function firstFour(values: string[]): string {
  return listed(values, 4);
}

function folderName(id: unknown): string {
  return typeof id === "string" ? id.trim().toLowerCase() : "";
}

/** What a rule's actions do that the owner must see first: forward or redirect to whom, delete, or file into Deleted Items. */
export function riskyRuleActions(params: unknown): string[] {
  const call = asObject(params) ?? {};
  const body = asObject(field(call, "body")) ?? {};
  const actions = asObject(field(body, "actions")) ?? {};
  const out: string[] = [];
  for (const name of FORWARDING_ACTIONS) {
    const to = shortAddresses(field(actions, name));
    if (to.length > 0) out.push(`${name}: ${firstFour(to)}`);
  }
  for (const name of REMOVING_ACTIONS) if (field(actions, name) === true) out.push(name);
  if (REMOVED_FOLDERS.has(folderName(field(actions, "moveToFolder")))) out.push("moveToFolder: Deleted Items");
  return out;
}

function ruleConditions(params: unknown): string[] {
  const call = asObject(params) ?? {};
  const body = asObject(field(call, "body")) ?? {};
  const conditions = asObject(field(body, "conditions")) ?? {};
  const from = shortAddresses(field(conditions, "fromAddresses"));
  const lines: string[] = [];
  const name = shortText(field(body, "displayName"), 80);
  if (name) lines.push(`Rule: ${name}`);
  if (from.length > 0) lines.push(`From: ${firstFour(from)}`);
  return lines;
}

function messageIdLine(call: Json): string {
  return `Message id: ${truncate(clean(field(call, "messageId") ?? "not given"), ID_MAX)}`;
}

function method(request: unknown): string {
  return String(field(asObject(request), "method") ?? "GET").toUpperCase();
}

/**
 * A graph-batch call that does more than read: the approval, else undefined. A batch can carry any Graph request,
 * a sendMail among them, so it asks whatever the removal setting says.
 */
export function batchApproval(server: string, tool: string, params: unknown): Approval | undefined {
  if (tool !== "graph-batch") return undefined;
  const body = asObject(field(asObject(params) ?? {}, "body")) ?? {};
  const list = field(body, "requests");
  const requests = Array.isArray(list) ? list : null;
  if (requests !== null && requests.every((request) => method(request) === "GET")) return undefined;
  const methods = requests === null ? [] : [...new Set(requests.map(method))];
  return approval(
    buildTitle(server, tool),
    [
      `Mailbox: ${server}`,
      `Requests: ${requests === null ? "not read from the call" : `${requests.length} (${methods.join(", ")})`}`,
    ].join("\n"),
  );
}

/** A call that removes mail or sets a forwarding or deleting rule: the approval, else undefined. */
export function removalApproval(server: string, tool: string, params: unknown): Approval | undefined {
  const call = asObject(params) ?? {};
  const card = (title: string, lines: string[]) => approval(title, [`Mailbox: ${server}`, ...lines].join("\n"));
  if (DELETE_TOOLS.has(tool)) {
    return card(buildTitle(server, tool), ["Action: delete one message", messageIdLine(call)]);
  }
  if (MOVE_TOOLS.has(tool)) {
    const body = asObject(field(call, "body")) ?? {};
    if (folderName(field(body, "destinationId")) !== PURGE_FOLDER) return undefined;
    return card(`Approve ${tool} to Recoverable Items from ${server}`, [
      "Action: move one message to Recoverable Items",
      messageIdLine(call),
    ]);
  }
  if (RULE_TOOLS.has(tool)) {
    const risky = riskyRuleActions(params);
    if (risky.length === 0) return undefined;
    return card(buildTitle(server, tool), [...ruleConditions(params), `Actions: ${risky.join("; ")}`]);
  }
  return undefined;
}

export const ms365Softeria: McpProfile = {
  decide(server: string, tool: string, params: unknown, context: DecisionContext): Approval | undefined {
    const batch = batchApproval(server, tool, params);
    if (batch !== undefined) return batch;
    if (context.removal) {
      const removal = removalApproval(server, tool, params);
      if (removal !== undefined) return removal;
    }
    if (!asksApproval(tool, params)) return undefined;
    if (isTrustedSend(tool, params, context.trusted)) return undefined;
    return approval(buildTitle(server, tool), buildDescription(server, tool, params), buildScope(server, tool, params));
  },
};
