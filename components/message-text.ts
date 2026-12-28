// The message box shows names as chips, but its text stays plain: "@gemini:neon" is what is kept, copied and sent.
// Here the one is turned into the other. The browser does the typing, so nothing is drawn again for an ordinary letter.
import { splitAtNames, type ModelLists } from "@/lib/mentions";

const NOTHING = "\u200B"; // a letter without width: some browsers show no cursor next to a chip without it
const isChip = (node: Node | null): node is HTMLElement => node instanceof HTMLElement && !!node.dataset.tag;

export function drawText(box: HTMLElement, text: string, lists: ModelLists) {
  const nodes: Node[] = [];
  for (const piece of splitAtNames(text, lists)) {
    if ("text" in piece) { nodes.push(document.createTextNode(piece.text)); continue; }
    const chip = document.createElement("span"), mark = document.createElement("span");
    chip.className = "name-chip";
    chip.contentEditable = "false";
    chip.dataset.tag = piece.tag;
    mark.className = "ai-mark";
    mark.dataset.ai = piece.tag.split(":")[0].toLowerCase();
    mark.setAttribute("aria-hidden", "true");
    chip.append(mark, piece.label);
    if (!nodes.length || isChip(nodes.at(-1)!)) nodes.push(document.createTextNode(NOTHING));
    nodes.push(chip);
  }
  if (isChip(nodes.at(-1) ?? null)) nodes.push(document.createTextNode(NOTHING));
  if (text.endsWith("\n")) { const last = document.createElement("br"); last.dataset.filler = ""; nodes.push(last); } // or the empty last line would not show
  box.replaceChildren(...nodes);
}

// The plain text of the box or of a copied part of it, where the cursor is in that text, and whether a space had to be added to keep a name a name.
export function readText(box: Node, at?: { node: Node; offset: number }) {
  let text = "", cursor = -1, mended = false;
  const add = (more: string) => {
    if (/^@/.test(more) && /[^\s(]$/.test(text)) { text += " "; mended = true; }
    text += more;
  };
  let afterChip = false;
  const walk = (parent: Node) => {
    parent.childNodes.forEach((node, i) => {
      if (at?.node === parent && at.offset === i) cursor = text.length;
      if (isChip(node)) {
        add(`@${node.dataset.tag}`);
        afterChip = true;
        if (at && node.contains(at.node)) cursor = text.length;
      } else if (node instanceof Text) {
        let words = node.data.replaceAll(NOTHING, "");
        let shift = 0;
        if (afterChip && /^([\w:-]|\.\w)/.test(words)) { words = ` ${words}`; shift = 1; mended = true; }
        if (at?.node === node) cursor = text.length + shift + node.data.slice(0, at.offset).replaceAll(NOTHING, "").length;
        text += words;
        if (words) afterChip = false;
      } else if (node instanceof HTMLBRElement) {
        if (!("filler" in node.dataset)) { text += "\n"; afterChip = false; }
      } else walk(node);
    });
    if (at?.node === parent && at.offset >= parent.childNodes.length) cursor = text.length;
  };
  walk(box);
  return { text, cursor: cursor < 0 ? text.length : cursor, mended };
}

export function putCursor(box: HTMLElement, offset: number) {
  const range = document.createRange();
  range.setStart(box, box.childNodes.length);
  let from = 0;
  for (const child of box.childNodes) {
    if (isChip(child)) from += child.dataset.tag!.length + 1;
    else if (child instanceof Text) {
      const empty = child.data === NOTHING, length = empty ? 0 : child.length;
      if (offset <= from + length) { range.setStart(child, empty ? 1 : Math.max(0, offset - from)); break; }
      from += length;
    }
  }
  const selection = getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  // The line with the cursor stays in view, also in a long message.
  const line = range.getBoundingClientRect(), frame = box.getBoundingClientRect();
  if (!line.height) { if (offset >= from) box.scrollTop = box.scrollHeight; }
  else if (line.bottom > frame.bottom) box.scrollTop += line.bottom - frame.bottom + 8;
  else if (line.top < frame.top) box.scrollTop -= frame.top - line.top + 8;
}

// The name right before the cursor, if there is one: Backspace takes it away as one piece.
export function chipBeside(box: HTMLElement, side: "before" | "after"): HTMLElement | null {
  const selection = getSelection();
  if (!selection?.isCollapsed || !selection.focusNode || !box.contains(selection.focusNode)) return null;
  const { focusNode, focusOffset } = selection, before = side === "before";
  let next: Node | null;
  if (focusNode === box) next = box.childNodes[before ? focusOffset - 1 : focusOffset] ?? null;
  else {
    const rest = focusNode.textContent!;
    if ((before ? rest.slice(0, focusOffset) : rest.slice(focusOffset)).replaceAll(NOTHING, "")) return null;
    next = before ? focusNode.previousSibling : focusNode.nextSibling;
  }
  while (next instanceof Text && !next.data.replaceAll(NOTHING, "")) next = before ? next.previousSibling : next.nextSibling;
  return isChip(next) ? next : null;
}
