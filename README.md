# Fortlet

A chat app that runs on your Mac. You talk to Claude. When another AI is the better tool, Claude hands that piece of the job to ChatGPT (images), Gemini (web research) or Grok (what people say on X), shows you the handoff as a card, and writes the final answer. If you like, you can add one more teammate: an open AI model that you choose yourself.

You can also switch a chat from Claude to a tool you installed yourself: OpenAI's Codex, on your own ChatGPT plan, or Google's Antigravity, on your own Google plan. And Claude can build an app for you in a folder that you choose.

![Demo: someone asks which plants to sell at a market, what buyers on X complain about, and for a poster. Claude hands the three jobs to Gemini, Grok and ChatGPT at the same time, and then writes one answer.](pictures/fortlet-demo.gif)

*The chats, answers, costs and the poster are made up. Real answers take longer than in the demo: research can take about five minutes. Searching X needs a Grok plan that includes it, or a paid xAI key.*

Claude runs on **your own Anthropic API key**, so you pay Anthropic for what you use. It also works with Claude Code, if you have it installed (see [Claude Code instead of a key](#claude-code-instead-of-a-key)). The other teammates are optional. They run on the plans you already have, through each company's own command-line tool, which you sign in to yourself. Fortlet never reads your passwords or login files, and only answers to this Mac (`127.0.0.1`).

Fortlet is an independent open source project. It is not affiliated with or endorsed by Anthropic, OpenAI, Google, xAI, Ollama or Hugging Face. It uses these tools if you install them: Codex, Antigravity, Grok Build and Ollama. It does not come with ChatGPT, Gemini or Grok, and gives nobody access to them: you need your own account with each company. Product names belong to their owners.

## What it looks like

Pictures with the same kind of made-up chats. Click one to see it large.

| Three jobs at once | Ask several AIs with `@all` |
|:---|:---|
| <img src="pictures/three-handoffs-at-once.png" width="400" alt="One question, and three cards below it: web research by Gemini, an X search by Grok, and a poster by ChatGPT."> | <img src="pictures/ask-several-ais.png" width="400" alt="Claude, ChatGPT, Gemini and Grok each answer the same question. Claude says what to do and where they disagreed."> |
| **Several chats side by side** | **Open models, with a warning when one is too big** |
| <img src="pictures/side-by-side.png" width="400" alt="Three chats next to each other: one is finished, one waits for an OK, and one is still being written."> | <img src="pictures/model-library.png" width="400" alt="The model library shows a big red warning that a model will not fit in this Mac's memory, with a button to download it anyway."> |
| **Build an app in a folder, and undo it** | |
| <img src="pictures/build-an-app.png" width="400" alt="A project called Plant shop. Claude added prices to a page, the two changed files are listed under the answer, and each message has an Undo from here button."> | |

## What it costs

- **Fortlet is free.** Claude is not: with an API key, every message is paid from your Anthropic credit. Prices per model: https://platform.claude.com/docs/en/about-claude/pricing. Fable is the dearest of the four Claude models you can pick, about twice the price of Opus, and Haiku is the cheapest. Fortlet starts you on Opus.
- **A new copy stops at $20 a month for Claude**, $5 for Grok's paid service and $5 for an open model on Hugging Face. You can change all three in Settings. From 80% of the Claude budget, new chats start on the cheaper Sonnet. At 100%, Claude stops answering until you raise it. ChatGPT and Gemini run on your own plans with them, so they can go on.
- **Building an app costs much more than a question.** Claude takes many steps for one message then, and each step is paid. Fortlet checks the limit above between the steps, and stops the work when it is used up.
- **Several answers at once share what is left.** With $20 left, three builds at the same time stop when they have cost about $20 together. All three may then stop halfway, so let one build finish first when little is left. An answer that runs alone can use all of it.
- **It can still go a little over.** Every answer finishes the step it is in, and may always use $1, so that the last cents of a month do not stop it halfway. With several answers at once, that adds up.
- **These limits are Fortlet's own count.** An answer that is cut off because you close Fortlet is not counted, although Anthropic still charges for it. For a hard stop, also set a spend limit in your account at https://platform.claude.com.
- **All of this is about the API key.** With your own Claude Code there is no price per answer and no budget in Fortlet: the limits of your own Claude account count then.

## What you need

| What | Why | How to get it |
|---|---|---|
| A Mac | Built and tested on macOS. On another computer ChatGPT, Gemini, Grok's tool and building in a project do not start, because Fortlet can only limit there what they open on a Mac | |
| Node 22 or newer | Runs the app (built and tested on Node 24) | https://nodejs.org |
| An Anthropic API key | Claude, who runs almost everything here | Make an account at https://platform.claude.com, add some credit, then make a key under API keys. Not needed if you choose your own Claude Code |

And, only if you want these teammates:

| What | Why | How to get it |
|---|---|---|
| Codex CLI | ChatGPT, on your ChatGPT plan | Install: https://developers.openai.com/codex/cli. Then run `codex login` |
| Antigravity CLI | Gemini, on your Google plan | Install: https://antigravity.google. Then run `agy login` |
| Grok Build CLI | Grok, on your Grok plan (SuperGrok or X Premium+) | Install: https://x.ai/cli. Then run `grok login` |
| Ollama | An open AI model on this Mac | Install: https://ollama.com/download |
| Git, 2.26 or newer | Building in a project: undo is made with it. Many Macs have it already | In Terminal, run `xcode-select --install` |

Each link is that company's own install page. You sign in to each tool yourself, once, and that company's terms apply to what you do with it. Fortlet checks the version before it starts a tool: Codex must be 0.179.0 or newer, Antigravity 1.6.2 or newer and Grok Build 2.0.21 or newer. Those are the ones whose limits were tried (see [Where your words go](#where-your-words-go)). An older one is not started, and the card shows the line that updates it. A tool that is missing or signed out does not stop the app: Claude just works without that teammate and tells you how to fix it.

## Claude Code instead of a key

Fortlet works with Claude Code, if you have it installed. A new copy of Fortlet uses the API key. To change that:

1. Install Claude Code from https://code.claude.com/docs/en/setup, if you do not have it. Fortlet needs version 2.1.345 or newer: `claude update` brings an older one up to date.
2. Sign in to it yourself, in Terminal: `claude auth login`.
3. In Fortlet, open Settings, choose "My own Claude Code" under "How Claude runs", and save.

What to know about it:

- **This uses your own Claude plan. Anthropic could change its rules on this.** Anthropic asks makers of apps to use API keys, so this way may stop working one day. The API key way does not depend on it.
- **Fortlet has no Claude sign-in of its own.** It starts your Claude Code as it is, and never reads, copies or saves its sign-in.
- **Fortlet never changes from one way to the other by itself.** If your plan's limit is reached, or Claude Code is missing or signed out, Claude stops and says why. Your API key is not passed on to Claude Code.
- **Claude Code can be signed in without a plan,** to an Anthropic account that pays by use. Fortlet cannot count that money, so it sends nothing until you have pressed "Save settings" with that sign-in, and the Providers page keeps saying so. If you switched on paid extra usage in your Claude account, Claude Code can use that too, and a line under the answer says so.
- **The limits on what Claude may do are the same.** Your own Claude Code settings, plugins, hooks, skills and connected services stay out. Only rules that your employer put on this Mac or your account still count.
- **Where the chats are:** Claude Code keeps its own record of these chats in its own folder (`~/.claude`), and deletes old ones after a while. When you delete a chat in Fortlet, its record there goes too.

## First-time setup

1. Download this project (the green **Code** button on GitHub, then **Download ZIP**, and open the ZIP), or clone it with git.
2. Open Terminal in that folder: type `cd `, with a space after it, drag the folder into the Terminal window and press Enter.
3. Run these one at a time.

```bash
corepack pnpm install
```

```bash
cp -n .env.example .env.local; chmod 600 .env.local
```

```bash
open -e .env.local
```

- The first line downloads the app's building blocks into this folder. They take about 1.3 GB of disk space. `corepack` comes with Node 22 and 24, so nothing is installed system-wide.
- **If the first line answers `corepack: command not found`:** Node 25 and newer no longer include it. Run `npm install -g pnpm@latest` once (this is pnpm's own install command, and it does install pnpm for your whole Mac), then run `pnpm install` instead of the first line.
- The second line makes your own settings file, which other accounts on this Mac cannot open, and the third one opens it. A file you already have is kept. Paste your Anthropic key right after `ANTHROPIC_API_KEY=`, save, and close the window. If you use your own Claude Code, leave it empty. Treat that file like a password: never share it.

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

It asks Claude, Gemini and Grok one tiny real question each. That costs a fraction of a cent on your Anthropic key and uses a sliver of the Google and Grok plans. For ChatGPT, and for your own Claude Code if you chose that, it only checks that you are signed in. Run it when something seems off, not on a schedule.

## Update it

Stop Fortlet with `Ctrl+C` first.

- **If you cloned it with git:** run `git pull` in the folder, then the first line of the setup again (`corepack pnpm install`), and start it. If git stops with "Your local changes to the following files would be overwritten", see below.
- **If you downloaded the ZIP:** download the new one. Move the folder `data` and the file `.env.local` from the old folder to the new one (in Finder, `Cmd+Shift+.` shows files that start with a dot). Then put the old folder away, and give the new one exactly the same name and place, so that pictures in old chats keep showing. Run `corepack pnpm install` in it, and start it.

**Two files do not come along by themselves:** `config/providers.yaml` (the teammate list, which you can change in Settings under "Who is good at what") and `prompts/orchestrator.md` (Claude's instructions). If you never changed them, there is nothing to do. If you did:

- **With git:** copy the file that git names to your Desktop, then run `git checkout` with its name behind it, for example `git checkout config/providers.yaml`. That puts the original back. Run `git pull` again.
- **With the ZIP:** keep the new version's file, and look up your changes in the old folder.

Then make your changes again in the new file. Do not put the old file over the new one: the new version may need what was added to it.

**If you set up Fortlet before version 1.1.0,** run this once in the folder. It closes the file with your keys to other accounts on this Mac:

```bash
chmod 600 .env.local
```

Before a new version changes anything in the file with your chats, it makes a copy of it. See "Copies of your chats".

## Where your words go

The app and everything it saves are on your Mac. The AIs are not: what you type, and the files you attach, go to Anthropic. When Claude hands off a job, the brief and the files that job needs go to that teammate's company too. With the memory on, Claude also reads your memory notes, so Anthropic gets them. Each card shows the brief. An open model that runs on this Mac gets its text from Claude, so Anthropic has already seen it.

When you switch a chat to Codex or Antigravity, OpenAI or Google gets the text of the chat. Fortlet asks you once before that happens in a chat that others wrote in.

**What the tools can open on your Mac.** The tools of ChatGPT, Gemini and Grok are programs that run under your own account. Fortlet gives every job a folder of its own, with only the files that job needs, and starts each tool with limits:

- **ChatGPT and Grok:** macOS itself keeps them out of your other files. They can still read what belongs to the Mac itself, and to their own program. In a job for a picture, ChatGPT's tool can also see the folder where it keeps the pictures it made for you before.
- **Gemini:** the limits are rules inside Google's own tool, and it is Google's tool that keeps to them. That is weaker than a wall made by macOS.
- **All three** go online, because that is how they reach their AI, and use your sign-in to that company.
- These limits were tried with made-up files and the versions named under "What you need". A later version could behave differently, so this is not a promise. If a file must never reach an AI, do not count on it.

Fortlet reads four settings from Codex's own settings file (which model you use there, how hard it thinks, how fast, and where Codex keeps your sign-in), so that ChatGPT answers the way you are used to. It does not open the sign-in itself.

What Claude can open when it builds an app is explained under "Build an app in a project". In any other chat Claude has no way to open files, apart from the ones you attach.

## Using it

- **Just ask.** Claude answers simple things itself and brings in a teammate when it helps. Each handoff shows as a card with the brief Claude wrote, the status, and the result.
- **Pick who does the work** by typing `@` in the message box: `@chatgpt`, `@gemini`, `@grok`, `@open` (once you have added an open model, see below), `@claude` (Claude alone, no handoffs) or `@all` (a council: everyone answers, Claude gives a verdict and says where they disagreed). To pick a model too, type a colon: `@chatgpt:` and `@gemini:` show the ones you can choose, such as `@gemini:carbon`. The list is in `config/providers.yaml`, and you can change it in Settings when a company brings out a new model. A name that is not on the list is not sent.
- **Pick who answers** in the menu at the top of a chat: one of four Claude models, or your own Codex or Antigravity tool. You can switch in the middle of a chat. See "Switch to another AI".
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
- **"Claude's safety check stopped ...":** sometimes Anthropic's own safety check stops a Claude model halfway, and another Claude model writes the rest. A line under the answer then says which one took over. It is for that answer only.
- **Deleting a chat** first tells you how much it spent. Deleting it also takes that money out of this month's count toward your limit.
- **Save to Obsidian** (button at the top of a chat) writes the conversation as a note in your vault, in a folder named `Fortlet`. Choose your vault in Settings first. Pictures from websites are saved as links, so that opening the note does not load them.
- **Memory** (off until you turn it on in Settings): a folder of plain notes, one page about you and one per project, that Claude reads when a chat starts. It belongs to Fortlet, not to a Claude account, so switching accounts keeps it. Say "remember this" and it is saved at once, with a card. When Claude wants to remember something by itself, you press Keep or Don't keep. You can edit or delete the notes in Settings or in Obsidian, and a change counts from the next chat. Put the folder in your vault or anywhere else; Fortlet reads and writes only inside it. Passwords and keys are refused, going by their look. ChatGPT, Gemini, Grok and open models do not get the notes. A project's memory page is separate: it is Fortlet's own record of goal, plan and what was done, while these notes hold what you chose to remember.

| Shortcut | What it does |
|---|---|
| `Cmd+K` | Jump to the conversation search. Enter opens the top match. |
| `Cmd+Shift+O` | New chat |
| `Ctrl+Cmd+arrow` | Side by side: go to the panel on that side |
| `Enter` / `Shift+Enter` | Send / new line |
| `@` | Pick a teammate, and with a colon after the name its model |

**Pages** (bottom of the sidebar):

- **Model library**: find open AI models, download them to this Mac, and choose the one behind `@open`.
- **Usage**: who did the work per day (the last 7 or 30 days, and earlier ones), which Claude models answered, which chats used the most, what Claude and the other paid services have cost this billing cycle, and how your teammates did. A chat you delete disappears from the history too.
- **Providers**: which teammates are ready, with the fix for any that are not.
- **Settings**: budgets, caps, default model, where Grok's X search runs, your own open model, your Obsidian folder, and the teammate list.

## Switch to another AI

The menu at the top of a chat decides who answers. In a Claude chat, Claude answers and brings in the others. You can also pick a tool that you installed and signed in to yourself: OpenAI's Codex or Google's Antigravity. Then Fortlet passes your message to that tool and shows its answer, on the plan you have with that company, and Claude does not cost anything for those answers.

In the menu, and in the rest of this page, they go by the names of the AIs behind them: ChatGPT for Codex, and Gemini for Antigravity.

- **What it gets:** the text of the chat, and the files you attach to the message itself. In a long chat it gets the latest part and your first message, together about 10,000 words, and a line under the answer says when something was left out. Files from earlier messages are not sent again.
- **Fortlet asks first** when others wrote in the chat before: "ChatGPT will get the text of this chat. Carry on?" Your yes counts for that AI in that chat.
- **For one message only,** type `@claude`, `@chatgpt` or `@gemini` in such a chat. The next message goes to the one in the menu again.
- **Less than with Claude:** ChatGPT and Gemini answer here in words only. They make no pictures and cannot bring in other AIs. For that, write `@claude` and the teammate, such as `@claude @chatgpt`, or pick Claude again. `@claude` by itself means that Claude answers alone.
- **When Claude cannot be paid:** if your Anthropic credit, the monthly limit or your Claude plan's limit runs out during an answer, a button offers "Carry on with ChatGPT", if its tool is on this Mac. It sees what Claude already wrote and goes on from there.

ChatGPT and Gemini are only in the menu when their tool is on this Mac.

## Build an app in a project

A project is one folder on your Mac. In a chat that belongs to a project, Claude can make and change files in that folder and run commands there, such as a build or a test. You say what you want, and Claude writes the code.

**Start one** with the two buttons at the top of the sidebar. **New project** makes an empty folder in "Fortlet projects" in your home folder. **Open a folder** is for something you already have. The usual folders that hold many things, such as Documents, Downloads or a whole cloud drive, are refused. Fortlet cannot know all of them, so pick the folder of one app: Claude can open everything in it.

**Choose how much Claude may do alone,** in the menu with the project's name at the top of the chat:

- **Build freely in this folder** (how a new project starts): Claude changes files and runs commands without asking.
- **Ask me first:** each change, command and website waits for your OK on a card.

In both, Claude can search the web without asking, and the words it searches for can come from your project. Opening a page on a new website asks first.

**The main chat.** Each new project starts with one main chat. For a project you already had, press "Start a main chat" in the sidebar; your old chats stay as they are.

- You ask for everything there. A question or a tiny change is done in the main chat itself. For real work, Claude starts a **helper chat** with a short brief, and you can keep talking meanwhile. While a helper works, the main chat can look at the files but not change them.
- **A card** in the main chat shows how the helper is doing. If it has a question, you answer it on the card. **Open** shows the helper's whole chat, **Stop** ends it, and **Do it here** stops the helper and lets the main chat do the work itself.
- **The report.** When the helper is done, the card says what changed, how it was checked and what is still open. Fortlet keeps its own record of the commands that ran. A check that never ran cannot be in the report, and one that failed is shown as failed. It does not judge whether a check was a good one.
- **Undo this job** puts back everything that helper did.
- One helper works at a time in a project. The next job waits in line. If Fortlet closes in the middle, the card says so, and you can carry on from there.

**The memory page** (the Memory button at the top of the main chat) holds the goal, the plan, the decisions and what is done. The main chat reads this page and the latest messages before each answer, and not the whole old talk. So what is not on the page can be forgotten in a long chat. Claude keeps it up to date, and you can correct it. If your project has a file called `The plan.md`, that file is the plan.

A helper reads the files of your project again, so a job in a helper chat can cost more than the same job in one chat. What it costs is counted in its own chat.

**The fence.** macOS keeps the commands that Claude runs inside the project, and Fortlet checks each file that Claude wants to open or change itself.

- The rest of your home folder is closed, and so are other accounts on this Mac, other disks, and Fortlet's own chats and keys. What stays open to read is what belongs to the Mac itself and to installed programs, with their settings and logs. If the fence cannot be put up, Claude does not start.
- In "Build freely", commands can reach npm and PyPI without asking, because nearly all apps get their building blocks there. Any other website shows a card first, once for each website in a project. "Ask again about websites" in the project's menu takes that back, from Claude's next answer on. To cut it off sooner, press Stop.
- One thing is written outside the project. When Claude runs a command in a project that uses Git, Claude's own program adds the line `**/.claude/.cc-writes/` to the list of files that Git ignores in all your projects (`~/.config/git/ignore`). It is harmless.
- Each handoff to another AI asks first, because its brief leaves the fence. Only Claude builds: you cannot switch to ChatGPT or Gemini in a project.

**What the fence does not do.** Everything in the project folder is open to Claude, and what Claude reads goes to Anthropic: also a key or a password that is in there. npm, PyPI and each website you allowed can be sent anything from the project, and a web search can hold words from it. And the fence is only around Claude. When you start the app yourself in Terminal, it runs like any other program on your Mac. The same goes for a code editor or another program that runs things from the folder when you open it there.

**Undo.** Fortlet makes a copy of the project before and after each answer. Under an answer you see how many files changed, and you can open each one to see what changed in it.

- **Undo from here,** under your own message, puts the files back to how they were before that message. That also undoes every later answer in that chat. You see the list of files first, and nothing happens until you agree.
- **Bring it back** takes an undo back, until Claude changes something again.
- Files you changed yourself between two answers stay as they are, and the list says so. What you or your app change in the folder while Claude is working is undone too, because Fortlet cannot tell it apart.
- A file comes back with its contents, and not with everything around it: Finder tags are gone, and a deleted file that only you could open can be open to other accounts on this Mac again (`.env`, `.pem` and `.key` files stay private). Empty folders are not kept either.
- Not covered: anything outside the folder (a message that was sent, a database on the internet), downloaded packages and build output such as `node_modules`, a folder inside the project that has a Git history of its own, and files and folders that Fortlet has no permission to open. If a project is bigger than 1 GB, Fortlet asks whether it may leave out the biggest files. Claude can then still change those, and undo cannot put them back. If Claude moves a file of yours out of a place that is not covered, undo can delete it or put an older file over it. So look at the list first.
- After each answer, Fortlet deletes this project's copies that are older than 30 days or belong to a deleted chat. When the copies of all your projects together pass 5 GB, the oldest go sooner. In a project you no longer use, they stay. They hold everything the project holds, also passwords. Removing a project from Fortlet deletes its copies, and leaves your files alone.

Undo is for going back a step. It is not a backup of your project.

**What it cannot do yet.** Fortlet cannot show you the app: Claude tells you which file to open, or which line to type in Terminal. Claude may not leave a program running after its answer, so it cannot start a website and look at it. Fortlet refuses the commands that do that, but it cannot see into every script: a program that slips through keeps running inside the fence until it ends or you restart your Mac. A command that takes too long is ended: after two minutes, or up to ten when Claude asks for more time. Two chats in the same project take turns.

## Copies of your chats

Fortlet copies the file with your chats once a day, and before each update that changes that file. The copies are in `data/chat-backups/`, with the date in their name. The newest seven stay. If the copy before an update fails, the update does not happen.

**A chat you delete stays in the copies that were made before that,** until seven newer ones have replaced them. To take it out of those copies sooner, delete those files in `data/chat-backups/`. Traces of its text can also stay inside `fortlet.db` and `fortlet.db-wal` for a while.

The copies hold the text of your chats, not the pictures and attachments, and they are on the same disk. So also copy the whole `data` folder to another disk now and then.

To go back to one:

1. Stop Fortlet with `Ctrl+C`.
2. In the `data` folder, make a new folder and move `fortlet.db` into it, and `fortlet.db-wal` and `fortlet.db-shm` too if they are there.
3. Copy the file you want from `data/chat-backups/` to `data`, and name it `fortlet.db`.
4. Start Fortlet. Chats from after that copy are only in the folder you made.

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

Only the first one is needed for normal use, and not even that one with your own Claude Code. The others turn on more things that cost money:

| Line in `.env.local` | What it turns on |
|---|---|
| `ANTHROPIC_API_KEY` | Claude. Without it, and without your own Claude Code, only ChatGPT and Gemini can answer, in a chat where you pick them at the top. |
| `XAI_API_KEY` | Grok through xAI's paid service. Used for X search on accounts where the Grok tool cannot search X, and for any Grok handoff while the Grok tool is signed out or out of quota. It runs without asking while spend is under the Grok monthly cap, and stops at the cap. In two real runs one X search cost $0.47 and $0.75, so a $5 balance is about seven searches. |
| `HF_TOKEN` | An open model on Hugging Face's servers, if you choose that in Settings. Not needed for a model on this Mac. |

Fortlet uses only the keys in `.env.local`, also when another key is set for your whole Terminal. Restart the app after changing the file. Keys are never shown in the app or written to its logs.

## Where things are

| Folder or file | What is in it |
|---|---|
| `data/` | Everything the app saves: your conversations (`fortlet.db`, and Claude's own record of each one in `claude/`, unless it ran through your own Claude Code), generated images, attachments, a log per handoff, the copies of your chats (`chat-backups/`) and the copies for undo (`undo/`). Never committed. Copy this folder to back up. The app saves the full location of each picture and attachment, so if you move the project (or restore `data/` somewhere else), pictures and files in old chats stop showing until those saved locations are rewritten (the `path` column of the `artifacts` table in `fortlet.db`). Chats and their text are not affected. |
| `Fortlet projects` in your home folder | The apps you start with New project, one folder each. |
| The memory folder you chose | Your memory notes, when the memory is on. It is outside `data/`, so copy it too when you back up. |
| `config/providers.yaml` | The teammate list: who is switched on, what each is good at, and the models you can pick for ChatGPT and Gemini. Editable in Settings. |
| `prompts/orchestrator.md` | Claude's instructions: when to hand work off, and how to write its answers. Change it to your taste. |
| `prompts/project.md` | What Claude is told besides, when it builds in a project. |
| `prompts/main-chat.md`, `prompts/helper-chat.md` | What the main chat of a project and its helper chats are told: when to start a helper, and how to report. |
| `app/`, `components/`, `lib/` | The app itself: pages, on-screen pieces, and the logic (one file per teammate in `lib/providers/`). |
| `tests/` | The automatic checks and the stand-in tools they use. |

## Checking that it works

```bash
npm test
```

About 45 seconds. Runs every teammate's code against stand-in tools in `tests/fake-clis/` that play success, out of quota, signed out, and a hang, and the open model against a pretend Ollama and a pretend Hugging Face on this Mac, plus checks on budgets, caps, mentions, attachments, the Obsidian note, the copies of your chats, and undo. The fence is tried for real: Claude's own program runs with a made-up script instead of the AI, and tries to get out. These checks need a Mac with Git. It never contacts a real AI, never uses your keys and never touches your real conversations.

```bash
npm run test:smoke
```

Opens the app in Google Chrome (which must be installed) on its own port with an empty data folder, clicks through the pages, and checks the `@` menu and the shortcuts. Only a stand-in for Claude answers, so it costs nothing.

If `pnpm` works as its own command on your Mac (after `corepack enable pnpm`, or after installing it as above), then `pnpm test`, `pnpm dev` and `pnpm run doctor` do the same things as the `npm run` lines above. Without that, `corepack pnpm test` works too.

## If something goes wrong

- **"Claude needs your own Anthropic API key":** put it in `.env.local` as described under "First-time setup", then stop Fortlet with `Ctrl+C` and start it again.
- **The key was rejected, or could not pay:** check the key and the credit balance at https://platform.claude.com.
- **"Claude did not start: your Claude Code ...":** run the line in the message in Terminal, such as `claude auth login`, and send your message again.
- **"Your Claude plan's limit is reached":** wait until the time in the message, or choose the API key under "How Claude runs" in Settings. That costs money per message.
- **A teammate's dot is red, or a card says "signed out":** open the Providers page. It shows the exact command to run in Terminal.
- **"... was not started: version ... is older than ...":** run the line on the card in Terminal, such as `codex update`, and ask again.
- **"Claude did not start ...":** in a project, Claude only starts when the fence is up and a copy for undo is saved. The message says what is missing. Nothing was changed.
- **"Out of quota":** that plan's allowance is used up for now. The card says when it resets. Fortlet does not try that tool again by itself. The one exception is Grok, and only if you added an `XAI_API_KEY`: then it moves to xAI's paid service.
- **"Ollama is not running":** start it as described under "Add your own open AI model", then ask again.
- **The page will not load:** check the Terminal window running `npm run dev` is still open, and that the address is `127.0.0.1:3100`.
- **"The connection to Fortlet was lost":** Fortlet reconnects by itself and shows what you missed. If the message stays, Fortlet is not running: see the line above.
- **Anything else:** run `npm run doctor`.

## Known limits

- Gemini only runs on a Google plan. When its weekly allowance is used up, Claude researches with its own web search instead.
- X search needs either a Grok plan whose tool can search X, or an `XAI_API_KEY`.
- One open model at a time, for text only. How much text it can read at once depends on the model. On this Mac that is at most 32,768 tokens, very roughly 14,000 words, question and answer together, and less on a Mac with less memory.
- ChatGPT's pictures and file reading can fail if Codex was installed in an unusual way, for example with pnpm. Homebrew and npm are fine.
- The fence of a project and the limits on the other AIs' tools make mistakes and prying much harder. They are not a guarantee.
- One user, one Mac. There are no accounts and it is not meant to be put on the internet.

## Licence

Fortlet is open source under the [MIT licence](LICENSE). It is provided as it is, with no warranty. API keys spend real money, and keeping an eye on that is up to you. The parts it downloads during setup have their own licences, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). One of them is not open source: Anthropic's Claude Agent SDK, which falls under [Anthropic's own terms](https://code.claude.com/docs/en/legal-and-compliance).
