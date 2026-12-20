// The models the library recommends, smallest first. Every file was checked with Hugging Face on 2026-12-19: one single file, no permission needed, Apache 2.0 licence.
// Where the maker does not offer a file for Ollama, it is a copy by ggml-org or unsloth, two uploaders many people use.
// tried: it answered in Fortlet on a real Mac. Only set this after doing so.
export interface RecommendedModel { name: string; maker: string; repo: string; file: string; size: number; tried: boolean } // size: the whole download. The page shows the exact one before anything is fetched
export const RECOMMENDED_LICENCE = "Apache 2.0";
export const RECOMMENDED: RecommendedModel[] = [
  { name: "Granite 4.2 3B", maker: "IBM", repo: "ibm-granite/granite-4.2-3b-GGUF", file: "granite-4.2-3b-Q4_K_M.gguf", size: 2.2e9, tried: true },
  { name: "Ministral 3 3B", maker: "Mistral", repo: "mistralai/Ministral-3-3B-Instruct-2512-GGUF", file: "Ministral-3-3B-Instruct-2512-Q4_K_M.gguf", size: 3.0e9, tried: true },
  { name: "Qwen3.5 4B", maker: "Alibaba", repo: "ggml-org/Qwen3.5-4B-GGUF", file: "Qwen3.5-4B-Q4_K_M.gguf", size: 3.4e9, tried: true },
  { name: "Gemma 4 E2B", maker: "Google", repo: "google/gemma-4-E2B-it-qat-q4_0-gguf", file: "gemma-4-E2B_q4_0-it.gguf", size: 4.3e9, tried: true },
  { name: "Ministral 3 8B", maker: "Mistral", repo: "mistralai/Ministral-3-8B-Instruct-2512-GGUF", file: "Ministral-3-8B-Instruct-2512-Q4_K_M.gguf", size: 6.1e9, tried: true },
  { name: "Qwen3.5 9B", maker: "Alibaba", repo: "unsloth/Qwen3.5-9B-GGUF", file: "Qwen3.5-9B-Q4_K_M.gguf", size: 6.6e9, tried: true },
  { name: "Gemma 4 12B", maker: "Google", repo: "google/gemma-4-12B-it-qat-q4_0-gguf", file: "gemma-4-12b-it-qat-q4_0.gguf", size: 7.2e9, tried: true },
  { name: "gpt-oss 20B", maker: "OpenAI", repo: "unsloth/gpt-oss-20b-GGUF", file: "gpt-oss-20b-Q4_K_M.gguf", size: 11.6e9, tried: true },
  { name: "Gemma 4 26B", maker: "Google", repo: "google/gemma-4-26B-A4B-it-qat-q4_0-gguf", file: "gemma-4-26B_q4_0-it.gguf", size: 15.6e9, tried: false },
  { name: "Qwen3.8 27B", maker: "Alibaba", repo: "ggml-org/Qwen3.8-27B-GGUF", file: "Qwen3.8-27B-Q4_K_M.gguf", size: 20.0e9, tried: false },
];
