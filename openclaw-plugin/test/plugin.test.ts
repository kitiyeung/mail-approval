// The plugin entry, its manifest and its package, as the gateway and ClawHub read them.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import entry, { DESCRIPTION, register } from "../src/index.js";
import { BUILT_IN_PROFILES } from "../src/profiles/index.js";

const root = new URL("../../", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("openclaw.plugin.json", root), "utf8"));
const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));

function fakeApi(pluginConfig: unknown, registrationMode = "full") {
  const logs: string[] = [];
  const errors: string[] = [];
  const hooks: Array<{ name: string; handler: (event: { toolName: string; params: Record<string, unknown> }) => unknown }> = [];
  return {
    logs,
    errors,
    hooks,
    api: {
      pluginConfig,
      registrationMode,
      logger: { info: (m: string) => logs.push(m), error: (m: string) => errors.push(m) },
      on: (name: "before_tool_call", handler: (typeof hooks)[number]["handler"]) => hooks.push({ name, handler }),
    },
  };
}

test("register adds one before_tool_call hook with no matcher and logs counts, never entries", () => {
  const { api, hooks, logs, errors } = fakeApi({
    trustedRecipients: "example.com secret@example.org",
    servers: { "home-mail": "ms365-softeria", bad: "custom:none" },
    exec: { gogGmail: true },
  });
  register(api);
  assert.deepEqual(hooks.map((hook) => hook.name), ["before_tool_call"]);
  assert.deepEqual(logs, [
    "mail-approval: trusted-recipient list holds 1 domains and 1 addresses; 2 servers mapped; gog gmail on",
  ]);
  assert.equal(errors.length, 1);
  assert.ok(!logs.join().includes("secret@"), "no list entry in the log");
  const send = {
    toolName: "home-mail__send-mail",
    params: { body: { message: { toRecipients: [{ emailAddress: { address: "x@example.test" } }] } } },
  };
  assert.ok((hooks[0]!.handler(send) as { requireApproval?: unknown }).requireApproval);
  assert.equal(hooks[0]!.handler({ toolName: "read", params: {} }), undefined);
});

test("register logs nothing outside full registration", () => {
  const { api, logs, hooks } = fakeApi(undefined, "discovery");
  register(api);
  assert.deepEqual(logs, []);
  assert.equal(hooks.length, 1);
  const quiet = fakeApi(undefined);
  register({ ...quiet.api, logger: undefined } as unknown as Parameters<typeof register>[0]);
  assert.equal(quiet.hooks.length, 1);
});

test("the entry, manifest and package agree", () => {
  assert.equal(entry.id, "mail-approval");
  assert.equal(manifest.id, "mail-approval");
  assert.equal(manifest.description, DESCRIPTION);
  assert.equal(pkg.name, "@kitiyeung/openclaw-mail-approval");
  assert.equal(pkg.license, "MIT");
  assert.deepEqual(pkg.openclaw.extensions, ["./dist/index.js"]);
  assert.equal(pkg.openclaw.install.clawhubSpec, pkg.name);
  assert.ok(pkg.openclaw.compat.pluginApi);
  assert.ok(pkg.openclaw.build.openclawVersion);
  assert.equal(manifest.configSchema.additionalProperties, false);
});

test("the manifest's server pattern admits exactly the built-in profiles and custom names", () => {
  const pattern = new RegExp(manifest.configSchema.properties.servers.additionalProperties.pattern);
  for (const name of Object.keys(BUILT_IN_PROFILES)) assert.ok(pattern.test(name), name);
  for (const good of ["custom:my-mail", "custom:a.b_c"]) assert.ok(pattern.test(good), good);
  for (const bad of ["ms365-softerai", "custom:", "custom", "ms365-softeria ", "custom:a b"]) {
    assert.ok(!pattern.test(bad), bad);
  }
});
