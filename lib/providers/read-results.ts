import type { Citation } from "./types";

// Pure helpers that read what a teammate sent back. No database, no files, so they are easy to test.

const MONTH = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*";
const DATE = new RegExp(`\\b(20\\d{2}-\\d{2}-\\d{2}|${MONTH}\\.? \\d{1,2},? 20\\d{2}|\\d{1,2} ${MONTH} 20\\d{2}|${MONTH} 20\\d{2})\\b`);

// Pulls sources out of an answer: one per line that contains a link. Title and date are taken from the same line.
export function parseCitations(text: string): Citation[] {
  const found = new Map<string, Citation>();
  for (const line of text.split("\n")) {
    const md = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/.exec(line);
    const url = (md?.[2] ?? /https?:\/\/[^\s)\]>"']+/.exec(line)?.[0])?.replace(/[.,;:]+$/, "");
    if (!url || found.has(url)) continue;
    const before = md?.[1] ?? line.slice(0, line.indexOf(url));
    const title = before.replace(/^[\s>*\-\d.)\[\]]+/, "").replace(/[\s\-–—:|(\[<]+$/, "").replace(/\*\*/g, "").trim().slice(0, 120);
    found.set(url, { url, title: title || undefined, date: DATE.exec(line)?.[1] });
  }
  return [...found.values()];
}

// The publish date a web page states about itself, as YYYY-MM-DD. Only the page's own tags count:
// a shop page also carries the dates of its customer reviews, and those say nothing about the page.
export function pageDate(html: string): string | undefined {
  const found: unknown[] = [/<meta[^>]+article:published_time[^>]*?content=["']([^"']+)/i.exec(html)?.[1]];
  for (const [, json] of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const data = JSON.parse(json);
      for (const item of [data].flat().flatMap((d) => [d, ...[d?.["@graph"] ?? []].flat()])) {
        if (/Article|BlogPosting|WebPage/.test(String(item?.["@type"]))) found.push(item.datePublished, item.dateModified);
      }
    } catch { /* not valid JSON: skip it */ }
  }
  for (const raw of found) {
    if (typeof raw !== "string") continue;
    const day = /^\d{4}-\d{2}-\d{2}/.exec(raw)?.[0] ?? (Number.isNaN(Date.parse(raw)) ? "" : new Date(raw).toISOString().slice(0, 10));
    if (day.startsWith("20") && Date.parse(day) <= Date.now() + 86_400_000) return day;
  }
}

const X_POST = /https?:\/\/(?:www\.)?(?:x|twitter)\.com\/(\w+)\/status\/(\d+)/g;

// Every X post linked in an answer. The date is read from the post id itself (X ids contain their creation time),
// so it is right even when the model does not state one.
export function xCitations(text: string, extraUrls: string[] = []): Citation[] {
  const found = new Map<string, Citation>();
  for (const [url, handle, id] of `${text}\n${extraUrls.join("\n")}`.matchAll(X_POST)) {
    if (found.has(id)) continue;
    const date = id.length >= 15 ? new Date(Number(BigInt(id) >> BigInt(22)) + 1288834974657).toISOString().slice(0, 10) : undefined;
    found.set(id, { url, title: handle === "i" ? "Post on X" : `@${handle}`, date });
  }
  return [...found.values()];
}

// What one xAI API call cost in dollars. Uses the amount the API reports; estimates only when it reports none.
// Prices checked on docs.x.ai 2026-12-17: grok-4.7 $2 in / $6 out per million tokens, $5 per 1,000 posts, $10 per 1,000 profiles.
export function grokCostUsd(usage: {
  cost_in_usd_ticks?: number | null; input_tokens?: number; output_tokens?: number;
  server_side_tool_usage_details?: { x_posts_fetched?: number; x_users_fetched?: number };
} | null | undefined): number {
  if (!usage) return 0;
  if (typeof usage.cost_in_usd_ticks === "number") return usage.cost_in_usd_ticks / 1e10;
  const tools = usage.server_side_tool_usage_details;
  return ((usage.input_tokens ?? 0) * 2 + (usage.output_tokens ?? 0) * 6) / 1e6 + (tools?.x_posts_fetched ?? 0) * 0.005 + (tools?.x_users_fetched ?? 0) * 0.01;
}

interface Fault { code?: unknown; syscall?: unknown; cause?: unknown }
function* causes(error: unknown): Generator<Fault> { for (let e = error as Fault | undefined; e; e = e.cause as Fault | undefined) yield e; }
// True when a paid call certainly cost nothing: the service refused it, or was never reached. Any other failure may have been charged.
export function notCharged(error: unknown): boolean {
  const status = (error as { status?: number }).status ?? 0;
  if (status >= 400 && status < 500 && status !== 408) return true;
  // A failed read or write means the connection was already there.
  return [...causes(error)].some((e) => /^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|UND_ERR_CONNECT_TIMEOUT)$/.test(String(e.code)) && !/^(read|write)$/.test(String(e.syscall)));
}
// Node gives up by itself when nothing arrives for five minutes.
export const wentSilent = (error: unknown) => [...causes(error)].some((e) => /^UND_ERR_(HEADERS|BODY)_TIMEOUT$/.test(String(e.code)));

// A key with such a character in it cannot even be sent. Some text editors turn straight quotes into curly ones.
export const keyProblem = (name: string, key: string) => (/[^\x21-\x7e]/.test(key) ? `${name} in .env.local has a character that cannot be in a key, such as a curly quote or a space` : null);

// About how many tokens (pieces of words) a model counts in a text. Without the model's own word list no exact count is possible,
// so this stays on the high side: checked against a small model with a poor word list, which needs more tokens than a good one.
const PIECE = /[a-z]+|[A-Z]+|( )(?=[A-Za-z])|\s+|[^\sA-Za-z]/gu;
export function estimateTokens(text: string): number {
  let n = 0;
  for (const [piece, spaceBeforeWord] of text.matchAll(PIECE)) {
    if (spaceBeforeWord) n += 0.25;
    else if (/^[a-z]*[aeiouy]/.test(piece)) n += Math.ceil(piece.length / 3);
    else if (/^[A-Z]/.test(piece)) n += Math.ceil(piece.length / 1.5);
    else if (/^\s/.test(piece)) n += Math.ceil(piece.length / 2);
    else n += Buffer.byteLength(piece); // digits, signs, other alphabets, and words without a vowel
  }
  return Math.ceil(n);
}

// Some models write their thinking into the answer itself, between <think> tags, or with only the closing tag.
// A lone closing tag only counts at the start or end of a line, and not when the question held that tag too: then the answer is talking about it.
export function withoutThinking(text: string, question = ""): string {
  const end = text.indexOf("</think>");
  if (/^\s*<think>/.test(text)) return end < 0 ? "" : text.slice(end + 8).trim();
  // When an opening tag comes later, the answer names the tags, so only a closing tag alone on its line still counts.
  const lone = (text.includes("<think>") ? /^[ \t]*<\/think>[ \t]*$/m : /^[ \t]*<\/think>|<\/think>[ \t]*$/m).exec(text);
  return (lone && !text.slice(0, lone.index).includes("<think>") && !question.includes("</think>") ? text.slice(lone.index + lone[0].length) : text).trim();
}

// What Claude gets back is capped so one long result cannot flood the conversation. The full text stays in the database.
export const RESULT_LIMIT = 12_000;
export function truncateForClaude(text: string): { text: string; truncated: boolean } {
  if (text.length <= RESULT_LIMIT) return { text, truncated: false };
  return { text: `${text.slice(0, RESULT_LIMIT)}\n\n[Cut off here: this is the first ${RESULT_LIMIT} of ${text.length} characters. The user can open the full result on the handoff card.]`, truncated: true };
}
