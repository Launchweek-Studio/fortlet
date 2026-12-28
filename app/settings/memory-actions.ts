"use server";

import { deleteNote, listNotes, ABOUT_ME, memoryOn, NOTE_ROOM, readNote, setUpMemory, writeNote } from "@/lib/shared-memory";

export async function saveMemoryFolder(folder: string, on: boolean): Promise<string | null> {
  return setUpMemory(String(folder), on === true);
}

export interface Page { name: string; text: string; version: string; problem?: string }

// The page about the user is always shown, also before there is one.
export async function loadPages(): Promise<{ pages: Page[]; room: number }> {
  if (!memoryOn()) return { pages: [], room: NOTE_ROOM };
  const names = [...new Set([ABOUT_ME, ...listNotes()])];
  return {
    room: NOTE_ROOM,
    pages: names.map((name) => {
      const note = readNote(name);
      return "problem" in note ? { name, text: "", version: "", problem: note.problem } : { name, ...note };
    }),
  };
}

// Both return why not, or null.
export async function savePage(name: string, text: string, version: string): Promise<string | null> {
  return writeNote(String(name), String(text).replace(/\r\n/g, "\n"), String(version));
}
export async function removePage(name: string, version: string): Promise<string | null> {
  return deleteNote(String(name), String(version));
}
