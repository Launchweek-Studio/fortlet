// Which folders Claude may build in, and what happens to chats when a project goes.
import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { addMessage, createConversation, getConversation, listConversations, updateConversation } from "@/lib/db/queries";
import { createProject, folderProblem, getProject, listProjects, newProjectChat, openFolder, removeProject, takeTurn, undoFolder } from "@/lib/projects";
import { copyProject, startStep, stepViews } from "@/lib/undo";

// A pretend home folder, so nothing here depends on the real one.
const realHome = process.env.HOME;
const home = join(realpathSync(process.env.FORTLET_PROJECTS_DIR!), "home");
mkdirSync(home);
process.env.HOME = home;
afterAll(() => { process.env.HOME = realHome; });
const folder = (...parts: string[]) => { const path = join(home, ...parts); mkdirSync(path, { recursive: true }); return path; };

describe("folders", () => {
  test.each([
    ["the home folder", home], ["what is around it", "/"], ["the folder of all users", "/Users"], ["a disk", "/System/Volumes/Data"],
    ["Desktop", folder("Desktop")], ["Documents", folder("Documents")], ["Downloads", folder("Downloads")],
    ["iCloud Drive", folder("Library/Mobile Documents/com~apple~CloudDocs")], ["another cloud drive", folder("Library/CloudStorage/Dropbox")], ["all of Google Drive", folder("Library/CloudStorage/GoogleDrive-me/Mon Drive")],
    ["the settings of other apps", folder("Library/Application Support/Notes")], ["hidden folders", folder(".ssh")], ["system folders", "/usr/local"],
    ["Fortlet itself", process.cwd()], ["a folder in Fortlet", join(process.cwd(), "lib")], ["the folder around Fortlet", join(process.cwd(), "..")],
    ["Fortlet's data", process.env.FORTLET_DATA_DIR!], ["the folder of all projects", realpathSync(process.env.FORTLET_PROJECTS_DIR!)],
    ["names the fence reads as a pattern", folder("shop [new]")],
  ])("refuses %s", (_what, path) => {
    mkdirSync(process.env.FORTLET_DATA_DIR!, { recursive: true });
    expect(() => openFolder(path)).toThrow();
    expect(listProjects()).toEqual([]);
  });

  test("allows a folder inside Documents or a cloud drive, but not one inside or around another project", () => {
    const shop = openFolder(folder("Documents", "Shops", "Plant shop"));
    expect(shop).toMatchObject({ name: "Plant shop", freedom: "free" });
    for (const own of ["Dropbox/Site", "GoogleDrive-me/My Drive/Site"]) expect(folderProblem(folder("Library/CloudStorage", own))).toBeNull();
    expect(folderProblem(folder("Documents/Shops"))).toContain("inside or around");
    expect(folderProblem(folder("Documents/Shops/Plant shop/src"))).toContain("inside or around");
    expect(openFolder(shop.folder).id).toBe(shop.id); // opened a second time
    symlinkSync(join(home, "Desktop"), join(home, "looks-fine"));
    expect(() => openFolder(join(home, "looks-fine"))).toThrow("Desktop"); // a link counts as where it leads
  });

  test("a new project gets its own new folder", () => {
    const a = createProject("  Plant   shop: *new* "), b = createProject("Plant shop: new");
    expect([a.name, a.folder.split("/").at(-1), b.folder.split("/").at(-1)]).toEqual(["Plant shop: *new*", "Plant shop new", "Plant shop new 2"]);
    expect(() => createProject(" ../ ")).toThrow("name");
    expect(() => createProject("...")).toThrow("name");
  });
});

test("removing a project keeps its files and its chats, which become ordinary chats", async () => {
  const p = createProject("Goes away");
  writeFileSync(join(p.folder, "index.html"), "mine");
  const chat = newProjectChat(p.id, "claude-haiku-5-5");
  expect(newProjectChat(p.id, "claude-haiku-5-5")).toBe(chat); // an unused chat is used first
  addMessage({ conversationId: chat, role: "user", contentMd: "hello" });
  expect(newProjectChat(p.id, "claude-haiku-5-5")).not.toBe(chat);
  updateConversation(chat, { sdkSessionId: "s1", sessionCostUsd: 1 });
  await startStep(p, { conversationId: chat, messageId: "m", kind: "answer" }, await copyProject(p));
  await removeProject(p.id);
  expect(getConversation(chat)).toMatchObject({ projectId: null, sdkSessionId: null });
  expect([getProject(p.id), stepViews(chat), existsSync(undoFolder(p.id)), existsSync(join(p.folder, "index.html"))]).toEqual([undefined, [], false, true]);
  expect(listConversations().length).toBeGreaterThan(0);
  expect(createConversation("claude-haiku-5-5")).toMatchObject({ projectId: null });
});

test("one at a time in a project, in order, and a stopped one does not wait", async () => {
  const seen: string[] = [];
  const first = await takeTurn("p"), stop = new AbortController();
  const second = takeTurn("p", stop.signal, () => seen.push("second waits")).then((done) => { seen.push("second"); done(); });
  const third = takeTurn("p").then((done) => { seen.push("third"); done(); });
  await takeTurn("other").then((done) => done()); // another project does not wait
  stop.abort();
  await second;
  expect(seen).toEqual(["second waits", "second"]);
  first();
  await third;
  expect(seen).toEqual(["second waits", "second", "third"]);
});
