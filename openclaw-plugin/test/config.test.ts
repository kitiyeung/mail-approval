// Config: profiles by server, the exec and removal switches, a missing profile, and reading the runtime config.
import assert from "node:assert/strict";
import test from "node:test";
import { configReader, resolveConfig } from "../src/config.js";
import { beforeToolCall } from "../src/policy.js";

const SEND = {
  body: { message: { subject: "Hi", toRecipients: [{ emailAddress: { address: "stranger@example.test" } }] } },
};

test("a server mapped to ms365-softeria is gated; a server not in servers passes", () => {
  const config = resolveConfig({ servers: { "Home-Mail": "ms365-softeria" } });
  assert.ok(beforeToolCall({ toolName: "home-mail__send-mail", params: SEND }, config)?.requireApproval);
  assert.ok(beforeToolCall({ toolName: "mcp__HOME-MAIL__send-mail", params: SEND }, config)?.requireApproval);
  assert.equal(beforeToolCall({ toolName: "other-mail__send-mail", params: SEND }, config), undefined);
  assert.equal(beforeToolCall({ toolName: "send-mail", params: SEND }, config), undefined);
  assert.equal(beforeToolCall(undefined, config), undefined);
  assert.deepEqual(config.problems, []);
});

test("no config gates nothing and trusts nothing", () => {
  for (const raw of [undefined, null, "x", { servers: "x", profiles: [] }]) {
    const config = resolveConfig(raw);
    assert.equal(config.servers.size, 0);
    assert.equal(config.trusted.domains.size, 0);
    assert.equal(config.gogGmail, false);
    assert.equal(config.removal, true);
    assert.equal(beforeToolCall({ toolName: "home-mail__send-mail", params: SEND }, config), undefined);
  }
});

test("a server mapped to a profile that does not exist asks on every call and is reported", () => {
  const config = resolveConfig({
    servers: { typo: "ms365-softerai", "no-custom": "custom:missing", blank: 7 as unknown as string },
    profiles: { other: { askTools: ["x"] } },
  });
  assert.equal(config.problems.length, 3);
  assert.match(config.problems[0]!, /typo names profile "ms365-softerai"/);
  for (const toolName of ["typo__list-mail-messages", "mcp__no-custom__get-message", "blank__anything"]) {
    const approval = beforeToolCall({ toolName, params: {} }, config)?.requireApproval;
    assert.ok(approval, toolName);
    assert.match(approval.description, /is not set up, so every call on this server asks/);
  }
});

test("a profile name that only looks inherited is not a profile", () => {
  const config = resolveConfig({ servers: { a: "toString", b: "custom:constructor" } });
  assert.equal(config.problems.length, 2);
});

test("exec.gogGmail off lets every gog gmail command pass; on, a send to a stranger asks", () => {
  const event = { toolName: "exec", params: { command: "gog gmail send --to stranger@example.test --body hi" } };
  assert.equal(beforeToolCall(event, resolveConfig({})), undefined);
  assert.equal(beforeToolCall(event, resolveConfig({ exec: { gogGmail: false } })), undefined);
  assert.ok(beforeToolCall(event, resolveConfig({ exec: { gogGmail: true } }))?.requireApproval);
  assert.equal(beforeToolCall({ toolName: "exec", params: { command: "ls" } }, resolveConfig({ exec: { gogGmail: true } })), undefined);
});

test("removal off lets deletes pass while sends still ask", () => {
  const servers = { "home-mail": "ms365-softeria" };
  const del = { toolName: "home-mail__delete-mail-message", params: { messageId: "AAMk-1" } };
  assert.ok(beforeToolCall(del, resolveConfig({ servers }))?.requireApproval);
  const off = resolveConfig({ servers, removal: false });
  assert.equal(beforeToolCall(del, off), undefined);
  assert.ok(beforeToolCall({ toolName: "home-mail__send-mail", params: SEND }, off)?.requireApproval);
  const batch = { body: { requests: [{ id: "1", method: "POST", url: "/me/sendMail", body: {} }] } };
  assert.ok(beforeToolCall({ toolName: "home-mail__graph-batch", params: batch }, off)?.requireApproval, "a writing batch asks with removal off");
  const read = { body: { requests: [{ id: "1", method: "GET", url: "/me/messages" }] } };
  assert.equal(beforeToolCall({ toolName: "home-mail__graph-batch", params: read }, off), undefined);
});

test("the reader follows the runtime config and trusts nothing it cannot read", () => {
  let value: unknown = "example.com";
  const api = {
    pluginConfig: { trustedRecipients: "stale.example" },
    runtime: {
      config: {
        current: () => ({ plugins: { entries: { "mail-approval": { config: { trustedRecipients: value, servers: { a: "ms365-softeria" } } } } } }),
      },
    },
  };
  const read = configReader(api);
  assert.deepEqual([...read().trusted.domains], ["example.com"]);
  assert.equal(read(), read(), "an unchanged config is resolved once");
  value = "example.org";
  assert.deepEqual([...read().trusted.domains], ["example.org"]);
  value = { source: "store", provider: "default", id: "MAIL_APPROVAL_TRUSTED_RECIPIENTS" };
  assert.equal(read().trusted.domains.size, 0);
  assert.equal(read().servers.size, 1);

  assert.deepEqual([...configReader({ pluginConfig: { trustedRecipients: "example.net" } })().trusted.domains], ["example.net"]);
  const throwing = { runtime: { config: { current: () => { throw new Error("no runtime"); } } } };
  assert.equal(configReader(throwing)().trusted.domains.size, 0);
  assert.equal(configReader({})().servers.size, 0);
  assert.equal(configReader({ runtime: { config: { current: () => ({}) } } })().servers.size, 0);
});

test("custom:__proto__ and other inherited names are missing profiles, so their server asks", () => {
  const config = resolveConfig(JSON.parse('{"servers":{"m":"custom:__proto__","n":"custom:hasOwnProperty"},"profiles":{}}'));
  assert.equal(config.problems.length, 2);
  assert.ok(beforeToolCall({ toolName: "m__send", params: {} }, config)?.requireApproval);
  assert.ok(beforeToolCall({ toolName: "n__send", params: {} }, config)?.requireApproval);
});

test("a mail server's own tool named exec or bash is gated by its profile, gog gmail on or off", () => {
  const profiles = { p: { askTools: ["exec", "bash"] } };
  for (const gogGmail of [false, true]) {
    const config = resolveConfig({ servers: { m: "custom:p" }, profiles, exec: { gogGmail } });
    assert.ok(beforeToolCall({ toolName: "m__exec", params: { command: "ls" } }, config)?.requireApproval);
    assert.ok(beforeToolCall({ toolName: "mcp__m__bash", params: {} }, config)?.requireApproval);
  }
});

test("a Code Mode exec cell that only holds the text gog passes; a shell gog send still asks", () => {
  const config = resolveConfig({ exec: { gogGmail: true } });
  const js = 'gateway({action:"config.set", value:["gog","github"]})';
  assert.equal(beforeToolCall({ toolName: "exec", toolKind: "code_mode_exec", params: { command: js } }, config), undefined);
  assert.equal(beforeToolCall({ toolName: "exec", params: { code: js, command: js } }, config), undefined);
  assert.ok(beforeToolCall({ toolName: "exec", params: { command: "gog gmail send --to x@example.com" } }, config)?.requireApproval);
});
