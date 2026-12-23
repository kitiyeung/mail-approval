// The decision logic of the two built-in profiles, ms365-softeria and gog-gmail, through the hook.
import assert from "node:assert/strict";
import test from "node:test";
import { resolveConfig } from "../src/config.js";
import { beforeToolCall as hook } from "../src/policy.js";
import { EVENT_TOOLS, INVITE_TOOLS, RESPONSE_TOOLS, SEND_TOOLS } from "../src/profiles/ms365-softeria.js";
import type { Approval } from "../src/text.js";
import { describeTrustedList, isTrustedAddress, parseTrustedList, type TrustedList } from "../src/trusted.js";

/** Two Microsoft 365 servers on the built-in profile, gog gmail on, removal on. */
const SERVERS = ["home-mail", "work-mail"];
const BASE = resolveConfig({
  servers: { "home-mail": "ms365-softeria", "work-mail": "ms365-softeria" },
  exec: { gogGmail: true },
});

type Call = { toolName?: unknown; params?: any };

function beforeToolCall(event: Call | undefined, list?: TrustedList, _context?: unknown): Approval | undefined {
  return hook(event, { ...BASE, trusted: list ?? parseTrustedList(undefined) });
}

const BODY_TEXT = "Body text that only the card's opening line may carry";

function assertApproval(result: Approval | undefined, tool: string) {
  assert.ok(result?.requireApproval, `expected requireApproval for ${tool}`);
  const approval = result!.requireApproval;
  assert.deepEqual(approval.allowedDecisions, ["allow-once", "deny"]);
  assert.equal(approval.timeoutMs, 600_000);
  assert.ok(approval.title.includes(tool), `title names ${tool}: ${approval.title}`);
  assert.ok(Array.from(approval.title).length <= 80, "title within 80 code points");
  assert.ok(!approval.title.includes("\n"), "title is one line");
  assert.ok(Array.from(approval.description).length <= 512, "description within 512 code points");
  for (const line of approval.description.split("\n")) {
    if (!line.startsWith("Opens: ")) {
      assert.ok(!line.includes(BODY_TEXT), `only the opening line carries the body: ${line}`);
    }
  }
  return approval;
}

test("embedded-runtime send-mail asks, with recipients and subject", () => {
  const result = beforeToolCall({
    toolName: "home-mail__send-mail",
    params: {
      body: {
        Message: {
          subject: "Quarterly figures",
          body: { contentType: "Text", content: BODY_TEXT },
          toRecipients: [{ emailAddress: { address: "alex@example.com", name: "Alex" } }],
          ccRecipients: [{ emailAddress: { address: "sam@example.org" } }],
          bccRecipients: [{ emailAddress: { address: "audit@example.net" } }],
        },
        SaveToSentItems: true,
      },
    },
  });
  const approval = assertApproval(result, "send-mail");
  assert.ok(approval.title.includes("home-mail"));
  assert.match(approval.description, /To: alex@example\.com/);
  assert.match(approval.description, /Cc: sam@example\.org/);
  assert.match(approval.description, /Bcc: audit@example\.net/);
  assert.match(approval.description, /Subject: Quarterly figures/);
  assert.match(approval.description, new RegExp(`Opens: ${BODY_TEXT}$`));
});

test("claude-cli send-mail on work-mail asks, camelCase keys", () => {
  const result = beforeToolCall({
    toolName: "mcp__work-mail__send-mail",
    params: {
      body: {
        message: {
          subject: "Invoice",
          body: { content: BODY_TEXT },
          toRecipients: [{ emailAddress: { address: "billing@example.com" } }],
        },
      },
    },
  });
  const approval = assertApproval(result, "send-mail");
  assert.ok(approval.title.includes("work-mail"));
  assert.match(approval.description, /To: billing@example\.com/);
  assert.match(approval.description, /Subject: Invoice/);
});

test("a reply asks and shows how its comment opens", () => {
  const result = beforeToolCall({
    toolName: "mcp__home-mail__reply-mail-message",
    params: { messageId: "AAMkAGI2TG93AAA=", body: { Comment: BODY_TEXT } },
  });
  const approval = assertApproval(result, "reply-mail-message");
  assert.match(approval.description, /To: the sender of the original message/);
  assert.match(approval.description, /Message id: AAMkAGI2TG93AAA=/);
  assert.match(approval.description, new RegExp(`Opens: ${BODY_TEXT}$`));
});

test("a forward shows its body-level recipients", () => {
  const result = beforeToolCall({
    toolName: "work-mail__forward-mail-message",
    params: {
      messageId: "AAMkAGI2TG94AAA=",
      body: {
        ToRecipients: [{ emailAddress: { address: "partner@example.com" } }],
        Comment: BODY_TEXT,
      },
    },
  });
  const approval = assertApproval(result, "forward-mail-message");
  assert.match(approval.description, /To: partner@example\.com/);
});

test("a body passed as a JSON string is read", () => {
  const result = beforeToolCall({
    toolName: "home-mail__send-mail",
    params: {
      body: JSON.stringify({
        message: {
          subject: "String body",
          toRecipients: [{ emailAddress: { address: "one@example.com" } }],
        },
      }),
    },
  });
  const approval = assertApproval(result, "send-mail");
  assert.match(approval.description, /To: one@example\.com/);
});

test("every send tool on both servers asks, in both name forms", () => {
  for (const server of SERVERS) {
    for (const tool of SEND_TOOLS) {
      for (const toolName of [`${server}__${tool}`, `mcp__${server}__${tool}`]) {
        assertApproval(beforeToolCall({ toolName, params: {} }), tool);
      }
    }
  }
});

test("a send with no parameters still asks", () => {
  assertApproval(beforeToolCall({ toolName: "work-mail__send-draft-message" }), "send-draft-message");
});

test("reads, drafts and other servers pass", () => {
  for (const toolName of [
    "home-mail__list-mail-messages",
    "mcp__home-mail__get-mail-message",
    "work-mail__create-draft-email",
    "mcp__work-mail__create-reply-draft",
    "work-mail__update-mail-message",
    "home-mail__list-calendar-events",
    "mcp__work-mail__get-calendar-view",
    "home-mail__snooze-calendar-event-reminder",
    "work-mail__create-calendar",
    "microsoft-learn__send-mail",
    "microsoft-learn__cancel-calendar-event",
    "mcp__beeper__send_message",
    "send-mail",
    "exec",
    "message",
    undefined,
  ]) {
    assert.equal(beforeToolCall({ toolName, params: {} }), undefined, `${toolName} passes`);
  }
});

test("a long recipient list and subject stay within the display caps", () => {
  const many = Array.from({ length: 60 }, (_, i) => ({
    emailAddress: { address: `person${i}@a-rather-long-example-domain.example.com` },
  }));
  const result = beforeToolCall({
    toolName: "mcp__work-mail__reply-all-shared-mailbox-mail",
    params: {
      userId: "shared@example.com",
      messageId: "A".repeat(200),
      body: { Message: { subject: "S​ubject\t".repeat(80), toRecipients: many, ccRecipients: many } },
    },
  });
  const approval = assertApproval(result, "reply-all-shared-mailbox-mail");
  assert.match(approval.description, /Shared mailbox: shared@example\.com/);
  assert.match(approval.description, /Subject: S ubject/);
  assert.match(approval.description, /To: person0@\S+ and \d+ more/);
  assert.match(approval.description, /Cc: person0@\S+ and \d+ more/);
  assert.match(approval.description, /Body not shown\.$/);
  assert.doesNotMatch(approval.description, /[​\t]/);
});

const ATTENDEES = [
  { emailAddress: { address: "alex@example.com", name: "Alex" }, type: "required" },
  { emailAddress: { address: "sam@example.org" }, type: "optional" },
];

test("a create with attendees asks and lists them, time and subject", () => {
  const result = beforeToolCall({
    toolName: "mcp__home-mail__create-calendar-event",
    params: {
      body: {
        subject: "Planning",
        body: { contentType: "Text", content: BODY_TEXT },
        start: { dateTime: "2026-10-01T09:00:00", timeZone: "Australia/Adelaide" },
        end: { dateTime: "2026-10-01T10:00:00", timeZone: "Australia/Adelaide" },
        attendees: ATTENDEES,
      },
    },
  });
  const approval = assertApproval(result, "create-calendar-event");
  assert.match(approval.description, /Subject: Planning/);
  assert.match(
    approval.description,
    /When: 2026-10-01T09:00:00 Australia\/Adelaide to 2026-10-01T10:00:00 Australia\/Adelaide/,
  );
  assert.match(approval.description, /Attendees: alex@example\.com, sam@example\.org/);
  assert.match(approval.description, /Body not shown\.$/);
});

test("a create with attendees at the top level or a body string asks", () => {
  for (const params of [
    { subject: "Flat", attendees: ATTENDEES },
    { body: { Attendees: ATTENDEES } },
    { body: JSON.stringify({ subject: "String", attendees: ATTENDEES }) },
    { calendarId: "AAMkCal=", body: { attendees: "alex@example.com" } },
  ]) {
    for (const tool of INVITE_TOOLS) {
      const approval = assertApproval(
        beforeToolCall({ toolName: `work-mail__${tool}`, params }),
        tool,
      );
      assert.match(approval.description, /Attendees: /);
    }
  }
});

test("a create without attendees passes", () => {
  for (const params of [
    {},
    undefined,
    { body: { subject: "Dentist", start: { dateTime: "2026-10-02T08:00:00", timeZone: "UTC" } } },
    { body: { subject: "Solo", attendees: [] } },
    { body: { subject: "Solo" }, attendees: null },
  ]) {
    for (const tool of INVITE_TOOLS) {
      for (const toolName of [`home-mail__${tool}`, `mcp__work-mail__${tool}`]) {
        assert.equal(beforeToolCall({ toolName, params }), undefined, `${toolName} passes`);
      }
    }
  }
});

test("a response asks unless it sets sendResponse to false", () => {
  for (const tool of RESPONSE_TOOLS) {
    for (const params of [
      {},
      undefined,
      { eventId: "AAMkEvt=" },
      { body: { Comment: BODY_TEXT } },
      { body: { SendResponse: true } },
      { body: { SendResponse: "false" } },
      { body: { SendResponse: false, Comment: 5 } },
      { body: { sendResponse: false, ProposedNewTime: {} } },
      { body: { sendResponse: false, SendResponse: true } },
      { body: { SendResponse: false }, SendResponse: true },
      { body: JSON.stringify({ SendResponse: false }) },
      { SendResponse: false },
    ]) {
      const approval = assertApproval(
        beforeToolCall({ toolName: `mcp__home-mail__${tool}`, params }),
        tool,
      );
      assert.match(approval.description, /To: the meeting's organizer/);
      assert.match(approval.description, /Comment not shown\.$/);
    }
    for (const params of [
      { eventId: "AAMkEvt=", body: { SendResponse: false } },
      { eventId: "AAMkEvt=", body: { sendResponse: false, comment: "Cannot attend." } },
      { body: { SendResponse: false, Comment: null } },
    ]) {
      assert.equal(
        beforeToolCall({ toolName: `work-mail__${tool}`, params }),
        undefined,
        `${tool} with ${JSON.stringify(params)} passes`,
      );
    }
  }
});

test("a response shows a proposed time and leaves its comment off the card", () => {
  const result = beforeToolCall({
    toolName: "work-mail__tentatively-accept-calendar-event",
    params: {
      eventId: "AAMkEvt=",
      body: {
        Comment: BODY_TEXT,
        ProposedNewTime: {
          start: { dateTime: "2026-10-03T14:00:00", timeZone: "UTC" },
          end: { dateTime: "2026-10-03T15:00:00", timeZone: "UTC" },
        },
      },
    },
  });
  const approval = assertApproval(result, "tentatively-accept-calendar-event");
  assert.match(
    approval.description,
    /Proposed time: 2026-10-03T14:00:00 UTC to 2026-10-03T15:00:00 UTC/,
  );
  assert.match(approval.description, /Event id: AAMkEvt=/);
});

test("every update, delete, cancel and calendar forward asks, in both name forms", () => {
  for (const server of SERVERS) {
    for (const tool of EVENT_TOOLS) {
      for (const toolName of [`${server}__${tool}`, `mcp__${server}__${tool}`]) {
        assertApproval(beforeToolCall({ toolName, params: {} }), tool);
        assertApproval(beforeToolCall({ toolName }), tool);
      }
    }
  }
});

test("an update names the stored attendees, or lists the new list", () => {
  const stored = assertApproval(
    beforeToolCall({
      toolName: "home-mail__update-calendar-event",
      params: {
        eventId: "AAMkEvt=",
        body: { start: { dateTime: "2026-10-01T11:00:00", timeZone: "UTC" } },
      },
    }),
    "update-calendar-event",
  );
  assert.match(stored.description, /Subject: as saved on the event/);
  assert.match(stored.description, /When: 2026-10-01T11:00:00 UTC to unchanged/);
  assert.match(stored.description, /Attendees: as saved on the event/);

  const replaced = assertApproval(
    beforeToolCall({
      toolName: "mcp__work-mail__update-specific-calendar-event",
      params: { calendarId: "AAMkCal=", eventId: "AAMkEvt=", body: { attendees: ATTENDEES } },
    }),
    "update-specific-calendar-event",
  );
  assert.match(replaced.description, /Calendar id: AAMkCal=/);
  assert.match(replaced.description, /Attendees: alex@example\.com, sam@example\.org/);
});

test("a delete, a cancel and a calendar forward say who is mailed", () => {
  const deleted = assertApproval(
    beforeToolCall({ toolName: "work-mail__delete-calendar-event", params: { eventId: "AAMkEvt=" } }),
    "delete-calendar-event",
  );
  assert.match(deleted.description, /To: every attendee, if the owner organizes the meeting/);

  const cancelled = assertApproval(
    beforeToolCall({
      toolName: "home-mail__cancel-calendar-event",
      params: { eventId: "AAMkEvt=", body: { Comment: BODY_TEXT } },
    }),
    "cancel-calendar-event",
  );
  assert.match(cancelled.description, /To: every attendee of the meeting/);

  const forwarded = assertApproval(
    beforeToolCall({
      toolName: "mcp__home-mail__forward-calendar-event",
      params: {
        eventId: "AAMkEvt=",
        body: {
          ToRecipients: [{ emailAddress: { address: "guest@example.com" } }],
          Comment: BODY_TEXT,
        },
      },
    }),
    "forward-calendar-event",
  );
  assert.match(forwarded.description, /To: guest@example\.com/);
});

test("a long calendar card stays within the display caps", () => {
  const many = Array.from({ length: 60 }, (_, i) => ({
    emailAddress: { address: `person${i}@a-rather-long-example-domain.example.com` },
  }));
  const long = "2026-10-01T09:00:00.0000000".repeat(4);
  const result = beforeToolCall({
    toolName: "work-mail__update-specific-calendar-event",
    params: {
      calendarId: "C".repeat(200),
      eventId: "E".repeat(200),
      body: {
        subject: "S\u200bubject\t".repeat(80),
        start: { dateTime: long, timeZone: "Z".repeat(200) },
        end: { dateTime: long, timeZone: "Z".repeat(200) },
        attendees: many,
      },
    },
  });
  const approval = assertApproval(result, "update-specific-calendar-event");
  assert.match(approval.description, /Attendees: person0@\S+ and \d+ more/);
  assert.match(approval.description, /Body not shown\.$/);
  assert.doesNotMatch(approval.description, /[\u200b\t]/);
});

// The trusted-recipient list, with example names only.
const TRUSTED = parseTrustedList("example.com, @Example.ORG;\nOwner@Example.net  printer@example.net");

function mail(address: string) {
  return { emailAddress: { address, name: "Someone" } };
}

function sendTo({ to = [], cc = [], bcc = [] }: { to?: string[]; cc?: string[]; bcc?: string[] }) {
  return {
    body: {
      message: {
        subject: "Status",
        body: { content: BODY_TEXT },
        toRecipients: to.map(mail),
        ccRecipients: cc.map(mail),
        bccRecipients: bcc.map(mail),
      },
    },
  };
}

test("the list parses domains and addresses from commas, semicolons and whitespace", () => {
  assert.deepEqual([...TRUSTED.domains].sort(), ["example.com", "example.org"]);
  assert.deepEqual([...TRUSTED.addresses].sort(), ["owner@example.net", "printer@example.net"]);
  assert.equal(parseTrustedList(undefined).domains.size, 0);
  assert.equal(parseTrustedList({ source: "store", provider: "default", id: "X" }).addresses.size, 0);
  assert.equal(describeTrustedList(TRUSTED), "mail-approval: trusted-recipient list holds 2 domains and 2 addresses");
  assert.match(describeTrustedList(parseTrustedList("")), /no trusted-recipient list/);
});

test("a domain matches the whole part after the @ and an address matches exactly, in any case", () => {
  assert.ok(isTrustedAddress("Anyone@EXAMPLE.com", TRUSTED));
  assert.ok(isTrustedAddress(" someone@example.org ", TRUSTED));
  assert.ok(isTrustedAddress("OWNER@example.NET", TRUSTED));
  assert.ok(!isTrustedAddress("other@example.net", TRUSTED), "an address entry trusts no other address at its domain");
  assert.ok(!isTrustedAddress("someone@mail.example.com", TRUSTED), "a subdomain is not the domain");
  assert.ok(!isTrustedAddress("someone@example.com.evil.test", TRUSTED));
  assert.ok(!isTrustedAddress("someone@notexample.com", TRUSTED));
  assert.ok(!isTrustedAddress("a@b@example.com", TRUSTED));
  assert.ok(!isTrustedAddress("someone @example.com", TRUSTED));
  assert.ok(!isTrustedAddress("@example.com", TRUSTED));
  assert.ok(!isTrustedAddress("example.com", TRUSTED));
  assert.ok(!isTrustedAddress(undefined, TRUSTED));
});

test("a send whose every to, cc and bcc recipient is trusted passes, on both servers and name forms", () => {
  const params = sendTo({ to: ["a@example.com"], cc: ["owner@example.net"], bcc: ["b@EXAMPLE.org"] });
  for (const name of ["home-mail__send-mail", "mcp__work-mail__send-mail"]) {
    assert.equal(beforeToolCall({ toolName: name, params }, TRUSTED), undefined, name);
  }
  assert.equal(
    beforeToolCall({ toolName: "work-mail__send-shared-mailbox-mail", params: { userId: "shared", ...params } }, TRUSTED),
    undefined,
  );
});

test("one recipient off the list, in to, cc or bcc, makes the send ask", () => {
  for (const params of [
    sendTo({ to: ["a@example.com", "stranger@example.test"] }),
    sendTo({ to: ["a@example.com"], cc: ["stranger@example.test"] }),
    sendTo({ to: ["a@example.com"], bcc: ["stranger@example.test"] }),
    sendTo({ to: ["a@example.com"], cc: ["other@example.net"] }),
  ]) {
    assertApproval(beforeToolCall({ toolName: "home-mail__send-mail", params }, TRUSTED), "send-mail");
  }
});

test("a send whose recipients the call hides or garbles asks", () => {
  const cases = [
    {},
    sendTo({}),
    { body: "Q29udGVudC1UeXBlOiB0ZXh0L3BsYWlu" },
    { body: JSON.stringify(sendTo({ to: ["a@example.com"] }).body) },
    { body: { message: "a@example.com" } },
    { body: { message: { toRecipients: "a@example.com" } } },
    { body: { message: { toRecipients: ["a@example.com"] } } },
    { body: { message: { toRecipients: [{ emailAddress: { name: "No address" } }] } } },
    { body: { message: { toRecipients: [{ address: "a@example.com" }] } } },
    { body: { message: { toRecipients: [mail("a@example.com")], ToRecipients: [mail("stranger@example.test")] } } },
    { body: { message: { toRecipients: [{ emailAddress: { address: "a@example.com", Address: "stranger@example.test" } }] } } },
    { body: { message: { toRecipients: [mail("a@example.com")] } }, message: { ccRecipients: [mail("stranger@example.test")] } },
    { body: { message: { toRecipients: [mail("a@example.com")] }, toRecipients: [mail("stranger@example.test")] } },
  ];
  for (const params of cases) {
    assertApproval(beforeToolCall({ toolName: "home-mail__send-mail", params }, TRUSTED), "send-mail");
  }
});

test("a forward to trusted recipients passes, from the body or its message", () => {
  for (const body of [
    { comment: BODY_TEXT, toRecipients: [mail("a@example.com")] },
    { comment: BODY_TEXT, message: { toRecipients: [mail("owner@example.net")] } },
  ]) {
    assert.equal(
      beforeToolCall({ toolName: "home-mail__forward-mail-message", params: { messageId: "m1", body } }, TRUSTED),
      undefined,
    );
  }
  assertApproval(
    beforeToolCall(
      {
        toolName: "home-mail__forward-mail-message",
        params: { messageId: "m1", body: { toRecipients: [mail("a@example.com"), mail("stranger@example.test")] } },
      },
      TRUSTED,
    ),
    "forward-mail-message",
  );
});

test("replies, reply-alls and draft sends ask even when every named recipient is trusted", () => {
  const params = { messageId: "m1", ...sendTo({ to: ["a@example.com"] }) };
  for (const tool of [
    "reply-mail-message",
    "reply-all-mail-message",
    "send-draft-message",
    "reply-shared-mailbox-mail",
    "reply-all-shared-mailbox-mail",
    "send-shared-mailbox-draft",
  ]) {
    assertApproval(beforeToolCall({ toolName: `home-mail__${tool}`, params }, TRUSTED), tool);
  }
});

test("calendar calls ask as before, whatever the list holds", () => {
  const params = { body: { subject: "Sync", attendees: [mail("a@example.com")] } };
  assertApproval(beforeToolCall({ toolName: "home-mail__create-calendar-event", params }, TRUSTED), "create-calendar-event");
  assertApproval(beforeToolCall({ toolName: "home-mail__update-calendar-event", params }, TRUSTED), "update-calendar-event");
});

test("with no list, or an empty one, every send asks", () => {
  const params = sendTo({ to: ["a@example.com"] });
  for (const list of [undefined, parseTrustedList(undefined), parseTrustedList(" ; ")]) {
    assertApproval(beforeToolCall({ toolName: "home-mail__send-mail", params }, list), "send-mail");
  }
});

test("a send that names its recipients carries a message-send scope", () => {
  const result = beforeToolCall({
    toolName: "mcp__work-mail__send-mail",
    params: {
      body: {
        message: {
          subject: "Invoice",
          body: { contentType: "Text", content: BODY_TEXT },
          toRecipients: [1, 2, 3, 4, 5, 6].map((n) => ({
            emailAddress: { address: `person${n}@example.com` },
          })),
          ccRecipients: [{ emailAddress: { address: "cc@example.org" } }],
        },
      },
    },
  });
  const approval = assertApproval(result, "send-mail");
  assert.deepEqual(approval.scope, {
    kind: "message-send",
    target: "email (work-mail)",
    recipientCount: 7,
    recipients: [1, 2, 3, 4, 5].map((n) => `person${n}@example.com`),
    audience: "external",
  });
});

test("a forward with one untrusted recipient among trusted ones scopes all of them", () => {
  const result = beforeToolCall(
    {
      toolName: "home-mail__forward-mail-message",
      params: {
        messageId: "AAMk-1",
        body: {
          toRecipients: [
            { emailAddress: { address: "owner@owner.example" } },
            { emailAddress: { address: "stranger@example.com" } },
          ],
        },
      },
    },
    parseTrustedList("owner.example"),
  );
  const approval = assertApproval(result, "forward-mail-message");
  assert.equal(approval.scope?.recipientCount, 2);
  assert.deepEqual(approval.scope?.recipients, ["owner@owner.example", "stranger@example.com"]);
});

test("a reply, a draft send and a calendar call carry no scope", () => {
  for (const [toolName, params] of <Array<[string, unknown]>>[
    ["home-mail__reply-mail-message", { messageId: "AAMk-2", body: { comment: BODY_TEXT } }],
    ["work-mail__send-draft-message", { messageId: "AAMk-3" }],
    ["home-mail__cancel-calendar-event", { eventId: "AAMk-4", body: { comment: BODY_TEXT } }],
  ]) {
    const result = beforeToolCall({ toolName, params });
    const approval = assertApproval(result, toolName.split("__").pop()!);
    assert.equal(approval.scope, undefined, `${toolName} has no scope`);
  }
});

test("a send whose recipients are hidden in a MIME string carries no scope", () => {
  const result = beforeToolCall({
    toolName: "home-mail__send-mail",
    params: { body: "To: someone@example.com\r\nSubject: hi\r\n\r\nbody" },
  });
  const approval = assertApproval(result, "send-mail");
  assert.equal(approval.scope, undefined);
});

const GMAIL_TRUSTED = parseTrustedList("owner.example owner@gmail.com");

function execCall(command: string, toolName = "exec"): Call {
  return { toolName, params: { command } };
}

test("a gog gmail send to a third party asks, with recipients and its opening", () => {
  const result = beforeToolCall(
    execCall(
      `gog gmail send --account owner@gmail.com --to someone@example.com --cc owner@gmail.com --subject "Hardship letter" --body "${BODY_TEXT}"`,
    ),
    GMAIL_TRUSTED,
  );
  const approval = assertApproval(result, "gmail send");
  assert.match(approval.description, /To: someone@example.com, owner@gmail.com/);
  assert.match(approval.description, /Subject: Hardship letter/);
  assert.match(approval.description, /Account: owner@gmail.com/);
  assert.match(approval.description, new RegExp(`Opens: ${BODY_TEXT}$`));
  assert.deepEqual(approval.scope, {
    kind: "message-send",
    target: "email (gmail)",
    recipientCount: 2,
    recipients: ["someone@example.com", "owner@gmail.com"],
    audience: "external",
  });
});

test("a gog gmail send to the owner's own addresses and domains passes", () => {
  for (const command of [
    "gog gmail send --to owner@gmail.com --subject Note --body hi",
    "/home/linuxbrew/.linuxbrew/bin/gog gmail send --to=a@owner.example,Owner@Gmail.com --body-file ./m.txt",
    "GOG_ACCOUNT=owner@gmail.com gog --json gmail send --to owner@gmail.com --bcc b@owner.example --body 'x; y'",
  ]) {
    assert.equal(beforeToolCall(execCall(command), GMAIL_TRUSTED), undefined, command);
  }
});

test("the claude-cli shell tool is read like exec", () => {
  const result = beforeToolCall(
    execCall("gog gmail send --to someone@example.com --body hi", "Bash"),
    GMAIL_TRUSTED,
  );
  assertApproval(result, "gmail send");
});

test("gog gmail reads, labels and drafts pass", () => {
  for (const command of [
    "gog --readonly gmail search 'in:inbox' --json --max 5 --account auto",
    "gog gmail messages search \"from:ryanair.com\" --max 20",
    "gog gmail thread get 18c2 --json",
    "gog gmail labels list",
    "gog gmail drafts create --to someone@example.com --subject Hi --body-file ./m.txt",
    "gog calendar list",
    "ls -la",
    "echo gmail is great",
  ]) {
    assert.equal(beforeToolCall(execCall(command), GMAIL_TRUSTED), undefined, command);
  }
});

test("gog gmail commands that may mail someone, or that cannot be read, ask", () => {
  for (const [command, title] of [
    ["gog gmail drafts send r123", "gmail drafts send"],
    ["gog gmail send --to owner@gmail.com --reply-all --reply-to-message-id m1 --body x", "gmail send"],
    ["gog gmail send --reply-to-message-id m1 --body x", "gmail send"],
    ["gog gmail settings forwarding add someone@example.com", "gmail settings forwarding"],
    ["gog gmail", "gmail"],
    ["gog gmail send --to owner@gmail.com --body x; gog gmail send --to x@example.com --body y", "gmail command"],
    ["cat m.txt | gog gmail send --to owner@gmail.com --body-file -", "gmail command"],
    ['gog gmail send --to "$TO" --body x', "gmail command"],
    ["sudo gog gmail send --to owner@gmail.com --body x", "gmail command"],
    ["gog gmail send --to owner@gmail.com --body 'unclosed", "gmail command"],
    ["echo hi;gog gmail send --to x@example.com --body y", "gmail command"],
    ["true&&gog gmail send --to x@example.com --body y", "gmail command"],
    ["x|gog gmail send --to x@example.com --body y", "gmail command"],
    ["$(gog gmail send --to x@example.com --body y)", "gmail command"],
    ["(gog gmail send --to x@example.com --body y)", "gmail command"],
    ["`gog gmail send --to x@example.com --body y`", "gmail command"],
    ["gog gm''ail send --to x@example.com --body y", "gmail send"],
    ['g"o"g gmail send --to x@example.com --body y', "gmail send"],
    ["g\\og gmail send --to x@example.com --body y", "gmail command"],
  ]) {
    const result = beforeToolCall(execCall(command), GMAIL_TRUSTED);
    const approval = assertApproval(result, title);
    assert.ok(!approval.description.includes("$TO"), "command line not shown");
  }
});

test("text the shell never runs passes, when every command it runs is a data command", () => {
  for (const command of [
    'gh issue create --title "send fix" --body "The agent ran gog gmail send --to x@example.com"',
    "gh issue create --body 'gog gmail send --to x@example.com'",
    'echo "gog gmail send --to x@example.com"',
    "echo gog gmail send --to x@example.com",
    "cat > note.md <<'EOF'\ngog gmail send --to x@example.com\nEOF",
    'cat <<"EOF" >> note.md\n$(gog gmail send --to x@example.com)\nEOF',
    "cat <<\\EOF\n`gog gmail send`\nEOF",
    "cat <<EOF | tee note.md\nrun gog gmail send --to x@example.com\nEOF",
    "cat <<-EOF\n\tgog gmail send --to x@example.com\n\tEOF",
    'echo "$(date) gog gmail send --to x@example.com"',
    "gh issue create --title x --body \"$(cat <<'EOF'\nThe `gog gmail watch serve` hook\nEOF\n)\"",
    "gh issue create --body \"$(cat <<'EOF'\nThe gog gmail watch serve hook\nEOF\n)\" 2>&1 | tail -n 1",
    'gh api repos/o/r/issues -f body="mentions gog gmail watch serve"',
    'gh pr comment 1 --body "gog gmail send" && echo done; echo "$HOME" > /dev/null',
    "mkdir -p notes && printf '%s\\n' 'gog gmail send --to x@example.com' > notes/a.md",
    'grep -n "gog gmail" notes/a.md # the gog gmail send line',
    "echo one \\\n  gog gmail send --to x@example.com",
    "echo gog gmail send >| f; true",
    "cat <<< 'gog gmail send --to x@example.com'",
    'echo "a \\"gog gmail send\\" \\$ \\z"',
    "echo $ 'gog gmail send'",
    "echo " + "$(echo ".repeat(16) + "gog" + ")".repeat(16),
  ]) {
    assert.equal(beforeToolCall(execCall(command), GMAIL_TRUSTED), undefined, command);
  }
});

test("a gog mention asks when the command line could run it", () => {
  for (const command of [
    'sessions_send --message \'exec({command:"gog --readonly gmail search in:inbox"})\'',
    "echo 'gog gmail send --to x@example.com' | sh",
    "eval \"gog gmail send --to x@example.com\"",
    "x='gog gmail send --to x@example.com'; $x",
    "'gog' gmail send --to x@example.com",
    "g'o'g gmail send --to x@example.com",
    "\\gog gmail send --to x@example.com",
    "PAGER='gog gmail send --to x@example.com' gh issue view 1",
    "gh alias set --shell s 'gog gmail send --to x@example.com'",
    "gh --repo o/r issue create --body 'gog gmail send'",
    "gh # gog",
    "$GH issue create --body 'gog gmail send'",
    "echo \"`gog gmail send --to x@example.com`\"",
    "echo ${x:-$(gog gmail send --to x@example.com)}",
    "echo $((1)) gog",
    "echo $'gog gmail send'",
    'echo $"gog gmail send"',
    "cat <(gog gmail send --to x@example.com)",
    "(echo gog)",
    "echo gog)",
    "echo $(echo gog",
    "echo \"gog gmail send",
    'echo "gog \\',
    "echo gog \\",
    "echo 'gog",
    "cat <<EOF\ngog gmail send",
    "cat <<'EOF'\ngog gmail send",
    "cat <<EOF | tee n\n$(gog gmail send --to x@example.com)\nEOF",
    "cat <<$D\ngog\n$D",
    "echo gog; cat <<",
    "cat < ;gog",
    "echo gog > \"$(gog gmail send --to x@example.com)\"",
    "find . -exec gog gmail send --to x@example.com \\;",
    "awk 'BEGIN{system(\"gog gmail send --to x@example.com\")}'",
    "xargs gog < args.txt",
    "echo " + "$(echo ".repeat(17) + "gog" + ")".repeat(17),
  ]) {
    assertApproval(beforeToolCall(execCall(command), GMAIL_TRUSTED), "gmail");
  }
});

test("a gog gmail call in command position asks wherever the shell puts it", () => {
  for (const command of [
    "cd x && gog gmail send --to x@example.com --body y",
    "GOG_X=1 gog gmail send --to x@example.com --body y",
    "gog gmail send --to x@example.com --body y | tee x",
    "echo hi\ngog gmail send --to x@example.com --body y",
    "true || gog gmail send --to x@example.com --body y",
    "sudo -u root gog gmail send --to x@example.com --body y",
    "env GOG_X=1 gog gmail send --to x@example.com --body y",
    "bash -c 'gog gmail send --to x@example.com --body y'",
    'ssh host "gog gmail send --to x@example.com --body y"',
    'gh issue create --body "$(gog gmail send --to x@example.com --body y)"',
    "cat <<EOF\nhi\nEOF\ngog gmail send --to x@example.com --body y",
    "gh issue create --body \"$(cat <<'EOF'\nhi\nEOF\n)\"; gog gmail send --to x@example.com --body y",
    "gh issue create --body \"$(cat <<'EOF'\nhi\nEOF\n; gog gmail send --to x@example.com --body y)\"",
    "gh issue create --body \"$(echo (a) ; gog gmail send --to x@example.com --body y)\"",
    "bash <<EOF\ngog gmail send --to x@example.com --body y\nEOF",
    "cat <<EOF | sh\ngog gmail send --to x@example.com --body y\nEOF",
    'cat <<< "x"\ngog gmail send --to x@example.com --body y',
    "cat <<-EOF\n\tEOF\ngog gmail send --to x@example.com --body y",
    "x=$(cat <<EOF\nhi\nEOF\n) gog gmail send --to x@example.com --body y",
    'c="gog gmail send --to x@example.com --body y"; $c',
    "python3 -c 'import os; os.system(\"gog gmail send --to x@example.com --body y\")'",
    "node -e 'require(\"child_process\").execSync(\"gog gmail send --to x --body y\")'",
  ]) {
    assertApproval(beforeToolCall(execCall(command), GMAIL_TRUSTED), "gmail");
  }
});

test("with no trusted list every gog gmail send asks", () => {
  assertApproval(
    beforeToolCall(execCall("gog gmail send --to owner@gmail.com --body hi"), undefined),
    "gmail send",
  );
});

test("an HTML body shows as text, cut to fit the card", () => {
  const html =
    "<html><head><style>p{color:red}</style></head><body><p>Hi&nbsp;Sam,</p><p>The &amp; report&#33;</p>" +
    "<p>" + "word ".repeat(200) + "</p></body></html>";
  const result = beforeToolCall({
    toolName: "home-mail__send-mail",
    params: {
      body: {
        message: {
          subject: "Report",
          body: { contentType: "HTML", content: html },
          toRecipients: [{ emailAddress: { address: "sam@example.org" } }],
        },
      },
    },
  });
  const approval = assertApproval(result, "send-mail");
  assert.match(approval.description, /Opens: Hi Sam, The & report! word word/);
  assert.match(approval.description, /…$/);
  assert.doesNotMatch(approval.description, /color:red|<p>/);
});

test("a long recipient list keeps its room before the opening does", () => {
  const many = Array.from({ length: 6 }, (_, i) => ({
    emailAddress: { address: `person${i}@a-rather-long-example-domain.example.com` },
  }));
  const result = beforeToolCall({
    toolName: "home-mail__send-mail",
    params: {
      body: {
        message: {
          subject: "Many",
          body: { content: "start ".repeat(100) },
          toRecipients: many,
        },
      },
    },
  });
  const approval = assertApproval(result, "send-mail");
  assert.match(approval.description, /person5@/);
});

test("a deferred send shows the time Outlook holds it until", () => {
  const result = beforeToolCall({
    toolName: "mcp__home-mail__send-mail",
    params: {
      body: {
        message: {
          subject: "Later",
          body: { content: "See you" },
          toRecipients: [{ emailAddress: { address: "sam@example.org" } }],
          singleValueExtendedProperties: [{ id: "SystemTime 0x3FEF", value: "2026-10-05T23:00:00Z" }],
        },
      },
    },
  });
  const approval = assertApproval(result, "send-mail");
  assert.match(approval.description, /Sends at: 2026-10-05T23:00:00Z$/m);
  const bare = beforeToolCall({
    toolName: "mcp__home-mail__send-mail",
    params: {
      body: {
        message: {
          toRecipients: [{ emailAddress: { address: "sam@example.org" } }],
          singleValueExtendedProperties: [{ id: "systemtime 0x3fef", value: "2026-10-05T23:00:00" }],
        },
      },
    },
  });
  assert.match(bare!.requireApproval.description, /Sends at: 2026-10-05T23:00:00 UTC$/m);
});

test("a gog gmail send with its body in a file shows no opening", () => {
  const result = beforeToolCall(
    execCall("gog gmail send --to someone@example.com --subject Note --body-file ./m.txt"),
    GMAIL_TRUSTED,
  );
  const approval = assertApproval(result, "gmail send");
  assert.match(approval.description, /Body not shown\.$/);
});

// The removal gate of ms365-softeria.

test("deleting a message, or moving it to Recoverable Items, asks", () => {
  for (const [toolName, params, tool] of <Array<[string, unknown, string]>>[
    ["home-mail__delete-mail-message", { messageId: "AAMk-1" }, "delete-mail-message"],
    ["work-mail__move-mail-message", { messageId: "AAMk-2", body: { DestinationId: "RecoverableItemsDeletions" } }, "move-mail-message"],
    ["mcp__home-mail__move-mail-message", { messageId: "AAMk-3", body: { destinationId: "recoverableitemsdeletions" } }, "move-mail-message"],
  ]) {
    const approval = assertApproval(beforeToolCall({ toolName, params }), tool);
    assert.match(approval.description, /Message id: AAMk-/);
  }
});

test("moving a message to Deleted Items or any other folder passes", () => {
  for (const destinationId of ["deleteditems", "DeletedItems", "archive", "inbox", "AAMkAGI2folder"]) {
    const result = beforeToolCall({
      toolName: "home-mail__move-mail-message",
      params: { messageId: "AAMk-1", body: { destinationId } },
    });
    assert.equal(result, undefined, destinationId);
  }
});

test("a mail rule that forwards, redirects or deletes asks; one that files passes", () => {
  const from = { fromAddresses: [{ emailAddress: { address: "news@example.com" } }] };
  for (const actions of [
    { forwardTo: [{ emailAddress: { address: "someone@example.com" } }] },
    { redirectTo: [{ emailAddress: { address: "someone@example.com" } }] },
    { delete: true },
    { permanentDelete: true },
    { moveToFolder: "deleteditems" },
  ]) {
    const approval = assertApproval(
      beforeToolCall({
        toolName: "home-mail__create-mail-rule",
        params: { mailFolderId: "inbox", body: { displayName: "Noise", conditions: from, actions } },
      }),
      "create-mail-rule",
    );
    assert.match(approval.description, /From: news@example.com/);
    assert.match(approval.description, /Actions: /);
  }
  for (const actions of [{ moveToFolder: "AAMkGitHub" }, { markAsRead: true, assignCategories: ["Bulk"] }]) {
    const result = beforeToolCall({
      toolName: "work-mail__update-mail-rule",
      params: { body: { conditions: from, actions } },
    });
    assert.equal(result, undefined, JSON.stringify(actions));
  }
});

test("a Focused Inbox override passes", () => {
  const result = beforeToolCall({
    toolName: "home-mail__create-focused-inbox-override",
    params: { body: { classifyAs: "focused", senderEmailAddress: { address: "gp@example.com" } } },
  });
  assert.equal(result, undefined);
});

test("graph-batch passes when it only reads and asks otherwise", () => {
  const read = { body: { requests: [{ id: "1", method: "GET", url: "/me/mailFolders/inbox/messages" }] } };
  assert.equal(beforeToolCall({ toolName: "home-mail__graph-batch", params: read }), undefined);
  const write = { body: { requests: [{ id: "1", method: "POST", url: "/me/sendMail", body: {} }] } };
  assertApproval(beforeToolCall({ toolName: "home-mail__graph-batch", params: write }), "graph-batch");
  assertApproval(beforeToolCall({ toolName: "home-mail__graph-batch", params: { body: "x" } }), "graph-batch");
});

test("gog gmail trash, archive, mark-read and plain filters pass", () => {
  for (const command of [
    "gog gmail trash 18c1 18c2",
    "gog mail trash --query from:news@example.com",
    "gog --account a@example.com gmail trash 18c1",
    "gog gmail archive 18c1 18c2",
    "gog gmail mark-read 18c1",
    "gog gmail settings filters create --from news@example.com --archive --add-label Bulk",
    "gog gmail settings filters create --from gp@example.com --never-spam --important",
    "gog gmail settings filters list",
    "gog gmail settings filters delete ANe1",
  ]) {
    assert.equal(beforeToolCall(execCall(command), GMAIL_TRUSTED), undefined, command);
  }
  for (const command of [
    "gog gmail settings filters create --from news@example.com --trash",
    "gog gmail settings filters create --from x@example.com --forward=someone@example.com",
    "gog gmail settings forwarding create someone@example.com",
    "gog gmail batch delete 18c1",
  ]) {
    assert.ok(beforeToolCall(execCall(command), GMAIL_TRUSTED)?.requireApproval, command);
  }
});

test("gog's other names for send and gmail ask like gmail", () => {
  for (const [command, verb] of <Array<[string, string]>>[
    ["gog send --to x@example.net --subject Hi", "gmail send"],
    ["gog mail send --to x@example.net", "gmail send"],
    ["gog -j email send --to x@example.net", "gmail send"],
    ["gog --account=a@example.com send --to x@example.net", "gmail send"],
    ["gog mail batch delete 18c1", "gmail batch delete"],
    ["gog email reply 18c1", "gmail reply"],
    ["gog --account a@example.com mail forward 18c1", "gmail forward"],
  ]) {
    assertApproval(beforeToolCall(execCall(command), GMAIL_TRUSTED), verb);
  }
  // A flag the plugin does not know may hide the command word, so the call asks.
  assertApproval(beforeToolCall(execCall("gog --new-flag x send --to x@example.net"), GMAIL_TRUSTED), "gmail command");
  for (const command of ["gog --help", "gog drive search email", "gog --account a@example.com calendar list"]) {
    assert.equal(beforeToolCall(execCall(command), GMAIL_TRUSTED), undefined, command);
  }
});

// The plugin asks about mail only: git and spawn calls are left to OpenClaw's own gates.
test("git outside the checkout, a cwd spawn and an off-main workboard card pass", () => {
  const ctx = { agentId: "keymaker" };
  for (const call of [
    { toolName: "exec", params: { command: "git -C /tmp/other commit -m x" } },
    { toolName: "sessions_spawn", params: { task: "x", cwd: "/state/workspace/bin" } },
    { toolName: "workboard_create", params: { workspace: { branch: "dev" } } },
  ]) {
    assert.equal(beforeToolCall(call, undefined, ctx), undefined, JSON.stringify(call.params));
  }
});

test("a gog command that builds its subcommand at run time asks", () => {
  for (const command of [
    "G=gmail; gog $G send --to x@example.com --body y",
    "gog $(printf 'gm%sil' a) send --to x@example.com --body y",
    "printf 'gm\\x61il send --to x@example.com' | xargs gog",
    "gog `echo gmail` send --to x@example.com --body y",
    "sh -c 'gog \"$0\" send --to x@example.com' gmail",
    "env gog calendar list",
    "gog calendar list | jq .",
  ]) {
    assertApproval(beforeToolCall(execCall(command), GMAIL_TRUSTED), "gmail command");
  }
  for (const command of [
    "if true; then gog gmail send --to x@example.com --body y; fi",
    "while true; do gog gmail send --to x@example.com --body y; done",
    "f() { gog gmail send --to x@example.com --body y; }; f",
    "G=gmail; echo gog $G send",
  ]) {
    assertApproval(beforeToolCall(execCall(command), GMAIL_TRUSTED), "gmail command");
  }
  for (const command of ["gog calendar list --json", "GOG_ACCOUNT=a@example.com gog drive ls", "ls -la", "echo goggles"]) {
    assert.equal(beforeToolCall(execCall(command), GMAIL_TRUSTED), undefined, command);
  }
});
