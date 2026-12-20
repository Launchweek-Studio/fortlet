// Adding a model from Hugging Face, against a pretend Hugging Face and a pretend Ollama. Nothing is ever really downloaded.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
const mac = vi.hoisted(() => ({ memory: 0 })); // 0: as much as this Mac really has
vi.mock("node:os", async (real) => { const os = await real<typeof import("node:os")>(); return { ...os, totalmem: () => mac.memory || os.totalmem() }; });
import { DELETE as cancelDownload, GET as showDownload } from "@/app/api/model-download/route";
import { downloadModel, saveOpenModel } from "@/app/settings/actions";
import { getSetting, setSetting } from "@/lib/db/queries";
import { checkFile, downloadProgress, lookUp, memoryFit, readLink, searchModels, startDownload, stopDownload } from "@/lib/providers/add-model";
import { hubUrl } from "@/lib/providers/hugging-face";
import { memory } from "@/lib/providers/memory-guard";
import { askOpen } from "@/lib/providers/open";
import { RECOMMENDED } from "@/lib/providers/recommended-models";
import { request } from "./helpers";
import { lines, pretendOllama } from "./pretend-server";

vi.spyOn(memory, "free").mockResolvedValue(60); // so that these tests do not depend on how much memory this Mac has free

const GB = 1e9;
// Answers copied from the real Hugging Face on 2026-12-19, shortened.
const page = (files: [string, number][], more: object = {}) => ({ gated: false, cardData: { license: "apache-2.0" }, siblings: [{ rfilename: "README.md", size: 10 }, ...files.map(([rfilename, size]) => ({ rfilename, size }))], ...more });
const manifest = (model: number, projector = 0) => ({ layers: [{ mediaType: "application/vnd.ollama.image.model", size: model }, { mediaType: "application/vnd.ollama.image.params", size: 100 }, ...(projector ? [{ mediaType: "application/vnd.ollama.image.projector", size: projector }] : [])] });

let server: Awaited<ReturnType<typeof pretendOllama>>;
const NOWHERE = process.env.OLLAMA_URL!;
const until = async (ready: () => boolean) => { while (!ready()) await new Promise((r) => setTimeout(r, 5)); };
const problem = (work: Promise<unknown>) => work.then(() => "no problem", (e: Error) => e.message);
beforeEach(async () => {
  server = await pretendOllama();
  process.env.OLLAMA_URL = process.env.FORTLET_PRETEND_HUGGING_FACE = server.url;
  Object.assign(server.handlers, {
    "/api/models/someone/River-GGUF": () => page([["River-Q8_0.gguf", 2 * GB], ["River-Q4_K_M.gguf", GB], ["mmproj-River-f16.gguf", GB / 2]]),
    "/v2/someone/River-GGUF/manifests/Q4_K_M": () => manifest(GB, GB / 2),
  });
});
afterEach(async () => { stopDownload(); await server.close(); process.env.OLLAMA_URL = process.env.FORTLET_PRETEND_HUGGING_FACE = NOWHERE; delete (globalThis as { __fortletDownload?: unknown }).__fortletDownload; });

describe("the link", () => {
  test.each([
    ["https://huggingface.co/someone/River-GGUF", "someone/River-GGUF", undefined],
    ["  huggingface.co/someone/River-GGUF/tree/main?x=1#top ", "someone/River-GGUF", undefined],
    ["https://huggingface.co/someone/River-GGUF/blob/main/big/River-Q8_0.gguf", "someone/River-GGUF", "big/River-Q8_0.gguf"],
    ["hf.co/someone/River-GGUF:Q4_K_M", "someone/River-GGUF", "Q4_K_M"],
    ["ollama run hf.co/someone/River-GGUF:Q4_K_M", "someone/River-GGUF", "Q4_K_M"],
  ])("%s", (link, repo, wanted) => expect(readLink(link)).toEqual({ repo, wanted }));

  test.each([
    "https://huggingface.co.example.com/a/b", "https://example.com/huggingface.co/a/b", "https://hf.co@example.com/a/b", "https://huggingface.co:8080/a/b", "ftp://huggingface.co/a/b", "file:///etc/passwd",
    "https://huggingface.co", "https://huggingface.co/someone", "https://huggingface.co/../..", "https://huggingface.co/a/%2e%2e%2fb", "https://huggingface.co/datasets/squad", "https://huggingface.co/spaces/a/b", "http://127.0.0.1/a/b", "", "river",
  ])("refused, and nobody is asked anything: %s", async (link) => {
    expect(await problem(lookUp(link))).toMatch(/^That (is not a Hugging Face link|link )/);
    expect(server.seen).toEqual([]);
  });

  test("only an address on this Mac can stand in for Hugging Face", () => {
    for (const bad of ["http://example.com", "https://127.0.0.1.example.com", "", "nonsense"]) {
      process.env.FORTLET_PRETEND_HUGGING_FACE = bad;
      expect(hubUrl()).toBe("https://huggingface.co");
    }
  });
});

describe("what is shown before a download", () => {
  test("who made it, the licence with a link, and each size, smallest first", async () => {
    expect(await lookUp("https://huggingface.co/someone/River-GGUF")).toEqual({
      repo: "someone/River-GGUF", owner: "someone", page: "https://huggingface.co/someone/River-GGUF", licence: "apache-2.0", licenceUrl: "https://huggingface.co/someone/River-GGUF", wanted: undefined,
      files: [{ file: "River-Q4_K_M.gguf", label: "Q4_K_M", size: GB }, { file: "River-Q8_0.gguf", label: "Q8_0", size: 2 * GB }],
    });
    expect((await lookUp("hf.co/someone/River-GGUF:q8_0")).wanted).toBe("River-Q8_0.gguf");
    expect(server.sentTo("/api/pull")).toEqual([]);
  });

  test.each([
    [{ license: "other", license_name: "river-licence", license_link: "https://example.com/l" }, "river-licence", "https://example.com/l"],
    [{ license: "other", license_name: "x", license_link: "LICENSE" }, "x", "https://huggingface.co/someone/River-GGUF/blob/main/LICENSE"],
    [{ license: "mit", license_link: "javascript:alert(1)" }, "mit", "https://huggingface.co/someone/River-GGUF"],
    [undefined, "not stated by its maker", "https://huggingface.co/someone/River-GGUF"],
  ])("a licence of its own: %j", async (cardData, licence, licenceUrl) => {
    server.handlers["/api/models/someone/River-GGUF"] = () => page([["River-Q8_0.gguf", GB]], { cardData });
    expect(await lookUp("hf.co/someone/River-GGUF")).toMatchObject({ licence, licenceUrl });
  });

  test.each([
    ["needs permission", page([["a-Q4_0.gguf", GB]], { gated: "manual" }), "only to people who ask for permission"],
    ["split into parts", page([["big/R-Q4_0-00001-of-00002.gguf", GB], ["big/R-Q4_0-00002-of-00002.gguf", GB]]), "split into parts"],
    ["many parts", page(Array.from({ length: 33 }, (_, i): [string, number] => [`R-BF16-${String(i + 1).padStart(5, "0")}-of-00033.gguf`, 46 * GB]), { gguf: { total: 753e9 } }), "split into parts"],
    ["parts next to a small patch", page([["R-patch-all.gguf", 3.56 * GB], ...[1, 2, 3, 4].map((i): [string, number] => [`R-Q4_0-0000${i}-of-00004.gguf`, 40 * GB])], { gguf: { total: 3e9 } }), "split into parts"],
    ["a search model", page([["embed-Q8_0.gguf", GB]], { pipeline_tag: "sentence-similarity" }), "is not a chat model"],
    ["a video model", page([["film-Q8_0.gguf", GB]], { pipeline_tag: "image-to-video" }), "is not a chat model"],
    ["only lookup tables", page([["River-PLE-Q4.gguf", 11 * GB], ["River-PLE-Q8_0.gguf", 21 * GB]], { gguf: { total: 20e9 } }), "not a whole model"],
    ["only add-ons", page([["River-35B-A3B-Agent-LoRA-F16.gguf", 0.11 * GB], ["River-35B-A3B-Agent-v2-LoRA-F16.gguf", 0.03 * GB]], { gguf: { total: 22e6 } }), "not a whole model"],
    ["wrong file type", page([["model.safetensors", GB], ["mtp.safetensors", GB]]), "needs the file type GGUF"],
  ])("says it cannot be added: %s", async (_, answer, why) => {
    server.handlers["/api/models/a/b"] = () => answer;
    expect(await problem(lookUp("hf.co/a/b"))).toContain(why);
  });

  test("files that only help a model are not offered as if they were one (names and sizes copied from real pages)", async () => {
    const helpers: [string, number][] = [
      ["imatrix.gguf", 0.09], ["imatrix_unsloth.gguf", 0.01], ["MTP/mtp-River-27B-Q4_0.gguf", 1.37], ["mtp-River-27B-BF16.gguf", 5.95], ["dflash-River-27B-BF16.gguf", 3.86], ["dspark/dspark-River-BF16.gguf", 3],
      ["eagle3-river-20b-Q8_0.gguf", 3], ["River-mmproj-Q8_0.gguf", 3], ["River-27B-draft-Q4_0.gguf", 1.68], ["River-27B-LoRA.gguf", 0.07], ["River-Vision-Encoder.gguf", 0.93],
      ["engram/River-27B-engram-IQ4_NL.gguf", 11.5], ["River-27B-ngram-Q8_0.gguf", 21.8], ["River-PLE-Q4.gguf", 11.5], ["dflash2/River-Dflash2-BF16.gguf", 4], ["River-27B-draft-Q8_0.gguf", 6],
      ["ple/ple-River-27B-Q4_0.gguf", 11.5], ["no-ple/River-27B-Q6_K-no-ple.gguf", 18], ["River-27B-TQ1_0-noPLE.gguf", 18], ["River-27B-Q5_0-engram.gguf", 14],
      ["River-27B-LoRA-F16.gguf", 0.11], ["River-27B-lora-r320-v2-BF16.gguf", 2.6],
    ];
    const models: [string, number][] = [["River-27B-UD-IQ1_S.gguf", 6.19], ["River-27B-MTP-Q4_K_M.gguf", 16], ["River-27B-Purple-Draftsman-Q4_0.gguf", 16.1], ["engram-8B-A1B.Q4_K_M.gguf", 16.2], ["SQL_river_lora_model-Q4_K_M.gguf", 16.3], ["river_chat_lora.f16.gguf", 16.35], ["River-8B-LoRA-f16.gguf", 16.36], ["River-27B-Q4_K_M-engram_Q8.gguf", 16.4], ["River-4B-ngram-lambda06-v2.Q8_0.gguf", 16.5], ["River-27B-MTP-DFlash-Q4_K_M.gguf", 16.6], ["river-v0.1-draft.i1-Q4_K_M.gguf", 16.7], ["with-draft-table/River-Q4_K_M.gguf", 16.8], ["River-27B-chat-v2-imatrix.gguf", 17], ["River-27B-Q8_0.gguf", 29]];
    server.handlers["/api/models/a/b"] = () => page([...helpers, ...models].map(([f, size]) => [f, size * GB]), { gguf: { total: 27.3e9 } });
    expect((await lookUp("hf.co/a/b")).files.map((f) => f.file)).toEqual(models.map(([f]) => f));
    // A page whose own number is about some helper: then the biggest model on it gives the helpers away. (Sizes of a real DeepSeek page.)
    const huge: [string, number][] = [["River-Vision.gguf", 0.97 * GB], ["lora/River-LoRA-r2-F16.gguf", 0.46 * GB], ["patch-all/River-patch-all-5.gguf", 3.66 * GB], ["River-DSpark-support.gguf", 8.5 * GB], ["River-IQ2_XXS.gguf", 110 * GB]];
    server.handlers["/api/models/a/b"] = () => page([...huge, ["River-Q8_0-00001-of-00002.gguf", 250 * GB], ["River-Q8_0-00002-of-00002.gguf", 250 * GB]], { gguf: { total: 1e8 } });
    expect((await lookUp("hf.co/a/b")).files.map((f) => f.file)).toEqual(["River-IQ2_XXS.gguf"]);
    server.handlers["/api/models/a/b"] = () => page([["token-embd-bf16.gguf", 1.27 * GB], ["River-Q4_0.gguf", 5.99 * GB]], { gguf: { total: 51e9 } });
    expect((await lookUp("hf.co/a/b")).files.map((f) => f.file)).toEqual(["River-Q4_0.gguf"]);
    // Small and big models on one page: the small ones are whole models too, but a small helper of the big one is not.
    server.handlers["/api/models/a/b"] = () => page([["River-0.8B-Q4_0.gguf", 0.5 * GB], ["2B/River-Q4_0.gguf", 1.3 * GB], ["River-E4B-Q4_0.gguf", 2.4 * GB], ["River-122B-Vision.gguf", 0.9 * GB], ["River-122B-Q4_0.gguf", 70 * GB]], { gguf: { total: 122e9 } });
    expect((await lookUp("hf.co/a/b")).files.map((f) => f.file)).toEqual(["River-0.8B-Q4_0.gguf", "2B/River-Q4_0.gguf", "River-E4B-Q4_0.gguf", "River-122B-Q4_0.gguf"]);
    // The smallest and the largest size of one model are never mistaken for helper and model.
    server.handlers["/api/models/a/b"] = () => page([["River-IQ1_S.gguf", 1.8 * GB], ["River-F32.gguf", 36 * GB]]);
    expect((await lookUp("hf.co/a/b")).files).toHaveLength(2);
    server.handlers["/api/models/a/b"] = () => page([["mtp-River-Q4_0.gguf", GB], ["River-Q4_K_M-00001-of-00002.gguf", 1e6], ["River-Q4_K_M-00002-of-00002.gguf", 30 * GB]], { gguf: { total: 55e9 } });
    expect(await problem(lookUp("hf.co/a/b"))).toContain("split into parts");
  });

  test("unknown or private, and Hugging Face out of reach", async () => {
    server.handlers["/api/models/a/b"] = (_, res) => { res.statusCode = 401; return { error: "Invalid username or password." }; };
    expect(await problem(lookUp("hf.co/a/b"))).toContain("no public model called a/b");
    process.env.FORTLET_PRETEND_HUGGING_FACE = NOWHERE;
    expect(await problem(lookUp("hf.co/a/b"))).toContain("could not be reached");
  });

  test("the size counts everything Ollama will fetch, and the name is checked against the file that was chosen", async () => {
    expect(await checkFile("someone/River-GGUF", "River-Q4_K_M.gguf")).toMatchObject({ name: "hf.co/someone/River-GGUF:Q4_K_M", size: 1.5 * GB + 100, installed: false, enoughDisk: true });
    // Here Q8_0 is the name of some other file, so the file's own name is used.
    server.handlers["/v2/someone/River-GGUF/manifests/Q8_0"] = () => manifest(7 * GB);
    server.handlers["/v2/someone/River-GGUF/manifests/River-Q8_0.gguf"] = () => manifest(2 * GB);
    expect((await checkFile("someone/River-GGUF", "River-Q8_0.gguf")).name).toBe("hf.co/someone/River-GGUF:River-Q8_0.gguf");
    delete server.handlers["/v2/someone/River-GGUF/manifests/River-Q8_0.gguf"];
    expect(await problem(checkFile("someone/River-GGUF", "River-Q8_0.gguf"))).toContain("does not offer this file");
    expect(await problem(checkFile("someone/River-GGUF", "made-up.gguf"))).toContain("not there any more");
  });

  test("two files of one size and one size name: both are named in full, and only the one that was chosen is fetched", async () => {
    const model = (sha256: string) => ({ layers: [{ mediaType: "application/vnd.ollama.image.model", size: GB, digest: `sha256:${sha256}` }] });
    Object.assign(server.handlers, {
      "/api/models/a/b": () => ({ gated: false, siblings: [{ rfilename: "step-1-Q8_0.gguf", size: GB, lfs: { sha256: "one" } }, { rfilename: "step-2-Q8_0.gguf", size: GB, lfs: { sha256: "two" } }] }),
      "/v2/a/b/manifests/Q8_0": () => model("one"), "/v2/a/b/manifests/step-2-Q8_0.gguf": () => model("two"),
    });
    expect((await lookUp("hf.co/a/b")).files.map((f) => f.label)).toEqual(["step-1-Q8_0.gguf", "step-2-Q8_0.gguf"]);
    expect((await checkFile("a/b", "step-1-Q8_0.gguf")).name).toBe("hf.co/a/b:Q8_0");
    expect((await checkFile("a/b", "step-2-Q8_0.gguf")).name).toBe("hf.co/a/b:step-2-Q8_0.gguf");
  });

  test("the part of a stopped download that is still on the disk needs no room again", async () => {
    const { free, name } = await checkFile("someone/River-GGUF", "River-Q4_K_M.gguf");
    server.handlers["/v2/someone/River-GGUF/manifests/Q4_K_M"] = () => manifest(GB, free);
    const enough = async (last: string, received: number) => (await checkFile("someone/River-GGUF", "River-Q4_K_M.gguf", { name: last, size: free, received, state: "stopped" })).enoughDisk;
    expect([await enough(name, 0), await enough(name, 6 * GB), await enough("another", 6 * GB)]).toEqual([false, true, false]);
  });

  test("the memory estimate, on this kind of Mac and on a small one", () => {
    const [big, small] = [36 * 1024 ** 3, 8 * 1024 ** 3];
    expect([5.2, 18.2, 20.2, 23, 60].map((size) => memoryFit(size * GB, big))).toEqual(["fits", "tight", "tight", "too big", "too big"]); // a fifth on top of the file called the 18.2 GB one a fit
    expect([1, 4.7, 8].map((size) => memoryFit(size * GB, small))).toEqual(["fits", "tight", "too big"]);
  });
});

describe("too big for this Mac's memory", () => {
  afterEach(() => { mac.memory = 0; });
  test("is said with numbers, and the download is allowed all the same", async () => {
    mac.memory = 4 * 1024 ** 3;
    server.handlers["/v2/someone/River-GGUF/manifests/Q4_K_M"] = () => manifest(GB, 5 * GB);
    const ready = await checkFile("someone/River-GGUF", "River-Q4_K_M.gguf");
    expect(ready).toMatchObject({ memory: "too big", has: mac.memory, enoughDisk: true });
    expect(ready.needs).toBeGreaterThan(ready.has);
    expect(ready.needs).toBeGreaterThan(ready.size + 5e8); // the file alone is not all it needs
    server.handlers["/api/pull"] = (_, res) => { lines(res, { status: "success" }); res.end(); };
    expect(await downloadModel("someone/River-GGUF", "River-Q4_K_M.gguf", ready.size, ready.sha256)).toMatchObject({ value: { size: ready.size } });
    await until(() => downloadProgress()?.state === "finished");
    expect(server.sentTo("/api/pull")).toHaveLength(1);
  });
});

describe("the search", () => {
  const entry = (id: string, files: string[], more: object = {}) => ({ id, downloads: 1200, gated: false, pipeline_tag: "text-generation", cardData: { license: "mit" }, siblings: files.map((rfilename) => ({ rfilename })), gguf: { total: 8e9 }, ...more });
  test("finds what can chat, and says why a model cannot be downloaded instead of hiding it", async () => {
    server.handlers["/api/models"] = () => [
      entry("a/River-GGUF", ["River-Q4_K_M.gguf"]), entry("b/Giant-GGUF", ["Giant-Q2_K.gguf"], { gguf: { total: 5e12 }, cardData: { license: "other", license_name: "giant" } }),
      entry("c/Split-GGUF", ["mtp-Split-Q4_0.gguf", "Split-Q4_0-00001-of-00002.gguf", "Split-Q4_0-00002-of-00002.gguf"]), entry("d/Closed-GGUF", ["Closed-Q4_0.gguf"], { gated: "manual" }),
      entry("e/Pictures-GGUF", ["Pictures-Q4_0.gguf"], { pipeline_tag: "text-to-image" }), entry("f/Only-helpers", ["mmproj-x.gguf", "README.md"]), entry("g/Bare", ["Bare-Q4_0.gguf"], { gguf: undefined, cardData: undefined, pipeline_tag: undefined, downloads: undefined }),
    ];
    const { results } = await searchModels("  river & lake#1 ");
    expect(results).toEqual([
      { repo: "a/River-GGUF", licence: "mit", downloads: 1200, tooBig: false, problem: undefined }, { repo: "b/Giant-GGUF", licence: "giant", downloads: 1200, tooBig: true, problem: undefined },
      { repo: "c/Split-GGUF", licence: "mit", downloads: 1200, tooBig: false, problem: expect.stringMatching(/^It is split into parts/) }, { repo: "d/Closed-GGUF", licence: "mit", downloads: 1200, tooBig: false, problem: expect.stringMatching(/^Its maker gives it only to people who ask/) },
      { repo: "g/Bare", licence: "not stated by its maker", downloads: undefined, tooBig: false, problem: undefined },
    ]);
    const asked = new URL(server.seen[0].path, "http://x").searchParams;
    expect([asked.get("search"), asked.get("filter"), asked.get("sort")]).toEqual(["river & lake#1", "gguf", "downloads"]);
    expect(asked.getAll("expand[]").sort()).toEqual(["cardData", "downloads", "gated", "gguf", "pipeline_tag", "siblings"]); // without one of these, Hugging Face leaves it out
    expect(server.seen[0].headers.authorization).toBeUndefined();
    expect((await searchModels("ollama gemma")).results).toHaveLength(5); // a name, not a command
  });

  test("only what cannot be downloaded at all is called that, and too big means even in its smallest size", async () => {
    mac.memory = 36 * 1024 ** 3;
    server.handlers["/api/models"] = () => [
      entry("a/Mixed", ["R-Q4_0.gguf", "R-BF16-00001-of-00002.gguf", "R-BF16-00002-of-00002.gguf"], { gguf: { total: 27e9 } }), // only its biggest size is split
      entry("b/Asks-first", ["R-Q4_0.gguf"], { gated: "auto" }), entry("c/Huge", ["R-Q2_K.gguf"], { gguf: { total: 284e9 } }),
      entry("d/Split-and-helpers", ["R-DSpark.gguf", "lora/R-LoRA.gguf", "R-drafter-Q4_K_M.gguf", "refusal-directions/R-refusal-direction.gguf", "ngram/R-ngram-BF16.gguf", "R-Q4_0-00001-of-00002.gguf", "R-Q4_0-00002-of-00002.gguf"]),
      entry("f/Split-and-a-leftover", ["River4-imatrix.gguf", "R-Q4_0-00001-of-00002.gguf", "R-Q4_0-00002-of-00002.gguf"]), entry("g/Whole-next-to-split", ["R-IQ2_XXS-imatrix.gguf", "R-Q4_0-00001-of-00002.gguf", "R-Q4_0-00002-of-00002.gguf"]),
      entry("e/Split-with-such-a-name", ["R-DSpark-Q2_K-00001-of-00002.gguf", "R-DSpark-Q2_K-00002-of-00002.gguf"]),
      entry("h/Only-a-leftover", ["R-imatrix.gguf"]), // no model at all, so nothing is split either
    ];
    const { results } = await searchModels("river").finally(() => { mac.memory = 0; });
    expect(results.map((r) => [r.tooBig, r.problem?.split(/[ ,]/).slice(0, 4).join(" ")])).toEqual([[false, undefined], [false, "Its maker gives it"], [true, undefined], [false, "It is split into"], [false, "It is split into"], [false, undefined], [false, "It is split into"], [false, undefined]]);
  });

  test.each(["hf.co/someone/River-GGUF", "huggingface.co/someone/River-GGUF", "www.huggingface.co/someone/River-GGUF", "ollama run hf.co/someone/River-GGUF:Q8_0", "ollama pull hf.co/someone/River-GGUF", "  https://huggingface.co/someone/River-GGUF"])("a link, not a name to search for: %s", async (link) => {
    expect((await searchModels(link)).results.map((r) => r.repo)).toEqual(["someone/River-GGUF"]);
    expect(server.sentTo("/api/models")).toEqual([]);
  });

  test("a pasted link gives that one model, and twenty are enough", async () => {
    expect(await searchModels("https://huggingface.co/someone/River-GGUF/blob/main/River-Q8_0.gguf")).toEqual({ results: [{ repo: "someone/River-GGUF", licence: "apache-2.0", tooBig: false }], wanted: "River-Q8_0.gguf" });
    expect(await problem(searchModels("https://example.com/a/b"))).toContain("not a Hugging Face link");
    server.handlers["/api/models"] = () => Array.from({ length: 50 }, (_, i) => entry(`a/River-${i}`, ["River-Q4_0.gguf"]));
    expect((await searchModels("river")).results).toHaveLength(20);
  });

  test("Hugging Face in trouble", async () => {
    server.handlers["/api/models"] = (_, res) => { res.statusCode = 500; res.end("<html>"); };
    expect(await problem(searchModels("river"))).toContain("Hugging Face had a problem");
    process.env.FORTLET_PRETEND_HUGGING_FACE = NOWHERE;
    expect(await problem(searchModels("river"))).toContain("could not be reached");
  });

  test("the recommended list: smallest first, every one a different model, and each a link Fortlet can read", () => {
    expect(RECOMMENDED.map((m) => m.size)).toEqual(RECOMMENDED.map((m) => m.size).sort((a, b) => a - b));
    expect(new Set(RECOMMENDED.map((m) => m.repo)).size).toBe(RECOMMENDED.length);
    for (const m of RECOMMENDED) expect(readLink(`https://huggingface.co/${m.repo}/blob/main/${m.file}`)).toEqual({ repo: m.repo, wanted: m.file });
  });
});

describe("the download", () => {
  const start = () => startDownload("someone/River-GGUF", "River-Q4_K_M.gguf");

  test("Ollama fetches exactly that file, and the progress adds up over its parts", async () => {
    let carryOn = () => {};
    server.handlers["/api/pull"] = async (_, res) => {
      lines(res, { status: "pulling manifest" }, { status: "pulling a", digest: "a", total: GB, completed: GB }, { status: "pulling b", digest: "b", total: GB / 2, completed: GB / 4 });
      await new Promise<void>((r) => (carryOn = r));
      lines(res, { status: "verifying sha256 digest" }, { status: "success" });
      res.end();
    };
    await start();
    await until(() => downloadProgress()!.received === 1.25 * GB);
    expect(downloadProgress()).toMatchObject({ name: "hf.co/someone/River-GGUF:Q4_K_M", size: 1.5 * GB + 100, state: "downloading" });
    expect(await problem(start())).toContain("still downloading");
    carryOn();
    await until(() => downloadProgress()!.state === "finished");
    expect(server.sentTo("/api/pull").map((s) => s.body)).toEqual([{ model: "hf.co/someone/River-GGUF:Q4_K_M", stream: true }]);
  });

  test("a stopped or failed download may go on when only the rest still fits, again and again", async () => {
    const { free, name } = await checkFile("someone/River-GGUF", "River-Q4_K_M.gguf");
    server.handlers["/v2/someone/River-GGUF/manifests/Q4_K_M"] = () => manifest(GB, free);
    server.handlers["/api/pull"] = (_, res) => { lines(res, { status: "pulling manifest" }, { error: "no luck" }); res.end(); };
    for (const state of ["stopped", "failed"] as const) {
      (globalThis as { __fortletDownload?: unknown }).__fortletDownload = { shown: { name, size: free, received: 6 * GB, state }, abort: new AbortController() };
      for (const tries of [1, 2]) { // each ends before Ollama says how much is there
        await start();
        await until(() => downloadProgress()!.state === "failed");
        expect([tries, downloadProgress()!.received]).toEqual([tries, 6 * GB]);
      }
    }
    expect(server.sentTo("/api/pull")).toHaveLength(4);
  });

  test("a file that was replaced since it was shown is not downloaded", async () => {
    expect(await downloadModel("someone/River-GGUF", "River-Q4_K_M.gguf", GB)).toEqual({ error: expect.stringContaining("changed since you looked") });
    expect(await downloadModel("someone/River-GGUF", "River-Q4_K_M.gguf", 1.5 * GB + 100, "another file of the same size")).toEqual({ error: expect.stringContaining("changed since you looked") });
    expect([server.sentTo("/api/pull"), downloadProgress()]).toEqual([[], null]);
  });

  test("Cancel hangs up, which is what stops Ollama", async () => {
    server.handlers["/api/pull"] = (_, res) => { lines(res, { digest: "a", completed: 5 }); };
    await start();
    await until(() => downloadProgress()!.received === 5);
    stopDownload();
    await until(() => downloadProgress()!.state === "stopped" && server.sentTo("/api/pull")[0].hungUp);
  });

  test.each([
    [[{ digest: "a", completed: 5 }, { error: "\u0001\ufffd /Users/someone/x" }], "could not finish"],
    [[{ error: "write /Users/someone/.ollama: no space left on device" }], "disk is full"],
    [[{ digest: "a", completed: 5 }], "broke off"],
  ])("a failure inside an ordinary reply is noticed, in plain words: %j", async (parts, why) => {
    server.handlers["/api/pull"] = (_, res) => { lines(res, ...parts); res.end(); };
    await start();
    await until(() => downloadProgress()!.state === "failed");
    expect(downloadProgress()!.error).toContain(why);
    expect(downloadProgress()!.error).not.toContain("/Users/");
  });

  test("not started: already here, not enough disk space, or Ollama is off", async () => {
    server.handlers["/api/tags"] = () => ({ models: [{ name: "hf.co/someone/River-GGUF:Q4_K_M", capabilities: ["completion"] }] });
    expect(await problem(start())).toContain("already on this Mac"); // downloading it again would replace it
    server.handlers["/api/tags"] = () => ({ models: [] });
    server.handlers["/v2/someone/River-GGUF/manifests/Q4_K_M"] = () => manifest(GB, 9e15);
    expect(await problem(start())).toContain("not enough free disk space");
    process.env.OLLAMA_URL = NOWHERE;
    expect(await problem(start())).toMatch(/^Ollama is not/);
    expect(server.sentTo("/api/pull")).toEqual([]);
    expect(downloadProgress()).toBeNull();
  });
});

test("the download is shown and cancelled over its own address, so it never waits behind a search", async () => {
  expect(await showDownload().json()).toBeNull();
  server.handlers["/api/pull"] = (_, res) => { lines(res, { status: "pulling", digest: "a", total: GB, completed: GB / 2 }); };
  await startDownload("someone/River-GGUF", "River-Q4_K_M.gguf");
  await until(() => downloadProgress()!.received > 0);
  expect(await showDownload().json()).toMatchObject({ name: "hf.co/someone/River-GGUF:Q4_K_M", state: "downloading", received: GB / 2 });
  expect(cancelDownload().status).toBe(204);
  await until(() => downloadProgress()!.state === "stopped");
  expect(cancelDownload().status).toBe(204); // pressed twice
});

test("a model is found under the spelling Ollama keeps, whatever the capital letters of its page", async () => {
  server.handlers["/api/tags"] = () => ({ models: [{ name: "hf.co/someone/river-gguf:Q4_K_M", size: GB, capabilities: ["completion"] }] });
  expect(await saveOpenModel("mac", "hf.co/someone/River-GGUF:Q4_K_M")).toMatchObject({ ok: true, text: expect.stringContaining("hf.co/someone/river-gguf:Q4_K_M") });
  expect(getSetting("open_model_mac")).toBe("hf.co/someone/river-gguf:Q4_K_M");
  expect(await saveOpenModel("mac", "hf.co/someone/River-GGUF:Q8_0")).toMatchObject({ ok: false });
  await saveOpenModel("off", "");
});

test("a model that came from Hugging Face works without contacting Hugging Face again", async () => {
  const name = "hf.co/someone/River-GGUF:Q4_K_M";
  server.handlers["/api/tags"] = () => ({ models: [{ name, capabilities: ["completion"] }] });
  setSetting("open_place", "mac");
  setSetting("open_model_mac", name);
  const asked = vi.spyOn(globalThis, "fetch");
  process.env.FORTLET_PRETEND_HUGGING_FACE = "http://127.0.0.1:2";
  expect(await askOpen(request("open", "text_job"))).toMatchObject({ ok: true, model: name });
  expect(asked.mock.calls.map(([url]) => String(url).replace(server.url, ""))).toEqual(["/api/tags", "/api/show", "/api/chat"]);
  asked.mockRestore();
  setSetting("open_place", "off");
});
