"use client";

// Which chats are open next to each other, in which arrangement, and which one is active.
// Kept in this browser: every tab remembers its own panels, and a new tab starts with the ones that were changed last.
import { useSyncExternalStore } from "react";
import { moveUnsent, newChatKey, unsentFiles, unsentText } from "@/components/unsent-text";
import { add, dividerOf, forget, move, neighbour, panel, panelsOf, panelWith, place, putChat, READY_MADE, readLayout, rearrange, remove, resize, shapeOf, swap, type Divider, type Layout, type Panel, type Side, type Split } from "@/lib/layout";

export const SIDE_BY_SIDE = "/side-by-side";
// What is being dragged travels under these names, so a dragged chat is never taken for a file, and the other way round.
export const DRAG_CHAT = "application/x-fortlet-chat", DRAG_PANEL = "application/x-fortlet-panel";
export interface SavedLayout { name: string; layout: Layout }
interface State { on: boolean; layout: Layout; active: string; saved: SavedLayout[] }
const KEYS = { on: "side-by-side", open: "side-by-side-open", saved: "side-by-side-saved" };

const readJson = (storage: () => Storage, key: string): unknown => { try { return JSON.parse(storage().getItem(key) ?? "null"); } catch { return null; } };
const write = (storage: () => Storage, key: string, value: unknown) => { try { storage().setItem(key, JSON.stringify(value)); return true; } catch { return false; } };
const tab = () => sessionStorage, browser = () => localStorage;

let state: State | null = null; // null until it is first asked for, in the browser
const listeners = new Set<() => void>();
let room = { w: 0, h: 0 }; // how much space the panels have, told by the page that draws them
export const setRoom = (r: typeof room) => { room = r; };

const readSaved = () => {
  const kept = readJson(browser, KEYS.saved);
  return (Array.isArray(kept) ? kept : []).flatMap((k): SavedLayout[] => { const layout = readLayout(k?.layout); return layout && typeof k.name === "string" ? [{ name: k.name, layout }] : []; });
};
function now(): State {
  if (state) return state;
  const kept = (readJson(tab, KEYS.open) ?? readJson(browser, KEYS.open)) as { layout?: unknown; active?: unknown } | null;
  const layout = readLayout(kept?.layout) ?? READY_MADE[0].make();
  const active = panelsOf(layout).find((p) => p.id === kept?.active) ?? panelsOf(layout)[0];
  return (state = { on: readJson(browser, KEYS.on) === true, layout, active: active.id, saved: readSaved() });
}
function set(patch: Partial<State>) {
  const next = { ...now(), ...patch };
  if (!panelsOf(next.layout).some((p) => p.id === next.active)) next.active = panelsOf(next.layout)[0].id;
  state = next;
  if (patch.layout || patch.active) for (const storage of [tab, browser]) write(storage, KEYS.open, { layout: next.layout, active: next.active });
  for (const listener of [...listeners]) listener();
}
const listen = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useSideBySide = () => useSyncExternalStore(listen, now, () => null);

// Puts the typing cursor in a panel. One that is still loading takes it by itself, because it is the active one.
const focusBox = (id: string) => requestAnimationFrame(() => {
  if (now().active !== id) return; // the user went to another panel in the meantime
  const el = document.querySelector(`[data-panel="${CSS.escape(id)}"]`);
  el?.scrollIntoView({ block: "nearest", inline: "nearest" });
  el?.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')?.focus();
});
export function activate(id: string, withCursor = false) {
  if (now().active !== id) set({ active: id });
  if (withCursor) focusBox(id);
}
const show = (layout: Layout, id: string) => { set({ layout, active: id }); focusBox(id); };

// Panels of new chats with their first message on its way.
export const holding = new Set<string>();
const isUnsent = (p: Panel) => !p.chat && (holding.has(p.id) || !!unsentText.read(newChatKey(p.id)) || unsentFiles.read(newChatKey(p.id)).length > 0);
const isFree = (p: Panel) => !p.chat && !isUnsent(p);
const freePanel = () => { const { layout, active } = now(), all = panelsOf(layout); return all.find((p) => p.id === active && isFree(p)) ?? all.find(isFree); };
function addBeside(added: Panel, side?: Side) {
  const { layout, active } = now(), at = place(layout, room).panels.find((p) => p.panel.id === active);
  show(add(layout, active, side ?? (at && at.w < at.h ? "down" : "right"), added), added.id);
}

// Puts a chat in a panel, or next to it when something unsent is in there.
function fill(id: string, chat: string) {
  const { layout } = now();
  if (!panelsOf(layout).some((p) => p.id === id && isUnsent(p))) return show(putChat(layout, id, chat), id);
  const added = panel(chat);
  show(add(layout, id, "right", added), added.id);
}

// A click on a chat in the sidebar: goes to it where it is, or opens it in an empty panel, or in the active panel.
export function openChat(chat: string) {
  const { layout, active } = now(), already = panelWith(layout, chat);
  if (already) return activate(already.id, true);
  fill(freePanel()?.id ?? active, chat);
}
export function openBeside(chat: string, side: Side) {
  const already = panelWith(now().layout, chat);
  if (already) activate(already.id, true);
  else addBeside(panel(chat), side);
}
export function openNew(side?: Side) {
  const free = side ? undefined : freePanel();
  if (free) activate(free.id, true);
  else addBeside(panel(), side);
}
export const setPanelChat = (id: string, chat: string | null) => set({ layout: putChat(now().layout, id, chat) });
export const forgetChats = (chats: string[]) => { if (chats.some((c) => panelWith(now().layout, c))) set({ layout: forget(now().layout, chats) }); };

// Closing only takes a chat off the screen. It carries on and stays in the sidebar.
export function closePanel(id: string) {
  const { layout, active } = now(), next = remove(layout, id) ?? panel();
  unsentText.keep(newChatKey(id), "");
  unsentFiles.keep(newChatKey(id), []);
  const beside = id === active ? (["left", "right", "up", "down"] as const).map((side) => nextTo(id, side)).find(Boolean) : active;
  show(next, beside ?? panelsOf(next)[0].id);
}

// --- moving and resizing: the same steps for the mouse, the menu and the keyboard

export type Dragged = { panel: string } | { chat: string };
export type Target = { panel: string; at: Side | "middle" };
export function drop(dragged: Dragged, { panel: target, at }: Target) {
  const { layout } = now();
  const from = "panel" in dragged ? dragged.panel : panelWith(layout, dragged.chat)?.id;
  if (from) return show(at === "middle" ? swap(layout, from, target) : move(layout, from, target, at), from);
  if (!("chat" in dragged)) return;
  if (at === "middle") return fill(target, dragged.chat);
  const added = panel(dragged.chat);
  show(add(layout, target, at, added), added.id);
}
export const nextTo = (id: string, side: Side) => neighbour(place(now().layout, room).panels, id, side)?.id;
const STEP = 60;
export function grow(id: string, dir: Split["dir"], way: 1 | -1) {
  const { layout } = now(), found = dividerOf(layout, id, dir);
  const divider = found && place(layout, room).dividers.find((d) => d.split === found.split && d.index === found.index);
  if (divider) resizeBy(divider, found.sign * way * STEP);
}
// Always from the layout as it is now: a chat may have started or been deleted during a drag.
export const resizeBy = (divider: Divider, by: number) => set({ layout: resize(now().layout, divider, by) });

// --- arrangements

// Returns how many chats lost their panel, or null when it would lose something that was not sent: then nothing changes.
export function arrange(shape: Layout): number | null {
  const { layout, active } = now(), next = rearrange(layout, shapeOf(shape), active, isUnsent);
  if (next.closed.some(isUnsent)) return null;
  show(next.layout, panelsOf(next.layout).some((p) => p.id === active) ? active : panelsOf(next.layout)[0].id);
  return next.closed.length;
}
// Another tab may have saved one in the meantime, so the list is read again first. False when the browser refuses to keep it.
function changeSaved(change: (all: SavedLayout[]) => SavedLayout[]) {
  const saved = change(readSaved());
  if (!write(browser, KEYS.saved, saved)) return false;
  set({ saved });
  return true;
}
export const saveLayout = (name: string) => changeSaved((all) => [...all.filter((s) => s.name !== name), { name, layout: shapeOf(now().layout) }]);
export const renameLayout = (from: string, to: string) => changeSaved((all) => all.filter((s) => s.name !== to || from === to).map((s) => (s.name === from ? { ...s, name: to } : s)));
export const deleteLayout = (name: string) => changeSaved((all) => all.filter((s) => s.name !== name));

// --- the switch. The sidebar then goes to the page that belongs to it.

export function turnOn(chat: string | null) {
  write(browser, KEYS.on, true);
  set({ on: true });
  if (chat) { if (panelWith(now().layout, chat) || freePanel()) openChat(chat); else addBeside(panel(chat)); }
  else { openNew(); moveUnsent(newChatKey(), newChatKey(now().active)); }
}
export function turnOff() {
  write(browser, KEYS.on, false);
  const { layout, active } = now(), chat = panelsOf(layout).find((p) => p.id === active)?.chat;
  if (!chat) moveUnsent(newChatKey(active), newChatKey());
  set({ on: false });
}
