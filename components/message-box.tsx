"use client";

import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type Ref } from "react";
import { AiMark } from "@/components/ai-mark";
import { chipBeside, drawText, putCursor, readText } from "@/components/message-text";
import { mentionBeingTyped, nameBeingTyped, nameLabel, shortName, spokenName, type ModelLists } from "@/lib/mentions";
import { cn } from "@/lib/utils";

interface Moment { text: string; cursor: number }
const KEPT = 100; // steps of undo

// Where a message is written. The names of AIs in it are chips, and its text is plain: "@gemini:neon".
export function MessageBox({ ref, value, onChange, onSend, onFiles, names, lists, autoFocus, className, menuClassName }: {
  ref: Ref<{ focus: () => void }>; value: string; onChange: (text: string) => void; onSend: () => void; onFiles: (files: FileList) => void;
  names: { tag: string; hint: string }[]; // who can be named here, in the order they are offered
  lists: ModelLists; autoFocus: boolean; className?: string; menuClassName?: string;
}) {
  const box = useRef<HTMLDivElement>(null), id = useId();
  const [offer, setOffer] = useState<{ start: number; end: number; typed: string; at: boolean } | null>(null);
  const [index, setIndex] = useState(0);
  const refused = useRef(-1); // Escape hides the list for the name being typed
  const past = useRef<Moment[]>([{ text: "", cursor: 0 }]), step = useRef(0), typedAt = useRef(0);
  const away = useRef(true); // the cursor went elsewhere on the page, and not only to another app

  useImperativeHandle(ref, () => ({ focus: () => { box.current?.focus(); putCursor(box.current!, readText(box.current!).text.length); } }), []);
  useEffect(() => { if (autoFocus) box.current?.focus(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // A draft that comes back, a message that could not be sent, or an empty box after sending: the text changed from outside.
  useLayoutEffect(() => {
    const el = box.current!;
    if (readText(el).text === value) return;
    drawText(el, value, lists);
    if (el === document.activeElement) putCursor(el, value.length);
    past.current = [{ text: value, cursor: value.length }];
    step.current = 0;
    setOffer(null);
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps

  const now = () => { const s = getSelection(); return readText(box.current!, s?.focusNode ? { node: s.focusNode, offset: s.focusOffset } : undefined); };
  const show = (text: string, cursor: number) => { drawText(box.current!, text, lists); putCursor(box.current!, cursor); };

  function remember(moment: Moment, typing: boolean) {
    const last = past.current[step.current], soon = Date.now() - typedAt.current < 1000;
    typedAt.current = typing ? Date.now() : 0;
    // Letters typed in one go are one step, a word at a time.
    const same = typing && soon && step.current > 0 && !/\s$/.test(last.text.slice(0, last.cursor));
    if (!same) step.current++;
    past.current = [...past.current.slice(0, step.current), moment].slice(-KEPT);
    step.current = past.current.length - 1;
  }
  function changed(text: string, cursor: number, typing = false) {
    remember({ text, cursor }, typing);
    onChange(text);
    look(text, cursor, typing);
  }
  function look(text: string, cursor: number, typing: boolean) {
    const at = mentionBeingTyped(text, cursor), found = at ?? (typing ? nameBeingTyped(text, cursor, names.map((n) => n.tag)) : null);
    if (found?.start !== refused.current) refused.current = -1;
    setOffer(found && refused.current < 0 ? { ...found, end: cursor, at: !!at } : null);
    setIndex(0);
  }
  function goTo(by: 1 | -1) {
    const moment = past.current[step.current + by];
    if (!moment) return;
    step.current += by;
    typedAt.current = 0;
    show(moment.text, moment.cursor);
    onChange(moment.text);
    setOffer(null);
  }
  // Puts text where the cursor is, in place of what is selected.
  function put(words: string) {
    const selection = getSelection();
    if (!selection?.rangeCount || !box.current!.contains(selection.focusNode)) return;
    selection.getRangeAt(0).deleteContents();
    const { text, cursor } = now(), next = text.slice(0, cursor) + words + text.slice(cursor);
    show(next, cursor + words.length);
    const drawn = now();
    changed(drawn.text, drawn.cursor);
  }
  function typed(e: InputEvent) {
    if (e.isComposing) return onChange(readText(box.current!).text); // in the middle of a letter such as é or あ
    const el = box.current!;
    if (el.childNodes.length === 1 && el.firstChild instanceof HTMLBRElement) el.replaceChildren(); // the browser leaves an empty line behind when all is deleted
    const { text, cursor, mended } = now();
    if (!text) el.replaceChildren(); // so that the grey words show again
    // "@grok " written out in full becomes a chip, once it is clear that nothing more belongs to it.
    else if (mended || /(^|[\s(])@[\w:.-]+[\s,;!?)]$/.test(text.slice(0, cursor))) show(text, cursor);
    changed(text, cursor, e.inputType === "insertText");
  }
  function removeChip(side: "before" | "after") {
    const chip = chipBeside(box.current!, side);
    if (!chip) return false;
    const { text, cursor } = now(), long = chip.dataset.tag!.length + 1, from = side === "before" ? cursor - long : cursor;
    const next = text.slice(0, from) + text.slice(from + long);
    show(next, from);
    changed(next, from);
    return true;
  }

  // What the browser is about to do, where it would do it differently.
  const early = useRef<(e: InputEvent) => void>(null);
  early.current = (e) => {
    if (e.inputType === "historyUndo" || e.inputType === "historyRedo") { e.preventDefault(); goTo(e.inputType === "historyUndo" ? -1 : 1); }
    else if (e.inputType === "insertLineBreak" || e.inputType === "insertParagraph") { e.preventDefault(); put("\n"); }
    else if (e.inputType.startsWith("insert") && !e.isComposing) {
      // A whole text at once, from dictation, a text shortcut or a drop: names in it become chips, and the browser would lose its line breaks.
      const words = e.data ?? e.dataTransfer?.getData("text/plain") ?? "", [where] = e.getTargetRanges();
      if (words.length < 2) return;
      e.preventDefault();
      if (where) getSelection()!.setBaseAndExtent(where.startContainer, where.startOffset, where.endContainer, where.endOffset);
      put(words.replace(/\r\n?/g, "\n"));
    }
    else if (e.inputType.startsWith("delete") && getSelection()?.isCollapsed && removeChip(e.inputType.endsWith("Forward") ? "after" : "before")) e.preventDefault();
  };
  const late = useRef(typed);
  late.current = typed;
  useEffect(() => {
    const el = box.current!, before = (e: InputEvent) => early.current!(e), after = (e: Event) => late.current(e as InputEvent);
    const composed = () => late.current(new InputEvent("input", { inputType: "insertText" }));
    el.addEventListener("beforeinput", before);
    el.addEventListener("input", after);
    el.addEventListener("compositionend", composed);
    return () => { el.removeEventListener("beforeinput", before); el.removeEventListener("input", after); el.removeEventListener("compositionend", composed); };
  }, []);

  const options = !offer ? [] : names.filter(({ tag }) => offer.at
    ? tag.startsWith(offer.typed) || (offer.typed !== "" && (shortName(tag).startsWith(offer.typed) || spokenName(tag).startsWith(offer.typed)))
    : spokenName(tag).startsWith(offer.typed)).filter(({ tag }) => !tag.includes(":") || offer.typed !== "");
  const chosen = Math.min(index, options.length - 1);
  function pick(tag: string) {
    if (!offer) return;
    const { text } = now(), rest = text.slice(offer.end), space = /^\s/.test(rest) ? "" : " ", cursor = offer.start + tag.length + 2;
    const next = `${text.slice(0, offer.start)}@${tag}${space}${rest}`;
    box.current!.focus();
    show(next, cursor);
    changed(next, cursor);
    setOffer(null);
  }

  function key(e: KeyboardEvent) {
    if (e.nativeEvent.isComposing) return;
    if (options.length > 0) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setIndex((chosen + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length); return; }
      // Without an @, Enter sends as always: the name may just be the last word of the sentence.
      if ((e.key === "Tab" && !e.shiftKey) || (e.key === "Enter" && offer!.at && !e.shiftKey)) { e.preventDefault(); pick(options[chosen].tag); return; }
      if (e.key === "Escape") { e.preventDefault(); refused.current = offer!.start; setOffer(null); return; }
    }
    if (e.key === "Enter") { e.preventDefault(); if (e.shiftKey) put("\n"); else onSend(); }
    else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") { e.preventDefault(); goTo(e.shiftKey ? 1 : -1); }
    else if (/^(Arrow|Home|End|Page)/.test(e.key) && offer) setOffer(null);
  }
  function copy(e: ClipboardEvent) {
    const selection = getSelection();
    if (!selection || selection.isCollapsed) return;
    e.preventDefault();
    e.clipboardData.setData("text/plain", readText(selection.getRangeAt(0).cloneContents()).text);
    if (e.type === "cut") put("");
  }

  return (
    <div className="relative">
      {options.length > 0 && (
        <ul id={`${id}-names`} role="listbox" aria-label="Name an AI" className={cn("absolute bottom-full -left-[9px] z-10 mb-[17px] w-76 max-w-full overflow-y-auto rounded-2xl border bg-popover p-1.5 text-sm shadow-xl motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-100", menuClassName)}>
          {options.map(({ tag, hint }, i) => (
            <li
              key={tag}
              id={`${id}-${i}`}
              ref={i === chosen ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
              role="option"
              aria-selected={i === chosen}
              className={cn("flex cursor-default items-center gap-2.5 rounded-lg px-2.5 py-2", i === chosen && "bg-accent")}
              onMouseDown={(e) => { e.preventDefault(); pick(tag); }}
              onMouseEnter={() => setIndex(i)}
            >
              <AiMark ai={tag.split(":")[0]} />
              <span className="font-medium">{nameLabel(tag, lists)}</span>
              <span className="truncate text-muted-foreground">{hint}</span>
              {i === chosen && <kbd className="ml-auto rounded-md bg-foreground/10 px-1.5 font-sans text-xs leading-5 text-muted-foreground">Tab</kbd>}
            </li>
          ))}
        </ul>
      )}
      <div
        ref={box}
        contentEditable="plaintext-only"
        suppressContentEditableWarning
        role="textbox"
        aria-multiline
        aria-label="Message"
        aria-placeholder="Message Fortlet"
        aria-autocomplete="list"
        aria-controls={options.length > 0 ? `${id}-names` : undefined}
        aria-activedescendant={options.length > 0 ? `${id}-${chosen}` : undefined}
        data-placeholder="Message Fortlet"
        spellCheck
        className={cn("min-h-12 w-full overflow-y-auto px-2.5 pt-2 pb-1 text-base break-words whitespace-pre-wrap outline-none empty:before:pointer-events-none empty:before:text-muted-foreground empty:before:content-[attr(data-placeholder)] md:text-sm md:leading-6", className)}
        onKeyDown={key}
        onMouseDown={() => setOffer(null)}
        onBlur={() => { setOffer(null); away.current = document.activeElement !== box.current; }}
        onFocus={(e) => {
          // Coming back by keyboard goes on where the writing stopped. A click says itself where to.
          if (away.current && !e.currentTarget.matches(":active")) putCursor(e.currentTarget, past.current[step.current].cursor);
          away.current = false;
        }}
        onCopy={copy}
        onCut={copy}
        onPaste={(e) => {
          e.preventDefault();
          if (e.clipboardData.files.length) onFiles(e.clipboardData.files);
          else put(e.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n"));
        }}
      />
    </div>
  );
}
