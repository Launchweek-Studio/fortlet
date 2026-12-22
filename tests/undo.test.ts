// Copies of a project and putting them back, on throwaway folders, with the real Git.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { createConversation, db } from "@/lib/db/queries";
import { fileSteps, type Project } from "@/lib/db/schema";
import { createProject, getProject, listProjects, takeTurn, undoFolder, updateProject } from "@/lib/projects";
import { copyProject, fileChange, finishStep, getStep, planUndo, startStep, stepViews, tidyCopies, TooBig, undo } from "@/lib/undo";

const RANDOM_RUNS = Number(process.env.RANDOM_RUNS ?? 5); // more of them: RANDOM_RUNS=300 npx vitest run tests/undo.test.ts -t "still in it afterwards" (by itself, because later tests would clean up all those projects)
const put = (p: Project, files: Record<string, string | null>) => {
  for (const [name, text] of Object.entries(files)) {
    const path = join(p.folder, name);
    if (text === null) rmSync(path, { recursive: true });
    else { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); }
  }
};
// Every file in the project with its contents.
const all = (p: Project) => Object.fromEntries((readdirSync(p.folder, { recursive: true, withFileTypes: true })).filter((e) => !e.isDirectory()).map((e) => {
  const path = join(e.parentPath, e.name);
  return [path.slice(p.folder.length + 1), e.isSymbolicLink() ? `-> ${readlinkSync(path)}` : readFileSync(path, "utf8")] as const;
}).sort());
function start(files: Record<string, string> = {}, name = "Practice") {
  const p = createProject(name);
  put(p, files);
  const chat = createConversation("claude-haiku-5-5", p.id).id;
  const answer = async (change: () => void, conversationId = chat) => {
    const step = await startStep(p, { conversationId, messageId: crypto.randomUUID(), kind: "answer" }, await copyProject(p));
    change();
    return (await finishStep(p, step))!;
  };
  const undoFrom = async (id: string) => { const step = getStep(id)!; return undo(p, step, (await planUndo(p, step)).now); };
  return { p, chat, answer, undoFrom };
}

// The first test here, because Fortlet asks only until it has seen a Git that works.
test("without Git, or with one that is too old, nothing is copied and the reason is said", async () => {
  const p = createProject("No Git"), path = process.env.PATH, bin = join(p.folder, "bin");
  try {
    process.env.PATH = bin;
    await expect(copyProject(p)).rejects.toThrow("xcode-select --install");
    put(p, { "bin/git": "#!/bin/sh\necho 'git version 2.11.0 (Apple Git-81)'\n" });
    chmodSync(join(bin, "git"), 0o755);
    await expect(copyProject(p)).rejects.toThrow("(2.11.0) is too old for undo");
  } finally { process.env.PATH = path; }
  expect(existsSync(undoFolder(p.id))).toBe(false);
  expect((await copyProject(p)).tree).toMatch(/^[0-9a-f]{40}$/);
});

describe("undo", () => {
  test("puts back changed, new, deleted and hidden files, and can itself be undone", async () => {
    const { p, chat, answer, undoFrom } = start({ "index.html": "one", ".env": "KEY=1", "old/page.html": "old", "data.db": "\0\x01binary\r\n" });
    const before = all(p);
    const a = await answer(() => put(p, { "index.html": "two", ".env": "KEY=2", "old/page.html": null, "old": null, "new/deep/shop.js": "shop", "data.db": "\0\x02\r\n" }));
    const built = all(p);
    expect(JSON.parse(a.filesJson)).toEqual([
      { path: ".env", change: "changed" }, { path: "data.db", change: "changed" }, { path: "index.html", change: "changed" }, { path: "new/deep/shop.js", change: "new" }, { path: "old/page.html", change: "deleted" },
    ]);
    const plan = await planUndo(p, a);
    expect(plan.files.map((f) => [f.path, f.change])).toEqual([[".env", "changed"], ["data.db", "changed"], ["index.html", "changed"], ["new/deep/shop.js", "deleted"], ["old/page.html", "new"]]);
    expect(all(p)).toEqual(built); // looking changes nothing

    const put1 = await undoFrom(a.id);
    expect(all(p)).toEqual(before);
    expect(existsSync(join(p.folder, "new"))).toBe(false); // Claude's empty folders go too
    expect(put1.step).toMatchObject({ kind: "undo", messageId: a.messageId, fileCount: 5 });

    const back = await undoFrom(put1.step!.id);
    expect(all(p)).toEqual(built);
    expect(back.step!.kind).toBe("back");
    await undoFrom(a.id); // and once more from the same message
    expect(all(p)).toEqual(before);
    expect(stepViews(chat).map((s) => s.kind)).toEqual(["answer", "undo", "back", "undo"]);
  });

  test("keeps every file the user changed: between two answers, after the last one, or in another chat", async () => {
    const { p, answer, undoFrom } = start({ "a.txt": "a", "b.txt": "b", "c.txt": "c", "d.txt": "d" });
    const first = await answer(() => put(p, { "a.txt": "claude", "b.txt": "claude", "c.txt": "claude", "d.txt": "claude", "made.txt": "claude" }));
    put(p, { "b.txt": "mine, between", "notes.txt": "my own" });
    await answer(() => put(p, { "a.txt": "claude again" }));
    await answer(() => put(p, { "d.txt": "the other chat" }), createConversation("claude-haiku-5-5", p.id).id);
    put(p, { "c.txt": "mine, after" });
    const plan = await planUndo(p, first);
    expect(plan.kept).toEqual(["b.txt", "c.txt", "d.txt"]);
    await undoFrom(first.id);
    expect(all(p)).toEqual({ "a.txt": "a", "b.txt": "mine, between", "c.txt": "mine, after", "d.txt": "the other chat", "notes.txt": "my own" });
  });

  test("never puts a file over the user's when only the capital letters differ", async () => {
    const { p, answer, undoFrom } = start({ "Notes.txt": "old", "Docs/a.txt": "old" });
    const step = await answer(() => put(p, { "Notes.txt": null, Docs: null }));
    put(p, { "notes.TXT": "mine", "docs/A.txt": "mine" });
    expect((await undoFrom(step.id)).stuck).toEqual(["Docs/a.txt", "Notes.txt"]);
    expect(all(p)).toEqual({ "docs/A.txt": "mine", "notes.TXT": "mine" });
    const renamed = await answer(() => { put(p, { "notes.TXT": null }); put(p, { "Notes.TXT": "claude" }); }); // Claude's own change of capitals does go back
    await undoFrom(renamed.id);
    expect(all(p)).toEqual({ "docs/A.txt": "mine", "notes.TXT": "mine" });
  });

  test("a database and the files next to it stay together", async () => {
    const { p, answer, undoFrom } = start({ "app.db": "old", "a.txt": "a", "big.db": "x".repeat(3000), "big.db-wal": "old" });
    updateProject(p.id, { leaveOutFrom: 2000 });
    const now = getProject(p.id)!;
    const step = await startStep(now, { conversationId: createConversation("claude-haiku-5-5", p.id).id, messageId: "m", kind: "answer" }, await copyProject(now));
    put(p, { "app.db": "claude", "a.txt": "claude", "big.db": "y".repeat(3000), "big.db-wal": "claude" });
    await finishStep(now, step);
    put(p, { "app.db-wal": "my app wrote this", "app.db-shm": "x" });
    const plan = await planUndo(now, getStep(step.id)!);
    expect([plan.files.map((f) => f.path), plan.kept]).toEqual([["a.txt"], ["app.db"]]);
    await undoFrom(step.id);
    expect(all(p)).toMatchObject({ "a.txt": "a", "app.db": "claude", "app.db-wal": "my app wrote this", "big.db-wal": "claude" });
    const next = await answer(() => put(p, { "app.db": "claude again", "app.db-wal": null })); // all of it changed by Claude: all of it goes back
    await undoFrom(next.id);
    expect(all(p)).toMatchObject({ "app.db": "claude", "app.db-wal": "my app wrote this" });
  });

  test("names a file of the user's that a later answer changed, and that answer's own undo brings it back", async () => {
    const { p, answer, undoFrom } = start({ "a.txt": "a" });
    const first = await answer(() => put(p, { "a.txt": "claude" }));
    put(p, { "mine.txt": "mine", "a.txt": "mine too" });
    const second = await answer(() => put(p, { "mine.txt": null, "a.txt": "claude again" }));
    expect(await planUndo(p, first)).toMatchObject({ files: [], kept: [], lost: ["a.txt", "mine.txt"] });
    await undoFrom(second.id);
    expect(all(p)).toEqual({ "a.txt": "mine too", "mine.txt": "mine" });
  });

  test("never removes the last copy of a file of the user's that a later answer moved, also over a file of its own", async () => {
    const { p, answer, undoFrom } = start({ "index.html": "a", "logo.png": "old logo" });
    const first = await answer(() => put(p, { "index.html": "one", "logo.png": "Claude's logo" }));
    put(p, { "photo.jpg": "my photo", "IMG 12.png": "my logo" });
    await answer(() => put(p, { "photo.jpg": null, "images/photo.jpg": "my photo", "IMG 12.png": null, "logo.png": "my logo", "index.html": "two" }));
    expect(await planUndo(p, first)).toMatchObject({ files: [{ path: "index.html", change: "changed" }], kept: ["images/photo.jpg", "logo.png"], lost: ["IMG 12.png", "photo.jpg"] });
    await undoFrom(first.id);
    expect(all(p)).toEqual({ "images/photo.jpg": "my photo", "index.html": "a", "logo.png": "my logo" });
  });

  test("keeps the original that Claude moved when something new of the user's is in the old place", async () => {
    const { p, answer, undoFrom } = start({ "logo.png": "my logo", "app.db": "my orders", "a.txt": "a" });
    const step = await answer(() => put(p, { "logo.png": null, "images/logo.png": "my logo", "app.db": null, "data/app.db": "my orders", "a.txt": "claude" }));
    put(p, { "logo.png": "my new logo", "app.db": "my app made this" });
    expect(await planUndo(p, step)).toMatchObject({ files: [{ path: "a.txt" }], kept: ["app.db", "data/app.db", "images/logo.png", "logo.png"] });
    await undoFrom(step.id);
    expect(all(p)).toEqual({ "logo.png": "my new logo", "images/logo.png": "my logo", "app.db": "my app made this", "data/app.db": "my orders", "a.txt": "a" });
  });

  test("a moved file stays in its new place when the old place is locked", async () => {
    const { p, answer, undoFrom } = start({ "photos/me.jpg": "me", "photos/x.txt": "x" });
    const step = await answer(() => put(p, { "photos/me.jpg": null, "public/me.jpg": "me" }));
    chmodSync(join(p.folder, "photos"), 0o500);
    const r = await undoFrom(step.id).finally(() => chmodSync(join(p.folder, "photos"), 0o700));
    expect(r.stuck).toEqual(["photos/me.jpg"]);
    expect(all(p)).toEqual({ "public/me.jpg": "me", "photos/x.txt": "x" });
  });

  test("an empty file of the user's does not keep a file that Claude emptied from coming back", async () => {
    const { p, answer, undoFrom } = start({ "styles.css": "my styles" });
    const first = await answer(() => put(p, { "styles.css": "", "css/one.css": "my" }));
    put(p, { "notes.txt": "" });
    await answer(() => put(p, { "notes.txt": "filled in" }));
    await undoFrom(first.id);
    expect(all(p)).toEqual({ "styles.css": "my styles", "notes.txt": "filled in" });
  });

  test("a folder that got other capital letters gets its own name back", async () => {
    const { p, answer, undoFrom } = start({ "Parts/Menu.js": "menu" });
    const step = await answer(() => renameSync(join(p.folder, "Parts"), join(p.folder, "parts")));
    await undoFrom(step.id);
    expect(readdirSync(p.folder)).toEqual(["Parts"]);
    expect(all(p)).toEqual({ "Parts/Menu.js": "menu" });
  });

  test("files that Claude moved out of a folder without copies stay", async () => {
    const { p, answer, undoFrom } = start({ "shop/index.html": "the shop", "shop/.git/HEAD": "x", "a.txt": "a" });
    const step = await answer(() => { renameSync(join(p.folder, "shop/index.html"), join(p.folder, "index.html")); put(p, { "a.txt": "b", "new.txt": "claude" }); });
    await undoFrom(step.id);
    expect(all(p)).toEqual({ "index.html": "the shop", "shop/.git/HEAD": "x", "a.txt": "a" });
  });

  test.each([0, 0o444, 0o644])("files in a folder that was closed to Fortlet (%o) before Claude opened it stay", async (mode) => {
    const { p, answer, undoFrom } = start({ "index.html": "one", "pictures/plant.txt": "mine" });
    chmodSync(join(p.folder, "pictures"), mode);
    const step = await answer(() => { chmodSync(join(p.folder, "pictures"), 0o755); renameSync(join(p.folder, "pictures"), join(p.folder, "images")); put(p, { "index.html": "two", "new.txt": "claude" }); });
    expect(JSON.parse(step.notCoveredJson)).toHaveLength(1);
    await undoFrom(step.id);
    expect(all(p)).toEqual({ "index.html": "one", "images/plant.txt": "mine" });
  });

  test("a file of the user's that an earlier undo brought back stays when a later answer is undone too", async () => {
    const { p, answer, undoFrom } = start({ "index.html": "mine", "photo.jpg": "my photo" });
    const first = await answer(() => put(p, { "index.html": "one", "photo.jpg": null }));
    put(p, { "notes.txt": "my notes" });
    const second = await answer(() => put(p, { "index.html": "two", "notes.txt": null }));
    const third = await answer(() => put(p, { "index.html": "three" }));
    for (const [step, page] of [[third, "two"], [second, "one"], [first, "mine"]] as const) { // backwards, one at a time
      await undoFrom(step.id);
      expect(all(p)["index.html"]).toBe(page);
    }
    expect(all(p)).toEqual({ "index.html": "mine", "notes.txt": "my notes", "photo.jpg": "my photo" });
    await undoFrom(second.id); // "now" is from before that answer, and all of it is the user's
    await undoFrom(third.id);
    expect(all(p)).toEqual({ "index.html": "mine", "notes.txt": "my notes", "photo.jpg": "my photo" });
  });

  test("an answer that put things back the way they were can still be undone after a later one was", async () => {
    const { p, answer, undoFrom } = start({ "index.html": "red", "about.html": "about" });
    await answer(() => put(p, { "index.html": "blue", "about.html": null }));
    const second = await answer(() => put(p, { "index.html": "red", "about.html": "about" }));
    const third = await answer(() => put(p, { "footer.html": "footer" }));
    await undoFrom(third.id);
    expect(all(p)).toEqual({ "about.html": "about", "index.html": "red" });
    await undoFrom(second.id);
    expect(all(p)).toEqual({ "index.html": "blue" });
  });

  test("what is saved in the moment that an undo runs stays, and is named", async () => {
    const { p, answer } = start({ "page.html": "old", "gone.txt": "old", "app.db": "old", "app.db-wal": "old", "a.txt": "a" });
    const step = await answer(() => put(p, { "page.html": "claude", "gone.txt": null, "made.txt": "claude", "app.db": "claude", "app.db-wal": "claude", "a.txt": "claude" }));
    const { now } = await planUndo(p, step), bin = start({}, "Git").p, path = process.env.PATH;
    // A Git that does what the user's editor and app do, right after Fortlet noted the copy it goes by.
    put(bin, { git: `#!/bin/sh\ncase "$*" in *update-ref*/before*) for f in page.html made.txt app.db-wal; do printf mine > $f; done;; esac\nPATH='${path}' exec git "$@"\n` });
    chmodSync(join(bin.folder, "git"), 0o755);
    process.env.PATH = `${bin.folder}:${path}`;
    const r = await undo(p, step, now).finally(() => { process.env.PATH = path; });
    expect(r.stuck.sort()).toEqual(["app.db", "app.db-wal", "made.txt", "page.html"]); // a database is one thing
    expect(all(p)).toEqual({ "a.txt": "a", "app.db": "claude", "app.db-wal": "mine", "gone.txt": "old", "made.txt": "mine", "page.html": "mine" });
  });

  // The rule that all of the above come from, tried with files that are made, changed, moved, copied and deleted at random.
  test("what is the user's and in the folder before an undo, is still in it afterwards", { timeout: 60_000 + RANDOM_RUNS * 5_000 }, async () => {
    for (let run = 21; run < 21 + RANDOM_RUNS; run++) { // 21 is the first one that notices when the rule is taken out
      let seed = run * 7919, made = 0;
      const pick = <T,>(from: T[]) => from[(seed = (seed * 48271) % 2147483647) % from.length];
      const places = ["a.txt", "b.txt", "sub/a.txt", "sub/c.txt", "Sub2/d.txt", "app.db", "app.db-wal"];
      const { p, answer, undoFrom } = start(Object.fromEntries(places.slice(0, 4).map((name) => [name, `mine ${++made}`])), `Random ${run}`);
      const change = (who: "mine" | "claude") => {
        const here = all(p), from = pick(Object.keys(here).concat("a.txt")), to = pick(places), what = pick(["write", "write", "move", "move", "copy", "delete"]);
        if (what === "write" || !(from in here)) put(p, { [to]: `${who} ${++made}` });
        else if (what === "delete") put(p, { [from]: null });
        else if (from !== to) put(p, { [to]: here[from], ...(what === "move" && { [from]: null }) });
      };
      const some = (who: "mine" | "claude", most: number) => { for (let n = pick([...Array(most + 1).keys()]); n > 0; n--) change(who); };
      const steps: string[] = [], myOwn = () => [...new Set(Object.values(all(p)).filter((text) => text.startsWith("mine")))].sort();
      for (let n = 0; n < 3; n++) { steps.push((await answer(() => some("claude", 4))).id); some("mine", 2); }
      const before = all(p), had = myOwn(), r = await undoFrom(pick(steps));
      expect(myOwn(), `run ${run}`).toEqual(expect.arrayContaining(had));
      expect(r.stuck, `run ${run}`).toEqual([]);
      await undoFrom(r.step!.id);
      expect(all(p), `run ${run}, brought back`).toEqual(before);
      for (const next of [pick(steps), pick(steps)]) { // one undo after another, in any order
        const here = myOwn();
        await undoFrom(next);
        expect(myOwn(), `run ${run}, one after another`).toEqual(expect.arrayContaining(here));
      }
    }
  });

  test("a file that only the user may read stays that way", async () => {
    const { p, answer, undoFrom } = start({ ".env": "KEY=1", "a.txt": "a", "api/.env.local": "KEY=3", "b.txt": "b" });
    for (const name of [".env", "api/.env.local"]) chmodSync(join(p.folder, name), 0o600);
    const step = await answer(() => put(p, { ".env": "KEY=2", "a.txt": "b", "api/.env.local": null, "b.txt": null }));
    await undoFrom(step.id);
    expect([".env", "a.txt", "api/.env.local", "b.txt"].map((name) => statSync(join(p.folder, name)).mode & 0o777)).toEqual([0o600, 0o644, 0o600, 0o644]);
    expect(all(p)).toEqual({ ".env": "KEY=1", "a.txt": "a", "api/.env.local": "KEY=3", "b.txt": "b" });
  });

  test("undoes only from the message that was picked", async () => {
    const { p, answer, undoFrom } = start({ "a.txt": "a" });
    await answer(() => put(p, { "a.txt": "one" }));
    const second = await answer(() => put(p, { "a.txt": "two", "b.txt": "two" }));
    await undoFrom(second.id);
    expect(all(p)).toEqual({ "a.txt": "one" });
  });

  test("does nothing when the project changed after the user saw the list", async () => {
    const { p, answer } = start({ "a.txt": "a" });
    const step = await answer(() => put(p, { "a.txt": "claude", "b.txt": "claude" }));
    const { now } = await planUndo(p, step);
    put(p, { "b.txt": "mine" });
    const r = await undo(p, step, now);
    expect(r.step).toBeUndefined();
    expect(r.plan.kept).toEqual(["b.txt"]);
    expect(all(p)).toEqual({ "a.txt": "claude", "b.txt": "mine" });
  });

  test("says so when Fortlet closed halfway and the changes cannot be told apart", async () => {
    const { p, chat, answer } = start({ "a.txt": "a" });
    await startStep(p, { conversationId: chat, messageId: "lost", kind: "answer" }, await copyProject(p));
    put(p, { "a.txt": "claude", "mine.txt": "mine" });
    const lost = db.select().from(fileSteps).where(eq(fileSteps.messageId, "lost")).get()!;
    const plan = await planUndo(p, lost);
    expect(plan).toMatchObject({ unsure: true, kept: [] });
    expect(plan.files.map((f) => f.path)).toEqual(["a.txt", "mine.txt"]);
    await answer(() => {});
    put(p, { "mine.txt": "mine, later" }); // after the next copy there is something to compare with again
    expect((await planUndo(p, lost)).kept).toEqual(["mine.txt"]);
  });

  test("never follows a link out of the project", async () => {
    const { p, answer, undoFrom } = start({ "pages/a.txt": "a", "pages/b.txt": "b" });
    const outside = start({ "a.txt": "outside", "gone.txt": "outside" }).p.folder;
    const step = await answer(() => { put(p, { pages: null, "extra/gone.txt": "claude" }); symlinkSync(outside, join(p.folder, "pages")); symlinkSync(join(outside, "a.txt"), join(p.folder, "link.txt")); });
    // My own link stands where Claude's folder was: deleting "extra/gone.txt" through it would delete a file outside.
    put(p, { extra: null });
    symlinkSync(outside, join(p.folder, "extra"));
    await undoFrom(step.id);
    expect(readFileSync(join(outside, "a.txt"), "utf8")).toBe("outside");
    expect(readFileSync(join(outside, "gone.txt"), "utf8")).toBe("outside");
    expect(lstatSync(join(p.folder, "pages")).isDirectory()).toBe(true);
    expect(readFileSync(join(p.folder, "pages/a.txt"), "utf8")).toBe("a");
    expect(existsSync(join(p.folder, "link.txt"))).toBe(false);
  });

  test("leaves something of the user's in the way alone, and names the file it could not put back", async () => {
    const { p, answer, undoFrom } = start({ "notes": "a file" });
    const step = await answer(() => put(p, { notes: null }));
    put(p, { "notes/mine.txt": "mine" }); // now a folder
    const r = await undoFrom(step.id);
    expect(r.stuck).toEqual(["notes"]);
    expect(all(p)).toEqual({ "notes/mine.txt": "mine" });
  });

  test("puts the others back when one file is locked, and names that one", async () => {
    const { p, answer, undoFrom } = start({ "a.txt": "a", "sub/b.txt": "b", "z.txt": "z" });
    const step = await answer(() => put(p, { "a.txt": "1", "sub/b.txt": "2", "z.txt": "3", "new.txt": "4" }));
    chmodSync(join(p.folder, "sub"), 0o500);
    const r = await undoFrom(step.id).finally(() => chmodSync(join(p.folder, "sub"), 0o700));
    expect(r).toMatchObject({ stuck: ["sub/b.txt"], step: { kind: "undo", fileCount: 3 } });
    expect(all(p)).toEqual({ "a.txt": "a", "sub/b.txt": "2", "z.txt": "z" });
    await undoFrom(step.id); // unlocked: now this one too
    expect(all(p)).toEqual({ "a.txt": "a", "sub/b.txt": "b", "z.txt": "z" });
  });
});

describe("copies", () => {
  test("leave the project's own Git history alone, and its rules for files do not change what is saved", async () => {
    const { p, answer, undoFrom } = start({ "a.txt": "one\r\ntwo\r\n", ".gitattributes": "* text=auto eol=lf\n*.secret filter=evil\n", ".gitignore": "ignored.txt\n", "ignored.txt": "saved anyway", "k.secret": "s", "strange [name]*.txt": "x", "-dash.txt": "y" });
    const own = (...args: string[]) => execFileSync("git", ["-C", p.folder, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
    own("init", "-q"); own("add", "a.txt"); own("commit", "-qm", "mine");
    chmodSync(join(p.folder, "ignored.txt"), 0o755);
    const history = [own("rev-parse", "HEAD"), own("status", "--porcelain")], before = all(p);
    const step = await answer(() => put(p, { "a.txt": "x", "ignored.txt": null, "k.secret": "t", "strange [name]*.txt": "changed", "-dash.txt": null }));
    await undoFrom(step.id);
    expect(all(p)).toEqual(before);
    expect(statSync(join(p.folder, "ignored.txt")).mode & 0o111).toBeTruthy();
    expect([own("rev-parse", "HEAD"), own("status", "--porcelain")]).toEqual(history);
    expect(statSync(undoFolder(p.id)).mode & 0o077).toBe(0); // nobody else on this Mac can read them
  });

  test("skip downloaded packages, and a project inside the project, and say so", async () => {
    const { p, answer, undoFrom } = start({ "a.txt": "a", "inner/.git/HEAD": "x", "inner/code.js": "1" });
    const step = await answer(() => put(p, { "a.txt": "b", "node_modules/x/index.js": "x", "inner/code.js": "2" }));
    expect(step).toMatchObject({ fileCount: 1, notCoveredJson: '["inner/"]' });
    await undoFrom(step.id);
    expect(all(p)).toMatchObject({ "a.txt": "a", "inner/code.js": "2", "node_modules/x/index.js": "x" });
  });

  test("leave out what is closed to Fortlet, and say so, instead of stopping", async () => {
    const { p, answer, undoFrom } = start({ "a.txt": "a", "dist/page.html": "1", "locked.txt": "x" });
    const closed = ["dist", "locked.txt"].map((name) => join(p.folder, name));
    const step = await answer(() => { put(p, { "a.txt": "b" }); for (const path of closed) chmodSync(path, 0); });
    expect([step.fileCount, (JSON.parse(step.notCoveredJson) as string[]).sort()]).toEqual([1, ["dist/", "locked.txt"]]);
    await undoFrom(step.id);
    for (const path of closed) chmodSync(path, 0o755);
    expect(all(p)).toEqual({ "a.txt": "a", "dist/page.html": "1", "locked.txt": "x" });
  });

  test("work again after Fortlet or the Mac stopped halfway through one", async () => {
    const { p } = start({ "a.txt": "a" });
    await copyProject(p);
    for (const lock of ["index.lock", "config.lock", "packed-refs.lock"]) writeFileSync(join(undoFolder(p.id), lock), "");
    await copyProject(p);
    await tidyCopies(p);
  });

  test("a folder that is too big stops before anything is copied, and works once the big files are left out", async () => {
    const MB = 1024 ** 2;
    const { p, chat } = start({ "a.txt": "a", "film.mov": "x".repeat(3 * MB), "photo.raw": "y".repeat(2 * MB) });
    const tooBig = await copyProject(p, { limit: 4 * MB }).catch((e) => e);
    expect(tooBig).toBeInstanceOf(TooBig);
    expect(tooBig).toMatchObject({ leaveOutFrom: 3 * MB, files: ["film.mov"] });
    expect(existsSync(undoFolder(p.id))).toBe(false);
    updateProject(p.id, { leaveOutFrom: 3 * MB });
    const now = getProject(p.id)!;
    const step = await startStep(now, { conversationId: chat, messageId: "m", kind: "answer" }, await copyProject(now, { limit: 4 * MB }));
    put(p, { "film.mov": "gone", "a.txt": "b", "huge.bin": "z".repeat(4 * MB + 1) }); // the copy after an answer never stops to ask
    const done = (await finishStep(now, step, 4 * MB))!;
    expect(JSON.parse(done.filesJson)).toEqual([{ path: "a.txt", change: "changed" }]);
    expect(JSON.parse(done.notCoveredJson).sort()).toEqual(["film.mov", "huge.bin"]);
    await expect(copyProject(p, { limit: 1 })).rejects.toThrow("small files");
  });

  test("stop when the folder was moved or replaced by a link", async () => {
    const { p } = start({ "a.txt": "a" });
    rmSync(p.folder, { recursive: true });
    await expect(copyProject(p)).rejects.toThrow("is not where it was");
    symlinkSync(process.cwd(), p.folder);
    await expect(copyProject(p)).rejects.toThrow("is not where it was");
  });

  test("show what changed inside one file", async () => {
    const { p, answer } = start({ "a.txt": "one\ntwo\n", "pic.png": "\0a" });
    const step = await answer(() => put(p, { "a.txt": "one\nthree\n", "pic.png": "\0b" }));
    expect(await fileChange(p, step, "a.txt")).toBe("@@ -1,2 +1,2 @@\n one\n-two\n+three\n");
    expect(await fileChange(p, step, "pic.png")).toBeNull();
  });

  test("are forgotten after 30 days, and the oldest first when they take up too much space", async () => {
    const { p, chat, answer } = start({ "a.txt": "a" });
    const old = await answer(() => put(p, { "a.txt": "b" }));
    db.update(fileSteps).set({ createdAt: Date.now() - 31 * 24 * 60 * 60 * 1000 }).where(eq(fileSteps.id, old.id)).run();
    const second = await answer(() => put(p, { "a.txt": "c" }));
    await tidyCopies(p);
    expect(stepViews(chat).map((s) => [s.canUndo, s.fileCount])).toEqual([[false, 1], [true, 1]]); // the list stays, the copies go
    await expect(planUndo(p, getStep(old.id)!)).rejects.toThrow("cleaned up");
    expect(getProject(p.id)!.undoBytes).toBeGreaterThan(0);
    const third = await answer(() => put(p, { "a.txt": "d" }));
    await tidyCopies(p, 1);
    expect([getStep(second.id)!.before, !!getStep(third.id)!.before]).toEqual([null, true]); // the newest one always stays
    await undo(p, getStep(third.id)!, (await planUndo(p, getStep(third.id)!)).now);
    expect(all(p)).toEqual({ "a.txt": "c" });
  });

  test("the oldest go first whichever project they are from, but never from one where Claude is working", async () => {
    const busy = start({ "a.txt": "a" }), old = start({ "a.txt": "a" }), now = start({ "a.txt": "a" });
    for (const [n, one] of [busy, old, now].entries()) for (const text of ["b", "c"]) {
      const step = await one.answer(() => put(one.p, { "a.txt": text }));
      db.update(fileSteps).set({ createdAt: Date.now() - (3 - n) * 60_000 }).where(eq(fileSteps.id, step.id)).run();
    }
    const canUndo = () => [busy, old, now].map((one) => stepViews(one.chat).map((s) => s.canUndo));
    for (const one of [busy, old, now]) await tidyCopies(one.p);
    const leaveLine = await takeTurn(busy.p.id);
    const bytes = () => listProjects().reduce((sum, q) => sum + q.undoBytes, 0);
    await tidyCopies(now.p, bytes() - 1);
    expect(canUndo()).toEqual([[true, true], [false, true], [true, true]]);
    leaveLine();
    await tidyCopies(now.p, bytes() - 1);
    expect(canUndo()).toEqual([[false, true], [false, true], [true, true]]);
  });
});
