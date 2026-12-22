// @teammate:name: what is read from a message, and that the app itself runs the tool on that model.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { getHandoffCards } from "@/lib/db/queries";
import { mentionBeingTyped, mentionInstruction, pickedModels } from "@/lib/mentions";
import { modelChoices, providersProblem } from "@/lib/orchestrator/prompt";
import { play, turn } from "./helpers";

const lists = { chatgpt: { astra: "gpt-6.3-astra" }, gemini: { neon: "gemini-4-neon-high", carbon: "gemini-4-carbon-high" } };
// The model the stand-in tool was last run with, or null.
function ranOn(tool: "codex" | "agy") {
  const args = readFileSync(join(process.env.FORTLET_TEST_CLIS!, `${tool}-args`), "utf8").split("\n");
  return args.includes("--model") ? args[args.indexOf("--model") + 1] : null;
}

describe("reading a message", () => {
  test("short names, the tool's own names, several at once, and a full stop after one", () => {
    expect(pickedModels("@Gemini:Neon and @gemini:gemini-4-carbon-high, then @chatgpt:astra. @gemini:neon", lists))
      .toEqual({ pins: { gemini: ["gemini-4-neon-high", "gemini-4-carbon-high"], chatgpt: ["gpt-6.3-astra"] }, unknown: [] });
    expect(pickedModels("@gemini: hello @grok me@gemini:neon", lists)).toEqual({ pins: {}, unknown: [] });
  });

  test("a model that is not on the list is reported, also for teammates without a choice", () => {
    expect(pickedModels("@gemini:pro @grok:fast @claude:haiku", lists).unknown).toEqual(["@gemini:pro", "@grok:fast", "@claude:haiku"]);
  });

  test("the @ menu keeps filtering after the colon", () => {
    expect(mentionBeingTyped("@gemini:ne", 10)).toEqual({ start: 0, typed: "gemini:ne" });
  });

  test("Claude is told which models to call", () => {
    const tags = new Set(["gemini"] as const);
    expect(mentionInstruction(tags, ["gemini"], [], { gemini: ["a"] })).toContain("runs on a");
    expect(mentionInstruction(tags, ["gemini"], [], { gemini: ["a", "b"] })).toContain("once for each of a, b");
  });

  test("the shipped list is valid, and a name that looks like a flag is refused", () => {
    expect(providersProblem()).toBeNull();
    expect(modelChoices().gemini).toBeDefined();
    const one = "{ enabled: true, strengths: [x]";
    expect(providersProblem(`last_reviewed: x\nproviders:\n  claude: ${one} }\n  chatgpt: ${one}, models: { a: --yolo } }\n  gemini: ${one} }\n  grok: ${one} }\n`)).toContain("models");
  });
});

describe("running the picked model", () => {
  test("one pick is applied by the app, and shown on the card", async () => {
    play("ok");
    const { t, call } = turn();
    t.pins = { chatgpt: ["gpt-6.3-astra"] };
    expect(await call("ask_chatgpt", { brief: "hi", mode: "text" })).toMatchObject({ ok: true, model: "gpt-6.3-astra" });
    expect(ranOn("codex")).toBe("gpt-6.3-astra");
    expect(getHandoffCards(t.conversationId)[0].model).toBe("gpt-6.3-astra");
  });

  test("without a pick the tool keeps its own default", async () => {
    play("ok");
    const { t, call } = turn();
    await call("ask_chatgpt", { brief: "hi", mode: "text" });
    await call("ask_gemini", { brief: "hi", mode: "text" });
    expect([ranOn("codex"), ranOn("agy")]).toEqual([null, null]);
    expect(getHandoffCards(t.conversationId).map((c) => c.model)).toEqual([null, null]);
  });

  test("several picks: the call names one, and a council seats each", async () => {
    play("opinion");
    const { t } = turn();
    const pins = { gemini: ["gemini-4-neon-high", "gemini-4-carbon-high"] };
    // The tools are built when the turn starts, with the picks already known.
    const { createTeamTools } = await import("@/lib/orchestrator/tools");
    t.pins = pins;
    const tools = (createTeamTools(t).instance as unknown as { _registeredTools: Record<string, { inputSchema: { safeParse: (a: object) => { success: boolean } }; handler: (a: object, extra: object) => Promise<unknown> }> })._registeredTools;
    const { inputSchema } = tools.ask_gemini;
    expect(inputSchema.safeParse({ brief: "x", mode: "research" }).success).toBe(false);
    expect(inputSchema.safeParse({ brief: "x", mode: "research", model: "other" }).success).toBe(false);
    expect(inputSchema.safeParse({ brief: "x", mode: "research", model: pins.gemini[1] }).success).toBe(true);
    await tools.council.handler({ question: "which?", providers: ["claude", "gemini"] }, {});
    expect(getHandoffCards(t.conversationId).map((c) => c.model).sort()).toEqual([null, "gemini-4-carbon-high", "gemini-4-neon-high"].sort());
  }, 60_000);
});
