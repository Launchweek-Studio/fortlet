#!/usr/bin/env node
// Stands in for the Claude program in the browser tests, so a real answer can run from start to finish without reaching Claude.
// What it does depends on the message:
//   "wait for <file>"   says "So far." and finishes when that file exists
//   "ask a council"     wants a council of three, which needs the user's OK first
//   "write <file>: <text>"  makes or changes a file in the folder it works in, once Fortlet allows it (one per line, before any waiting)
//   "hand over <job>: <what>"  in the main chat of a project: starts a helper chat (one per line). In <what>, ";" stands for a new line
//   in a helper chat    does what its brief says, runs each "run <command>" (one with "bad" in it fails), and reports back, unless it says "no report"
//   Fortlet's note to run the council tool (it comes from @all)  runs it, once Fortlet allows it, and gives a verdict
//   "ask me"            asks a question with buttons
//   "run out of credit" says "Half of it." and stops because the key has no credit left
//   "get stopped"       the safety check stops it twice and Opus 4.8 goes on, in the order the real program did it on 2026-12-22;
//                       with "until <file>" the last words wait for that file
//   "which model"       says which model Fortlet asked for
//   anything else       answers at once
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const stream = (event) => send({ type: "stream_event", session_id: "pretend", parent_tool_use_id: null, uuid: crypto.randomUUID(), event });
const says = (text) => stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
const model = process.argv.find((a) => a.startsWith("--model="))?.slice(8);
const effort = process.argv.join(" ").match(/--effort[= ](\w+)/)?.[1];
// One whole message: its words as they arrive, then the message itself, which has the id that can be taken back.
const wrote = (by, text, extra = {}) => {
  const uuid = crypto.randomUUID();
  stream({ type: "message_start", message: { model: by, content: [] } });
  says(text);
  send({ type: "assistant", session_id: "pretend", uuid, parent_tool_use_id: null, message: { role: "assistant", model: by, content: [{ type: "text", text }] }, ...extra });
  return uuid;
};
const refused = () => stream({ type: "message_delta", delta: { stop_reason: "refusal" } });
let over = false;
const finish = (extra = {}) => {
  if (over) return;
  over = true;
  send({ type: "result", subtype: "success", is_error: false, result: "", session_id: "pretend", uuid: crypto.randomUUID(), duration_ms: 1, duration_api_ms: 1, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, modelUsage: {}, permission_denials: [], ...extra });
};
// Wants to use a tool, and waits for what Fortlet says about it.
const waiting = new Map();
const mayI = (tool_name, input) => new Promise((said) => {
  const id = crypto.randomUUID();
  waiting.set(id, said);
  send({ type: "stream_event", session_id: "pretend", parent_tool_use_id: null, uuid: crypto.randomUUID(), event: { type: "content_block_start", index: 1, content_block: { type: "tool_use", id, name: tool_name, input: {} } } });
  send({ type: "control_request", request_id: id, request: { subtype: "can_use_tool", tool_name, input, tool_use_id: id } });
}).then((reply) => {
  if (reply.behavior === "allow") send({ type: "user", session_id: "pretend", uuid: crypto.randomUUID(), parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: reply.toolUseID ?? "", content: "found", ...(input.command?.includes("bad") && { is_error: true }) }] } });
  return reply;
});

// Uses one of Fortlet's own tools, which live in Fortlet and not in the Claude program.
const use = async (name, args) => {
  if ((await mayI(`mcp__fortlet__${name}`, args)).behavior !== "allow") return;
  const id = crypto.randomUUID();
  await new Promise((said) => {
    waiting.set(id, said);
    send({ type: "control_request", request_id: id, request: { subtype: "mcp_message", server_name: "fortlet", message: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } } });
  });
};

async function answer(all) {
  const helper = all.includes("**Done when**");
  const asked = all.split("The user's new message:").at(-1).split("**What the user wrote**")[0], handOver = /hand over ([^:\n]+): (.*)/g;
  const text = helper ? asked : asked.replace(handOver, "");
  send({ type: "system", subtype: "init", apiKeySource: process.env.ANTHROPIC_API_KEY ? "ANTHROPIC_API_KEY" : "none", session_id: "pretend", uuid: crypto.randomUUID(), cwd: process.cwd(), tools: [], mcp_servers: [], model: "pretend", permissionMode: "default", slash_commands: [], output_style: "default", skills: [], plugins: [] });
  if (text.startsWith("Write a title")) { says("Pretend title"); return finish(); }
  for (const [, name, content] of text.matchAll(/write (\S+): (.*)/g)) {
    const path = join(process.cwd(), name);
    if ((await mayI("Write", { file_path: path, content })).behavior !== "allow") { says(`I may not write ${name}. `); continue; }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${content}\n`);
  }
  for (const [, title, what] of helper ? [] : asked.matchAll(handOver)) await use("start_helper", { title, wish: what.replaceAll("; ", "\n"), done_when: "It is there." });
  const checks = [...(helper ? text : "").matchAll(/^run (.+)$/gm)].map(([, command]) => ({ command, shows: "The page opens" }));
  for (const { command } of checks) await mayI("Bash", { command });
  const file = /wait for (\S+)/.exec(text)?.[1];
  if (file) {
    says("So far.");
    while (!existsSync(file)) await new Promise((r) => setTimeout(r, 20));
    if (!over) says(" And the rest.");
  } else if (text.includes("run the council tool once with these providers:")) {
    says("I will ask everyone.");
    await use("council", { question: "Are otters clever?", providers: /these providers: ([\w, ]+)/.exec(text)[1].split(", ") });
    says("**Yes, they are.** Nobody disagreed.");
  } else if (text.includes("ask a council")) {
    says((await mayI("mcp__fortlet__council", { question: "Are otters clever?", providers: ["claude", "chatgpt", "gemini"] })).behavior === "allow" ? "You said yes." : "You said no.");
  } else if (text.includes("ask me")) {
    const questions = [{ question: "Which color?", header: "Color", multiSelect: false, options: [{ label: "Green", description: "Like the plants" }, { label: "Blue", description: "Like the sky" }] }];
    const reply = await mayI("AskUserQuestion", { questions });
    says(reply.behavior === "allow" ? `You picked ${reply.updatedInput.answers["Which color?"]}.` : "Then I pick.");
  } else if (text.includes("run out of credit")) {
    says("Half of it.");
    send({ type: "assistant", error: "billing_error", session_id: "pretend", uuid: crypto.randomUUID(), parent_tool_use_id: null, message: { role: "assistant", content: [] } });
    return finish({ is_error: true });
  } else if (text.includes("get stopped")) {
    wrote(model, "The first half.");
    refused();
    const gone = wrote(model, "Taken back.");
    send({ type: "system", subtype: "model_refusal_fallback", trigger: "refusal", direction: "retry", scope: "session", original_model: model, fallback_model: "claude-opus-4-8", request_id: null, api_refusal_category: "cyber", retracted_message_uuids: [gone], content: "", session_id: "pretend", uuid: crypto.randomUUID() });
    refused();
    wrote("claude-opus-4-8", "The second half.", { supersedes: [gone] });
    const until = /until (\S+)/.exec(text)?.[1];
    while (until && !existsSync(until)) await new Promise((r) => setTimeout(r, 20));
    if (until) says(" The end.");
  } else if (text.includes("which model")) says(`Asked for ${model}${effort ? `, thinking ${effort}` : ""}.`);
  else says("A short answer.");
  if (helper && !text.includes("no report") && !over) await use("report_back", { changed: "Visitors can now send you a message from the page.", checks, finished: true, ...(!checks.length && { open: "Nobody has opened the page yet." }) });
  finish();
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.type === "control_request") {
    const response = m.request.subtype === "initialize" ? { commands: [], agents: [], output_style: "default", available_output_styles: [], models: [], account: {}, hook_on_failure_supported: true } : {};
    send({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response } });
    if (m.request.subtype === "interrupt") finish({ subtype: "error_during_execution", is_error: true, errors: ["interrupted"] });
  } else if (m.type === "control_response" && waiting.has(m.response.request_id)) waiting.get(m.response.request_id)({ toolUseID: m.response.request_id, ...m.response.response });
  else if (m.type === "user") {
    const { content } = m.message;
    void answer(typeof content === "string" ? content : content.map((b) => b.text ?? "").join("\n"));
  }
}).on("close", () => process.exit(0));
