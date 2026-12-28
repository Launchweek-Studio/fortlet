"use client";

import { Fragment, memo, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowUp, BookDown, CornerUpLeft, FileText, Paperclip, Square, X } from "lucide-react";
import { conversationSeen, loadConversation, saveToObsidian } from "@/app/actions";
import { AiMark, copyWithNames, WithNames } from "@/components/ai-mark";
import { BANNER_TONE, useFreshOnReturn } from "@/components/notices";
import { CouncilAnswer, councilIn, CouncilTitle } from "@/components/council-answer";
import { HandoffCardView } from "@/components/handoff-card";
import { HelperCard } from "@/components/helper-card";
import { listenLive, runningIn, useMarks } from "@/components/live";
import { Markdown } from "@/components/markdown";
import { MemoryButton } from "@/components/memory-page";
import { StepsAfter, UndoButton } from "@/components/project-files";
import { MessageBox } from "@/components/message-box";
import { ModelSwitcher } from "@/components/model-switcher";
import { ProjectMenu, useProjectOf } from "@/components/projects";
import { ProviderDots } from "@/components/provider-dots";
import { QuestionCard } from "@/components/question-card";
import { holding } from "@/components/side-by-side-state";
import { SideBySideSwitch } from "@/components/side-by-side-switch";
import { toast } from "@/components/toaster";
import { Button, buttonVariants } from "@/components/ui/button";
import { newChatKey, unsentFiles, unsentText } from "@/components/unsent-text";
import type { Banner } from "@/lib/budget/caps";
import type { HandoffCard } from "@/lib/db/queries";
import { splitAtHandoffs } from "@/lib/handoff-marker";
import { isAnswering, type LiveMessage, type Running } from "@/lib/live";
import { findMentions, MENTIONS, type ModelLists } from "@/lib/mentions";
import { DEFAULT_MODEL } from "@/lib/models";
import type { TurnEvent } from "@/lib/orchestrator/agent";
import type { ThinkingLevel } from "@/lib/thinking";
import type { StepView } from "@/lib/undo";
import { authorLabel, NAMES, needsOk, okQuestion, safetyLine, whoAnswers, whoIs, type Who } from "@/lib/who-answers";

// previewUrl is set only for a picture that was just attached, until the page next loads it from the server.
interface Attachment { id: string; name: string; mime: string; previewUrl?: string }
export interface ChatMessage { id: string; role: "user" | "assistant"; contentMd: string; model?: string | null /* who wrote it, or who it was sent to */; received?: string; attachments?: Attachment[] }
type Cards = Record<string, HandoffCard>;
const working = (c: HandoffCard) => c.provider !== "helper" && (c.status === "queued" || c.status === "running" || c.status === "needs_approval"); // a helper chat works on its own, so nobody here waits for it

const UserMessage = memo(function UserMessage({ text, attachments, lists }: { text: string; attachments?: Attachment[]; lists: ModelLists }) {
  return (
    <div className="ml-auto flex max-w-[85%] flex-col items-end gap-2">
      {attachments && attachments.length > 0 && (
        <ul className="flex flex-wrap justify-end gap-2" aria-label="Attached files">
          {attachments.map((a, i) => {
            const src = a.previewUrl ?? (a.id ? `/api/artifacts/${a.id}` : undefined);
            return (
              <li key={a.id || i}>
                {a.mime.startsWith("image/") && src ? (
                  <a href={src} target="_blank" rel="noreferrer" title={a.name}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={src} alt={a.name} className="max-h-40 max-w-56 rounded-xl border object-cover" />
                  </a>
                ) : (
                  <a href={a.id ? `/api/artifacts/${a.id}?download=1` : undefined} className="inline-flex max-w-56 items-center gap-1.5 rounded-xl border bg-card px-3 py-2 text-sm">
                    <FileText className="size-4 shrink-0 text-muted-foreground" /> <span className="truncate">{a.name}</span>
                  </a>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {text && <div className="whitespace-pre-wrap break-words rounded-2xl bg-muted px-4 py-2" onCopy={copyWithNames}><WithNames text={text} lists={lists} /></div>}
    </div>
  );
});

// An answer under the name of who wrote it, with each handoff card at the spot where the handoff happened.
function AssistantMessage({ id, busy, text, model, asked, lists, received, cards, progress, onCard }: { id?: string; busy: boolean; text: string; model?: string | null; asked?: string | null /* who the message went to */; lists: ModelLists; received?: string; cards: Cards; progress: Record<string, string>; onCard: (card: HandoffCard) => void }) {
  const stopped = safetyLine(asked, model), parts = splitAtHandoffs(text), council = councilIn(parts, cards);
  const show = (part: (typeof parts)[number], i: number) => {
    if ("text" in part) return part.text.trim() ? <Markdown key={i}>{part.text}</Markdown> : null;
    const card = cards[part.cardId];
    if (card?.provider === "helper") {
      if (id && card.messageId && card.messageId !== id) return <p key={part.cardId} className="text-sm text-muted-foreground">{card.mode} went to a helper chat. Its card is further down, where it reported back.</p>;
      const ahead = Object.values(cards).filter((c) => c.provider === "helper" && c.createdAt < card.createdAt && (c.status === "running" || c.status === "queued")).at(-1);
      return <HelperCard key={part.cardId} card={card} ahead={ahead?.mode} busy={busy} onChange={onCard} />;
    }
    if (card?.provider === "question") return <QuestionCard key={part.cardId} card={card} onChange={onCard} />;
    return card ? <HandoffCardView key={part.cardId} card={card} progress={progress[part.cardId]} onChange={onCard} /> : null;
  };
  return (
    <div className="flex flex-col gap-3">
      {council ? <CouncilTitle seats={council.seats} author={authorLabel(model, lists)} verdict={council.verdict.length > 0} /> : <p className="flex items-center gap-2 text-sm font-medium"><AiMark ai={whoIs(model)} /> {authorLabel(model, lists)}</p>}
      {(council?.before ?? parts).map(show)}
      {council && <CouncilAnswer seats={council.seats} lists={lists} progress={progress}>{council.verdict.length > 0 && council.verdict.map(show)}</CouncilAnswer>}
      {stopped && <p className="text-xs text-muted-foreground">{stopped}</p>}
      {received && <p className="text-xs text-muted-foreground">{received}</p>}
    </div>
  );
}

export function Chat(props: {
  conversationId?: string; initialModel: string; initialLevel?: ThinkingLevel | null; initialCouncil?: string | null; initialMessages: ChatMessage[]; initialCards?: HandoffCard[]; initialSteps?: StepView[]; initialError?: string; initialCarryOn?: boolean; banners: Banner[]; team: string[] /* who Claude can hand work to right now */; modelChoices: ModelLists;
  // Only as one of several chats on the side by side page. That page shows the status dots and the general notices once, for all of them.
  panel?: { id: string; active: boolean; start: ReactNode; end: ReactNode; onStarted: (conversationId: string) => void };
}) {
  const { conversationId, panel, modelChoices: lists } = props;
  const router = useRouter();
  const [messages, setMessages] = useState(props.initialMessages);
  const [cards, setCards] = useState<Cards>(() => Object.fromEntries((props.initialCards ?? []).map((c) => [c.id, c])));
  const [steps, setSteps] = useState(props.initialSteps ?? []); // what each answer and undo changed in the project's files
  const project = useProjectOf(conversationId);
  const [progress, setProgress] = useState<Record<string, string>>({}); // the latest live line of each running handoff
  const [streaming, setStreaming] = useState<string | null>(null); // null = nobody is answering
  const [error, setError] = useState(props.initialError ?? "");
  const [canCarryOn, setCanCarryOn] = useState(!!props.initialCarryOn); // Claude could not be paid for this answer, so ChatGPT can take over
  const [notices, setNotices] = useState<string[]>([]); // things that happened during this visit (Claude lost its record of the chat, a note was saved)
  const [status, setStatus] = useState("Thinking…");
  const [input, setInput] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [model, setModel] = useState(props.initialModel);
  const [level, setLevel] = useState(props.initialLevel ?? undefined); // how hard it thinks, when that is not the usual
  const [seats, setSeats] = useState(props.initialCouncil?.split(",") ?? null), council = whoIs(model) === "claude" ? seats : null; // only Claude can hold a council
  const [writer, setWriter] = useState(model); // who is writing the answer on screen: an @name can differ from the menu
  // Before another company gets the text of this chat, the user says yes once. `then` is what they were doing when it came up.
  const [asking, setAsking] = useState<{ who: Who; then: "send" | "carry on" | { pick: string } } | null>(null);
  const agreed = useRef(new Set<Who>());
  const [lost, setLost] = useState(false); // the connection to Fortlet broke, and is being made again
  const scroller = useRef<HTMLDivElement>(null);
  const box = useRef<{ focus: () => void }>(null);
  const frame = useRef<HTMLFormElement>(null); // the message box with its buttons
  const picker = useRef<HTMLInputElement>(null);
  const stickToBottom = useRef(true);
  const scrolledTo = useRef(0); // the furthest down the chat has been while it followed the end
  const shown = useRef(messages);
  shown.current = messages;
  const helperAtWork = useRef(false); // a card here says that a helper chat waits or works
  helperAtWork.current = Object.values(cards).some((c) => c.provider === "helper" && (c.status === "queued" || c.status === "running"));
  const gone = useRef(false); // this page has been left
  const sending = useRef(false); // a message is on its way, so "nothing is being answered" is not news yet
  const changes = useRef(0); // counts what happened, to notice that a saved copy was read too early
  const wasLost = useRef(false);

  useFreshOnReturn(!panel);
  // What was typed and not sent survives a reload (in development the page reloads by itself when Fortlet restarts).
  const [chatId, setChatId] = useState(conversationId); // a new chat gets its id a moment before its page opens
  const unsent = chatId ? `unsent:${chatId}` : newChatKey(panel?.id);
  useEffect(() => { const kept = unsentText.read(unsent); if (kept) setInput(kept); const waiting = unsentFiles.read(unsent); if (waiting.length) setFiles(waiting); }, [unsent]);
  useEffect(() => unsentText.keep(unsent, input), [unsent, input]);
  useEffect(() => unsentFiles.keep(unsent, files), [unsent, files]);
  const putCard = (card: HandoffCard) => setCards((c) => ({ ...c, [card.id]: card }));

  // Reads the chat as it is saved, for whatever this page was not there to see.
  async function reload(id: string) {
    const before = changes.current;
    const saved = await loadConversation(id).catch(() => null);
    if (!saved || gone.current) return;
    if (changes.current !== before) return reload(id);
    setMessages(saved.messages);
    setCards(Object.fromEntries(saved.cards.map((c) => [c.id, c])));
    setSteps(saved.steps);
    if (saved.error) { setError(saved.error); setCanCarryOn(!!saved.carryOn); } // an error of this page itself, such as "Not sent", stays
  }

  function showRunning(r: Running) {
    setStreaming(r.text);
    setWriter(r.model);
    setStatus(r.status || "Thinking…"); // until the next word: it may be busy with a search
    setNotices(r.notices);
    setCards((c) => ({ ...c, ...Object.fromEntries(r.cards.map((card) => [card.id, card])) }));
    if (!shown.current.some((m) => m.id === r.question)) void reload(r.conversationId); // sent from another window
    setMessages((all) => (all.some((m) => m.id === r.question && m.model === "claude") ? all.map((m) => (m.id === r.question ? { ...m, model: r.model } : m)) : all)); // "@claude": now it is known which one
  }

  function handle(e: TurnEvent) {
    if (e.type === "start") { setError(""); showRunning(e.running); }
    else if (e.type === "handoff") putCard(e.card);
    else if (e.type === "files") { if (e.step.kind !== "answer") stickToBottom.current = true; setSteps((s) => [...s.filter((x) => x.id !== e.step.id), e.step]); } // an undo adds its line at the end: show it
    else if (e.type === "progress") setProgress((p) => ({ ...p, [e.id]: e.line }));
    else if (e.type === "text") { setStreaming((s) => (s ?? "") + e.delta); setStatus(""); }
    else if (e.type === "notice") setNotices((n) => [...n, e.text]);
    else if (e.type === "status") setStatus(e.text);
    else if (e.type === "done") { setMessages((m) => (m.some((x) => x.id === e.message.id) ? m : [...m, { ...e.message, received: e.received }])); setStreaming(null); }
    else if (e.type === "message") setMessages((m) => (m.some((x) => x.id === e.message.id) ? m : [...m, e.message]));
    else if (e.type === "error") { setError(e.message); setCanCarryOn(!!e.carryOn); setStreaming(null); }
  }

  // What happens in this chat arrives over the connection that all chats share.
  function hear(id: string, m: LiveMessage) {
    if (m.type === "lost") { wasLost.current = true; setLost(true); return; }
    if (m.type !== "snapshot" && m.conversationId !== id) return;
    if (m.type !== "event" || ["start", "handoff", "files", "message", "done", "error"].includes(m.event.type)) changes.current++;
    if (m.type === "event") return handle(m.event);
    if (m.type === "mark") {
      if (!isAnswering(m.mark) && !sending.current) setStreaming(null); // over, also when it was stopped before the first word
      return;
    }
    // A snapshot: this page just opened, or the connection is back.
    const back = wasLost.current, running = m.running.find((r) => r.conversationId === id);
    wasLost.current = false;
    setLost(false);
    if (running) return showRunning(running);
    if (sending.current) return;
    setStreaming(null);
    if (back || shown.current.at(-1)?.role === "user" || helperAtWork.current) void reload(id); // it may have finished while nothing was listening
  }
  useEffect(() => {
    gone.current = false;
    const stop = conversationId ? listenLive((m) => hear(conversationId, m)) : undefined;
    return () => { gone.current = true; stop?.(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId]);

  // Once this chat is really on screen, how its last answer ended is no longer news.
  const mark = useMarks()[conversationId ?? ""];
  const [onScreen, setOnScreen] = useState(false); // a panel can be hidden in a narrow window, or scrolled away
  useEffect(() => {
    const watcher = new IntersectionObserver(([entry]) => setOnScreen(entry.isIntersecting), { threshold: 0.5 });
    watcher.observe(scroller.current!);
    return () => watcher.disconnect();
  }, []);
  useEffect(() => {
    if (!conversationId || !onScreen || (mark !== "finished" && mark !== "failed")) return;
    const seen = () => { if (document.visibilityState === "visible") conversationSeen(conversationId).catch(() => {}); };
    seen();
    document.addEventListener("visibilitychange", seen);
    return () => document.removeEventListener("visibilitychange", seen);
  }, [conversationId, mark, onScreen]);

  // A new chat with its first message on its way: its panel is not free for another chat.
  const newIn = conversationId ? undefined : panel?.id, inUse = streaming !== null;
  useEffect(() => {
    if (!newIn || !inUse) return;
    holding.add(newIn);
    return () => { holding.delete(newIn); };
  }, [newIn, inUse]);

  const leftBelow = () => { const el = scroller.current; return el ? el.scrollHeight - el.scrollTop - el.clientHeight : 0; };
  const toEnd = () => { const el = scroller.current; if (el && stickToBottom.current) { el.scrollTop = el.scrollHeight; scrolledTo.current = el.scrollTop; } };
  useEffect(toEnd, [messages, streaming, cards, steps]);
  useEffect(() => { // a panel that gets smaller still shows the end, where an Approve button may be
    const watcher = new ResizeObserver(toEnd);
    watcher.observe(scroller.current!);
    return () => watcher.disconnect();
  }, []);

  const addFiles = (list: FileList | null) => {
    const added = [...(list ?? [])]; // copied now: the list empties itself when the file picker is cleared, which can be before React reads it
    if (added.length) setFiles((f) => [...f, ...added]);
  };

  const mustAsk = (who: Who) => !agreed.current.has(who) && needsOk(who, messages);
  function pickModel(next: string) {
    setSeats(null);
    if (mustAsk(whoIs(next))) return setAsking({ who: whoIs(next), then: { pick: next } });
    setAsking(null);
    takeModel(next);
  }
  function takeModel(next: string) {
    if (next !== model) setLevel(undefined); // a level belongs to a model
    setModel(next);
  }
  function pickCouncil(members: string[]) {
    if (whoIs(model) !== "claude") pickModel(DEFAULT_MODEL);
    setSeats(members);
  }
  function sayYes() {
    if (!asking) return;
    agreed.current.add(asking.who);
    setAsking(null);
    if (asking.then === "send") void send();
    else if (asking.then === "carry on") void carryOn();
    else takeModel(asking.then.pick);
  }

  // ChatGPT answers the last message, which could not be paid for with the Anthropic key.
  async function carryOn() {
    if (streaming !== null) return;
    if (mustAsk("chatgpt")) return setAsking({ who: "chatgpt", then: "carry on" });
    setError("");
    takeModel("chatgpt");
    setWriter("chatgpt");
    setStreaming("");
    setStatus("Thinking…");
    sending.current = true;
    const res = await fetch("/api/chat", { method: "POST", body: JSON.stringify({ conversationId, text: "", model: "chatgpt", carryOn: true, agreed: agreed.current.has("chatgpt") ? "chatgpt" : undefined }) }).catch(() => null);
    sending.current = false;
    if (res?.ok) return setCanCarryOn(false);
    setStreaming(null);
    setError((await res?.json().catch(() => null))?.error ?? "ChatGPT was not asked. Check that Fortlet is running, then try again.");
  }

  async function send() {
    const typed = input.trim();
    if ((!typed && files.length === 0) || streaming !== null) return;
    const text = council && !findMentions(typed).size ? `@all ${typed}`.trim() : typed; // in a council chat a message goes to all, unless it names someone
    const answers = whoAnswers(text, model, lists);
    if ("problem" in answers) return setError(answers.problem);
    const who = whoIs(answers.model);
    if (mustAsk(who)) return setAsking({ who, then: "send" });
    const form = new FormData();
    form.set("text", text);
    form.set("model", model);
    form.set("level", level ?? "");
    form.set("council", council?.join(",") ?? "");
    if (agreed.current.has(who)) form.set("agreed", who);
    if (conversationId) form.set("conversationId", conversationId);
    for (const file of files) form.append("files", file);
    const attachments = files.map((f) => ({ id: "", name: f.name, mime: f.type, previewUrl: f.type.startsWith("image/") ? URL.createObjectURL(f) : undefined }));
    setInput("");
    setFiles([]);
    setError("");
    setCanCarryOn(false);
    setAsking(null);
    setNotices([]);
    const id = crypto.randomUUID();
    form.set("messageId", id);
    setMessages((m) => [...m, { id, role: "user", contentMd: text, model: answers.model, attachments }]);
    setWriter(answers.model);
    setStreaming("");
    setStatus("Thinking…");
    stickToBottom.current = true;
    sending.current = true;
    try {
      const res = await fetch("/api/chat", { method: "POST", body: form });
      const reply = await res.json().catch(() => null);
      if (!res.ok) throw new Error(reply?.error ?? `Something went wrong (${res.status}).`);
      sending.current = false;
      if (conversationId || gone.current) return;
      // A brand-new chat now has an id: move to its page, where the answer is already arriving.
      unsentFiles.keep(unsent, []);
      unsentText.keep(unsent, ""); // what is already being typed next belongs to this chat, not to the next new one
      setChatId(reply.conversationId);
      if (panel) panel.onStarted(reply.conversationId); // the same panel carries on, so nothing is loaded again
      else router.replace(`/c/${reply.conversationId}`);
    } catch (e) {
      sending.current = false;
      const reason = e instanceof TypeError ? "Not sent. Check that Fortlet is running. If you attached a file that has since been moved or deleted, remove it and attach it again." : e instanceof Error ? e.message : String(e);
      if (gone.current) { // another chat is open by now: the text waits in this one
        unsentText.keep(unsent, [typed, unsentText.read(unsent)].filter(Boolean).join("\n\n"));
        unsentFiles.keep(unsent, [...files, ...unsentFiles.read(unsent)]);
        toast(`A message in another chat was not sent. It is back in that chat's box. ${reason}`);
        return;
      }
      // It never got through: put it back in the box, ahead of anything typed since.
      setMessages((m) => m.filter((x) => x.id !== id));
      setInput((now) => [typed, now].filter(Boolean).join("\n\n"));
      setFiles((now) => [...files, ...now]);
      setError(reason);
      setStreaming((conversationId && runningIn(conversationId)?.text) ?? null); // refused because another window was first: that answer goes on
    }
  }

  const stop = () => conversationId && fetch(`/api/chat?conversationId=${conversationId}`, { method: "DELETE" }).catch(() => toast("Could not reach Fortlet to stop the answer."));

  async function exportNote() {
    if (!conversationId) return;
    const result = await saveToObsidian(conversationId).catch(() => ({ ok: false as const, error: "Could not reach Fortlet to save the note." }));
    if (result.ok) toast(`Saved to Obsidian: ${result.where}`, "ok");
    else toast(result.error);
  }

  // Who can be named in a message. Single models come after the teammates.
  const alone = whoIs(model) !== "claude"; // ChatGPT or Gemini answers in this chat, and has no team
  const people = alone
    ? MENTIONS.filter((m) => m.tag === "claude" || (lists[m.tag] && m.tag !== whoIs(model))).map(({ tag }) => ({ tag, hint: "Answers this one message" }))
    : MENTIONS.filter((m) => m.tag !== "open" || props.team.includes("open"));
  const single = Object.entries(lists).flatMap(([who, models]) => Object.keys(models ?? {}).map((name) => ({ tag: `${who}:${name}`, hint: alone ? "Answers this one message" : `Hand this to ${NAMES[whoIs(who)]}` })));

  const busy = streaming !== null;
  const teamBusy = Object.values(cards).some(working); // a working card is its own status line
  const empty = messages.length === 0 && !busy;
  const isMain = !!project && project.mainChatId === conversationId;

  return (
    <div
      className="flex h-full flex-col"
      onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }}
      onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); addFiles(e.dataTransfer.files); } }}
    >
      <header className={panel ? "flex flex-wrap items-center gap-x-0.5 border-b px-2 py-1" : "flex items-center gap-1 border-b px-3 py-2 pl-12 md:pl-3"}>
        {panel?.start}
        {project && <ProjectMenu project={project} />}
        {project && <MemoryButton projectId={project.id} small={!!panel} />}
        {project?.mainChatId && !isMain && <Link href={`/c/${project.mainChatId}`} className={buttonVariants({ variant: "ghost" })}><CornerUpLeft className="text-muted-foreground" /> Main chat</Link>}
        <div className={`ml-auto flex items-center ${panel ? "" : "gap-2"}`}>
          {!panel && <SideBySideSwitch chat={conversationId} className="hidden md:inline-flex" />}
          {!panel && <ProviderDots />}
          {conversationId && messages.length > 0 && (
            <Button variant="ghost" size="icon" aria-label="Save to Obsidian" title="Save this conversation to Obsidian" onClick={exportNote}><BookDown /></Button>
          )}
          {panel?.end}
        </div>
      </header>

      {(props.banners.length > 0 || notices.length > 0) && (
        <div className={`mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 pt-3 text-sm ${panel ? "max-h-[25cqh] shrink-0 overflow-y-auto" : ""}`} role="status">
          {props.banners.map((b) => <p key={b.text} className={`rounded-lg border px-3 py-2 ${BANNER_TONE[b.tone]}`}>{b.text}</p>)}
          {notices.map((text, i) => <p key={i} className={`break-words rounded-lg border px-3 py-2 ${BANNER_TONE.info}`}>{text}</p>)}
        </div>
      )}

      <div
        ref={scroller}
        className="flex-1 overflow-y-auto"
        onLoadCapture={toEnd} // a picture makes the chat longer when it arrives
        onScroll={(e) => {
          const at = e.currentTarget.scrollTop, up = at < scrolledTo.current - 0.5;
          if (up) stickToBottom.current = leftBelow() < 1; // the user scrolled up, or the chat got shorter
          else if (leftBelow() < 80) stickToBottom.current = true;
          // Anything else is no wish to leave the end: the browser reports toEnd's own scroll late, and moves the page itself when a picture arrives further up.
          if (stickToBottom.current && (up || at > scrolledTo.current)) scrolledTo.current = at;
        }}
        onClick={(e) => { // what a click opens in a card stays in view while the answer goes on
          const card = (e.target as Element).closest("summary, [aria-expanded]")?.closest("section");
          if (!card) return;
          const before = card.offsetHeight, following = stickToBottom.current;
          stickToBottom.current = false;
          requestAnimationFrame(() => { if (following ? card.offsetHeight <= before : leftBelow() < 1) { stickToBottom.current = true; toEnd(); } });
        }}
      >
        {empty ? (
          <div className="flex h-full items-center justify-center px-4 text-center">
            <div>
              <h1 className="text-2xl font-semibold">{project ? `What shall we build in ${project.name}?` : "What can I help with?"}</h1>
              <p className="mt-2 text-muted-foreground">{isMain ? "This is the main chat of your project: you can stay in it. Claude answers here, sends helper chats to do the bigger jobs, and they report back. You can undo each job." : project ? "Say it in your own words. Claude makes the files and runs what is needed, only in this project's folder, and you can undo it." : alone ? `${NAMES[whoIs(model)]} answers here, on its own.` : council ? "Everyone in the council answers each message, and Claude compares the answers. Name one AI to ask only that one." : "Claude answers, and brings in ChatGPT, Gemini or Grok when they are the better tool."}</p>
              <p className="mt-1 text-sm text-muted-foreground">{alone ? "Write the name of another AI to let it answer one message." : "Write a name, like Gemini, to pick who does the work."} Attach files with the paperclip.</p>
            </div>
          </div>
        ) : (
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6" aria-live={panel && !panel.active ? "off" : "polite"}>
            {messages.map((m, i) => m.role === "user" ? (
              <Fragment key={m.id}>
                <UserMessage text={m.contentMd} attachments={m.attachments} lists={lists} />
                {project && !(busy && i === messages.length - 1) && <UndoButton steps={steps} question={m.id} disabled={busy} />}
                {project && !busy && messages[i + 1]?.role !== "assistant" && <StepsAfter steps={steps} question={m.id} disabled={busy} />}
              </Fragment>
            ) : (
              <Fragment key={m.id}>
                <AssistantMessage id={m.id} busy={busy} text={m.contentMd} model={m.model} asked={messages.findLast((x, j) => j < i && x.role === "user")?.model} lists={lists} received={m.received} cards={cards} progress={progress} onCard={putCard} />
                {project && <StepsAfter steps={steps} question={messages[i - 1]?.id} disabled={busy} />}
              </Fragment>
            ))}
            {busy && streaming && <AssistantMessage busy={busy} text={streaming} model={writer} asked={messages.findLast((m) => m.role === "user")?.model} lists={lists} cards={cards} progress={progress} onCard={putCard} />}
            {busy && !teamBusy && (status || !streaming) && <p className="animate-pulse text-muted-foreground">{status || "Thinking…"}</p>}
          </div>
        )}
      </div>

      <div className="mx-auto w-full max-w-3xl px-4 pb-4">
        {lost && (
          <p role="status" className={`mb-2 rounded-lg border px-3 py-2 text-sm ${BANNER_TONE.warn}`}>The connection to Fortlet was lost. Trying again… If this stays, check that Fortlet is running. What was written so far is kept.</p>
        )}
        {error && (
          <div role="alert" className={`mb-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive ${panel ? "max-h-[25cqh] overflow-y-auto" : ""}`}>
            <p>{error}</p>
            {canCarryOn && lists.chatgpt && !busy && <Button size="sm" variant="outline" className="mt-2 text-foreground" onClick={carryOn}>Carry on with ChatGPT</Button>}
          </div>
        )}
        {asking && !busy && (
          <div role="group" aria-labelledby={`${unsent}-question`} className="mb-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
            <p id={`${unsent}-question`} role="alert">{okQuestion(asking.who, messages)} Carry on?</p>
            <div className="mt-2 flex gap-1">
              <Button size="sm" onClick={sayYes}>Carry on</Button>
              <Button size="sm" variant="ghost" autoFocus onClick={() => { setAsking(null); if (alone) setSeats(null); box.current?.focus(); }}>Not now</Button>
            </div>
          </div>
        )}
        <form
          ref={frame}
          className="rounded-3xl border bg-card p-2 transition-colors focus-within:border-foreground/25"
          onSubmit={(e) => { e.preventDefault(); send(); }}
        >
          {files.length > 0 && (
            <ul className={`mb-2 flex flex-wrap gap-1.5 ${panel ? "max-h-16 overflow-y-auto" : ""}`} aria-label="Files to send">
              {files.map((f, i) => (
                <li key={i} className="inline-flex max-w-56 items-center gap-1 rounded-full border py-0.5 pl-2.5 pr-1 text-sm">
                  <span className="truncate">{f.name}</span>
                  <button type="button" aria-label={`Remove ${f.name}`} className="rounded-full p-0.5 text-muted-foreground hover:text-foreground" onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                    <X className="size-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <MessageBox
            ref={box}
            value={input}
            onChange={setInput}
            onSend={send}
            onFiles={addFiles}
            names={[...people, ...single]}
            lists={lists}
            autoFocus={panel?.active ?? true} // a chat the user is not working in never takes the cursor
            className={panel ? "max-h-[min(15rem,25cqh)]" : "max-h-60"} // in a short panel the buttons stay visible
            menuClassName={panel ? "max-h-[45cqh]" : "max-h-80"}
          />
          <div className="flex items-center gap-1">
            <input ref={picker} type="file" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
            <Button type="button" variant="ghost" size="icon" className="rounded-full text-muted-foreground" aria-label="Attach files" title="Attach images, PDFs, text or code" onClick={() => picker.current?.click()}><Paperclip /></Button>
            <span className="flex-1" />
            <ModelSwitcher model={model} onPick={pickModel} level={level} onLevel={setLevel} council={council} onCouncil={pickCouncil} lists={lists} team={props.team} onlyClaude={!!project} anchor={frame} onDone={() => box.current?.focus()} />
            {busy
              ? <Button type="button" size="icon" className="rounded-full" aria-label="Stop" onClick={stop}><Square /></Button>
              : <Button type="submit" size="icon" className="rounded-full" aria-label="Send" disabled={!input.trim() && files.length === 0}><ArrowUp /></Button>}
          </div>
        </form>
      </div>
    </div>
  );
}
