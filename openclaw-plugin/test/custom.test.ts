// Custom profiles: an owner's own mail MCP server described in config.
import assert from "node:assert/strict";
import test from "node:test";
import { resolveConfig } from "../src/config.js";
import { beforeToolCall } from "../src/policy.js";
import { customRecipients, valueAt } from "../src/profiles/custom.js";

const CONFIG = resolveConfig({
  trustedRecipients: "example.com, owner@example.net",
  servers: { "my-mail": "custom:my-mail" },
  profiles: {
    "my-mail": {
      sendTools: { Send: ["to", "cc", "bcc"], "send-nested": ["message.recipients"] },
      askTools: ["reply", "delete-message"],
      subjectField: "subject",
      bodyField: "body",
    },
  },
});

function call(tool: string, params: unknown, name = `my-mail__${tool}`) {
  return beforeToolCall({ toolName: name, params }, CONFIG);
}

test("a send to trusted recipients passes, in both name forms", () => {
  const params = { to: "a@example.com, Owner <owner@example.net>", cc: ["b@EXAMPLE.com"], bcc: [{ address: "c@example.com" }] };
  assert.equal(call("send", params), undefined);
  assert.equal(call("send", params, "mcp__my-mail__send"), undefined);
  assert.equal(call("send-nested", { message: { recipients: [{ emailAddress: { address: "a@example.com" } }] } }), undefined);
  assert.equal(call("send-nested", { message: JSON.stringify({ recipients: [{ email: "a@example.com" }] }) }), undefined);
});

test("one recipient off the list asks, with a card and a message-send scope", () => {
  const approval = call("send", {
    to: ["a@example.com"],
    cc: "stranger@example.test",
    subject: "Quarterly figures",
    body: "<p>Hello &amp; welcome</p>",
  })?.requireApproval;
  assert.ok(approval);
  assert.equal(approval.title, "Approve send from my-mail");
  assert.match(approval.description, /^Mailbox: my-mail$/m);
  assert.match(approval.description, /^Subject: Quarterly figures$/m);
  assert.match(approval.description, /^To: a@example\.com, stranger@example\.test$/m);
  assert.match(approval.description, /^Opens: Hello & welcome$/m);
  assert.deepEqual(approval.scope, {
    kind: "message-send",
    target: "email (my-mail)",
    recipientCount: 2,
    recipients: ["a@example.com", "stranger@example.test"],
    audience: "external",
  });
  assert.deepEqual(approval.allowedDecisions, ["allow-once", "deny"]);
});

test("a send with no recipient, or a field that cannot be read, asks with no scope", () => {
  for (const params of [
    {},
    undefined,
    "not json",
    { to: "" },
    { to: 42 },
    { to: [42] },
    { to: ["a@example.com", { name: "No address" }] },
    { to: [{ emailAddress: { name: "No address" } }] },
    { to: "a@example.com", cc: { address: "b@example.com" } },
  ]) {
    const approval = call("send", params)?.requireApproval;
    assert.ok(approval, JSON.stringify(params));
    assert.match(approval.description, /^To: not read from the call$/m);
    assert.equal(approval.scope, undefined);
  }
});

test("an ask tool always asks, even to trusted recipients; any other tool passes", () => {
  const approval = call("reply", { to: "a@example.com" })?.requireApproval;
  assert.ok(approval);
  assert.match(approval.description, /^To: not read for this tool$/m);
  assert.match(approval.description, /^Body not shown\.$/m);
  assert.ok(call("DELETE-MESSAGE", {})?.requireApproval);
  assert.equal(call("list-messages", { to: "stranger@example.test" }), undefined);
});

test("a tool in both lists always asks", () => {
  const config = resolveConfig({
    trustedRecipients: "example.com",
    servers: { m: "custom:p" },
    profiles: { p: { sendTools: { send: ["to"] }, askTools: ["send"] } },
  });
  const approval = beforeToolCall({ toolName: "m__send", params: { to: "a@example.com" } }, config)?.requireApproval;
  assert.ok(approval);
  assert.ok(approval.scope, "the recipients it read still show");
});

test("with no trusted list every send asks", () => {
  const config = resolveConfig({ servers: { m: "custom:p" }, profiles: { p: { sendTools: { send: ["to"] } } } });
  assert.ok(beforeToolCall({ toolName: "m__send", params: { to: "a@example.com" } }, config)?.requireApproval);
});

test("a long recipient list stays within the card's limits", () => {
  const to = Array.from({ length: 40 }, (_, n) => `person-with-a-long-name-${n}@example.test`);
  const approval = call("send", { to, subject: "S".repeat(400), body: "B".repeat(2000) })?.requireApproval;
  assert.ok(approval);
  assert.ok(Array.from(approval.description).length <= 500);
  assert.match(approval.description, /and \d+ more/);
  assert.equal(approval.scope?.recipientCount, 40);
  assert.equal(approval.scope?.recipients.length, 5);
});

test("paths read nested fields under any casing", () => {
  assert.equal(valueAt({ Message: { To: "x" } }, "message.to"), "x");
  assert.equal(valueAt({ message: "nope" }, "message.to"), undefined);
  assert.deepEqual(customRecipients({ to: ";a@example.com;" }, ["to"]), ["a@example.com"]);
  assert.equal(customRecipients({ to: null }, ["to"]), null);
});

test("a recipient field under two casings, or an entry with two addresses, asks", () => {
  for (const params of [
    { to: "a@example.com", To: "stranger@example.test" },
    { message: { recipients: ["a@example.com"] }, Message: { recipients: ["stranger@example.test"] } },
    { to: [{ address: "a@example.com", email: "stranger@example.test" }] },
    { to: [{ address: "a@example.com", Address: "stranger@example.test" }] },
    { to: [{ emailAddress: { address: "a@example.com", email: "stranger@example.test" } }] },
    { to: [{ emailAddress: 7 }] },
  ]) {
    const tool = "message" in params || "Message" in params ? "send-nested" : "send";
    assert.ok(call(tool, params)?.requireApproval, JSON.stringify(params));
  }
});
