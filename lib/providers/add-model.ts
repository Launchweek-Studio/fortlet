// Adds a model from Hugging Face to Ollama on this Mac. Looking one up is free and downloads nothing.
// The download itself is done by Ollama, and only after the user pressed Download.
import { statfsSync } from "node:fs";
import { homedir, totalmem } from "node:os";
import { hubUrl } from "./hugging-face";
import { fileSize, installedNames, isCloudName, macLimit, PlainProblem, pullModel } from "./ollama";

// --- the link

const HUGGING_FACE = ["huggingface.co", "www.huggingface.co", "hf.co"];
const NAME = /^[A-Za-z0-9][\w.-]{0,95}$/;
// Reads owner and model from a pasted link, and the file or size it points at, if any. The link itself is never opened.
export function readLink(text: string): { repo: string; wanted?: string } {
  const typed = text.trim().replace(/^ollama\s+(run|pull)\s+/i, "");
  const url = URL.parse(/^[a-z]+:\/\//i.test(typed) ? typed : `https://${typed}`);
  if (!url || !/^https?:$/.test(url.protocol) || !HUGGING_FACE.includes(url.hostname) || url.port || url.username) {
    throw new PlainProblem("That is not a Hugging Face link. It should look like https://huggingface.co/owner/model");
  }
  const [owner = "", last = "", kind, , ...file] = url.pathname.split("/").filter(Boolean).map((part) => { try { return decodeURIComponent(part); } catch { return ""; } });
  if (owner === "datasets" || owner === "spaces") throw new PlainProblem("That link leads to a data set or an app, not to a model.");
  const [model, tag] = last.split(":");
  if (!NAME.test(owner) || !NAME.test(model)) throw new PlainProblem("That link does not name one model. It should look like https://huggingface.co/owner/model");
  return { repo: `${owner}/${model}`, wanted: tag || (kind === "blob" || kind === "resolve" ? file.join("/") : undefined) };
}

async function ask(path: string): Promise<Response> {
  try {
    return await fetch(hubUrl() + path, { cache: "no-store", signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new PlainProblem("Hugging Face could not be reached. Check your internet connection, then try again.");
  }
}

// --- what the model is

export interface ModelFile { file: string; label: string; size: number; sha256?: string } // sha256: the fingerprint of exactly this file
export interface FoundModel { repo: string; owner: string; page: string; licence: string; licenceUrl: string; files: ModelFile[]; wanted?: string }
interface HubModel {
  id?: string; downloads?: number; gated?: boolean | string; cardData?: { license?: string | string[]; license_name?: string; license_link?: string } | null;
  pipeline_tag?: string; siblings?: { rfilename: string; size?: number; lfs?: { sha256?: string } }[]; gguf?: { total?: number }; // total: how many numbers the model is made of
}

const NO_CHAT = /^(sentence-similarity|feature-extraction|text-ranking|text-classification|automatic-speech-recognition|fill-mask|.+-to-(speech|audio|image|video|3d))$/; // what a model is for, in Hugging Face's words
const PART = /-\d{5}-of-\d{5}\.gguf$/i; // one model split over several files, which Ollama cannot download
// Files that only help: they let a model see pictures or write faster, or are left over from making it. Alone they cannot answer.
// Where a word stands matters: "engram-8B", "x-MTP-Q4_K_M" and "x_lora_model" are real models.
const HELPERS = [
  /mmproj|(^|\/)(imatrix|mtp|eagle3|ple)[-_.]|(^|[-_./])((?<!mtp[-_])dflash\d*|dspark|(?<!v\d+\.\d+-)draft(?!-table)|drafter)[-_.]/i, // "x-MTP-DFlash", "x-v0.1-draft" and "with-draft-table/x" are whole models
  /[-_.](engram|ngram|ple|lora|patch|refusal-direction)\.gguf$/i,
  /(^|[-_./])no-?ple[-_.]/i, // a model without its lookup table
  /(?<!q\d\w*)[-_.](engram|ngram|ple)[-_.](i?q|[bmx]*fp?)\d/i, // such a table in some size. But "x-Q4_K_M-engram_Q8" is a whole model, with its table in another size.
];
const isHelper = (file: string) => HELPERS.some((h) => h.test(file));
// What a file could weigh at the very least, going by a size in its own name, such as 4B: some pages hold small and big models side by side.
const leastByName = (file: string) => Math.min(...[...file.matchAll(/(?:^|[-_./])E?(\d+(?:\.\d+)?)B(?=[-_./])/gi)].map((m) => Number(m[1]) * 1e8)); // Infinity when it names none
// The files that could be the model itself.
function modelFiles(m: HubModel) {
  const files = (m.siblings ?? []).filter((s) => /\.gguf$/i.test(s.rfilename) && (PART.test(s.rfilename) || !isHelper(s.rfilename))); // helpers never come in parts
  // Other helpers have other names, but they are tiny. No model fits in less than about one bit for each of its numbers, and the sizes of one model are never 25 times apart.
  const whole = new Map<string, number>(); // the parts of a split model count together
  for (const { rfilename, size = 0 } of files) { const name = rfilename.replace(PART, ""); whole.set(name, (whole.get(name) ?? 0) + size); }
  const smallest = Math.max((m.gguf?.total ?? 0) / 10, Math.max(0, ...whole.values()) / 25);
  return files.filter(({ rfilename: f, size }) => {
    if (PART.test(f) || !size) return true;
    const own = leastByName(f);
    // "x-35B-LoRA-F16" can be a whole model or a tiny add-on to one, and for an add-on the page's own number says nothing.
    return size >= (/[-_.]lora[-_.]/i.test(f) && own < Infinity ? own : Math.min(smallest, own));
  });
}
// For the search, which gets no sizes: next to a split model there is often one leftover file that only looks like a model.
const onlyParts = (files: { rfilename: string }[]) => files.some((s) => PART.test(s.rfilename)) && files.every((s) => PART.test(s.rfilename) || (/imatrix\.gguf$/i.test(s.rfilename) && !/q\d/i.test(s.rfilename)));
const licenceOf = (card: HubModel["cardData"]) => { const licence = [card?.license].flat()[0]; return (licence === "other" ? card?.license_name : licence) || "not stated by its maker"; };
// The size's short name inside a file name, such as Q4_K_M. Smaller numbers are smaller and less precise.
const sizeName = (file: string) => /(?:^|[-._/])((?:UD-)?(?:I?Q\d\w*|BF16|F16|F32))\.gguf$/i.exec(file)?.[1];

export async function lookUp(link: string): Promise<FoundModel> {
  const { repo, wanted } = readLink(link);
  const res = await ask(`/api/models/${repo}?blobs=true`);
  if (res.status === 401 || res.status === 404) throw new PlainProblem(`Hugging Face has no public model called ${repo}. It may be private, or the link may have a typing mistake.`);
  if (!res.ok) throw new PlainProblem("Hugging Face had a problem. Try again in a minute.");
  const model = (await res.json()) as HubModel;
  const owner = repo.split("/")[0], page = `https://huggingface.co/${repo}`;
  if (model.gated) throw new PlainProblem(`${owner} gives out ${repo} only to people who ask for permission on Hugging Face, so Ollama cannot download it. Look for another copy of the model that has no such step.`);

  if (NO_CHAT.test(model.pipeline_tag ?? "")) throw new PlainProblem(`${repo} is not a chat model (Hugging Face lists it as "${model.pipeline_tag}"), so it cannot join the team. Look for one that writes text.`);

  const all = modelFiles(model);
  const files = all.filter((s) => !PART.test(s.rfilename) && s.size)
    .map((s) => ({ file: s.rfilename, label: sizeName(s.rfilename) ?? s.rfilename, size: s.size!, sha256: s.lfs?.sha256 })).sort((a, b) => a.size - b.size);
  // Two files can carry the same size name. Then only the whole file name tells them apart.
  const twice = new Set(files.map((f) => f.label).filter((label, i, labels) => labels.indexOf(label) !== i));
  for (const f of files) if (twice.has(f.label)) f.label = f.file;
  if (!all.length && model.siblings?.some((s) => /\.gguf$/i.test(s.rfilename))) throw new PlainProblem(`${repo} seems to hold only parts that go with a model, such as lookup tables, and not a whole model. Look for another copy.`);
  if (!all.length) throw new PlainProblem(`${repo} is not in a form Ollama can download. It needs the file type GGUF: look for a copy with "GGUF" in its name.`);
  if (!files.length) throw new PlainProblem(`${repo} is split into parts, and Ollama cannot download models like that. Look for a copy that is one single file.`);

  const link_ = model.cardData?.license_link ?? "";
  return {
    repo, owner, page, files,
    licence: licenceOf(model.cardData),
    // Only web addresses become links. A bare file name is a file next to the model.
    licenceUrl: /^https:\/\//.test(link_) ? link_ : /^[\w.-]+$/.test(link_) ? `${page}/blob/main/${link_}` : page,
    wanted: wanted && files.find((f) => f.file === wanted || f.label.toLowerCase() === wanted.toLowerCase() || f.file.endsWith(`/${wanted}`))?.file,
  };
}

// --- the search

export interface SearchResult { repo: string; licence: string; downloads?: number; tooBig: boolean; problem?: string }
const IS_LINK = /^(ollama\s+(run|pull)\s|[a-z]+:\/\/|(www\.)?huggingface\.co\/|hf\.co\/)/i;
// Finds models by name on Hugging Face, most downloaded first. A pasted link gives that one model, and the file it points at.
export async function searchModels(text: string): Promise<{ results: SearchResult[]; wanted?: string }> {
  if (IS_LINK.test(text.trim())) {
    const { repo, licence, wanted } = await lookUp(text);
    return { results: [{ repo, licence, tooBig: false }], wanted };
  }
  const query = new URLSearchParams({ filter: "gguf", search: text.trim(), sort: "downloads", direction: "-1", limit: "50" });
  for (const part of ["downloads", "gated", "pipeline_tag", "cardData", "siblings", "gguf"]) query.append("expand[]", part);
  const res = await ask(`/api/models?${query}`);
  const found = await res.json().catch(() => null) as HubModel[] | null;
  if (!res.ok || !Array.isArray(found)) throw new PlainProblem("Hugging Face had a problem. Try again in a minute.");
  return {
    results: found.filter((m) => m.id && !NO_CHAT.test(m.pipeline_tag ?? "") && modelFiles(m).length).slice(0, 20).map((m) => ({
      repo: m.id!, licence: licenceOf(m.cardData), downloads: m.downloads,
      tooBig: memoryFit((m.gguf?.total ?? 0) / 8) === "too big", // even the smallest size there could be
      // Shown all the same, with the reason, so nobody keeps looking for it.
      problem: m.gated ? "Its maker gives it only to people who ask for permission on Hugging Face, so Ollama cannot download it."
        : onlyParts(modelFiles(m)) ? "It is split into parts, and Ollama cannot download models like that. Someone else may offer it as one file." : undefined,
    })),
  };
}

// --- whether this file can be added here

export interface ReadyModel { name: string; size: number; sha256?: string; arrived: number; free: number; enoughDisk: boolean; memory: "fits" | "tight" | "too big"; needs: number; has: number; installed: boolean } // needs and has: memory
const SPARE_DISK = 2e9;
// An estimate: the file, the room Ollama sets aside for the longest text this Mac allows, and half a GB, against what a Mac can lend to one program.
// Bigger models need more room per token. Fitted to 18 models and one measurement: qwen3:8b, a 5.2 GB file, took 10.3 GB on a 36 GB Mac.
const memoryNeeded = (size: number, total = totalmem()) => size + macLimit(total) * (120_000 + size * 7e-6) + 5e8;
// Only ever a warning. A model that is too big can still be downloaded.
export function memoryFit(size: number, total = totalmem()): ReadyModel["memory"] {
  const needed = memoryNeeded(size, total);
  return needed <= total * 0.6 ? "fits" : needed <= total * 0.8 ? "tight" : "too big";
}

// Asks Hugging Face what Ollama would get, without downloading it. Only a file that answers here can be downloaded.
export async function checkFile(repo: string, file: string, last = downloadProgress()): Promise<ReadyModel> {
  const found = (await lookUp(`https://huggingface.co/${repo}`)).files.find((f) => f.file === file);
  if (!found) throw new PlainProblem("That file is not there any more. Look the model up again.");
  // The short size name reads better in lists, but some repositories use it for another file. Then the file's own name is used.
  for (const tag of [sizeName(file), file.split("/").at(-1)]) {
    if (!tag || tag.length > 80 || !/^[\w.-]+$/.test(tag)) continue;
    const res = await ask(`/v2/${repo}/manifests/${tag}`);
    if (!res.ok) continue;
    const layers = ((await res.json()) as { layers?: { mediaType: string; size: number; digest?: string }[] }).layers ?? [];
    if (!layers.some((l) => l.mediaType.endsWith(".model") && l.size === found.size && (!found.sha256 || l.digest === `sha256:${found.sha256}`))) continue;
    const name = `hf.co/${repo}:${tag}`, size = layers.reduce((sum, l) => sum + l.size, 0);
    if (isCloudName(name)) continue;
    const disk = statfsSync(homedir()), free = disk.bavail * disk.bsize;
    const here = (await installedNames()).some((n) => n.toLowerCase() === name.toLowerCase());
    const arrived = last?.name === name && (last.state === "stopped" || last.state === "failed") ? last.received : 0; // still on the disk, so it needs no room again
    return { name, size, sha256: found.sha256, arrived, free, enoughDisk: size - arrived + SPARE_DISK <= free, memory: memoryFit(size), needs: memoryNeeded(size), has: totalmem(), installed: here };
  }
  throw new PlainProblem("Hugging Face does not offer this file to Ollama. Choose another size.");
}

// --- the download. It runs on the server, so leaving the Settings page does not stop it.

export interface Download { name: string; size: number; received: number; state: "downloading" | "finished" | "stopped" | "failed"; error?: string }
const g = globalThis as { __fortletDownload?: { shown: Download; abort: AbortController } };
export const downloadProgress = (): Download | null => g.__fortletDownload?.shown ?? null;
export const stopDownload = () => g.__fortletDownload?.abort.abort();

// agreed: what the form said about the file when the button was pressed. It can have been replaced since then.
export async function startDownload(repo: string, file: string, agreed?: Pick<ReadyModel, "size" | "sha256">): Promise<Download> {
  if (g.__fortletDownload?.shown.state === "downloading") throw new PlainProblem("Another model is still downloading. Wait for it, or stop it first.");
  const abort = new AbortController();
  const shown: Download = { name: "", size: 0, received: 0, state: "downloading" };
  const before = g.__fortletDownload;
  g.__fortletDownload = { shown, abort }; // taken before the checks, so a double click cannot start two
  try {
    const ready = await checkFile(repo, file, before?.shown ?? null);
    if (agreed && (ready.size !== agreed.size || ready.sha256 !== agreed.sha256)) throw new PlainProblem("This file has changed since you looked, so nothing was downloaded. Look the model up again.");
    if (ready.installed) throw new PlainProblem(`${ready.name} is already on this Mac.`);
    if (!ready.enoughDisk) throw new PlainProblem(`There is not enough free disk space: the download is ${fileSize(ready.size)} and ${fileSize(ready.free)} is free.`);
    Object.assign(shown, { name: ready.name, size: ready.size, received: ready.arrived });
  } catch (e) {
    g.__fortletDownload = before;
    throw e;
  }
  const parts = new Map<string, number>(); // Ollama counts each file by itself
  void pullModel(shown.name, abort.signal, (digest, completed) => {
    parts.set(digest, completed);
    shown.received = Math.min(shown.size, [...parts.values()].reduce((a, b) => a + b, 0));
  }).then(
    () => { shown.received = shown.size; shown.state = "finished"; },
    (e) => {
      shown.state = abort.signal.aborted ? "stopped" : "failed";
      if (shown.state === "failed") shown.error = e instanceof PlainProblem ? e.message : "The download broke off. Check that Ollama is running and that you are online, then try again. It carries on where it stopped.";
    },
  );
  return shown;
}
