import type { ModelLists } from "@/lib/mentions";
import { splitAtNames } from "@/lib/mentions";
import { cn } from "@/lib/utils";

// The small picture of an AI (drawn in app/globals.css). Its name always stands next to it, so a screen reader skips it.
export const AiMark = ({ ai, className }: { ai: string; className?: string }) => <span aria-hidden data-ai={ai} className={cn("ai-mark size-4", className)} />;

// A sent message, with the names in it as chips.
export function WithNames({ text, lists }: { text: string; lists: ModelLists }) {
  return splitAtNames(text, lists).map((piece, i) => ("text" in piece ? piece.text : (
    <span key={i} className="name-chip" data-tag={piece.tag} title={`@${piece.tag}`}><span aria-hidden data-ai={piece.tag.split(":")[0].toLowerCase()} className="ai-mark" />{piece.label}</span>
  )));
}
