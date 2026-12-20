# Fortlet

A chat app that runs on your Mac. You talk to Claude. When another AI is the better tool, Claude hands that piece of the job to ChatGPT (images), Gemini (web research) or Grok (what people say on X), shows you the handoff as a card, and writes the final answer. If you like, you can add one more teammate: an open AI model that you choose yourself.

![Demo: someone asks which plants to sell at a market, what buyers on X complain about, and for a poster. Claude hands the three jobs to Gemini, Grok and ChatGPT at the same time, and then writes one answer.](pictures/fortlet-demo.gif)

*The chats, answers, costs and the poster are made up. Real answers take longer than in the demo: research can take about five minutes. Searching X needs a Grok plan that includes it, or a paid xAI key.*

Claude runs on **your own Anthropic API key**, so you pay Anthropic for what you use. The other teammates are optional. They run on the plans you already have, through each company's own command-line tool, which you sign in to yourself. Fortlet never reads your passwords or login files, and only answers to this Mac (`127.0.0.1`).

Fortlet is an independent open source project. It is not affiliated with or endorsed by Anthropic, OpenAI, Google, xAI, Ollama or Hugging Face. It uses these tools if you install them: Codex, Antigravity, Grok Build and Ollama. Product names belong to their owners.

## What it looks like

Four pictures with the same kind of made-up chats. Click one to see it large.

| Three jobs at once | Ask several AIs with `@all` |
|:---|:---|
| <img src="pictures/three-handoffs-at-once.png" width="400" alt="One question, and three cards below it: web research by Gemini, an X search by Grok, and a poster by ChatGPT."> | <img src="pictures/ask-several-ais.png" width="400" alt="Claude, ChatGPT, Gemini and Grok each answer the same question. Claude says what to do and where they disagreed."> |
| **Several chats side by side** | **Open models, with a warning when one is too big** |
| <img src="pictures/side-by-side.png" width="400" alt="Three chats next to each other: one is finished, one waits for an OK, and one is still being written."> | <img src="pictures/model-library.png" width="400" alt="The model library shows a big red warning that a model will not fit in this Mac's memory, with a button to download it anyway."> |

## What it costs

- **Fortlet is free.** Claude is not: every message is paid from your Anthropic credit. Prices per model: https://platform.claude.com/docs/en/about-claude/pricing. Opus is the dearest of the three models you can pick, Haiku the cheapest.
- **A new copy stops at $20 a month for Claude**, $5 for Grok's paid service and $5 for an open model on Hugging Face. You can change all three in Settings. From 80% of the Claude budget, new chats start on the cheaper Sonnet. At 100%, messages are blocked until you raise it.
- **These limits are Fortlet's own count**, and what an answer really cost is only known when it is finished, so the last one can go a little over. An answer that is cut off because you close Fortlet is not counted, although Anthropic still charges for it. For a hard stop, also set a spend limit in your account at https://platform.claude.com.
- A Claude plan (Pro, Max) cannot be used here: Anthropic does not allow that in other people's apps.

## What you need

| What | Why | How to get it |
|---|---|---|
| A Mac | Built and tested on macOS | |
| Node 22 or newer | Runs the app (built and tested on Node 24) | https://nodejs.org |
| An Anthropic API key | Claude. Nothing works without it | Make an account at https://platform.claude.com, add some credit, then make a key under API keys |

And, only if you want these teammates:

| What | Why | How to get it |
|---|---|---|
| Codex CLI | ChatGPT, on your ChatGPT plan | Install: https://developers.openai.com/codex/cli. Then run `codex login` |
| Antigravity CLI | Gemini, on your Google plan | Install: https://antigravity.google. Then run `agy login` |
| Grok Build CLI | Grok, on your Grok plan (SuperGrok or X Premium+) | Install: https://x.ai/cli. Then run `grok login` |
| Ollama | An open AI model on this Mac | Install: https://ollama.com/download |

Each link is that company's own install page. You sign in to each tool yourself, once, and that company's terms apply to what you do with it. A tool that is missing or signed out does not stop the app: Claude just works without that teammate and tells you how to fix it.

## First-time setup

1. Download this project (the green **Code** button on GitHub, then **Download ZIP**, and open the ZIP), or clone it with git.
2. Open Terminal in that folder: type `cd `, with a space after it, drag the folder into the Terminal window and press Enter.
3. Run these one at a time.

```bash
corepack pnpm install
```

```bash
cp .env.example .env.local
```

```bash
open -e .env.local
```

- The first line downloads the app's building blocks into this folder. They take about 1.3 GB of disk space. `corepack` comes with Node 22 and 24, so nothing is installed system-wide.
- **If the first line answers `corepack: command not found`:** Node 25 and newer no longer include it. Run `npm install -g pnpm@latest` once (this is pnpm's own install command, and it does install pnpm for your whole Mac), then run `pnpm install` instead of the first line.
- The second line makes your own settings file, and the third one opens it. Paste your Anthropic key right after `ANTHROPIC_API_KEY=`, save, and close the window. Treat that file like a password: never share it.

## Start it

```bash
npm run dev
```

Then open http://127.0.0.1:3100 in your browser. Leave the Terminal window open while you use the app. Press `Ctrl+C` in it to stop.

Next time, open Terminal, go to the folder again (step 2 above) and run the same line. For any other command in this guide, open a second Terminal window and go to the folder there too.

If something is missing, this checks everything and prints the exact fix:

```bash
npm run doctor
```

It asks Claude, Gemini and Grok one tiny real question each. That costs a fraction of a cent on your Anthropic key and uses a sliver of the Google and Grok plans. For ChatGPT it only checks that you are signed in. Run it when something seems off, not on a schedule.

## Where your words go

The app and everything it saves are on your Mac. The AIs are not: what you type, and the files you attach, go to Anthropic. When Claude hands off a job, the brief and the files that job needs go to that teammate's company too. Each card shows the brief. Those companies' tools run on your Mac under your own account. Fortlet gives every job a folder of its own, but it cannot promise that a tool opens nothing else. An open model that runs on this Mac gets its text from Claude, so Anthropic has already seen it.

## Using it

- **Just ask.** Claude answers simple things itself and brings in a teammate when it helps. Each handoff shows as a card with the brief Claude wrote, the status, and the result.
- **Pick who does the work** by typing `@` in the message box: `@chatgpt`, `@gemini`, `@grok`, `@open` (once you have added an open model, see below), `@claude` (Claude alone, no handoffs) or `@all` (a council: everyone answers, Claude gives a verdict and says where they disagreed).
- **Several chats at once.** A chat keeps answering after you leave it, so you can start the next one. The sidebar says how each chat is doing: "Working", "Needs your OK", "New answer" (finished, but you have not looked yet) or "Failed". The browser tab's title counts the chats that need you, such as `(2) Fortlet`. ChatGPT, Gemini, Grok's own tool and your open model each do one job at a time, so when two chats want the same one, the second card says "Waiting in line". Waiting does not use up its time limit.
- **Side by side.** The switch at the top of a chat shows several chats next to each other, which is made for a big screen. It is off until you turn it on, and this browser remembers it.
  - **Open a chat** by clicking it in the sidebar, or drag it to where you want it. A chat is open in one place at a time: clicking it again brings you to its panel.
  - **Move a panel** by dragging its title onto another panel: the middle swaps the two, an edge puts it on that side. **Resize** by dragging the line between two panels.
  - **Layouts** has four ready-made arrangements, and you can save your own under a name. A saved layout keeps the panels and their sizes, not the chats in them.
  - **Without a mouse:** the `...` menu of a panel moves and resizes it, and the `...` menu of a chat in the sidebar opens it on the right or below. You can also go to the line between two panels with `Tab` and use the arrow keys.
  - The panel you are working in has a blue border. Closing a panel never stops or deletes the chat.
  - A window too narrow for two panels shows the one you are in. The others come back when there is room.
- **Attach files** with the paperclip, by dragging them in, or by pasting. Images, PDFs, and text or code files.
- **Approvals.** A council of three or more, or a paid search that would pass its cap, shows a card that waits for your Approve or Deny.
- **Deleting a chat** first tells you how much it spent. Deleting it also takes that money out of this month's count toward your limit.
- **Save to Obsidian** (button at the top of a chat) writes the conversation as a note in your vault, in a folder named `Fortlet`. Choose your vault in Settings first. Pictures from websites are saved as links, so that opening the note does not load them.

| Shortcut | What it does |
|---|---|
| `Cmd+K` | Jump to the conversation search. Enter opens the top match. |
| `Cmd+Shift+O` | New chat |
| `Ctrl+Cmd+arrow` | Side by side: go to the panel on that side |
| `Enter` / `Shift+Enter` | Send / new line |
| `@` | Pick a teammate |

**Pages** (bottom of the sidebar):

- **Model library**: find open AI models, download them to this Mac, and choose the one behind `@open`.
- **Usage**: what Claude and the other paid services have cost this billing cycle, and how your teammates did.
- **Providers**: which teammates are ready, with the fix for any that are not.
- **Settings**: budgets, caps, default model, where Grok's X search runs, your own open model, your Obsidian folder, and the teammate list.

## Add your own open AI model

An open model is one whose files anyone can download, such as Qwen or Gemma. You can add one as a teammate. It is off until you pick a model in the **Model library** or in **Settings, under Open model**, and Fortlet never picks one for you.

It is good at sorting, tagging, extracting and rewriting text, rough first drafts, and a quick second opinion. It is not good at facts from memory or anything current, because it has no web access. It reads text and code files you attach, not pictures or PDFs.

Claude runs the conversation and writes the job, so Claude sees everything the open model is given, wherever that model runs.

**On this Mac (free).** The model runs on this Mac, through Ollama.

1. Start Ollama. With the Ollama app, open it. Without the app, run this in Terminal and leave that window open:

```bash
ollama serve
```

2. In Settings choose "On this Mac" and pick a model from the list. Only models that can chat and really run on this Mac are shown. Some models in Ollama secretly run on other computers: Fortlet hides those, and checks again before every job.
3. To get another model, open **Model library** in the sidebar. It has a short list of recommended models and a search through Hugging Face, where you can also paste the address of a model's page. You see the uploader, the licence, the download size, your free disk space and whether it should fit in this Mac's memory. Nothing downloads before you press Download. Afterwards, "Use this model" makes it the one behind @open.

A model that is too big for this Mac's memory gets a big warning, but you can still download it if the disk has room. Some cannot be downloaded at all: models that need permission, come in several parts (most of the very biggest do), or are not GGUF files, because Ollama cannot fetch those. A model that is newer than your Ollama may download and then not run. Updating Ollama can help.

A memory safeguard watches how much of this Mac's memory is free while a model works. When it gets too low, Fortlet stops the job and takes the model out of memory, and the card says so. A job does not start at all while there is already that little free. In Settings you choose how strict it is: off, soft, medium (the default) or super strict.

Big models need a lot of memory and can make the fans loud. The first answer takes longer, because the model has to load. Text that is too long is refused, never cut: the card says so.

**On Hugging Face's servers (costs real money).** The text leaves this Mac and goes to Hugging Face, OpenRouter and the company that runs the model.

1. A free Hugging Face account has no credit, so you have to buy some: https://huggingface.co/settings/billing
2. Make a token with only the permission "Make calls to Inference Providers". [This link fills in the form](https://huggingface.co/settings/tokens/new?tokenType=fineGrained&ownUserPermissions=inference.serverless.write&displayName=fortlet).
3. Add it to `.env.local` as `HF_TOKEN=...` yourself and restart Fortlet.
4. In Settings choose "On Hugging Face's servers" and pick a model. The list shows each price.

It has its own monthly cap, $5 to start. A call that could pass it asks you first. If the text is long or the model is dear, it can be blocked instead, and the card says so. In a council it never asks: if the open model's part could pass the cap, it is blocked. A blocked call sends nothing. When the real cost is not known, or a call is stopped, a high estimate is counted. The cap is Fortlet's own tally, so switch off automatic top-up in your Hugging Face account if you want a hard stop there too.

Fortlet never moves from this Mac to Hugging Face by itself. If the model fails, the card says why and Claude does the work another way.

## Keys

Only the first one is needed. The others turn on more things that cost money:

| Line in `.env.local` | What it turns on |
|---|---|
| `ANTHROPIC_API_KEY` | Claude. Needed for everything. |
| `XAI_API_KEY` | Grok through xAI's paid service. Used for X search on accounts where the Grok tool cannot search X, and for any Grok handoff while the Grok tool is signed out or out of quota. It runs without asking while spend is under the Grok monthly cap, and stops at the cap. In two real runs one X search cost $0.47 and $0.75, so a $5 balance is about seven searches. |
| `HF_TOKEN` | An open model on Hugging Face's servers, if you choose that in Settings. Not needed for a model on this Mac. |

Fortlet uses only the keys in `.env.local`, also when another key is set for your whole Terminal. Restart the app after changing the file. Keys are never shown in the app or written to its logs.

## Where things are

| Folder or file | What is in it |
|---|---|
| `data/` | Everything the app saves: your conversations (`fortlet.db`, and Claude's own record of each one in `claude/`), generated images, attachments, and a log per handoff. Never committed. Copy this folder to back up. The app saves the full location of each picture and attachment, so if you move the project (or restore `data/` somewhere else), pictures and files in old chats stop showing until those saved locations are rewritten (the `path` column of the `artifacts` table in `fortlet.db`). Chats and their text are not affected. |
| `config/providers.yaml` | The teammate list: who is switched on and what each is good at. Editable in Settings. |
| `prompts/orchestrator.md` | Claude's instructions: when to hand work off, and how to write its answers. Change it to your taste. |
| `app/`, `components/`, `lib/` | The app itself: pages, on-screen pieces, and the logic (one file per teammate in `lib/providers/`). |
| `tests/` | The automatic checks and the stand-in tools they use. |

## Checking that it works

```bash
npm test
```

About 25 seconds. Runs every teammate's code against stand-in tools in `tests/fake-clis/` that play success, out of quota, signed out, and a hang, and the open model against a pretend Ollama and a pretend Hugging Face on this Mac, plus checks on budgets, caps, mentions, attachments and the Obsidian note. It never contacts a real AI, never uses your keys and never touches your real conversations.

```bash
npm run test:smoke
```

Opens the app in Google Chrome (which must be installed) on its own port with an empty data folder, clicks through the pages, and checks the `@` menu and the shortcuts. Only a stand-in for Claude answers, so it costs nothing.

If `pnpm` works as its own command on your Mac (after `corepack enable pnpm`, or after installing it as above), then `pnpm test`, `pnpm dev` and `pnpm run doctor` do the same things as the `npm run` lines above. Without that, `corepack pnpm test` works too.

## If something goes wrong

- **"Claude needs your own Anthropic API key":** put it in `.env.local` as described under "First-time setup", then stop Fortlet with `Ctrl+C` and start it again.
- **The key was rejected, or could not pay:** check the key and the credit balance at https://platform.claude.com.
- **A teammate's dot is red, or a card says "signed out":** open the Providers page. It shows the exact command to run in Terminal.
- **"Out of quota":** that plan's allowance is used up for now. The card says when it resets. Fortlet does not try that tool again by itself. The one exception is Grok, and only if you added an `XAI_API_KEY`: then it moves to xAI's paid service.
- **"Ollama is not running":** start it as described under "Add your own open AI model", then ask again.
- **The page will not load:** check the Terminal window running `npm run dev` is still open, and that the address is `127.0.0.1:3100`.
- **"The connection to Fortlet was lost":** Fortlet reconnects by itself and shows what you missed. If the message stays, Fortlet is not running: see the line above.
- **Anything else:** run `npm run doctor`.

## Known limits

- Gemini only runs on a Google plan. When its weekly allowance is used up, Claude researches with its own web search instead.
- X search needs either a Grok plan whose tool can search X, or an `XAI_API_KEY`.
- One open model at a time, for text only. How much text it can read at once depends on the model. On this Mac that is at most 32,768 tokens, very roughly 14,000 words, question and answer together, and less on a Mac with less memory.
- One user, one Mac. There are no accounts and it is not meant to be put on the internet.

## Licence

Fortlet is open source under the [MIT licence](LICENSE). It is provided as it is, with no warranty. API keys spend real money, and keeping an eye on that is up to you. The parts it downloads during setup have their own licences, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). One of them is not open source: Anthropic's Claude Agent SDK, which falls under [Anthropic's own terms](https://code.claude.com/docs/en/legal-and-compliance).
