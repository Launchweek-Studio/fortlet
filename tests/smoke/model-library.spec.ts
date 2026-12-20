// The Model library, against a pretend Ollama that also plays Hugging Face. Nothing is really downloaded, and no model is asked anything.
import { totalmem } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import Database from "better-sqlite3";
import { PRETEND_OLLAMA_PORT } from "../../playwright.config";
import { lines, MODEL, pretendOllama } from "../pretend-server";

const RIVER = "hf.co/someone/River-GGUF:Q4_K_M", GIANT = Math.round(totalmem() * 0.85); // too big on a Mac of any size
const weighs = (size: number) => ({ layers: [{ mediaType: "application/vnd.ollama.image.model", size }] });
const model = (files: [string, number][], more: object = {}) => ({ gated: false, downloads: 5_200_000, cardData: { license: "apache-2.0" }, siblings: files.map(([rfilename, size]) => ({ rfilename, size })), ...more });

// The real search names the files but not their sizes.
const inSearch = (name: string, m: ReturnType<typeof model>, total?: number) => ({ id: `someone/${name}-GGUF`, ...m, gguf: { total }, siblings: m.siblings.map(({ rfilename }) => ({ rfilename })) });

test("the Model library: find a model, download it, use it, and a big warning for one that does not fit", async ({ page }) => {
  const db = new Database(join(process.cwd(), "data", "smoke-test", "fortlet.db"));
  const clear = () => db.exec("delete from settings where key like 'open_%'");
  const ollama = await pretendOllama(PRETEND_OLLAMA_PORT);
  const river = model([["River-Q4_K_M.gguf", 1e9], ["River-Q8_0.gguf", 2e9]]), giant = model([["Giant-Q8_0.gguf", GIANT]]);
  const here = [{ name: MODEL, size: 5.2e9, capabilities: ["completion"] }];
  Object.assign(ollama.handlers, {
    "/api/models": () => [inSearch("River", river), inSearch("Giant", giant, 5e12), inSearch("Split", model([["S-Q4_0-00001-of-00002.gguf", 1], ["S-Q4_0-00002-of-00002.gguf", 1]]))],
    "/api/models/someone/River-GGUF": () => river, "/v2/someone/River-GGUF/manifests/Q4_K_M": () => weighs(1e9), "/v2/someone/River-GGUF/manifests/Q8_0": () => weighs(2e9),
    "/api/models/someone/Giant-GGUF": () => giant, "/v2/someone/Giant-GGUF/manifests/Q8_0": () => weighs(GIANT),
    "/api/tags": () => ({ models: here }),
  });
  const item = (name: string) => page.getByRole("listitem").filter({ has: page.getByRole("heading", { name, exact: true }) });
  try {
    clear();
    await page.goto("/");
    await page.getByRole("link", { name: "Model library" }).click();
    await expect(page.getByRole("heading", { name: "Model library" })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Get it / })).toHaveCount(10); // the recommended ones
    await expect(item("Granite 4.2 3B")).toContainText("Made by IBM · 2.2 GB · Apache 2.0 licence · Tried in Fortlet");
    await expect(item("Gemma 4 26B")).toContainText("Not tried in Fortlet yet");
    await expect(page.getByRole("button", { name: `Use this model ${MODEL}` })).toBeVisible();
    expect(ollama.seen.filter((s) => !s.path.startsWith("/api/tags"))).toEqual([]); // looking at the page asks Hugging Face nothing

    await page.getByRole("searchbox", { name: /^Name or link/ }).fill("river");
    await page.keyboard.press("Enter");
    await expect(page.getByText("3 models, most downloaded first.")).toBeVisible();
    await expect(item("River-GGUF")).toContainText("Uploaded by someone · Licence: apache-2.0 · 5.2M downloads");
    await expect(item("Split-GGUF")).toContainText("It is split into parts");
    await expect(item("Split-GGUF").getByRole("button")).toHaveCount(0);

    // Everything about a model is shown first, and nothing is fetched before Download is pressed.
    await page.getByRole("button", { name: "Get it River-GGUF" }).click();
    await expect(page.getByRole("link", { name: "apache-2.0" })).toBeVisible();
    const size = page.getByRole("combobox", { name: /^Size/ });
    await expect(size.getByRole("option")).toHaveText(["Choose a size…", "Q4_K_M (1.0 GB)", "Q8_0 (2.0 GB)"]);
    await size.selectOption("River-Q4_K_M.gguf");
    await expect(page.getByText(/^Download: 1\.0 GB\. Free disk space: /)).toBeVisible();
    await expect(page.getByText("It should fit in this Mac's memory. This is an estimate.")).toBeVisible();
    await expect(page.getByRole("alert").filter({ hasText: "memory" })).toHaveCount(0);
    expect(ollama.sentTo("/api/pull")).toEqual([]);

    // Another size is picked while the download is still being started: its Cancel button must show up all the same.
    let carryOn = () => {};
    const released = new Promise<void>((r) => (carryOn = r));
    ollama.handlers["/v2/someone/River-GGUF/manifests/Q4_K_M"] = async () => { await released; return weighs(1e9); };
    ollama.handlers["/api/pull"] = (_, res) => { lines(res, { status: "pulling", digest: "a", total: 1e9, completed: 4e8 }); };
    await page.getByRole("button", { name: "Download (1.0 GB)" }).click();
    await expect(page.getByText("Starting the download…")).toBeVisible();
    await size.selectOption("River-Q8_0.gguf");
    carryOn();
    await expect(page.getByText("400 MB of 1.0 GB (40%)")).toBeVisible();
    await expect(page.getByText("Another model is still downloading.")).toBeVisible();
    await size.selectOption("River-Q4_K_M.gguf");
    await expect(page.getByText("It is downloading now. The progress is at the top of this page.")).toBeVisible();
    // Leaving the page does not stop it, and Cancel works at once, even while Hugging Face takes its time over a search.
    await page.reload();
    const { "/api/models": search } = ollama.handlers;
    ollama.handlers["/api/models"] = () => new Promise(() => {});
    await page.getByRole("searchbox", { name: /^Name or link/ }).fill("slow");
    await page.getByRole("button", { name: "Search" }).click();
    await expect(page.getByText("Searching…")).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("status").getByText(/^Stopped\. The part that arrived stays/)).toBeVisible();
    await expect(page.getByText("Searching…")).toBeVisible();
    await expect(page.getByRole("region", { name: "Download" })).toBeFocused();
    ollama.handlers["/api/models"] = search;
    await page.reload();

    // A pasted link opens that one model, with the file it points at already chosen. Then it is downloaded and used.
    ollama.handlers["/v2/someone/River-GGUF/manifests/Q4_K_M"] = () => weighs(1e9);
    ollama.handlers["/api/pull"] = (_, res) => { lines(res, { status: "success" }); res.end(); here.push({ name: RIVER, size: 1e9, capabilities: ["completion"] }); };
    await page.getByRole("searchbox", { name: /^Name or link/ }).fill("https://huggingface.co/someone/River-GGUF/blob/main/River-Q4_K_M.gguf");
    await page.getByRole("button", { name: "Search" }).click();
    await expect(size).toHaveValue("River-Q4_K_M.gguf");
    await page.getByRole("button", { name: "Download (1.0 GB)" }).click();
    const progress = page.getByRole("region", { name: "Download" });
    await expect(progress).toContainText("Downloaded. It is on this Mac now.");
    await progress.getByRole("button", { name: `Use this model ${RIVER}` }).click();
    await expect(page.getByText(`Saved. Type @open to use ${RIVER}.`)).toBeVisible();
    await expect(progress.getByText("In use as @open")).toBeFocused();
    await expect(item("River-GGUF")).toContainText("On this Mac: Q4_K_M");
    await expect(item("River-GGUF")).toContainText("In use as @open");

    // While one model downloads, the details of another stay open, and can be used as soon as the first is done.
    let finish = () => {};
    ollama.handlers["/api/pull"] = (_, res) => { lines(res, { status: "pulling", digest: "b", total: 2e9, completed: 1e9 }); finish = () => { lines(res, { status: "success" }); res.end(); }; };
    await size.selectOption("River-Q8_0.gguf");
    await page.getByRole("button", { name: "Download (2.0 GB)" }).click();
    await expect(page.getByText("1.0 GB of 2.0 GB (50%)")).toBeVisible();
    const granite = { file: "granite-4.2-3b-Q4_K_M.gguf", path: "ibm-granite/granite-4.2-3b-GGUF" };
    ollama.handlers[`/api/models/${granite.path}`] = () => model([[granite.file, 1e9], ["granite-4.2-3b-Q8_0.gguf", 2e9]]);
    await expect(item("Granite 4.2 3B")).toContainText("Should fit on this Mac");
    ollama.handlers[`/v2/${granite.path}/manifests/Q4_K_M`] = () => weighs(1e9);
    await page.getByRole("button", { name: "Get it Granite 4.2 3B" }).click();
    await expect(size).toHaveValue(granite.file); // the recommended size is already chosen
    await expect(page.getByRole("button", { name: "Download (1.0 GB)" })).toBeDisabled();
    finish();
    await expect(progress).toContainText("Downloaded. It is on this Mac now.");
    await expect(page.getByRole("button", { name: "Download (1.0 GB)" })).toBeEnabled();
    await page.reload();

    // One that does not fit: a warning nobody can miss, and the choice stays with the user.
    await page.getByRole("searchbox", { name: /^Name or link/ }).fill("giant");
    await page.getByRole("button", { name: "Search" }).click();
    await expect(item("Giant-GGUF")).toContainText("Too big for this Mac");
    await page.getByRole("button", { name: "Get it Giant-GGUF" }).click();
    const warning = page.getByRole("alert").filter({ hasText: "This model will not fit on this Mac" });
    await expect(warning).toContainText(/It needs about \d+ GB of memory, and this Mac has \d+ GB for everything\./);
    const anyway = page.getByRole("button", { name: /^Download anyway \(/ });
    if (await anyway.isEnabled()) { // not on a Mac whose disk is too full: see the next test
      const before = ollama.sentTo("/api/pull").length;
      ollama.handlers["/api/pull"] = (_, res) => { lines(res, { status: "success" }); res.end(); };
      await anyway.click();
      await expect.poll(() => ollama.sentTo("/api/pull").length).toBe(before + 1);
    }

    await page.goto("/settings");
    await expect(page.getByRole("combobox", { name: /^Model/ })).toHaveValue(RIVER);
    expect(ollama.sentTo("/api/chat")).toEqual([]);

    await ollama.close();
    await page.goto("/models");
    await expect(page.getByText(/^Ollama is not (running|installed)/)).toBeVisible();
    await expect(page.getByRole("button", { name: /^Get it / })).toHaveCount(10); // still there to look at

    // Details that failed because Ollama was closed can be tried again in the same place.
    await page.getByRole("button", { name: "Get it Granite 4.2 3B" }).click();
    await expect(page.getByText(/could not be reached/)).toBeVisible(); // the same stand-in plays Hugging Face, so that is what is missing first
    const again = await pretendOllama(PRETEND_OLLAMA_PORT);
    try {
      Object.assign(again.handlers, ollama.handlers);
      await page.getByRole("button", { name: "Try again" }).click();
      await expect(page.getByRole("button", { name: "Download (1.0 GB)" })).toBeEnabled();
      await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
    } finally {
      await again.close();
    }
  } finally {
    await ollama.close().catch(() => {});
    clear();
    db.close();
  }
});

// For the shorter checks: the same stand-in, with the models it holds in "here", and everything put back afterwards.
type Ollama = Awaited<ReturnType<typeof pretendOllama>> & { here: { name: string }[] };
const chat = (name: string, size = 1e9) => ({ name, size, capabilities: ["completion"] });
const choose = (name?: string) => {
  const db = new Database(join(process.cwd(), "data", "smoke-test", "fortlet.db"));
  db.exec("delete from settings where key like 'open_%'");
  if (name) for (const [key, value] of [["open_place", "mac"], ["open_model_mac", name]]) db.prepare("insert into settings (key, value) values (?, ?)").run(key, value);
  db.close();
};
const library = test.extend<{ ollama: Ollama }>({
  ollama: async ({ request }, use) => {
    const here: Ollama["here"] = [], server = Object.assign(await pretendOllama(PRETEND_OLLAMA_PORT), { here });
    server.handlers["/api/tags"] = () => ({ models: here });
    choose();
    await use(server);
    await request.delete("/api/model-download");
    choose();
    await server.close();
  },
});
const open = async (page: Page, link: string) => {
  await page.goto("/models");
  await page.getByRole("searchbox", { name: /^Name or link/ }).fill(link);
  await page.keyboard.press("Enter");
};
const comeBack = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("focus")));
const row = (page: Page, name: string) => page.getByRole("listitem").filter({ has: page.getByRole("heading", { name, exact: true }) });
const offer = (ollama: Ollama, name: string, ...files: [size: string, bytes: number][]) => {
  ollama.handlers[`/api/models/someone/${name}-GGUF`] = () => model(files.map(([size, bytes]) => [`${name}-${size}.gguf`, bytes]));
  for (const [size, bytes] of files) ollama.handlers[`/v2/someone/${name}-GGUF/manifests/${size}`] = () => weighs(bytes);
};

for (const room of [true, false]) library(`too big for the memory, and the disk has ${room ? "" : "no "}room: only the disk can stop it`, async ({ page, ollama }) => {
  offer(ollama, "Giant", ["Q8_0", GIANT]);
  // The answer about the disk is replaced on its way to the page, so this does not depend on how full this Mac is.
  let replaced = 0;
  await page.route("**/models", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace(/"enoughDisk":(true|false)/, () => { replaced++; return `"enoughDisk":${room}`; }) });
  });
  await open(page, "hf.co/someone/Giant-GGUF");
  const warning = page.getByRole("alert").filter({ hasText: "This model will not fit on this Mac" }), anyway = page.getByRole("button", { name: /^Download anyway \(/ });
  await expect(warning).toBeVisible();
  expect(replaced).toBe(1);
  await expect(anyway).toBeEnabled({ enabled: room });
  await expect(page.getByText("You can still download it.")).toHaveCount(room ? 1 : 0);
  await expect(page.getByText("This Mac's disk has no room for it.")).toHaveCount(room ? 0 : 1);
});

library("a download started in another tab shows up, with Cancel, when this tab's own is refused", async ({ page, context, ollama }) => {
  offer(ollama, "River", ["Q4_K_M", 1e9], ["Q8_0", 2e9]);
  ollama.handlers["/api/pull"] = (_, res) => { lines(res, { status: "pulling", digest: "a", total: 2e9, completed: 1e9 }); };
  await open(page, "hf.co/someone/River-GGUF:Q4_K_M");
  const download = page.getByRole("button", { name: "Download (1.0 GB)" }), cancel = page.getByRole("button", { name: "Cancel" });
  await expect(download).toBeEnabled();
  const other = await context.newPage();
  await open(other, "hf.co/someone/River-GGUF:Q8_0");
  await other.getByRole("button", { name: "Download (2.0 GB)" }).click();
  await expect(other.getByRole("button", { name: "Cancel" })).toBeVisible();
  await expect(cancel).toHaveCount(0);
  await download.dispatchEvent("click"); // without bringing the tab to the front, so that only the refusal can tell
  await expect(page.getByText(/^Another model is still downloading\. Wait for it, or stop it first/)).toBeVisible();
  await expect(cancel).toBeVisible();
});

for (const newer of [true, false]) library(`an answer about the download that comes late never covers the next download, ${newer ? "after" : "before"} its first progress`, async ({ page, ollama }) => {
  offer(ollama, "River", ["Q4_K_M", 1e9], ["Q8_0", 2e9]);
  ollama.handlers["/api/pull"] = (_, res) => { lines(res, { status: "success" }); res.end(); };
  await open(page, "hf.co/someone/River-GGUF:Q4_K_M");
  await page.getByRole("button", { name: "Download (1.0 GB)" }).click();
  const progress = page.getByRole("region", { name: "Download" });
  await expect(progress).toContainText("Downloaded. It is on this Mac now.");
  // One answer, from now, is kept back until the next download runs. The ones after it come at once, or not at all.
  let arrive = () => {}, held = false;
  const released = new Promise<void>((r) => (arrive = r));
  await page.route("**/api/model-download", async (route) => {
    if (held) return newer ? route.continue() : undefined;
    held = true;
    const old = await route.fetch();
    await released;
    await route.fulfill({ response: old });
  });
  await comeBack(page);
  await expect.poll(() => held).toBe(true);
  ollama.handlers["/api/pull"] = (_, res) => { lines(res, { status: "pulling", digest: "a", total: 2e9, completed: 1e9 }); };
  await page.getByRole("combobox", { name: /^Size/ }).selectOption("River-Q8_0.gguf");
  await page.getByRole("button", { name: "Download (2.0 GB)" }).click();
  await expect(progress.getByRole("button", { name: "Cancel" })).toBeVisible();
  await expect(progress).toContainText(newer ? "1.0 GB of 2.0 GB (50%)" : "of 2.0 GB (0%)");
  await page.route("**/api/model-download", () => {}); // from here on only the old answer arrives
  arrive();
  await page.waitForTimeout(500);
  await expect(progress).toContainText(newer ? "1.0 GB of 2.0 GB (50%)" : "of 2.0 GB (0%)");
});

library("a list of models that comes late never covers the newer one", async ({ page, ollama }) => {
  await page.goto("/models");
  await expect(page.getByText("No models yet. Get one below.")).toBeVisible();
  let arrive = () => {}, held = false;
  const released = new Promise<void>((r) => (arrive = r));
  await page.route("**/api/open-models", async (route) => {
    if (held) return route.continue();
    held = true;
    const old = await route.fetch();
    await released;
    await route.fulfill({ response: old });
  });
  await comeBack(page);
  await expect.poll(() => held).toBe(true);
  ollama.here.push(chat("new:1b"));
  await comeBack(page);
  await expect(page.getByRole("button", { name: "Use this model new:1b" })).toBeVisible();
  arrive();
  await page.waitForTimeout(500);
  await expect(page.getByRole("button", { name: "Use this model new:1b" })).toBeVisible();
});

library("a tab that only saw the start of another tab's download still lists the new model", async ({ page, context, ollama }) => {
  offer(ollama, "River", ["Q4_K_M", 1e9]);
  await open(page, "hf.co/someone/River-GGUF:Q4_K_M");
  const download = page.getByRole("button", { name: "Download (1.0 GB)" });
  await expect(download).toBeEnabled();
  let carryOn = () => {};
  const released = new Promise<void>((r) => (carryOn = r));
  ollama.handlers["/v2/someone/River-GGUF/manifests/Q4_K_M"] = async () => { await released; return weighs(1e9); };
  ollama.handlers["/api/pull"] = (_, res) => { lines(res, { status: "success" }); res.end(); ollama.here.push(chat("hf.co/someone/River-GGUF:Q4_K_M")); };
  await download.click();
  const other = await context.newPage();
  await other.goto("/models");
  await expect(other.getByRole("region", { name: "Download" })).toContainText("Starting…");
  carryOn();
  await expect(other.getByRole("button", { name: "Use this model hf.co/someone/River-GGUF:Q4_K_M" })).toBeVisible();
});

library("with sizes whose names end alike, a row offers its own or none", async ({ page, ollama }) => {
  offer(ollama, "River", ["Q4_0", 1e9], ["UD-Q4_0", 2e9], ["IQ4_0", 2e9]);
  const of = (size: string) => `hf.co/someone/River-GGUF:${size}`;
  ollama.here.push(chat(of("Q4_0")), chat(of("UD-Q4_0")));
  for (const size of ["UD-Q4_0", "Q4_0"]) {
    await open(page, `https://huggingface.co/someone/River-GGUF/blob/main/River-${size}.gguf`);
    await expect(row(page, "River-GGUF").getByRole("button", { name: /^Use this model/ }).first()).toHaveText(`Use this model ${of(size)}`);
  }
  await open(page, "https://huggingface.co/someone/River-GGUF/blob/main/River-IQ4_0.gguf"); // not here, so there is nothing to use
  await expect(page.getByRole("button", { name: "Download (2.0 GB)" })).toBeEnabled();
  await expect(row(page, "River-GGUF").getByRole("button", { name: /^Use this model/ })).toHaveCount(0);
  ollama.here.splice(1, 1, chat(of("Q8_0"))); // Q4_0 is here, and UD-Q4_0 is not
  await open(page, "https://huggingface.co/someone/River-GGUF/blob/main/River-UD-Q4_0.gguf");
  await expect(page.getByRole("button", { name: "Download (2.0 GB)" })).toBeEnabled();
  await expect(row(page, "River-GGUF").getByRole("button", { name: /^Use this model/ })).toHaveCount(0);
});

library("a model Ollama keeps under other capital letters is recognised as here and as in use", async ({ page, ollama }) => {
  offer(ollama, "River", ["Q4_K_M", 1e9]);
  ollama.handlers["/api/pull"] = (_, res) => { lines(res, { status: "success" }); res.end(); ollama.here.push(chat("hf.co/someone/river-gguf:Q4_K_M")); };
  await open(page, "hf.co/someone/River-GGUF:Q4_K_M");
  await page.getByRole("button", { name: "Download (1.0 GB)" }).click();
  const progress = page.getByRole("region", { name: "Download" });
  await progress.getByRole("button", { name: /^Use this model/ }).click();
  await expect(progress).toContainText("In use as @open");
  await expect(row(page, "River-GGUF")).toContainText("On this Mac: Q4_K_M");
});

library("Try again after one size failed checks that same size, and a Cancel that does not get through says so", async ({ page, ollama }) => {
  offer(ollama, "River", ["Q4_K_M", 1e9], ["Q8_0", 2e9]);
  const address = "/v2/someone/River-GGUF/manifests/Q8_0", { [address]: good } = ollama.handlers;
  delete ollama.handlers[address];
  await open(page, "hf.co/someone/River-GGUF:Q4_K_M");
  await expect(page.getByRole("button", { name: "Download (1.0 GB)" })).toBeEnabled();
  await page.getByRole("combobox", { name: /^Size/ }).selectOption("River-Q8_0.gguf");
  await expect(page.getByText(/does not offer this file/)).toBeVisible();
  ollama.handlers[address] = good;
  await page.getByRole("button", { name: "Try again" }).click();
  ollama.handlers["/api/pull"] = (_, res) => { lines(res, { status: "pulling", digest: "a", total: 2e9, completed: 1e9 }); };
  await page.getByRole("button", { name: "Download (2.0 GB)" }).click();
  await expect(page.getByText("1.0 GB of 2.0 GB (50%)")).toBeVisible();
  await page.route("**/api/model-download", (route) => route.abort());
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText("Could not reach Fortlet. Try again.")).toBeVisible();
});

library("the Model library stays right when something changes while it is open", async ({ page, ollama }) => {
  const { here } = ollama, of = (size: string) => `hf.co/someone/River-GGUF:${size}`;
  const size = page.getByRole("combobox", { name: /^Size/ }), progress = page.getByRole("region", { name: "Download" }), river = row(page, "River-GGUF"), details = river.locator("div[tabindex='-1']");
  offer(ollama, "River", ["Q4_0", 1e9], ["Q6_K", 2e9], ["Q6_K_L", 3e9], ["Q8_0", 4e9]);
  here.push(chat(MODEL), chat(of("Q6_K")), chat(of("Q6_K_L")));
  choose(MODEL);
  await open(page, "https://huggingface.co/someone/River-GGUF/blob/main/River-Q6_K_L.gguf");
  await expect(page.getByText("It is already on this Mac.")).toBeVisible();
  await expect(river.getByRole("button", { name: /^Use this model/ }).first()).toHaveText(`Use this model ${of("Q6_K_L")}`); // not Q6_K, which is here too

  // Elsewhere another model is chosen, and one is added.
  choose(of("Q6_K"));
  here.push(chat("new:1b"));
  await comeBack(page);
  await expect(page.getByRole("button", { name: "Use this model new:1b" })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: of("Q6_K") }).filter({ hasNotText: of("Q6_K_L") })).toContainText("In use as @open");
  await expect(page.getByRole("button", { name: `Use this model ${MODEL}` })).toBeVisible();

  // A download ends while another size is being looked at, and then while its own size is.
  let finish = () => {};
  ollama.handlers["/api/pull"] = (_, res) => { lines(res, { status: "pulling", digest: "a", total: 1e9, completed: 4e8 }); finish = () => { lines(res, { status: "success" }); res.end(); }; };
  await size.selectOption("River-Q8_0.gguf");
  await page.getByRole("button", { name: "Download (4.0 GB)" }).press("Enter");
  await expect(details).toBeFocused(); // the button was switched off under the finger
  await expect(page.getByText("It is downloading now.")).toBeVisible();
  await size.selectOption("River-Q4_0.gguf");
  await expect(page.getByText("Another model is still downloading.")).toBeVisible();
  here.push(chat(of("Q8_0")));
  finish();
  await expect(page.getByRole("button", { name: "Download (1.0 GB)" })).toBeEnabled();
  await expect(size).toHaveValue("River-Q4_0.gguf");
  await page.getByRole("button", { name: "Download (1.0 GB)" }).click();
  await expect(page.getByText("It is downloading now.")).toBeVisible();
  here.push(chat(of("Q4_0")));
  finish();
  await expect(page.getByText("It is already on this Mac.")).toBeVisible();
  await expect(size).toHaveValue("River-Q4_0.gguf");

  // A download that ended before this visit does not come back when the next one is refused.
  here.pop();
  await open(page, "https://huggingface.co/someone/River-GGUF/blob/main/River-Q4_0.gguf");
  const download = page.getByRole("button", { name: "Download (1.0 GB)" });
  await expect(download).toBeEnabled();
  let refuse = () => {};
  const refused = new Promise<void>((r) => (refuse = r));
  ollama.handlers["/v2/someone/River-GGUF/manifests/Q4_0"] = async (_, res) => { await refused; res.statusCode = 404; return { errors: [] }; };
  await download.click();
  await expect(page.getByText("Starting the download…")).toBeVisible();
  await comeBack(page);
  await expect(progress).toBeVisible();
  refuse();
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(progress).toHaveCount(0);

  // The uploader has renamed the file: Try again finds the new one.
  ollama.handlers["/api/models/someone/River-GGUF"] = () => model([["River-new-Q4_0.gguf", 1e9], ["River-Q6_K.gguf", 2e9]]);
  await page.getByRole("button", { name: "Try again" }).press("Enter");
  await expect(size.getByRole("option").first()).toHaveText("Choose a size…");
  await expect(details).toBeFocused();
});
