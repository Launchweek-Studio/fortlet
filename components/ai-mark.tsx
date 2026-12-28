import type { ClipboardEvent } from "react";
import type { ModelLists } from "@/lib/mentions";
import { splitAtNames } from "@/lib/mentions";
import { cn } from "@/lib/utils";

// The small picture of an AI (drawn in app/globals.css). Its name always stands next to it, so a screen reader skips it.
export const AiMark = ({ ai, className }: { ai: string; className?: string }) => <span aria-hidden data-ai={ai} className={cn("ai-mark size-4", className)} />;

// What is copied out of a sent message is what was written, so a chip becomes a chip again wherever it is pasted.
export function copyWithNames(e: ClipboardEvent<HTMLElement>) {
  const picked = getSelection()?.rangeCount ? getSelection()!.getRangeAt(0) : null;
  if (!picked || !e.currentTarget.contains(picked.commonAncestorContainer)) return; // more than this message
  const words = picked.cloneContents(), chips = words.querySelectorAll<HTMLElement>("[data-tag]");
  if (!chips.length) return;
  for (const chip of chips) chip.replaceWith(`@${chip.dataset.tag}`);
  e.clipboardData.setData("text/plain", words.textContent ?? "");
  e.preventDefault();
}

// A sent message, with the names in it as chips.
export function WithNames({ text, lists }: { text: string; lists: ModelLists }) {
  return splitAtNames(text, lists).map((piece, i) => ("text" in piece ? piece.text : (
    <span key={i} className="name-chip" data-tag={piece.tag} title={`@${piece.tag}`}><span aria-hidden data-ai={piece.tag.split(":")[0].toLowerCase()} className="ai-mark" />{piece.label}</span>
  )));
}
