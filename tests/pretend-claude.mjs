#!/usr/bin/env node
// Stands in for the Claude program in the browser tests, so a real answer can run from start to finish without reaching Claude.
// What it does depends on the message:
//   "wait for <file>"   says "So far." and finishes when that file exists
//   "ask a council"     wants a council of three, which needs the user's OK first
//   anything else       answers at once
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";

const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const says = (text) => send({ type: "stream_event", session_id: "pretend", parent_tool_use_id: null, uuid: crypto.randomUUID(), event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } } });
let over = false;
const finish = (extra = {}) => {
  if (over) return;
  over = true;
  send({ type: "result", subtype: "success", is_error: false, result: "", session_id: "pretend", uuid: crypto.randomUUID(), duration_ms: 1, duration_api_ms: 1, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, modelUsage: {}, permission_denials: [], ...extra });
};
let answered = () => {};

async function answer(text) {
  send({ type: "system", subtype: "init", apiKeySource: process.env.ANTHROPIC_API_KEY ? "ANTHROPIC_API_KEY" : "none", session_id: "pretend", uuid: crypto.randomUUID(), cwd: process.cwd(), tools: [], mcp_servers: [], model: "pretend", permissionMode: "default", slash_commands: [], output_style: "default", skills: [], plugins: [] });
  if (text.startsWith("Write a title")) { says("Pretend title"); return finish(); }
  const file = /wait for (\S+)/.exec(text)?.[1];
  if (file) {
    says("So far.");
    while (!existsSync(file)) await new Promise((r) => setTimeout(r, 20));
    if (!over) says(" And the rest.");
  } else if (text.includes("ask a council")) {
    const reply = new Promise((r) => (answered = r));
    send({ type: "control_request", request_id: "ask-1", request: { subtype: "can_use_tool", tool_name: "mcp__fortlet__council", input: { question: "Are otters clever?", providers: ["claude", "chatgpt", "gemini"] }, tool_use_id: "tool-1" } });
    const { behavior } = await reply;
    if (behavior === "allow") send({ type: "user", session_id: "pretend", uuid: crypto.randomUUID(), parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tool-1", content: "found" }] } });
    says(behavior === "allow" ? "You said yes." : "You said no.");
  } else says("A short answer.");
  finish();
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.type === "control_request") {
    const response = m.request.subtype === "initialize" ? { commands: [], agents: [], output_style: "default", available_output_styles: [], models: [], account: {}, hook_on_failure_supported: true } : {};
    send({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response } });
    if (m.request.subtype === "interrupt") finish({ subtype: "error_during_execution", is_error: true, errors: ["interrupted"] });
  } else if (m.type === "control_response" && m.response.request_id === "ask-1") answered(m.response.response ?? {});
  else if (m.type === "user") {
    const { content } = m.message;
    void answer(typeof content === "string" ? content : content.map((b) => b.text ?? "").join("\n"));
  }
}).on("close", () => process.exit(0));
