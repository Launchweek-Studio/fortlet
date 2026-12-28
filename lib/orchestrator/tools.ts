import { readFileSync, statSync } from "node:fs";
import { createSdkMcpServer, tool, type PermissionResult, type SdkMcpToolDefinition } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { grokCapAfterRaise, grokCapProblem, openCapAfterRaise, openCapProblem } from "@/lib/budget/caps";
import { addDelegation, getArtifact, getConversation, getHandoffCard, setSetting, updateDelegation, type HandoffCard } from "@/lib/db/queries";
import type { Delegation } from "@/lib/db/schema";
import { tidyJob } from "@/lib/providers/file-fence";
import { xSearchGoesToApi } from "@/lib/providers/grok";
import { askBeforeEveryHandoff, grokCap, openCap, openModel, openPlace } from "@/lib/settings";
import { truncateForClaude } from "@/lib/providers/read-results";
import { PROVIDERS } from "@/lib/providers/registry";
import { LEAVES_THIS_MAC, type AccessPath, type DelegateRequest, type DelegateResult, type ImageArtifact, type ProviderId } from "@/lib/providers/types";
import { loadProvidersConfig } from "./prompt";
import type { Pins } from "@/lib/mentions";

export const TEAM_SERVER = "fortlet";

// What one turn gives the handoff tools: where to report, and how to be stopped.
export interface TurnTools {
  conversationId: string;
  inProject?: boolean; // Claude is building in one of the user's projects, and the teammates work outside its fence
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  own?: SdkMcpToolDefinition<any>[]; // tools of Fortlet itself, for this chat only (lib/orchestrator/helpers.ts). Nothing leaves the project with them, so they need no OK
  gates?: Record<string, (input: Record<string, unknown>, ctx: CallContext) => Promise<PermissionResult>>; // for a tool of Fortlet's own that needs the user first
  pins?: Pins; // models picked with @teammate:name, which the app applies itself so Claude cannot swap them
  signal: AbortSignal; // fires on Stop, and when the turn is over
  handoffIds: string[]; // every handoff this turn started
  pending: Set<Promise<unknown>>; // handoffs still running
  approved: Map<string, string>; // tool call id -> the card the user already approved for it
  mark: (id: string) => void; // puts the card into the answer at this spot
  push: (card: HandoffCard) => void; // sends the card's current state to the page
  progress: (id: string, line: string) => void;
  secondOpinion: (question: string, signal: AbortSignal) => Promise<{ text: string; error: string; costUsd: number | null; path?: AccessPath }>;
}

type Outcome = Omit<DelegateResult, "provider" | "durationMs">;
const failed = (error: string): Outcome => ({ ok: false, text: "", images: [], citations: [], error });

// Cancel buttons on cards reach a running handoff through this list.
const g = globalThis as { __fortletHandoffs?: Map<string, AbortController>; __fortletApprovals?: Map<string, (ok: boolean) => void> };
const running = (g.__fortletHandoffs ??= new Map<string, AbortController>());
export const cancelHandoff = (id: string) => running.get(id)?.abort();

// --- Approve / Deny

// Cards waiting for the user's OK. The Approve and Deny buttons answer through this list.
const waiting = (g.__fortletApprovals ??= new Map<string, (ok: boolean) => void>());
// Returns false when nothing is waiting for that card any more (the turn ended or the app restarted).
export function answerApproval(id: string, ok: boolean) {
  const answer = waiting.get(id);
  answer?.(ok);
  return !!answer;
}

const OPEN_JOB = "text_job"; // the open model does one kind of work

interface Approval { model?: string; provider: string; mode: string; brief: string; note: string; raise?: { cap: string; to: number; now: () => number } } // raise: the monthly cap that Approve lifts

// What goes along with a handoff besides its words. In a project the card names all of it, because text in there may have told Claude to add it.
const ALONG: Record<string, string> = { files: "Files that go along", reference_images: "Pictures that go along", handles: "Only these X accounts", from_date: "From", to_date: "Until", size: "Size", count: "How many" };
const goesAlong = (input: Record<string, unknown>) => Object.entries(ALONG).flatMap(([key, label]) => {
  const values = [input[key] ?? []].flat().map((v) => (key === "files" || key === "reference_images" ? getArtifact(String(v))?.name ?? "a picture from this chat" : String(v)));
  return values.length ? [`${label}: ${values.join(", ")}`] : [];
});

// Decides whether a handoff must wait for the user's OK, and why.
function approvalNeeded(toolName: string, input: Record<string, unknown>, inProject?: boolean): Approval | null {
  const members = toolName === "council" && Array.isArray(input.providers) ? [...new Set(input.providers.map(String))] : [];
  const words = String((toolName === "council" ? input.question : input.brief) ?? ""); // the field that this tool really sends
  const base = {
    provider: toolName === "council" ? "council" : toolName.replace("ask_", ""),
    mode: toolName === "council" ? members.join(", ") : toolName === "ask_open" ? OPEN_JOB : String(input.mode ?? ""),
    brief: inProject ? spelledOut([words, ...goesAlong(input)].join("\n\n")) : words,
  };
  if (toolName === "ask_grok" && input.mode === "x_search" && xSearchGoesToApi()) {
    const problem = grokCapProblem();
    if (problem) {
      const to = grokCapAfterRaise();
      return { ...base, raise: { cap: "grok_monthly_cap_usd", to, now: grokCap }, note: `This X search runs on Grok's paid API, and ${problem}. Approve raises the cap to $${to} and runs it. Deny keeps the cap.` };
    }
  }
  const hosted = openPlace() === "huggingface" && (toolName === "ask_open" || members.includes("open"));
  const leaves = hosted ? `${members.length ? " The open model in it costs real money." : ""} ${LEAVES_THIS_MAC}` : "";
  if (hosted && !members.length) {
    const problem = openCapProblem();
    if (problem) {
      const to = openCapAfterRaise();
      return { ...base, raise: { cap: "open_monthly_cap_usd", to, now: openCap }, note: `${openModel()?.model} runs on Hugging Face and costs real money, and ${problem}. Approve raises the cap to $${to} and runs it. Deny keeps the cap, and nothing is sent.${leaves}` };
    }
  }
  const council = members.length >= 3 ? `A council of ${members.length} asks several AIs at once. Claude's part is paid from your Anthropic key, the others run on your plans${members.includes("grok") && process.env.XAI_API_KEY?.trim() ? ", and Grok may run on your paid xAI key" : ""}.${leaves}` : "";
  // Text in a project can come from anyone. What Claude passes on because of it goes to a program outside this fence, and leaves the project.
  if (inProject) return { ...base, note: `Teammates work outside this project's fence, with limits of their own on what they can open on this Mac. Approve sends exactly what is under “What Claude asked for”.${council ? ` ${council}` : leaves}` };
  if (council) return { ...base, note: council };
  if (askBeforeEveryHandoff()) return { ...base, note: `You asked to approve every handoff (Settings).${leaves}` };
  return null;
}

export interface CallContext { signal: AbortSignal; toolUseID: string }

// Saves a change to a card and sends it to the page.
export function show(t: TurnTools, id: string, patch: Partial<Delegation>) {
  try {
    updateDelegation(id, patch);
    const card = getHandoffCard(id);
    if (card) t.push(card);
  } catch { /* the conversation was deleted while this waited */ }
}

// Shows a card with Approve / Deny and waits for the click. Returns the card's id, or null when the answer was no.
export async function askOnCard(t: TurnTools, ask: Approval, ctx: CallContext): Promise<string | null> {
  const id = crypto.randomUUID();
  addDelegation({ id, conversationId: t.conversationId, provider: ask.provider, mode: ask.mode, brief: ask.brief, model: ask.model });
  t.handoffIds.push(id);
  t.mark(id);
  show(t, id, { status: "needs_approval", note: ask.note });
  const stopped = () => ctx.signal.aborted || t.signal.aborted;
  const ok = await new Promise<boolean>((resolve) => {
    waiting.set(id, resolve);
    // Stop answers for the user: no.
    for (const signal of [ctx.signal, t.signal]) {
      if (signal.aborted) resolve(false);
      else signal.addEventListener("abort", () => resolve(false), { once: true });
    }
  });
  waiting.delete(id);
  if (!ok) show(t, id, { status: stopped() ? "cancelled" : "denied", finishedAt: Date.now() });
  return ok ? id : null;
}

// The SDK's permission callback for the team tools: asks on a card when this handoff needs the user's OK.
export async function approveHandoff(t: TurnTools, toolName: string, input: Record<string, unknown>, ctx: CallContext): Promise<PermissionResult> {
  const allow: PermissionResult = { behavior: "allow", updatedInput: input };
  const gate = t.gates?.[toolName];
  if (gate) return gate(input, ctx);
  if (t.own?.some((own) => own.name === toolName)) return allow;
  const ask = approvalNeeded(toolName, input, t.inProject);
  if (!ask) return allow;
  const picked = t.pins?.[ask.provider];
  const id = await askOnCard(t, { ...ask, model: picked && (picked.length > 1 ? String(input.model) : picked[0]) }, ctx);
  if (!id) return { behavior: "deny", message: "The user denied this handoff. Do not try it again this turn. Carry on without it, or ask what they would like instead." };
  if (ask.raise) setSetting(ask.raise.cap, String(Math.max(ask.raise.to, ask.raise.now()))); // never below what the user set while the card waited
  if (toolName === "council") show(t, id, { status: "approved", finishedAt: Date.now() }); // each member gets its own card next
  else {
    show(t, id, { status: "queued", note: null });
    t.approved.set(ctx.toolUseID, id); // the tool picks this card up instead of making a second one
  }
  return allow;
}

// Invisible and text-reversing characters are spelled out, so an address or a command cannot look like something it is not.
export const spelledOut = (text: string) => text.replace(/[\p{Cf}\u2028\u2029]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);

// The turn is over and everything that ran has finished.
export function closeLeftoverCards(t: TurnTools) {
  // An approved handoff that never picked up its card: Claude asked for something the tool refused, such as a file it cannot read.
  for (const id of t.approved.values()) if (getHandoffCard(id)?.status === "queued") show(t, id, { status: "failed", error: "You approved this, but it never started, so nothing was sent.", finishedAt: Date.now() });
}

interface Hooks { id: string; signal: AbortSignal; onProgress: (line: string) => void; onRunning: NonNullable<DelegateRequest["onRunning"]>; onCost: NonNullable<DelegateRequest["onCost"]> }

// One handoff from start to finish: saves the row, shows the card, runs the work, saves the result. Never throws.
// (Not done with SDK hooks: here the full result, the images and Cancel stay in one place.)
function runHandoff(t: TurnTools, row: Pick<Delegation, "provider" | "mode" | "brief"> & Partial<Pick<Delegation, "model">>, run: (h: Hooks) => Promise<Outcome>, approvedId?: string) {
  const work = (async () => {
    const id = approvedId ?? crypto.randomUUID();
    const own = new AbortController();
    const signal = AbortSignal.any([t.signal, own.signal]);
    let settled = false;
    const save = (patch?: Partial<Delegation>) => {
      try {
        if (patch) updateDelegation(id, patch);
        const card = getHandoffCard(id);
        if (card) t.push(card);
      } catch { /* the conversation was deleted while this ran */ }
    };
    let out: Outcome;
    try {
      if (!approvedId) {
        addDelegation({ id, conversationId: t.conversationId, ...row });
        t.handoffIds.push(id);
        t.mark(id);
      }
      running.set(id, own);
      save(row.model ? { model: row.model } : undefined); // an approved card was made before this
      out = signal.aborted ? failed("Cancelled.") : await Promise.race([ // nothing new starts after Stop
        run({
          id, signal,
          onProgress: (line) => { if (!settled && line.trim()) t.progress(id, line.trim().slice(0, 200)); },
          // What runs and where is saved now, so a card that is stopped or fails still says it.
          onRunning: (at) => { if (!settled) save({ status: "running", startedAt: Date.now(), ...(at && { model: at.model, accessPath: at.path }) }); },
          // Money counts whenever it is reported, also after Stop has closed the card.
          onCost: (costUsd, costEstimated) => save({ accessPath: "api", costUsd, costEstimated }),
        }),
        // Stop and Cancel take effect at once, even while the handoff waits in line.
        new Promise<Outcome>((resolve) => {
          signal.addEventListener("abort", () => resolve(failed("Cancelled.")), { once: true });
        }),
      ]);
    } catch (e) {
      out = failed(`Fortlet hit a problem: ${e instanceof Error ? e.message : String(e)}`);
    }
    settled = true;
    running.delete(id);
    out.citations = out.citations.filter((c) => /^https?:\/\//.test(c.url)); // only real web links become clickable chips
    const cut = truncateForClaude(out.text);
    save({
      status: out.ok ? "done" : signal.aborted ? "cancelled" : "failed",
      ...(out.path && { accessPath: out.path }), ...(out.model && { model: out.model }), resultText: out.text || null, truncated: cut.truncated, error: out.error ?? null,
      quotaHit: !!out.quotaHit, needsLogin: !!out.needsLogin, ...(out.costUsd != null && { costUsd: out.costUsd, costEstimated: !!out.costEstimated }),
      citationsJson: JSON.stringify(out.citations), finishedAt: Date.now(),
    });
    // What Claude gets back: compact, and capped in length. The full text stays in the database.
    return {
      images: out.images,
      summary: {
        provider: row.provider, model: out.model ?? row.model ?? undefined, ok: out.ok, path: out.path, ran_on: out.path === "local" ? "this Mac" : out.model && out.path === "api" ? "Hugging Face's servers" : undefined, text: cut.text || undefined, truncated: cut.truncated || undefined,
        image_ids: out.images.length ? out.images.map((i) => i.artifactId) : undefined,
        note: out.images.length ? "The user already sees these images on the handoff card, with a download button. Do not embed or link them yourself." : undefined,
        citations: out.citations.length ? out.citations.slice(0, 40) : undefined,
        cost_usd: out.costUsd, cost_is_an_estimate: out.costEstimated || undefined, quotaHit: out.quotaHit || undefined, needsLogin: out.needsLogin || undefined,
        // Without the reason Claude simply sent the job again (seen in the app), which can cost money a second time.
        error: own.signal.aborted && !out.ok ? "Cancelled. The user pressed Cancel on its card, so do not try it again this turn. Carry on without it, or ask what they would like instead." : out.error,
      },
    };
  })();
  t.pending.add(work);
  void work.finally(() => t.pending.delete(work));
  return work;
}

function ask(t: TurnTools, provider: ProviderId, mode: string, brief: string, extra: { files?: string[]; options?: Record<string, unknown>; shownMode?: string; callId?: string; model?: string } = {}) {
  const p = PROVIDERS[provider];
  const model = extra.model ?? t.pins?.[provider]?.[0];
  return runHandoff(t, { provider, mode: extra.shownMode ?? mode, brief, model }, async (h) => {
    if (!loadProvidersConfig().providers[provider]?.enabled) return failed(`${p.name} is turned off${provider === "open" ? "" : " in config/providers.yaml"}.`);
    return p.ask({
      taskId: h.id, conversationId: t.conversationId, brief, mode, model, files: extra.files, options: extra.options,
      timeoutMs: p.timeoutMs(mode), signal: h.signal, onProgress: h.onProgress, onRunning: h.onRunning, onCost: h.onCost,
    }).finally(() => tidyJob(h.id, !!getConversation(t.conversationId))); // the chat can be deleted while this runs
  }, extra.callId ? t.approved.get(extra.callId) : undefined);
}

// Only offered when the user picked several models of one teammate, so Claude says which of those a call is for.
function modelParam(t: TurnTools, provider: ProviderId): { model?: z.ZodEnum } {
  const picked = t.pins?.[provider] ?? [];
  return picked.length > 1 ? { model: z.enum(picked).describe("The user picked these models. Call once for each.") } : {};
}

// Claude names files by id only. An id must belong to this conversation, so a web page Claude read cannot point a teammate at some other file.
function chatFiles(t: TurnTools, ids: string[] | undefined) {
  return (ids ?? []).map((id) => {
    const file = getArtifact(id);
    if (!file || file.conversationId !== t.conversationId) throw new Error(`"${id}" is not a file in this conversation. Use the ids of files the user attached, or the ids earlier handoffs returned in image_ids.`);
    return file;
  });
}
const filePaths = (t: TurnTools, ids: string[] | undefined) => chatFiles(t, ids).map((file) => file.path);

// The answer Claude reads. Images ride along so Claude can check the picture before passing it on.
export function reply(data: unknown, images: ImageArtifact[] = []) {
  return {
    content: [
      { type: "text" as const, text: JSON.stringify(data) },
      ...images.filter((i) => statSync(i.path).size < 4_000_000).map((i) => ({ type: "image" as const, data: readFileSync(i.path).toString("base64"), mimeType: i.mime })),
    ],
  };
}

// A tool must hand Claude an answer even when something breaks, or the whole turn fails.
// The second argument is the SDK's id for this tool call (checked with a real run: the permission callback gets the same id).
export const safe = <A>(fn: (args: A, callId?: string) => Promise<ReturnType<typeof reply>>) => async (args: A, extra: unknown) => {
  const callId = (extra as { _meta?: Record<string, unknown> } | undefined)?._meta?.["claudecode/toolUseId"];
  try { return await fn(args, typeof callId === "string" ? callId : undefined); } catch (e) { return reply({ ok: false, error: e instanceof Error ? e.message : String(e) }); }
};

const brief = z.string().min(1).describe("Self-contained instructions: goal, the context needed, the exact output wanted, and how to know it is done. The teammate cannot see this conversation.");
const fileIds = z.array(z.string()).max(8);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
// Checked with a real run: the SDK runs tool calls side by side only when they carry this hint, otherwise one after another.
const sideBySide = { annotations: { readOnlyHint: true } };

// Built fresh for every turn, so each tool knows which conversation it serves. `only`: just these, without the team.
export function createTeamTools(t: TurnTools, only?: NonNullable<TurnTools["own"]>) {
  const open = loadProvidersConfig().providers.open && openModel(); // no such tool until the user has chosen a model
  const members = ["claude", "chatgpt", "gemini", "grok", ...(open ? ["open" as const] : [])] as const;
  return createSdkMcpServer({
    name: TEAM_SERVER,
    alwaysLoad: true, // always in view, never something Claude has to look up first
    tools: only ?? [
      tool(
        "ask_chatgpt",
        "Hand a task to ChatGPT (it runs on the user's ChatGPT plan). Use for: generating images (mode \"image\"), editing or building on existing images (mode \"image_edit\", with their ids in reference_images), a second opinion on code or reasoning (mode \"text\"), and anything the user asks ChatGPT for by name. " +
          "Images use up the plan allowance several times faster than text: make only as many as asked (count defaults to 1) and expect a few minutes per image. For an image, the brief states the subject, style, colors, and any text that must appear in it. " +
          "The images that come back are shown to the user automatically, and you can see them in the result to check them.",
        {
          brief,
          mode: z.enum(["text", "image", "image_edit"]),
          reference_images: fileIds.optional().describe("For image_edit: ids of images from this conversation (an image the user attached, or the image_ids of an earlier handoff)."),
          size: z.string().regex(/^\d{3,4}x\d{3,4}$/).optional().describe("Image size in pixels, like 1024x1024 (the default) or 1536x1024."),
          count: z.number().int().min(1).max(4).optional().describe("How many images, 1 to 4. Default 1."),
          ...modelParam(t, "chatgpt"),
        },
        safe(async (a, callId) => {
          const files = a.mode === "image_edit" ? filePaths(t, a.reference_images) : [];
          if (a.mode === "image_edit" && !files.length) throw new Error("image_edit needs at least one image id in reference_images.");
          const r = await ask(t, "chatgpt", a.mode, a.brief, { files, callId, model: a.model as string | undefined, options: { size: a.size, count: a.count } });
          return reply(r.summary, r.images);
        }),
        sideBySide,
      ),
      tool(
        "ask_gemini",
        "Hand a task to Gemini (it runs on the user's Google plan). Use for: deep web research across many sources, grounded in Google Search, returning findings plus dated sources (mode \"research\"); reading very long documents or many files at once (mode \"long_context\", with their ids in files); and backup image generation when ChatGPT cannot do it (mode \"image\"). " +
          "Research can take several minutes, so send it for real many-source gathering, not for a quick lookup you can do with your own web search.",
        {
          brief,
          mode: z.enum(["research", "long_context", "image"]),
          files: fileIds.optional().describe("For long_context: ids of files the user attached in this conversation."),
          ...modelParam(t, "gemini"),
        },
        safe(async (a, callId) => {
          const r = await ask(t, "gemini", a.mode, a.brief, { files: filePaths(t, a.files), callId, model: a.model as string | undefined });
          return reply(r.summary, r.images);
        }),
        sideBySide,
      ),
      tool(
        "ask_grok",
        "Hand a task to Grok. Use for anything that lives on X (Twitter): what people are posting about a topic, reactions, a specific account's recent posts, finding a particular post (mode \"x_search\"). Use mode \"chat\" only when the user asks for Grok's own take by name. " +
          "It may run on xAI's paid API and cost real money per call, so use it when X is the source that matters and never repeat a job you already have. The result says which path ran (plan or api), the cost, and the posts as citations with links and dates.",
        {
          brief,
          mode: z.enum(["x_search", "chat"]),
          handles: z.array(z.string()).max(20).optional().describe("x_search only: limit to these X accounts (names without @)."),
          from_date: day.optional().describe("x_search only: earliest post date, YYYY-MM-DD."),
          to_date: day.optional().describe("x_search only: latest post date, YYYY-MM-DD, that day included."),
        },
        safe(async (a, callId) => {
          const r = await ask(t, "grok", a.mode, a.brief, { callId, options: { handles: a.handles, from_date: a.from_date, to_date: a.to_date } });
          return reply(r.summary);
        }),
        sideBySide,
      ),
      ...(open ? [tool(
        "ask_open",
        `Hand a text job to the open model the user added: ${open.model}, which runs ${open.place === "mac" ? "on this Mac" : "on Hugging Face's servers and costs the user real money per call, so never repeat a job you already have"}. Use for: sorting, tagging, extracting or rewriting text it is given, rough first drafts, a quick independent opinion, standing in when another teammate's plan is used up, and whenever the user writes @open. ` +
          "Not for facts from memory, anything current (it has no web access), hard code, or anything nobody will check. Give it attached text and code files by id in files instead of copying them into the brief. It does one job at a time and may need a few minutes. If it says the text is too long, it read none of it: tell the user.",
        {
          brief,
          files: fileIds.optional().describe("Ids of text or code files attached in this conversation. It cannot read pictures or PDFs."),
        },
        safe(async (a, callId) => {
          const files = chatFiles(t, a.files);
          const other = files.find((f) => f.mime !== "text/plain");
          if (other) throw new Error(`The open model reads text and code files only, and "${other.name ?? other.id}" is not one.`);
          const r = await ask(t, "open", OPEN_JOB, a.brief, { files: files.map((f) => f.path), callId, options: { names: files.map((f) => f.name), chosen: open } });
          return reply(r.summary);
        }),
        sideBySide,
      )] : []),
      tool(
        "council",
        "Ask several AIs the same question at the same time and get every answer back, so you can compare them and give a verdict. Use at most once per turn, for high-stakes or contested questions where a second opinion would catch mistakes, or when the user asks for a council or uses @all. " +
          `providers lists who answers: claude (a separate Claude Sonnet call), chatgpt, gemini, grok${open ? `, open (the user's open model, ${open.model})` : ""}. ` +
          "The question must stand on its own. Afterwards say where they agree, where they disagree, which answer you trust, and why.",
        {
          question: z.string().min(1).describe("The same self-contained question every member answers."),
          providers: z.array(z.enum(members)).min(2).max(members.length),
        },
        safe(async (a) => {
          // A teammate with several picked models sits on the council once for each of them.
          const seats = [...new Set(a.providers)].flatMap((member) => (t.pins?.[member] ?? [undefined]).map((model) => ({ member, model })));
          const answers = await Promise.all(seats.map(async ({ member, model }) => {
            if (member !== "claude") return (await ask(t, member, member === "grok" ? "chat" : "text", a.question, { shownMode: "council", model, options: { chosen: open } })).summary;
            const own = await runHandoff(t, { provider: "claude", mode: "council", brief: a.question }, async (h) => {
              h.onRunning();
              const r = await t.secondOpinion(a.question, h.signal);
              if (r.error || !r.text) return { ...failed(r.error || "Claude returned an empty answer."), path: r.path ?? "api" };
              return { ok: true, text: r.text, images: [], citations: [], path: r.path ?? "api", costUsd: r.costUsd ?? undefined };
            });
            return own.summary;
          }));
          return reply({ answers });
        }),
        sideBySide,
      ),
      ...(t.own ?? []),
    ],
  });
}
