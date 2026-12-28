// The small rules the app's money, mentions, uploads and notes depend on.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { budgetUsedUp, claudeBudgetState, effectiveDefaultModel, grokCapAfterRaise, grokCapProblem, turnBlockedReason } from "@/lib/budget/caps";
import { addDelegation, addMessage, chatSpend, createConversation, setSetting, updateDelegation } from "@/lib/db/queries";
import type { Artifact, Delegation } from "@/lib/db/schema";
import { buildNote, exportToObsidian, withoutRemotePictures } from "@/lib/export/obsidian";
import { splitAtHandoffs, withoutHandoffs } from "@/lib/handoff-marker";
import { findMentions, mentionBeingTyped, mentionInstruction } from "@/lib/mentions";
import { readAgyUsage } from "@/lib/providers/health";
import { grokCostUsd, pageDate, parseCitations, RESULT_LIMIT, truncateForClaude, xCitations } from "@/lib/providers/read-results";
import { childEnv, classifyFailure, runSubprocess } from "@/lib/providers/run-subprocess";
import { claudeBudget, cycleStart, grokCap, openCap } from "@/lib/settings";
import { uploadProblem } from "@/lib/uploads";

describe("running a CLI", () => {
  test("API keys never reach a CLI", async () => {
    process.env.ANTHROPIC_API_KEY = "x"; process.env.OPENAI_API_KEY = "x"; process.env.XAI_API_KEY = "x";
    const env = childEnv();
    expect(env.ANTHROPIC_API_KEY ?? env.OPENAI_API_KEY ?? env.XAI_API_KEY).toBeUndefined();
    expect(env.PATH && env.HOME).toBeTruthy();
    const seen = await runSubprocess({ cmd: "sh", args: ["-c", "echo \"[$ANTHROPIC_API_KEY]\"; printf '\\033[31mred\\033[0m'"], timeoutMs: 3000 });
    expect(seen.stdout).toBe("[]\nred"); // no key, and colour codes stripped
    delete process.env.OPENAI_API_KEY; delete process.env.XAI_API_KEY;
  });

  test("no code looks at the places where other tools keep their logins", () => {
    const files = ["app", "components", "lib", "scripts"].flatMap((dir) => readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f)).map((f) => join(dir, f)));
    expect(files.length).toBeGreaterThan(60);
    const places = /["'`/]\.(codex|gemini|antigravity|grok|claude|anthropic)\b|\bauth\.json|\.credentials|oauth_creds|find-generic-password/;
    // In those same folders, and no login: Codex's settings, its list of models, the pictures it made and how it makes them, Gemini's pictures, and Grok's program.
    const known = ['homedir(), ".codex", "config.toml"', 'homedir(), ".codex", "models_cache.json"', '"~/.codex/generated_images", "~/.codex/skills/.system"', 'homedir(), ".gemini", "antigravity-cli", "brain"', 'homedir(), ".grok", "bin", "grok"'];
    expect(files.filter((f) => places.test(known.reduce<string>((text, k) => text.replace(k, ""), readFileSync(f, "utf8"))))).toEqual([]);
  });

  test("a missing tool and a hang are both reported, and a hang's whole process tree is stopped", async () => {
    const miss = await runSubprocess({ cmd: "no-such-tool-xyz", args: [], timeoutMs: 3000 });
    expect(miss.missing).toBe(true);
    const started = Date.now();
    const hang = await runSubprocess({ cmd: "sh", args: ["-c", "sleep 30 & sleep 30"], timeoutMs: 500 });
    expect(hang.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(4000);
  });

  test("failures are told apart: quota, the CLI's own time limit", () => {
    const quota = classifyFailure('error: Individual quota reached. Resets in 166h23m2s.\nAGY_ERROR: {"status":"RESOURCE_EXHAUSTED","error_code":429}');
    expect(quota).toMatchObject({ quotaHit: true, timedOut: false, quotaNote: "Individual quota reached. Resets in 166h23m2s." });
    expect(classifyFailure('AGY_ERROR: {"status":"DEADLINE_EXCEEDED","reason":"print_timeout"}')).toMatchObject({ timedOut: true, quotaHit: false, needsLogin: false });
  });
});

describe("reading what a teammate sent back", () => {
  test("sources: numbered lines, markdown links, duplicates, trailing punctuation", () => {
    const sources = parseCitations([
      "Summary dated 2026-12-17 with no link.",
      "1. Sony a6400 review - https://example.com/a6400 - 2026-11-02",
      "2. [Best budget cameras](https://example.org/best?x=1) (Oct 5, 2026)",
      "3. Undated one - https://example.net/page.",
      "Again https://example.com/a6400",
    ].join("\n"));
    expect(sources).toEqual([
      { url: "https://example.com/a6400", title: "Sony a6400 review", date: "2026-11-02" },
      { url: "https://example.org/best?x=1", title: "Best budget cameras", date: "Oct 5, 2026" },
      { url: "https://example.net/page", title: "Undated one", date: undefined },
    ]);
  });

  test("a page's own publish date: from its tags, never from a customer review or the future", () => {
    const ld = (data: object) => `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
    expect(pageDate('<meta property="article:published_time" content="2026-10-28T18:51:26-04:00">')).toBe("2026-10-28");
    expect(pageDate(ld({ "@graph": [{ "@type": "Organization" }, { "@type": ["Article"], datePublished: "Wed Jun 24 2026 00:00:00 GMT+0000 (UTC)" }] }))).toBe("2026-06-24");
    expect(pageDate(ld({ "@type": "Product", review: { "@type": "Review", datePublished: "2024-02-02" } }))).toBeUndefined();
    expect(pageDate(ld({ "@type": "Article", datePublished: "2099-01-01" }))).toBeUndefined();
    expect(pageDate(`${"<script type='application/ld+json'>{broken"}</script><p>no date</p>`)).toBeUndefined();
  });

  test("X posts: the handle and the date come from the link itself", () => {
    // 1212092628029698048 is a post from 2019-12-31.
    const posts = xCitations("Great [[1]](https://x.com/i/status/1212092628029698048) and https://twitter.com/jack/status/20 twice https://x.com/i/status/1212092628029698048", ["https://x.com/nasa/status/1212092628029698049", "https://example.com"]);
    expect(posts).toEqual([
      { url: "https://x.com/i/status/1212092628029698048", title: "Post on X", date: "2019-12-31" },
      { url: "https://twitter.com/jack/status/20", title: "@jack", date: undefined },
      { url: "https://x.com/nasa/status/1212092628029698049", title: "@nasa", date: "2019-12-31" },
    ]);
  });

  test("Grok cost: the reported amount wins, an estimate is used only when none is reported", () => {
    expect(grokCostUsd({ cost_in_usd_ticks: 123_000_000, input_tokens: 9_999_999 })).toBe(0.0123);
    expect(grokCostUsd({ input_tokens: 1_000_000, output_tokens: 1_000_000, server_side_tool_usage_details: { x_posts_fetched: 10, x_users_fetched: 1 } })).toBe(2 + 6 + 0.05 + 0.01);
    expect(grokCostUsd(null)).toBe(0);
  });

  test("long results are cut for Claude, short ones are left alone", () => {
    expect(truncateForClaude("short")).toEqual({ text: "short", truncated: false });
    const cut = truncateForClaude("x".repeat(RESULT_LIMIT + 5));
    expect(cut.truncated).toBe(true);
    expect(cut.text).toContain(`of ${RESULT_LIMIT + 5} characters`);
  });

  test("card markers split an answer into text and cards", () => {
    const answer = "Before\n\n[[delegation:ab-12]]\n\nAfter";
    expect(splitAtHandoffs(answer)).toEqual([{ text: "Before\n\n" }, { cardId: "ab-12" }, { text: "\n\nAfter" }]);
    expect(withoutHandoffs(answer)).toBe("Before\n\n\n\nAfter");
  });

  test("Gemini's allowance line is read from `agy usage`", () => {
    expect(readAgyUsage("Gemini Models\tWeekly Limit Remaining\t0%\t2026-12-24T23:12:14Z\n")).toEqual({ allowanceLeft: 0, allowanceResets: "2026-12-24T23:12:14Z" });
    expect(readAgyUsage("something else entirely")).toEqual({ allowanceLeft: undefined, allowanceResets: undefined });
  });
});

test("without a chosen vault, saving to Obsidian writes nothing and says where to choose one", () => {
  expect(exportToObsidian(createConversation("claude-haiku-5-5").id)).toEqual({ ok: false, error: "No Obsidian vault folder is chosen yet. Set yours in Settings." });
});

describe("@mentions", () => {
  test("found anywhere in a message, but not inside an email address", () => {
    expect([...findMentions("@Grok what's new? cc me@chatgpt.com and (@gemini)")]).toEqual(["grok", "gemini"]);
  });

  test("the pick list follows what is being typed after the @", () => {
    expect(mentionBeingTyped("hey @ge", 7)).toEqual({ start: 4, typed: "ge" });
    expect(mentionBeingTyped("hey @gemini rest", 16)).toBeNull();
    expect(mentionBeingTyped("mail@ge", 7)).toBeNull();
  });

  test("each mention becomes a plain instruction for Claude", () => {
    const enabled = ["chatgpt", "gemini", "grok"];
    expect(mentionInstruction(new Set(), enabled)).toBe("");
    expect(mentionInstruction(new Set(["claude"] as const), enabled)).toContain("No handoffs");
    expect(mentionInstruction(new Set(["grok"] as const), enabled)).toContain("ask_grok");
    expect(mentionInstruction(new Set(["grok"] as const), ["chatgpt"])).toContain("turned off");
    expect(mentionInstruction(new Set(["all"] as const), enabled)).toContain("claude, chatgpt, gemini, grok");
  });
});

describe("budgets and caps", () => {
  test("the billing cycle starts on the chosen day, this month or last", () => {
    setSetting("billing_cycle_start_day", "15");
    expect(new Date(cycleStart(new Date(2026, 11, 17))).toDateString()).toBe(new Date(2026, 11, 15).toDateString());
    expect(new Date(cycleStart(new Date(2026, 11, 3))).toDateString()).toBe(new Date(2026, 10, 15).toDateString());
    expect(new Date(cycleStart(new Date(2027, 0, 3))).toDateString()).toBe(new Date(2026, 11, 15).toDateString());
    setSetting("billing_cycle_start_day", "1");
  });

  test("a new copy starts with low limits", () => {
    expect([claudeBudget(), grokCap(), openCap()]).toEqual([20, 5, 5]);
  });

  test("Sonnet by default from 80% of the budget, blocked at 100%", () => {
    const conversationId = createConversation("claude-opus-5-6").id;
    const spend = (costUsd: number) => addMessage({ conversationId, role: "assistant", contentMd: "x", costUsd });
    setSetting("claude_monthly_budget_usd", "100");
    spend(79);
    expect(claudeBudgetState()).toMatchObject({ spent: 79, budget: 100, level: "ok" });
    expect(effectiveDefaultModel()).toBe("claude-opus-5-6");
    spend(1);
    expect(claudeBudgetState().level).toBe("low");
    expect(effectiveDefaultModel()).toBe("claude-sonnet-5-6");
    setSetting("default_model", "claude-fable-5-2"); // dearer than Opus
    expect(effectiveDefaultModel()).toBe("claude-sonnet-5-6");
    setSetting("default_model", "");
    expect(turnBlockedReason()).toBeNull();
    expect([budgetUsedUp(19), budgetUsedUp(20)]).toEqual([null, expect.stringContaining("$100.00 of $100.00")]); // with what other answers cost so far
    spend(20);
    expect(claudeBudgetState().level).toBe("out");
    expect(turnBlockedReason()).toContain("$100.00 of $100.00");
  });

  test("Grok cap: a call that could pass it is refused, and Approve raises it by about $5", () => {
    setSetting("grok_monthly_cap_usd", "10");
    expect(grokCapProblem()).toBeNull();
    setSetting("grok_monthly_cap_usd", "0.01");
    expect(grokCapProblem()).toContain("$0.00 spent of $0.01");
    expect(grokCapAfterRaise()).toBe(6);
    setSetting("grok_monthly_cap_usd", "10");
  });

  test("what a chat spent is Claude plus paid Grok calls, and nothing from a Grok plan or other chats", () => {
    const [mine, other] = [createConversation("claude-opus-5-6").id, createConversation("claude-opus-5-6").id];
    const grok = (conversationId: string, accessPath: string) => {
      const { id } = addDelegation({ id: crypto.randomUUID(), conversationId, provider: "grok", mode: "x_search", brief: "x" });
      updateDelegation(id, { accessPath, costUsd: 0.5 });
    };
    grok(mine, "plan");
    expect(chatSpend(mine)).toBe(0);
    addMessage({ conversationId: mine, role: "assistant", contentMd: "x", costUsd: 0.25 });
    grok(mine, "api");
    grok(other, "api");
    expect(chatSpend(mine)).toBe(0.75);
  });
});

describe("attachments", () => {
  const file = (name: string, size = 10, type = "") => { const f = new File(["x"], name, { type }); Object.defineProperty(f, "size", { value: size }); return f; };
  test("the limits are checked before anything is saved", () => {
    expect(uploadProblem([file("photo.PNG"), file("notes.txt"), file("paper.pdf"), file("app.tsx")])).toBeNull();
    expect(uploadProblem([file("movie.mp4")])).toContain("cannot be attached");
    expect(uploadProblem([file("big.png", 21 * 1024 * 1024)])).toContain("20 MB");
    expect(uploadProblem(Array.from({ length: 11 }, (_, i) => file(`${i}.txt`)))).toContain("at most 10");
    expect(uploadProblem(Array.from({ length: 3 }, (_, i) => file(`${i}.pdf`, 19 * 1024 * 1024)))).toContain("too large together");
  });
});

describe("Save to Obsidian", () => {
  const U = "https://a.example/x.png?q=secret";
  // Nearly every shape here once got past an earlier version of the filter, and was then loaded by Obsidian's own reader.
  test.each([
    [`![chart](${U})`, `! [chart](${U})`],
    [`Wow!![chart](${U})`, `Wow!! [chart](${U})`],
    [`![a [b] c](${U}) ![a\\]b](${U})`, `! [a [b] c](${U}) ! [a\\]b](${U})`],
    [`![a\n\t\nb](${U})`, `! [a\n\t\nb](${U})`],
    [`![pic][1] ![pic]\n\n> [pic]: ${U}`, `! [pic][1] ! [pic]\n\n> [pic]: ${U}`],
    [`![~~~mermaid](cat.png) x](${U})`, `![~~~text mermaid](cat.png) x](${U})`], // a cat.png of the user's own, then plain text
    [`<img src="${U}"> and <b>bold</b>`, `< img src="${U}"> and <b>bold</b>`],
    [`<img a=\u00a0"x y=" > b" src="${U}">`, `< img a=\u00a0"x y=" > b" src="${U}">`],
    ['<div title=">" style="background:url(//a.example/z)">', '< div title=">" style="background:url(//a.example/z)">'],
    ['<img src="/\t/a.example/z">', '< img src="/\t/a.example/z">'],
    ["<style>@import '//a.example/z';</style>", "< style>@import '//a.example/z';</style>"],
    [`<svg><rect mask="url(${U})"/></svg>`, `< svg><rect mask="url(${U})"/></svg>`],
    ['<code title=">" class="language-mermaid">A@{ img: x }</code>', '< code title=">" class="language-mermaid">A@{ img: x }</code>'],
    [`$\\style{cursor:url(${U})}{x}$ $\\mmlToken{mglyph}[src="${U}"]{}$`, `$\\ style{cursor:url(${U})}{x}$ $\\ mmlToken{mglyph}[src="${U}"]{}$`],
    [`\`\`\`\ncode\n  \`\`\`\n![x](${U})`, `\`\`\`\ncode\n  \`\`\`\n! [x](${U})`],
    ["  ~~~ Mermaid\nA@{ img: x }\n  ~~~", "  ~~~text  Mermaid\nA@{ img: x }\n  ~~~"],
    ["```js\flanguage-mermaid\nA\n```", "```text js\flanguage-mermaid\nA\n```"],
    ["> ```base\n> formulas: x\n> ```", "> ```text base\n> formulas: x\n> ```"],
  ])("nothing in a note loads from a website: %j", (text, safe) => expect(withoutRemotePictures(text)).toBe(safe));

  test.each([
    "Use `vec![1, 2]` or `if (![1].includes(x))`.", "![[fortlet-abcdef12.png]] ![x](cat.png)\n\n[1]: https://a.example", '1. Add:\n\n   ```html\n   <img src="cat.png">\n   <a href="https://a.example/?q=1" class="a:b">x</a>\n   ```',
    "const a: Map<string, number> = x; if (i<n) go(); #include <sys/types.h> <https://a.example>",
    'Use ```\\d+``` to match digits.\n\n```base64\nAAAA\n```\n\n<code class="language-js">x</code> in src\\style\\main.css', "$\\displaystyle \\frac{a}{b}$ and $5",
  ])("ordinary code and the app's own pictures are left alone: %j", (text) => expect(withoutRemotePictures(text)).toBe(text));

  test("a very long line of one character does not freeze the app", () => {
    const started = performance.now();
    for (const mark of ["~", "`", "!", "<", "!["]) withoutRemotePictures(mark.repeat(50_000));
    expect(performance.now() - started).toBeLessThan(3000); // an earlier version would have needed hours
  });

  test("the whole note is checked at once: source titles, error lines, and pieces that only become a picture together", () => {
    const say = (role: string, contentMd: string) => ({ role, contentMd, attachmentsJson: null });
    const handoff = { id: "h1", provider: "gemini", mode: "research", status: "failed", brief: "b", resultText: null, error: `oops ![x](${U})`, citationsJson: JSON.stringify([{ title: `Great <img src="${U}"> page`, url: "https://a.example/a" }]) } as Delegation;
    const note = buildNote({ title: "T", createdAt: 0 }, [say("assistant", "See ![chart]\n\n[[delegation:h1]]\n\n```js\nlet a"), say("user", "go on"), say("assistant", `\`\`\`\n<img src="${U}">\n\`\`\`\n\n[chart]: ${U}`)], [handoff], [], () => "");
    expect(note).not.toMatch(/!\[|<img/);
  });

  test("the note has properties, a heading per turn, each handoff in a folded callout with its picture after it, and sources at the end", () => {
    const handoff = {
      id: "h1", provider: "chatgpt", mode: "image", status: "done", brief: "Draw a logo.\nSquare.", error: null,
      resultText: "Saved at [out/logo.png](</Users/me/data/out/logo.png>).",
      citationsJson: JSON.stringify([{ title: "A [source]", url: "https://example.com/a", date: "2026-11-02" }]),
    } as Delegation;
    const approval = { ...handoff, id: "h0", provider: "council", mode: "claude, chatgpt", resultText: null, citationsJson: null } as Delegation;
    const picture = { id: "abcdef12-0000", delegationId: "h1", kind: "image", path: "/data/artifacts/abcdef12.png", mime: "image/png" } as Artifact;
    const note = buildNote(
      { title: 'Ember "logo"', createdAt: new Date(2026, 11, 17, 9).getTime() },
      [
        { role: "user", contentMd: "Make a logo", attachmentsJson: JSON.stringify([{ id: "u1", name: "brief.pdf", mime: "application/pdf" }]) },
        { role: "assistant", contentMd: "[[delegation:h0]]\n\n[[delegation:h1]]\n\nHere it is.", attachmentsJson: null },
      ],
      [approval, handoff], [picture], () => "fortlet-abcdef12.png",
    );
    expect(note).toBe([
      "---",
      'title: "Ember \\"logo\\""',
      "date: 2026-12-17",
      "providers:",
      "  - claude",
      "  - chatgpt",
      "tags:",
      "  - fortlet",
      "---",
      "",
      "## You",
      "",
      "Make a logo",
      "",
      "Attached file: brief.pdf",
      "",
      "## Claude",
      "",
      "> [!info]- ChatGPT image",
      "> **Brief**",
      "> Draw a logo.",
      "> Square.",
      ">",
      "> **Result**",
      "> Saved at out/logo.png.",
      "",
      "![[fortlet-abcdef12.png]]",
      "",
      "Here it is.",
      "",
      "## Sources",
      "",
      "- [A source](https://example.com/a) (2026-11-02)",
      "",
    ].join("\n"));
  });
});
