// Runs before every test file. Each file gets a throwaway data folder and its own copy of the stand-in CLIs,
// so tests never touch the real database, the real logins, or each other.
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

// Inside the project's own (never committed) data folder, so tests leave next to nothing anywhere else on this Mac. The fence test starts Claude's own program,
// and that one adds a harmless line to the list of files that Git ignores everywhere (~/.config/git/ignore), and may leave a few empty folders in the home folder.
mkdirSync(join(process.cwd(), "data"), { recursive: true });
const root = mkdtempSync(join(process.cwd(), "data", "test-run-"));
process.env.FORTLET_DATA_DIR = join(root, "data");
process.env.FORTLET_TEST_CLIS = join(root, "clis");
cpSync(join(process.cwd(), "tests", "fake-clis"), process.env.FORTLET_TEST_CLIS, { recursive: true });
// The stand-ins come first on PATH, so "codex", "agy" and "grok" never reach the real tools.
process.env.PATH = `${process.env.FORTLET_TEST_CLIS}:${process.env.PATH}`;
for (const key of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "XAI_API_KEY", "GEMINI_API_KEY", "HF_TOKEN"]) delete process.env[key];
// Never the real Ollama: nothing answers at this address. Tests that need one start a pretend Ollama and point this at it.
process.env.OLLAMA_URL = "http://127.0.0.1:2";
process.env.FORTLET_PRETEND_HUGGING_FACE = "http://127.0.0.1:2"; // nor the real Hugging Face

process.env.ANTHROPIC_API_KEY = "pretend-key"; // Fortlet does nothing without one. The real Claude would refuse it.

// Practice projects. Not in the data folder: Fortlet refuses a project inside its own folder.
process.env.FORTLET_PROJECTS_DIR = mkdtempSync(join(tmpdir(), "fortlet-test-projects-"));

afterAll(() => { for (const folder of [root, process.env.FORTLET_PROJECTS_DIR!]) rmSync(folder, { recursive: true, force: true }); });
