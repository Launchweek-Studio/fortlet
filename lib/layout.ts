// How the panels of the side by side page are arranged: rows and columns inside each other, with a chat (or nothing) in each panel.
// Only plain data and plain functions here. What is drawn and dragged is in components/side-by-side.tsx.
import { z } from "zod";

export interface Panel { kind: "panel"; id: string; chat: string | null } // null: an empty panel, ready for a new chat
export interface Split { kind: "split"; id: string; dir: "row" | "column"; sizes: number[]; children: Layout[] } // sizes: each child's share, together 1
export type Layout = Panel | Split;
export type Side = "left" | "right" | "up" | "down";
export interface Box { x: number; y: number; w: number; h: number }
export interface Placed extends Box { panel: Panel }
export interface Divider extends Box { split: string; index: number; dir: Split["dir"]; given: number[]; least: number; leastAfter: number } // given: the sizes of everything in its row or column, in pixels

export const SMALLEST = { w: 340, h: 260 }; // smaller than this and a chat can no longer be read comfortably
export const GAP = 8;

const newId = () => crypto.randomUUID();
export const panel = (chat: string | null = null): Panel => ({ kind: "panel", id: newId(), chat });
const split = (dir: Split["dir"], children: Layout[], sizes = children.map(() => 1 / children.length)): Split => ({ kind: "split", id: newId(), dir, sizes, children });

export const panelsOf = (l: Layout): Panel[] => (l.kind === "panel" ? [l] : l.children.flatMap(panelsOf));
export const panelWith = (l: Layout, chat: string) => panelsOf(l).find((p) => p.chat === chat);
const mapPanels = (l: Layout, change: (p: Panel) => Panel): Layout => (l.kind === "panel" ? change(l) : { ...l, children: l.children.map((c) => mapPanels(c, change)) });
export const putChat = (l: Layout, id: string, chat: string | null) => mapPanels(l, (p) => (p.id === id ? { ...p, chat } : p));
// A deleted chat leaves an empty panel behind.
export const forget = (l: Layout, chats: string[]) => mapPanels(l, (p) => (p.chat && chats.includes(p.chat) ? { ...p, chat: null } : p));

export function swap(l: Layout, a: string, b: string): Layout {
  const find = (id: string) => panelsOf(l).find((p) => p.id === id), one = find(a), two = find(b);
  return one && two ? mapPanels(l, (p) => (p.id === a ? two : p.id === b ? one : p)) : l;
}

// A row inside a row is just a longer row, and a row of one is no row.
function tidy(dir: Split["dir"], id: string, parts: { share: number; child: Layout }[]): Layout {
  const flat = parts.flatMap(({ share, child }) => (child.kind === "split" && child.dir === dir ? child.children.map((c, i) => ({ share: share * child.sizes[i], child: c })) : [{ share, child }]));
  if (flat.length === 1) return flat[0].child;
  const total = flat.reduce((sum, p) => sum + p.share, 0);
  return { kind: "split", id, dir, sizes: flat.map((p) => p.share / total), children: flat.map((p) => p.child) };
}

export function add(l: Layout, target: string, side: Side, added: Panel): Layout {
  if (l.kind === "panel") {
    if (l.id !== target) return l;
    return split(side === "left" || side === "right" ? "row" : "column", side === "left" || side === "up" ? [added, l] : [l, added]);
  }
  return tidy(l.dir, l.id, l.children.map((c, i) => ({ share: l.sizes[i], child: add(c, target, side, added) })));
}

export function remove(l: Layout, id: string): Layout | null {
  if (l.kind === "panel") return l.id === id ? null : l;
  const left = l.children.flatMap((c, i) => { const child = remove(c, id); return child ? [{ share: l.sizes[i], child }] : []; });
  return left.length ? tidy(l.dir, l.id, left) : null;
}

export function move(l: Layout, id: string, target: string, side: Side): Layout {
  const moved = panelsOf(l).find((p) => p.id === id), rest = moved && id !== target && remove(l, id);
  return rest ? add(rest, target, side, moved) : l;
}

// --- sizes on screen

const sum = (n: number[]) => n.reduce((a, b) => a + b, 0);
export function leastSize(l: Layout): { w: number; h: number } {
  if (l.kind === "panel") return SMALLEST;
  const all = l.children.map(leastSize), gaps = GAP * (all.length - 1), w = all.map((s) => s.w), h = all.map((s) => s.h);
  return l.dir === "row" ? { w: sum(w) + gaps, h: Math.max(...h) } : { w: Math.max(...w), h: sum(h) + gaps };
}

// Shares out the room, but gives nobody less than they need.
function shareOut(room: number, sizes: number[], least: number[]): number[] {
  const fixed = new Set<number>();
  for (;;) {
    const left = room - sum([...fixed].map((i) => least[i])), shares = sum(sizes.filter((_, i) => !fixed.has(i)));
    const given = sizes.map((s, i) => (fixed.has(i) ? least[i] : (left * s) / shares));
    const short = given.findIndex((g, i) => !fixed.has(i) && g < least[i] - 0.01);
    if (short < 0 || fixed.size === sizes.length - 1) return given;
    fixed.add(short);
  }
}

// Where everything goes. The result is larger than the room when there are more panels than fit: the page then scrolls.
export function place(l: Layout, room: { w: number; h: number }) {
  const least = leastSize(l), whole: Box = { x: 0, y: 0, w: Math.max(room.w, least.w), h: Math.max(room.h, least.h) };
  const panels: Placed[] = [], dividers: Divider[] = [];
  const visit = (node: Layout, box: Box) => {
    if (node.kind === "panel") return void panels.push({ ...box, panel: node });
    const row = node.dir === "row", need = node.children.map((c) => (row ? leastSize(c).w : leastSize(c).h));
    const given = shareOut((row ? box.w : box.h) - GAP * (need.length - 1), node.sizes, need);
    let at = row ? box.x : box.y;
    node.children.forEach((child, i) => {
      visit(child, row ? { ...box, x: at, w: given[i] } : { ...box, y: at, h: given[i] });
      at += given[i];
      if (i < need.length - 1) {
        const side = { split: node.id, index: i, dir: node.dir, given, least: need[i], leastAfter: need[i + 1] };
        dividers.push(row ? { ...side, x: at, y: box.y, w: GAP, h: box.h } : { ...side, x: box.x, y: at, w: box.w, h: GAP });
        at += GAP;
      }
    });
  };
  visit(l, whole);
  return { panels, dividers, w: whole.w, h: whole.h };
}

// Moves one divider by some pixels, as far as the smallest sizes allow.
export function resize(l: Layout, d: Divider, by: number): Layout {
  if (l.kind === "panel") return l;
  if (l.id !== d.split) return { ...l, children: l.children.map((c) => resize(c, d, by)) };
  const both = d.given[d.index] + d.given[d.index + 1], before = Math.min(both - d.leastAfter, Math.max(d.least, d.given[d.index] + by));
  if (d.given.length !== l.sizes.length || both - d.least - d.leastAfter < 1) return l; // it cannot move, so the sizes for a larger window stay as they are
  // From the sizes on screen, not the shares: those differ where a panel is held at its smallest size.
  const size = d.given.map((g, i) => (i === d.index ? before : i === d.index + 1 ? both - before : g));
  return { ...l, sizes: size.map((s) => s / sum(size)) };
}

// The divider that makes this panel wider (or taller), and which way to move it. The nearest one counts.
export function dividerOf(l: Layout, id: string, dir: Split["dir"]): { split: string; index: number; sign: 1 | -1 } | null {
  if (l.kind === "panel") return null;
  const i = l.children.findIndex((c) => panelsOf(c).some((p) => p.id === id));
  if (i < 0) return null;
  const inside = dividerOf(l.children[i], id, dir);
  if (inside || l.dir !== dir) return inside;
  return i < l.children.length - 1 ? { split: l.id, index: i, sign: 1 } : { split: l.id, index: i - 1, sign: -1 };
}

// The panel next to this one on a side: the nearest, and of those the one that lines up best.
export function neighbour(panels: Placed[], id: string, side: Side): Panel | undefined {
  const from = panels.find((p) => p.panel.id === id);
  if (!from) return;
  const flat = side === "left" || side === "right";
  const away = (p: Placed) => ({ left: from.x - (p.x + p.w), right: p.x - (from.x + from.w), up: from.y - (p.y + p.h), down: p.y - (from.y + from.h) })[side];
  const shared = (p: Placed) => (flat ? Math.min(from.y + from.h, p.y + p.h) - Math.max(from.y, p.y) : Math.min(from.x + from.w, p.x + p.w) - Math.max(from.x, p.x));
  return panels.filter((p) => away(p) >= 0 && shared(p) > 0).sort((a, b) => Math.round(away(a)) - Math.round(away(b)) || shared(b) - shared(a))[0]?.panel;
}

// --- ready-made and saved arrangements

export const READY_MADE: { name: string; make: () => Layout }[] = [
  { name: "Two columns", make: () => split("row", [panel(), panel()]) },
  { name: "Three columns", make: () => split("row", [panel(), panel(), panel()]) },
  { name: "Two by two", make: () => split("row", [split("column", [panel(), panel()]), split("column", [panel(), panel()])]) },
  { name: "One big, two small", make: () => split("row", [panel(), split("column", [panel(), panel()])], [2 / 3, 1 / 3]) },
];

// Only the arrangement, with fresh ids, so the same one can be used again and again.
export const shapeOf = (l: Layout): Layout => (l.kind === "panel" ? panel() : { ...l, id: newId(), children: l.children.map(shapeOf) });

// Puts the panels that are open now into another arrangement, in reading order, so their chats carry on undisturbed.
// When there are fewer places, the active panel stays, empty ones go first, and one with something unsent in it goes last.
export function rearrange(now: Layout, shape: Layout, active: string, unsent: (p: Panel) => boolean = () => false): { layout: Layout; closed: Panel[] } {
  const places = panelsOf(shape), open = panelsOf(now);
  const rank = (p: Panel) => (p.id === active ? 0 : unsent(p) ? 1 : p.chat ? 2 : 3);
  const kept = new Set([...open].sort((a, b) => rank(a) - rank(b)).slice(0, places.length));
  const queue = open.filter((p) => kept.has(p));
  return { layout: mapPanels(shape, (p) => queue.shift() ?? p), closed: open.filter((p) => !kept.has(p) && (p.chat || unsent(p))) };
}

const Saved: z.ZodType<Layout> = z.lazy(() => z.union([
  z.object({ kind: z.literal("panel"), id: z.string().min(1), chat: z.string().nullable() }),
  z.object({ kind: z.literal("split"), id: z.string().min(1), dir: z.enum(["row", "column"]), sizes: z.array(z.number().positive()), children: z.array(Saved).min(2) }),
]));
// What the browser kept, or null when it makes no sense.
export function readLayout(kept: unknown): Layout | null {
  const read = Saved.safeParse(kept);
  if (!read.success) return null;
  const ids: string[] = [], chats: string[] = [];
  const sound = (l: Layout): boolean => {
    ids.push(l.id);
    if (l.kind === "panel") { if (l.chat) chats.push(l.chat); return true; }
    return l.sizes.length === l.children.length && Math.abs(sum(l.sizes) - 1) < 0.01 && l.children.every(sound);
  };
  return sound(read.data) && new Set(ids).size === ids.length && new Set(chats).size === chats.length ? read.data : null;
}
