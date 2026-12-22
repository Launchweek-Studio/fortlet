// What ChatGPT, Gemini and Grok may reach on this Mac is decided by how their programs are started. These check every start, with the stand-ins.
// That the real programs keep to it needs a real call with a made-up file.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("@anthropic-ai/claude-agent-sdk", async (real) => ({ ...(await real<object>()), query: async function* () {} })); // the full check also asks Claude

import { dataDir } from "@/lib/data-dir";
import { failure } from "@/lib/providers/artifacts";
import { askChatGPT } from "@/lib/providers/chatgpt";
import { codexProgram, grokProgram } from "@/lib/providers/file-fence";
import { askGemini } from "@/lib/providers/gemini";
import { askGrok, xSearchWorksInCli } from "@/lib/providers/grok";
import { fullChecks } from "@/lib/providers/health";
import { play, request } from "./helpers";

// A pretend home folder, so nothing here reads the real settings of these programs.
const realHome = process.env.HOME, home = dataDir("home");
const put = (path: string, text: string) => { const file = join(home, path); mkdirSync(join(file, ".."), { recursive: true }); writeFileSync(file, text); };
beforeEach(() => { rmSync(home, { recursive: true, force: true }); mkdirSync(home, { recursive: true }); process.env.HOME = home; play("ok"); });
afterAll(() => { process.env.HOME = realHome; });

const startedWith = (cli: string) => readFileSync(join(process.env.FORTLET_TEST_CLIS!, `${cli}-args`), "utf8").trimEnd().split("\n");
const after = (args: string[], flag: string) => args.flatMap((a, i) => (args[i - 1] === flag ? [a] : []));
const folder = (taskId: string) => resolve(dataDir("scratch", taskId));

test.each([["chatgpt", askChatGPT, "text"], ["gemini", askGemini, "long_context"], ["grok", askGrok, "chat"]] as const)("%s: its folder is its own project, not part of Fortlet's", async (who, ask, mode) => {
  const req = request(who, mode);
  await ask(req);
  const root = (cwd: string) => execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8" }).trim();
  expect(root(folder(req.taskId))).toBe(folder(req.taskId));
});

describe("ChatGPT", () => {
  const fence = (args: string[]) => after(args, "-c").find((s) => s.startsWith("permissions.fortlet-folder-only.filesystem="))!;

  test("everything outside its folder is closed, and none of the user's own Codex tools, apps or rules come along", async () => {
    const req = request("chatgpt", "text");
    await askChatGPT(req);
    const args = startedWith("codex");
    expect(args).not.toContain("--sandbox"); // it would switch the fence off
    expect(args).toEqual(expect.arrayContaining(["--ignore-user-config", "--ignore-rules"]));
    expect(after(args, "--disable")).toEqual(["apps", "plugins"]);
    expect(after(args, "--cd")).toEqual([folder(req.taskId)]);
    expect(after(args, "-c")).toEqual([
      'approval_policy="never"', 'shell_environment_policy.inherit="core"', `shell_environment_policy.set={TMPPREFIX="${folder(req.taskId)}/.zsh"}`,
      'default_permissions="fortlet-folder-only"', 'permissions.fortlet-folder-only.extends=":workspace"', fence(args),
    ]);
    for (const path of [":root", ":tmpdir", ":slash_tmp", "/private/var/tmp"]) expect(fence(args)).toContain(`"${path}"="deny"`);
    expect(fence(args)).not.toContain('"write"');
    expect(fence(args)).not.toContain("~"); // nothing in the home folder
  });

  test("only a picture job may see the folder where its image tool saves", async () => {
    await askChatGPT(request("chatgpt", "image"));
    expect(fence(startedWith("codex")).match(/"~[^"]*"="\w+"/g)).toEqual(['"~/.codex/generated_images"="read"', '"~/.codex/skills/.system"="read"']);
  });

  test("the user's usual model is kept, and one picked with @chatgpt:name goes before it", async () => {
    put(".codex/config.toml", 'model = "my-model"\nmodel_reasoning_effort = "high"\nnotify = ["a program"]\n\n[mcp_servers.browser]\ncommand = "secret"\nmodel = "other"\n');
    await askChatGPT(request("chatgpt", "text"));
    expect(after(startedWith("codex"), "-c").slice(0, 3)).toEqual(['model = "my-model"', 'model_reasoning_effort = "high"', 'approval_policy="never"']);
    await askChatGPT(request("chatgpt", "text", { model: "picked" }));
    expect(after(startedWith("codex"), "-c").slice(0, 2)).toEqual(['model_reasoning_effort = "high"', 'approval_policy="never"']);
    expect(after(startedWith("codex"), "--model")).toEqual(["picked"]);
  });
});

const geminiIsFenced = (args: string[], dir: string) => {
  expect(after(args, "--mode")).toEqual(["accept-edits"]);
  expect(args).toEqual(expect.arrayContaining(["--sandbox", "--no-server", "--disable-slash-commands"]));
  expect(after(args, "--add-dir")).toEqual([dir]);
  const settings = JSON.parse(after(args, "--settings")[0]);
  expect(settings).toMatchObject({ toolPermission: "request-review", allowNonWorkspaceAccess: false });
  expect(settings.permissions.allow).toBeUndefined();
  expect(settings.permissions.deny).toEqual(expect.arrayContaining(["command(*)", "mcp(*)", "read_url(*)", "execute_url(*)", `write_file(${dir})`, "read_file(/private/tmp)", "write_file(/private/tmp)", `read_file(${tmpdir()})`, `write_file(${tmpdir()})`]));
};
const grokIsFenced = (args: string[]) => {
  expect(after(args, "--sandbox")).toEqual(["minimal"]);
  expect(after(args, "--disallowed-tools")[0].split(",")).toEqual(expect.arrayContaining(["run_terminal_cmd", "Execute", "write", "search_replace", "read_file", "list_dir", "grep", "glob_tool_call", "CallMcpTool"]));
  expect(after(args, "--deny")[0].split(",")).toEqual(expect.arrayContaining(["Read", "Grep", "Bash", "MCPTool", "WebFetch(domain:127.0.0.1)"]));
  expect(args).toEqual(expect.arrayContaining(["--no-memory", "--no-subagents"]));
};

describe("Gemini", () => {
  test.each(["text", "research", "long_context", "image"])("%s: files in its own folder only, no commands, no connected tools, no server that already runs", async (mode) => {
    const req = request("gemini", mode);
    await askGemini(req);
    geminiIsFenced(startedWith("agy"), folder(req.taskId));
  });

  test("when it tries to open something else its program ends the job: that is said, and half a sentence is not taken for the answer", async () => {
    play("refused");
    for (const o of [{}, { mainAnswer: true }]) {
      const r = await askGemini(request("gemini", "text", o));
      expect(r).toMatchObject({ ok: false, text: "" });
      expect(r.error).toContain("does not let it reach");
    }
    expect(startedWith("agy").join("\n")).toContain("You can open only the files in the current folder.");
  });

  test.each(["fake", "helper"])("a picture is picked up from where its image tool saved it (%s), and from no other conversation", async (conversation) => {
    play("picture");
    put(`.gemini/antigravity-cli/brain/${conversation}/street.png`, "stand-in"); // the stand-in reports its own conversation, "fake", and that of its "helper"
    put(".gemini/antigravity-cli/brain/fake/.user_uploaded/mine.png", "stand-in");
    put(".gemini/antigravity-cli/brain/another/private.png", "stand-in");
    const r = await askGemini(request("gemini", "image"));
    expect(r).toMatchObject({ ok: true });
    expect(r.images).toHaveLength(1);
  });
});

describe("Grok", () => {
  test.each(["chat", "x_search"])("%s: no file tools, no commands, no connected tools, and macOS holds the rest closed", async (mode) => {
    xSearchWorksInCli();
    expect(await askGrok(request("grok", mode))).toMatchObject({ ok: true, path: "plan" });
    grokIsFenced(startedWith("grok"));
  });

  test("is started from its real place when the one on the PATH is a link to it, and never when that is another program", () => {
    expect(grokProgram()).toBe("grok");
    put(".grok/bin/grok", "");
    expect(grokProgram()).toBe("grok"); // the stand-in comes first on the PATH, so the tests never reach the real one
    const path = process.env.PATH;
    mkdirSync(join(home, "links"));
    symlinkSync(join(home, ".grok/bin/grok"), join(home, "links/grok"));
    process.env.PATH = `${join(home, "links")}:${path}`;
    try { expect(grokProgram()).toBe(join(home, ".grok/bin/grok")); } finally { process.env.PATH = path; }
  });

  test("the warning it gives at every start is not shown as the reason it failed", () => {
    const run = { code: 1, stdout: "", timedOut: false, missing: false, quotaHit: false, needsLogin: false, cancelled: false };
    const says = (stderr: string) => failure("grok", "Grok", "", { ...run, stderr }, 0)?.error;
    expect(says("warning: sandbox: network limits\nError: the model is gone\n")).toBe("Grok failed: Error: the model is gone");
    expect(says("warning: only this\n")).toBe("Grok failed: warning: only this");
  });
});

test("the full check on the Providers page starts Gemini and Grok with the same limits", async () => {
  for (const cli of ["agy", "grok"]) rmSync(join(process.env.FORTLET_TEST_CLIS!, `${cli}-args`), { force: true });
  await fullChecks(() => undefined);
  geminiIsFenced(startedWith("agy"), resolve(dataDir("scratch", "doctor", "agy")));
  grokIsFenced(startedWith("grok"));
}, 30_000);

describe("no limits, no start", () => {
  const path = process.env.PATH, system = process.platform;
  afterEach(() => { process.env.PATH = path; Object.defineProperty(process, "platform", { value: system }); });
  // A tool that only knows its version, and leaves a file when it is asked anything else.
  const tool = (cmd: string, version: string) => {
    put(`tools/${cmd}`, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "${version}"; else touch "${home}/was-started"; fi\n`);
    chmodSync(join(home, "tools", cmd), 0o755);
    process.env.PATH = `${join(home, "tools")}:${path}`;
  };
  const teammates = [["codex", askChatGPT, "chatgpt", "text"], ["agy", askGemini, "gemini", "text"], ["grok", askGrok, "grok", "chat"]] as const;

  test.each(teammates)("%s: an older version than the one that was tried, or one that does not say, is not started", async (cmd, ask, who, mode) => {
    for (const [says, problem] of [[`${cmd} 0.99.1`, "0.99.1 is older than"], ["hello", "did not say which version"]]) {
      tool(cmd, says);
      const r = await ask(request(who, mode));
      expect(r).toMatchObject({ ok: false, text: "" });
      expect(r.error).toContain(problem);
      expect(r.error).toContain(`Fix: ${cmd} update`);
    }
    expect(existsSync(join(home, "was-started"))).toBe(false);
    tool(cmd, `${cmd} 99.10.2`); // a newer one is
    await ask(request(who, mode));
    expect(existsSync(join(home, "was-started"))).toBe(true);
  });

  test.each(teammates)("%s: on another computer than a Mac it is not started", async (cmd, ask, who, mode) => {
    tool(cmd, "99.0.0");
    Object.defineProperty(process, "platform", { value: "linux" });
    expect((await ask(request(who, mode))).error).toContain("only limit which files it opens on a Mac");
    expect(existsSync(join(home, "was-started"))).toBe(false);
  });

  test("ChatGPT's program may read where it is installed, and never the folder around a lone program", () => {
    const at = (path: string) => join(realpathSync(home), path);
    const from = (real: string, link?: string) => {
      put(real, "");
      if (link) { mkdirSync(join(home, link, ".."), { recursive: true }); symlinkSync(join(home, real), join(home, link)); }
      process.env.PATH = join(home, link ?? real, "..");
      return codexProgram();
    };
    expect(from("brew/Caskroom/codex/0.179.0/codex-arm", "brew/bin/codex")).toEqual({ cmd: "codex", places: [at("brew/bin"), at("brew/Caskroom/codex")] });
    expect(from("npm/lib/node_modules/@openai/codex/bin/codex.js", "npm/bin/codex")).toEqual({ cmd: at("npm/lib/node_modules/@openai/codex/bin/codex.js"), places: [at("npm/lib/node_modules/@openai")] });
    expect(from("codex")).toEqual({ cmd: at("codex"), places: [at("codex")] }); // right in the home folder
    process.env.PATH = join(home, "nothing");
    expect(codexProgram()).toEqual({ cmd: "codex", places: [] });
  });
});
