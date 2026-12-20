// A handoff card is placed in an answer by a small marker in the saved text, at the spot where the handoff happened.
export const handoffMarker = (id: string) => `[[delegation:${id}]]`;
export const HANDOFF_MARKER = /\[\[delegation:([\w-]+)\]\]/;

// Splits an answer into its pieces, in order: plain text, and the ids of the cards that sit between the text.
export function splitAtHandoffs(text: string): ({ text: string } | { cardId: string })[] {
  return text.split(HANDOFF_MARKER).map((part, i) => (i % 2 ? { cardId: part } : { text: part }));
}
export const withoutHandoffs = (text: string) => text.split(HANDOFF_MARKER).filter((_, i) => i % 2 === 0).join("");
