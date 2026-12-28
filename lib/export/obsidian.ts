import { copyFileSync, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { getArtifacts, getConversation, getDelegations, getMessages } from "@/lib/db/queries";
import type { Artifact, Delegation } from "@/lib/db/schema";
import { splitAtHandoffs } from "@/lib/handoff-marker";
import { vaultPath } from "@/lib/settings";
import { whoIs } from "@/lib/who-answers";

// The folder inside the vault.
export const VAULT_FOLDER = "Fortlet";

const NAMES: Record<string, string> = { chatgpt: "ChatGPT", gemini: "Gemini", grok: "Grok", open: "Open model", claude: "Claude", helper: "Helper chat:" };
const MODES: Record<string, string> = {
  text: "second opinion", image: "image", image_edit: "image edit", research: "research",
  long_context: "long documents", x_search: "X search", chat: "chat", council: "council answer", text_job: "text job",
};

const quote = (text: string) => text.trim().split("\n").map((line) => (line ? `> ${line}` : ">")).join("\n");
// A link to a file on this Mac means nothing in a note: keep its words, drop the path.
const withoutLocalLinks = (text: string) => text.replace(/\[([^\]]+)\]\(<?\/[^)]*\)/g, "$1");
// Obsidian loads a picture from a website as soon as a note is opened, and its address could carry private text there
// (see next.config.ts). So in a note "![" becomes "! [", which is a plain link, and "<img" becomes "< img", which is not a tag.
// What is code is never guessed: readers disagree about that, and a guess is a way through. Every "![" and "<tag" is judged as if
// it were live, and is left alone only when it could not load anything from a website even then.
// shortcut: this blocks every way found in two rounds of attacks on Obsidian 1.12.7 and 1.15.1, which is not proof that there is no other. Look again when Obsidian learns to draw something new.
const LOOK_AHEAD = 2000;
const LOCAL_PICTURE = /^!\[(?:\[[\w .|-]+\]\](?!!*[([])|[^[\]\\&]*\]\((?!\/\/)[\w./-]+\))/; // ![[a.png]] and ![a](a.png)
// Only the spaces HTML knows (not \s): with any other, a browser sees the tag end somewhere else.
const WHOLE_TAG = /^<[a-z][\w:.-]*(?:[ \t\r\n\f]+[\w:@.-]+(?:[ \t\r\n\f]*=[ \t\r\n\f]*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*[ \t\r\n\f]*\/?>|^<[^\s<>"'=`]+>/i;
const LOADING_TAG = /^<(?:img|image|picture|source|video|audio|track|i?frame|embed|object|applet|input|link|script|base|meta|use|feimage|bgsound|webview|portal)(?![^\s/>])/i;
// The start of a code block that Obsidian draws (a diagram or a table, both can hold pictures), or whose name is written in a roundabout way.
const DRAWN_BLOCK = /(?:(?<!`)`{3,}(?!`)(?![^\r\n]*`)|(?<!~)~{3,}(?!~))(?=[^\S\r\n]*(?:mermaid|base\b|\S*[&\\\f]))/gi;
const DRAWN_CLASS = /language-(?:mermaid|base)|math/i; // the same things, written as HTML
export function withoutRemotePictures(note: string): string {
  // These two only add characters, and come first, so that everything after them judges the final text.
  note = note.replace(DRAWN_BLOCK, "$&text ");
  if (note.includes("$")) note = note.replace(/\\(?=style|mmlToken)/g, "\\ "); // the maths commands that can load something

  const named = note.includes("]:"); // ![name] alone is a picture only when the note also says where "name" is
  const styled = /style|background|&#/i.test(note.replaceAll("\\", "")) || (/class\s*=/i.test(note) && DRAWN_CLASS.test(note));
  const harmlessPicture = (at: number) => {
    const ahead = note.slice(at, at + LOOK_AHEAD), end = ahead.search(/\n\r?\n/); // a picture's text never runs past a truly empty line
    if (LOCAL_PICTURE.test(ahead)) return true;
    return !named && (end >= 0 || ahead.length < LOOK_AHEAD) && !/\]\s*[([]/.test(end < 0 ? ahead : ahead.slice(0, end));
  };
  const harmlessTag = (at: number) => {
    const ahead = note.slice(at, at + LOOK_AHEAD), tag = WHOLE_TAG.exec(ahead)?.[0].replace(/[\t\r\n\f]/g, " ");
    if (/^<(?:style|svg)(?![^\s/>])/i.test(ahead)) return false; // inside a drawing even a colour can be an address
    if (!tag) return !styled && !LOADING_TAG.test(ahead); // such as a < b, or Map<string, number>
    if (/\sclass\s*=/i.test(tag) && (DRAWN_CLASS.test(tag) || tag.includes("&"))) return false;
    if (/\sstyle\s*=/i.test(tag) && /[(\\&]/.test(tag)) return false;
    return !(LOADING_TAG.test(tag) || /\sbackground\s*=/i.test(tag)) || !/[:\\&]|\/ *\//.test(tag);
  };
  note = note.replace(/(?<!!)!+(?=\[)/g, (marks, at: number) => (harmlessPicture(at + marks.length - 1) ? marks : `${marks} `));
  return note.replace(/<(?=[a-z])/gi, (_, at: number) => (harmlessTag(at) ? "<" : "< "));
}
const localDay = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// Builds the note text. `embed` is called for every picture and returns the file name to embed.
export function buildNote(
  conversation: { title: string; createdAt: number },
  messages: { role: string; contentMd: string; attachmentsJson: string | null; model?: string | null }[],
  handoffs: Delegation[],
  files: Artifact[],
  embed: (file: Artifact) => string,
): string {
  const real = handoffs.filter((h) => h.provider !== "council" && h.provider !== "project" && h.provider !== "memory"); // only the approval step, or a saved note
  const byId = new Map(real.map((h) => [h.id, h]));
  const pictures = (handoffId: string) => files.filter((f) => f.delegationId === handoffId && f.kind === "image").map((f) => `![[${embed(f)}]]`);

  // One collapsed callout per handoff: who, what was asked, what came back.
  // Its pictures go right after it, not inside, so they show without opening the callout.
  const callout = (h: Delegation) => {
    if (h.provider === "question") {
      const answers = JSON.parse(h.resultText ?? "{}") as Record<string, string>;
      return (JSON.parse(h.brief) as { question: string }[]).map((q) => `**${q.question}** ${answers[q.question] ?? "(skipped)"}`).join("\n\n");
    }
    const lines = [`> [!info]- ${NAMES[h.provider] ?? h.provider} ${MODES[h.mode] ?? h.mode}`, ...(h.model ? [`> **Model:** ${h.model.replace(/\s+/g, " ")}${h.accessPath === "local" ? ", on this Mac" : h.accessPath === "api" ? ", on Hugging Face's servers" : ""}`, ">"] : []), "> **Brief**", quote(h.brief)];
    if (h.status !== "done") lines.push(">", `> **Status:** ${h.status}${h.error ? `. ${h.error.replace(/\n/g, " ")}` : ""}`);
    if (h.resultText) lines.push(">", "> **Result**", quote(withoutLocalLinks(h.resultText)));
    return [lines.join("\n"), ...pictures(h.id)].join("\n\n");
  };

  const sections = messages.map((m) => {
    if (m.role === "user") {
      const attached = (m.attachmentsJson ? (JSON.parse(m.attachmentsJson) as { id: string; name: string; mime: string }[]) : []).map((a) => {
        const file = files.find((f) => f.id === a.id);
        return file && a.mime.startsWith("image/") ? `![[${embed(file)}]]` : `Attached file: ${a.name}`;
      });
      return ["## You", m.contentMd, ...attached].filter(Boolean).join("\n\n");
    }
    const parts = splitAtHandoffs(m.contentMd).map((part) => {
      if ("text" in part) return part.text.trim();
      const h = byId.get(part.cardId);
      return h ? callout(h) : "";
    });
    return [`## ${NAMES[whoIs(m.model)]}`, ...parts].filter(Boolean).join("\n\n");
  });

  const sources = new Map<string, string>();
  for (const h of real) {
    for (const s of (h.citationsJson ? JSON.parse(h.citationsJson) : []) as { title?: string; url: string; date?: string }[]) {
      if (!sources.has(s.url)) sources.set(s.url, `- [${(s.title || s.url).replace(/[[\]]/g, "")}](${s.url})${s.date ? ` (${s.date})` : ""}`);
    }
  }
  const providers = new Set([...messages.map((m) => whoIs(m.model)), ...real.filter((h) => h.provider !== "helper").map((h) => h.provider)]);
  return [
    "---",
    `title: ${JSON.stringify(conversation.title)}`,
    `date: ${localDay(conversation.createdAt)}`,
    "providers:",
    ...[...providers].map((p) => `  - ${p}`),
    "tags:",
    "  - fortlet",
    "---",
    "",
    withoutRemotePictures([
      ...sections.flatMap((s) => [s, ""]),
      ...(sources.size ? ["## Sources", "", ...sources.values(), ""] : []),
    ].join("\n")),
  ].join("\n");
}

// Writes the conversation into the vault as one note, with its pictures copied next to it. Exporting again overwrites the same note.
export function exportToObsidian(conversationId: string): { ok: true; where: string } | { ok: false; error: string } {
  const conversation = getConversation(conversationId);
  if (!conversation) return { ok: false, error: "Conversation not found." };
  const vault = vaultPath();
  if (!vault) return { ok: false, error: "No Obsidian vault folder is chosen yet. Set yours in Settings." };
  if (!existsSync(vault) || !statSync(vault).isDirectory()) {
    return { ok: false, error: `The Obsidian vault folder was not found: ${vault}. Set the right folder in Settings.` };
  }
  const folder = join(vault, VAULT_FOLDER), attachments = join(folder, "attachments");
  mkdirSync(attachments, { recursive: true });
  const copied = new Set<string>();
  const embed = (file: Artifact) => {
    const name = `fortlet-${file.id.slice(0, 8)}${extname(file.path)}`;
    if (!copied.has(name) && existsSync(file.path)) copyFileSync(file.path, join(attachments, name));
    copied.add(name);
    return name;
  };
  const note = buildNote(conversation, getMessages(conversationId), getDelegations(conversationId), getArtifacts(conversationId), embed);
  // Characters Obsidian and macOS do not allow in a note's name are replaced by spaces.
  const title = conversation.title.replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").trim().slice(0, 100) || "Untitled";
  const name = `${localDay(conversation.createdAt)} ${title}.md`;
  writeFileSync(join(folder, name), note);
  return { ok: true, where: `${VAULT_FOLDER}/${name}` };
}
