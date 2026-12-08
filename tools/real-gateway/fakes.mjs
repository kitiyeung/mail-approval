// Test doubles for a real-gateway run: a fake Telegram Bot API and a scripted OpenAI-compatible model. Everything
// else (the OpenClaw gateway, its Telegram channel, plugin approvals, the MCP client, mail-approval) is real.
// Usage: node fakes.mjs <telegramPort> <modelPort> <logDir>   (see docs/real-gateway-run.md)
//   POST /inject {"text": "..."} on the Telegram port sends a DM from the test owner (id 4242) to the bot.
//   GET /sent on the Telegram port lists what the bot sent, with any buttons.
import http from "node:http";
import { appendFileSync } from "node:fs";

const [tgPort = "8081", llmPort = "8082", logDir = "."] = process.argv.slice(2);
const log = (file, obj) => appendFileSync(`${logDir}/${file}`, JSON.stringify({ t: new Date().toISOString(), ...obj }) + "\n");

// ---------- fake Telegram Bot API ----------
const USER = { id: 4242, is_bot: false, first_name: "Owner", username: "owner_test" };
const CHAT = { id: 4242, type: "private", first_name: "Owner", username: "owner_test" };
let updateId = Math.floor(Date.now() / 1000);
let messageId = Math.floor(Date.now() / 1000) % 100000;
const updates = [];
const waiters = [];
const sent = [];

function body(req) {
  return new Promise((resolve) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      if (!b) return resolve({});
      const ct = req.headers["content-type"] ?? "";
      try {
        if (ct.includes("json")) return resolve(JSON.parse(b));
        if (ct.includes("x-www-form-urlencoded")) return resolve(Object.fromEntries(new URLSearchParams(b)));
        if (ct.includes("multipart")) {
          const out = {};
          for (const m of b.matchAll(/name="([^"]+)"\r\n\r\n([\s\S]*?)\r\n--/g)) out[m[1]] = m[2];
          return resolve(out);
        }
        resolve(JSON.parse(b));
      } catch {
        resolve({ raw: b });
      }
    });
  });
}
const json = (res, code, obj) => {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(obj));
};
function flush() {
  while (waiters.length && updates.length) {
    const w = waiters.shift();
    clearTimeout(w.timer);
    const out = updates.filter((u) => u.update_id >= w.offset);
    updates.length = 0;
    json(w.res, 200, { ok: true, result: out });
  }
}
function buttons(markup) {
  if (!markup) return undefined;
  const parsed = typeof markup === "string" ? JSON.parse(markup) : markup;
  return (parsed.inline_keyboard ?? []).flat().map((b) => ({ text: b.text, data: b.callback_data }));
}

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const p = await body(req);
    const params = { ...Object.fromEntries(url.searchParams), ...p };
    if (url.pathname === "/inject") {
      const msg = { message_id: messageId++, from: USER, chat: CHAT, date: Math.floor(Date.now() / 1000), text: params.text };
      updates.push({ update_id: updateId++, message: msg });
      log("telegram.jsonl", { dir: "in", text: params.text });
      flush();
      return json(res, 200, { ok: true });
    }
    if (url.pathname === "/sent") return json(res, 200, sent);
    const m = /^\/bot[^/]+\/(\w+)$/.exec(url.pathname);
    if (!m) return json(res, 404, { ok: false, description: "Not Found" });
    const method = m[1];
    if (method !== "getUpdates") log("telegram-api.jsonl", { method, params });
    switch (method) {
      case "getMe":
        return json(res, 200, { ok: true, result: { id: 777, is_bot: true, first_name: "Claw", username: "claw_test_bot", can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false } });
      case "getUpdates": {
        const offset = Number(params.offset ?? 0);
        const ready = updates.filter((u) => u.update_id >= offset);
        if (ready.length) {
          updates.length = 0;
          return json(res, 200, { ok: true, result: ready });
        }
        const timeout = Math.min(Number(params.timeout ?? 0), 25) * 1000;
        const w = { res, offset, timer: setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); json(res, 200, { ok: true, result: [] }); }, timeout) };
        waiters.push(w);
        return;
      }
      case "sendMessage":
      case "editMessageText": {
        const msg = { message_id: messageId++, from: { id: 777, is_bot: true, first_name: "Claw" }, chat: CHAT, date: Math.floor(Date.now() / 1000), text: params.text };
        const entry = { at: new Date().toISOString(), method, chat_id: params.chat_id, text: params.text, buttons: buttons(params.reply_markup) };
        sent.push(entry);
        log("telegram.jsonl", { dir: "out", ...entry });
        return json(res, 200, { ok: true, result: msg });
      }
      case "getChat":
        return json(res, 200, { ok: true, result: CHAT });
      default:
        return json(res, 200, { ok: true, result: true });
    }
  })
  .listen(Number(tgPort), "127.0.0.1", () => console.log(`fake telegram on ${tgPort}`));

// ---------- scripted model (OpenAI chat completions) ----------
// The "model" picks one tool call from the owner's last message, so the run repeats exactly:
//   run: <command>     calls exec with that command
//   mail: <address>    calls the test-mail MCP server's send tool with that recipient
//   say: <text>        answers with the text
// After the tool result it answers "Done. <result>".
function textOf(m) {
  return typeof m.content === "string" ? m.content : (m.content ?? []).map((c) => c.text ?? "").join("\n");
}
function turnStart(messages) {
  let i = messages.length - 1;
  while (i >= 0 && !(messages[i].role === "assistant" && !messages[i].tool_calls?.length)) i--;
  return i + 1;
}
function lastUserText(messages) {
  const users = messages.slice(turnStart(messages)).filter((m) => m.role === "user");
  const own = users.filter((m) => !textOf(m).startsWith("OpenClaw runtime context"));
  return (own.length ? own : users).map(textOf).join("\n");
}
let callId = 1;
const call = (name, args) => ({ tool: { id: `call_${callId++}`, name, arguments: JSON.stringify(args) } });
function intent(u, tools) {
  const lines = u.split("\n").filter((l) => l.trim());
  const cmd = (re) => re.exec(lines[lines.length - 1] ?? "") ?? re.exec(u);
  let m;
  if ((m = cmd(/run:\s*(.+)$/))) return { name: "exec", args: { command: m[1] } };
  if ((m = cmd(/mail:\s*(\S+)/))) {
    const name = tools.find((t) => /test-mail__send$/.test(t)) ?? "test-mail__send";
    return { name, args: { to: m[1], subject: "Test from the scripted model", body: "Hello from the real-gateway run." } };
  }
  if ((m = cmd(/say:\s*(.+)$/))) return { text: m[1] };
  return { text: `ok (${u.slice(-80).replace(/\s+/g, " ")})` };
}
function plan(messages, tools) {
  const turn = messages.slice(turnStart(messages));
  const results = turn.filter((m) => m.role === "tool");
  const want = intent(lastUserText(messages), tools);
  if (want.text) return { text: want.text };
  const direct = tools.includes(want.name);
  const steps = direct ? 1 : 2;
  if (results.length >= steps) return { text: `Done. ${textOf(results[results.length - 1])}`.slice(0, 900) };
  if (direct) return call(want.name, want.args);
  if (results.length === 0) return call("tool_search", { query: want.name.replace(/[_-]+/g, " ") });
  return call("dispatch_action", { id: want.name, args: want.args });
}

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const p = await body(req);
    if (req.method === "GET" && url.pathname.endsWith("/models")) return json(res, 200, { object: "list", data: [{ id: "scripted", object: "model" }] });
    if (!url.pathname.endsWith("/chat/completions")) return json(res, 404, { error: { message: "nope" } });
    const messages = p.messages ?? [];
    const tools = (p.tools ?? []).map((t) => t.function?.name);
    const out = plan(messages, tools);
    log("model.jsonl", { user: lastUserText(messages).slice(-600), tools, out });
    const id = `chatcmpl-${Date.now()}`;
    const created = Math.floor(Date.now() / 1000);
    const delta = out.tool
      ? { role: "assistant", tool_calls: [{ index: 0, id: out.tool.id, type: "function", function: { name: out.tool.name, arguments: out.tool.arguments } }] }
      : { role: "assistant", content: out.text };
    const finish = out.tool ? "tool_calls" : "stop";
    const usage = { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 };
    if (p.stream) {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      res.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: "scripted", choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: "scripted", choices: [{ index: 0, delta: {}, finish_reason: finish }], usage })}\n\n`);
      res.end("data: [DONE]\n\n");
    } else {
      const message = out.tool ? { role: "assistant", content: null, tool_calls: delta.tool_calls } : { role: "assistant", content: out.text };
      json(res, 200, { id, object: "chat.completion", created, model: "scripted", choices: [{ index: 0, message, finish_reason: finish }], usage });
    }
  })
  .listen(Number(llmPort), "127.0.0.1", () => console.log(`scripted model on ${llmPort}`));
