import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

// The smoke test starts its own copy of the app: its own port, its own empty data folder, and the stand-in CLIs.
// It never touches the app you are using on port 3100, your conversations, or your real logins.
const PORT = 3199;
export const PRETEND_OLLAMA_PORT = 3198;
const here = process.cwd();
export const PRACTICE_PROJECTS = join(tmpdir(), "fortlet-smoke-projects"); // not in here: Fortlet refuses a project inside its own folder

export default defineConfig({
  testDir: "tests/smoke",
  timeout: 60_000,
  workers: 1, // the tests share one copy of the app and its data, so never two at a time
  // Uses the Google Chrome already on this Mac, so nothing is downloaded.
  use: { baseURL: `http://127.0.0.1:${PORT}`, channel: "chrome" },
  webServer: {
    command: `node_modules/.bin/next build && node_modules/.bin/next start -H 127.0.0.1 -p ${PORT}`,
    url: `http://127.0.0.1:${PORT}`,
    timeout: 240_000,
    reuseExistingServer: false,
    env: {
      FORTLET_DATA_DIR: join(here, "data", "smoke-test"),
      FORTLET_PROJECTS_DIR: PRACTICE_PROJECTS,
      // The app reads the real .env.local, so what could reach a real service is blanked here. Nothing answers at this
      // address, except while a test runs a pretend Ollama there.
      HF_TOKEN: "",
      ANTHROPIC_API_KEY: "pretend-key", // only the stand-in below ever gets it
      XAI_API_KEY: "",
      FORTLET_PRETEND_CLAUDE: join(here, "tests", "pretend-claude.mjs"),
      OLLAMA_URL: `http://127.0.0.1:${PRETEND_OLLAMA_PORT}`,
      FORTLET_PRETEND_HUGGING_FACE: `http://127.0.0.1:${PRETEND_OLLAMA_PORT}`,
      PATH: `${join(here, "tests", "fake-clis")}:${process.env.PATH}`,
    },
  },
});
