// What was typed and not sent yet, kept per chat for as long as the tab is open.
// A browser that refuses (storage is full or switched off) only means that unsent text does not survive a reload.
export const unsentText = {
  read: (key: string) => { try { return sessionStorage.getItem(key) ?? ""; } catch { return ""; } },
  keep: (key: string, text: string) => { try { if (text) sessionStorage.setItem(key, text); else sessionStorage.removeItem(key); } catch {} },
};
// The files waiting next to that text. They cannot be stored, so they last until the page is reloaded.
const waiting = new Map<string, File[]>();
export const unsentFiles = {
  read: (key: string) => waiting.get(key) ?? [],
  keep: (key: string, files: File[]) => { if (files.length) waiting.set(key, files); else waiting.delete(key); },
};
// Takes both along to another place, behind what may already be there.
export function moveUnsent(from: string, to: string) {
  const text = unsentText.read(from), files = unsentFiles.read(from);
  if (text) unsentText.keep(to, [unsentText.read(to), text].filter(Boolean).join("\n\n"));
  if (files.length) unsentFiles.keep(to, [...unsentFiles.read(to), ...files]);
  unsentText.keep(from, "");
  unsentFiles.keep(from, []);
}
// Every empty panel has a text of its own. The page with a single new chat has no panel.
export const newChatKey = (panel?: string) => (panel ? `unsent:new:${panel}` : "unsent:new");
