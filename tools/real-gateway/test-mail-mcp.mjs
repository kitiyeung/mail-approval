// A stand-in mail MCP server over stdio with one tool, send, that records each call instead of mailing anyone.
// Usage (from mcp.servers): node test-mail-mcp.mjs <log file>
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const logFile = process.argv[2] ?? "test-mail.jsonl";
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
const SEND = {
  name: "send",
  description: "Send an email.",
  inputSchema: {
    type: "object",
    properties: { to: { type: "string" }, subject: { type: "string" }, body: { type: "string" } },
    required: ["to"],
  },
};

createInterface({ input: process.stdin }).on("line", (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.id === undefined) return;
  if (msg.method === "initialize") {
    return reply(msg.id, {
      protocolVersion: msg.params?.protocolVersion ?? "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "test-mail", version: "0.0.1" },
    });
  }
  if (msg.method === "tools/list") return reply(msg.id, { tools: [SEND] });
  if (msg.method === "tools/call") {
    appendFileSync(logFile, JSON.stringify({ t: new Date().toISOString(), tool: msg.params?.name, args: msg.params?.arguments }) + "\n");
    return reply(msg.id, { content: [{ type: "text", text: `sent to ${msg.params?.arguments?.to}` }] });
  }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } }) + "\n");
});
