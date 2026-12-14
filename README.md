<div align="center">

<img src="web/public/icon.svg" width="72" height="72" alt="Clauto logo" />

# Clauto

**Usage-aware prompting and Obsidian Kanban autopilot for Claude Code and Codex.**<br />
Know what a prompt costs before you send it, and let autopilot work through your board without eating your whole plan.

<img src="https://img.shields.io/badge/status-pre--release-eb6834?style=flat-square" alt="Pre-release: no tagged release yet" />
<img src="https://img.shields.io/badge/Claude_Code-CLI-D97757?style=flat-square&logo=claude&logoColor=white" alt="Claude Code" />
<img src="https://img.shields.io/badge/Codex-ChatGPT-10A37F?style=flat-square&logo=openai&logoColor=white" alt="Codex (ChatGPT)" />
<img src="https://img.shields.io/badge/Obsidian-Kanban-7C3AED?style=flat-square&logo=obsidian&logoColor=white" alt="Obsidian Kanban" />
<img src="https://img.shields.io/badge/Node-%E2%89%A5%2024.12-5FA04E?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node 24.12 or later" />
<img src="https://img.shields.io/badge/platform-Linux%20%7C%20macOS%20%7C%20Windows-informational?style=flat-square" alt="Linux, macOS and Windows" />
<img src="https://img.shields.io/badge/telemetry-none-2ea44f?style=flat-square" alt="No telemetry" />
<img src="https://img.shields.io/badge/license-personal_use-lightgrey?style=flat-square" alt="Personal-use license" />

</div>

## Contents

<table>
<tr>
<td valign="top" width="25%">

**[🧭 Overview](#-overview)**
- [What is Clauto?](#what-is-clauto)
- [Highlights](#highlights)

**[🚀 Getting started](#-getting-started)**
- [Requirements](#requirements)
- [Install](#install)
- [First steps](#first-steps)

</td>
<td valign="top" width="25%">

**[💻 Using Clauto](#-using-clauto)**
- [Everyday commands](#everyday-commands)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Arranging the Cockpit](#arranging-the-cockpit)
- [Prompt mode](#prompt-mode)
- [Simple mode](#simple-mode)
- [Projects](#projects)
- [Plain Markdown lists](#plain-markdown-lists)
- [Desktop widget](#desktop-widget)
- [Phone access](#phone-access)

</td>
<td valign="top" width="25%">

**[🤖 Autopilot](#-autopilot)**
- [The life of a card](#the-life-of-a-card)
- [Icebox ideas](#icebox-ideas)
- [Linked notes](#linked-notes)
- [Card notes](#card-notes)
- [Picking the model](#picking-the-model)
- [Effort dial](#effort-dial)
- [Learning from outcomes](#learning-from-outcomes)
- [Self-check](#self-check)
- [Retries](#retries)
- [Budgets](#budgets)
- [Running ahead](#running-ahead)
- [Pacing](#pacing)
- [Controls](#controls)
- [Git safety](#git-safety)
- [Crash safety](#crash-safety)
- [Review & push](#review--push)
- [Refining a card](#refining-a-card)
- [Running a branch or trying a card](#running-a-branch-or-trying-a-card)

</td>
<td valign="top" width="25%">

**[🔀 Providers and usage](#-providers-and-usage)**
- [Claude, Codex, or both](#claude-codex-or-both)
- [Setting up Codex](#setting-up-codex)
- [Subscription or API key](#subscription-or-api-key)
- [Where the usage numbers come from](#where-the-usage-numbers-come-from)

**[🔒 Security and privacy](#-security-and-privacy)**
- [Permissions](#permissions)
- [Data and privacy](#data-and-privacy)

**[📚 Reference](#-reference)**
- [Accessibility](#accessibility)
- [Troubleshooting](#troubleshooting)
- [How it fits together](#how-it-fits-together)
- [Development](#development)

**[📜 License](#-license)**

</td>
</tr>
</table>

---

## 🧭 Overview

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/dashboard-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/dashboard-light.png" />
  <img src="docs/screenshots/dashboard-dark.png" alt="The Clauto dashboard: Claude and Codex usage gauges for the 5-hour window and the week, the autopilot panel with its effort dial and project lanes, the prompt composer with a usage estimate, and a chart of usage over time" width="100%" />
</picture>

### What is Clauto?

Clauto sits between you and the AI coding CLIs you already use, **Claude Code** and **Codex (ChatGPT)**, and does two things:

<table>
<tr>
<td width="50%" valign="top">

**💬 Prompt mode**

Choose Claude or Codex, then type a prompt. Before you send it, Claude shows an **estimated usage range**, such as `~2–4% of 5h window`. Codex records tokens and reads your ChatGPT quotas separately.

A dial with **Low / Balanced / Max** picks the model and effort, or you choose them yourself. Your prompt is sent **exactly as written**. The only addition is a short "work economically" note on Low, appended after it.

After each Claude run, Clauto compares actual usage with the estimate and uses the difference to improve future estimates.

</td>
<td width="50%" valign="top">

**🤖 Autopilot**

Clauto takes the top card of ***This week*** on each project's board and moves it **This week → Doing → Testing**, or to **Blocked** with the reason written on the card.

Each card gets its own `clauto/*` branch, runs headless with the project's allowlist, has to pass your test command, and is committed **as you**. You review the result and merge it with one button.

It stays within a **budget per 5-hour window** and a **weekly cap**, so there is always some of your plan left for you.

</td>
</tr>
</table>

Everything runs locally: **one Node process, one SQLite file**, and the `claude` and/or `codex` CLIs you already use. It works on **Linux, macOS and Windows**.

### Highlights

| | |
| :-- | :-- |
| 📏 **Usage estimates** | Each prompt shows a range against your 5-hour window before it runs. A regression fitted on your own runs corrects the range from the first run on. |
| 🪜 **Model ladder** | Cards are sized by what they ask for. A rename runs on Sonnet at low effort, a feature that reaches into several parts on Opus at high, and only the biggest changes go further. You can set the weakest and strongest model autopilot may use. Tags like `#opus max` take precedence. |
| ⚖️ **Auto provider** | Each card runs on whichever account, Claude or Codex, has more room left under its own limits. Paired mode lets one implement and the other review. |
| 🧠 **Learns from outcomes** | Clean, retried, blocked or sent back: the next pick for that card size moves up or down by up to two rungs. |
| 🛡️ **Git-safe by design** | One branch per card, no force-pushes, no pushing unless you allow it, and your commits carry no AI attribution. |
| 📅 **Weekly pacing** | The weekly cap is split into days that start from your real weekly reset. Effort is leaned up or down by one step to stay on pace. |
| ⏰ **5-hour window schedule** | Say what you want of each day, like 3 hours left when you get to work and a new window when you get home. Clauto starts each window when your goals need it, and *Plan my day* finds the times that fit the most windows into your hours. |
| 💾 **Crash-safe** | Every step is written to SQLite before it happens. After a restart an interrupted task resumes its saved CLI session. |
| 🧪 **Try before merge** | **Run** starts the app from any branch, and **Try it** from a card's branch, in a separate worktree, so your checkout isn't touched. |
| ⏱️ **Desktop widget** | A small bar on the edge of your screen shows, per provider, whether you're under-using, using well or over-using your week. |
| 📱 **Phone-ready PWA** | Use it from your phone over your LAN with a PIN, or over Tailscale without one. |

---

## 🚀 Getting started

### Requirements

| Requirement | Notes |
| :-- | :-- |
| **Node ≥ 24.12** | The TypeScript server runs directly with Node's type stripping, with no build step. The installer can provide one. |
| **`claude`** (Claude Code) and/or the current **`codex`** CLI | On your `PATH`, already logged in. |
| **git**, with your name and email set | Autopilot commits as you: `git config --global user.name "Your Name"` and `git config --global user.email you@example.com` |

> [!NOTE]
> Only **git** has to be there beforehand (`winget install Git.Git` on Windows, `xcode-select --install` on macOS, your package manager on Linux). If Node or Claude Code is missing, the installer offers to install it for you.

### Install

> [!NOTE]
> **1.0.0 isn't out yet.** The installer and `clauto update` follow the `main` branch, so you always get the latest code; see the [CHANGELOG](CHANGELOG.md) for what 1.0.0 will include. Once it's released, the desktop app is the easy way in.

#### The desktop app

Download it from the [latest release](https://github.com/qwzynx/Clauto/releases/latest) and open it like any other app:

| System | File |
| :-- | :-- |
| Windows | `Clauto-…-win-x64.exe` |
| macOS | `Clauto-…-mac-arm64.dmg` (Apple silicon) or `-mac-x64.dmg` (Intel) |
| Debian, Ubuntu, Mint | `Clauto-…-linux-amd64.deb` (`arm64.deb` on ARM) |
| Fedora, RHEL, openSUSE | `Clauto-…-linux-x86_64.rpm` (`aarch64.rpm` on ARM) |
| Any other Linux | `Clauto-…-linux-x86_64.AppImage` (needs FUSE 2: `sudo apt install libfuse2t64` on Ubuntu 24.04) |

The app has everything Clauto runs on built in: no Node.js, npm or checkout to install. You still need **Claude Code** (or Codex) logged in, and **git** for autopilot. It starts with your computer, stays in the tray when its window is closed, and updates itself from *Settings → About* (on macOS that button opens the new download). **Beta updates** there adds betas built from the `main` branch: the newest changes, before they're in a release. It is on if what you installed is a beta. It replaces a background service the installer below set up, using the same data.

The builds aren't signed yet, so the first start asks once: on macOS, open it from *System Settings → Privacy & Security → Open Anyway*; on Windows, click *More info → Run anyway*.

#### The installer (from source)

**Linux and macOS**

```sh
curl -fsSL https://raw.githubusercontent.com/qwzynx/Clauto/main/install.sh | bash
```

**Windows** (PowerShell or Command Prompt)

```bat
powershell -ExecutionPolicy Bypass -c "irm https://raw.githubusercontent.com/qwzynx/Clauto/main/install.ps1 | iex"
```

This clones Clauto into `~/.clauto` (Windows: `%LOCALAPPDATA%\Programs\Clauto`; set `CLAUTO_DIR` to choose another folder) and runs the installer from there. **Running it again updates that copy.** If you already have a checkout, run `./install.sh` (Linux, macOS) or `install.cmd` (Windows, or double-click it) in it instead.

#### What the installer does

- [x] **Checks for git**, and stops with how to install it if it's missing. It never installs git itself.
- [x] **Asks before installing anything else**, and installs nothing if you say no (Enter means no; pass `--yes` to agree up front):
  - **Node.js**: only offered if there's no Node ≥ 24.12 already. It downloads the official build from nodejs.org, checks its checksum and unpacks it into `.runtime/node` in the checkout, so no admin rights are needed and your system Node stays as it is. The `clauto` command and the service use it from there.
  - **Claude Code**: with its official installer. Run `claude` once afterwards to log in.
- [x] **Installs dependencies and builds the UI.**
- [x] **Adds a `clauto` command** in `~/.local/bin` (on Windows it also puts that folder on your `PATH`).
- [x] **Adds Clauto to your app launcher**: the app menu on Linux, `~/Applications` (Spotlight, Launchpad) on macOS, the Start menu on Windows.
- [x] **Sets up a background service**, so Clauto runs 24/7, restarts if it crashes or its server code changes (after the running task finishes) and starts when you log in:

  | OS | Service |
  | --- | --- |
  | Linux | systemd user service; optionally also starts on boot, before login |
  | macOS | launchd agent (`~/Library/LaunchAgents/com.clauto.server.plist`) |
  | Windows | hidden launcher in your Startup folder that keeps the server running |

- [x] **Asks for a PIN** for phones on your LAN (and on Linux, whether to start on boot).
- [x] **Opens the app.**

<details>
<summary><b>Installer flags</b></summary>

<br />

| Flag | Effect |
| :-- | :-- |
| `--boot` / `--no-boot` | Skip the start-on-boot question (Linux) |
| `--no-service` | Start Clauto only on demand |
| `--port 4711` | Pick the port |
| `--yes` | Install a missing Node or Claude Code without asking |

Pass them to `install.cmd` the same way on Windows, or to the one-liner with:

```sh
curl -fsSL https://raw.githubusercontent.com/qwzynx/Clauto/main/install.sh | bash -s -- --no-service
```

</details>

### First steps

1. **Open Clauto** with `clauto open`, or from your app launcher.
2. **Add your providers** in **Settings → Providers & billing**: Claude, Codex or both. A first start adds the CLI it finds.
3. **Add a project** in **Projects → Add project**: the git repo, its Kanban board (or a Markdown task list) and a test command. See [Projects](#projects).
4. **Plan some work**: put cards in the board's **This week** lane, top card first.
5. **Start autopilot** from the Autopilot panel on the dashboard, and check its work in [Review & push](#review--push).

A checklist on the dashboard walks you through the same steps the first time.

---

## 💻 Using Clauto

### Everyday commands

| Command | What it does |
| --- | --- |
| `clauto open` | Start if needed and open Clauto's window, or bring it to the front when it is already open (same as the launcher icon) |
| `clauto status` | What autopilot is doing and current usage |
| `clauto start` / `stop` / `restart` | Control the background server |
| `clauto logs -f` | Follow the server log |
| `clauto set-pin` | Set or change the PIN for LAN devices |
| `clauto phone` | Serve Clauto over HTTPS in your tailnet and show a QR code to install it on your phone |
| `clauto update` | `git pull`, reinstall, rebuild and restart |
| `clauto uninstall [--purge]` | Remove the service, command and launcher entry (`--purge` also deletes your data) |

Clauto checks for updates in the background whenever the server starts or you open the app, by comparing its checkout with the upstream `clauto update` pulls from. To check again, open the **Clauto** menu (the mark at the start of the top bar) or **Settings → About** and press **Check**. When new code is available, a dot appears on the mark and the button becomes **Update**: it runs the same steps as `clauto update` (`git pull --ff-only`, install dependencies, rebuild), then restarts Clauto and reloads the page. Wait for running tasks, prompts and reviews to finish before updating. If `git pull` refuses because of local changes or commits, the error is shown and nothing is discarded.

`clauto open` and the launcher icon open Clauto in **one window of its own**. Opening it again, from the launcher, the command line or the desktop widget's *Open Clauto*, brings that window forward instead of adding another. The window runs on Clauto's desktop runtime ([Electron](https://www.electronjs.org), the same one the [desktop widget](#desktop-widget) uses). Where the runtime isn't installed, Clauto opens as an app window of Chrome, Edge, Brave or Chromium, or in your default browser, and still only once. *Settings → Running 24/7 → Clauto's window* installs the runtime (about 100 MB), or keeps the browser window if you prefer it. Closing the window doesn't stop anything, because the background service does the work.

> [!NOTE]
> On Wayland the desktop decides whether a window may come to the front. Started from the app launcher, Clauto's window does; started from a terminal, some desktops only mark it as wanting attention.

### Keyboard shortcuts

<table>
<tr>
<td valign="top">

| Keys | Action |
| :-- | :-- |
| <kbd>Ctrl</kbd> <kbd>K</kbd> | Command palette |
| <kbd>/</kbd> | Focus the prompt |
| <kbd>Ctrl</kbd> <kbd>Enter</kbd> | Send prompt |
| <kbd>Ctrl</kbd> <kbd>.</kbd> | Stop the running prompt |
| <kbd>Alt</kbd> <kbd>1</kbd> / <kbd>2</kbd> / <kbd>3</kbd> | Dial preset Low / Balanced / Max |
| <kbd>Ctrl</kbd> <kbd>S</kbd> | Save changes |

</td>
<td valign="top">

| Keys | Action |
| :-- | :-- |
| <kbd>G</kbd> then <kbd>D</kbd> | Dashboard |
| <kbd>G</kbd> then <kbd>H</kbd> | Board history |
| <kbd>G</kbd> then <kbd>R</kbd> | Runs |
| <kbd>G</kbd> then <kbd>P</kbd> | Projects |
| <kbd>G</kbd> then <kbd>S</kbd> | Settings |
| <kbd>?</kbd> · <kbd>Esc</kbd> | All shortcuts · close |

</td>
</tr>
</table>

On macOS use <kbd>⌘</kbd> instead of <kbd>Ctrl</kbd>. Single-key shortcuts can be turned off in **Settings → Accessibility**.

### Arranging the Cockpit

The Cockpit is made of boxes on a grid of 12 columns. To choose what is on it and where, press **Arrange** at the top of the Cockpit, or pick *Arrange the Cockpit* in the command palette.

- **Move a box** by dragging it. A box dropped onto another trades places with it where it fits. Otherwise the other box moves down, and every box floats up into any space above it.
- **Resize a box** by dragging its bottom-right corner. It snaps to the columns and rows. Each kind of box has a smallest and a largest size, so a chart can't be squeezed until it's unreadable.
- **Add a box** with **Add a box**. You can add:
  - from the Cockpit: *Usage*, *One account*, *Autopilot*, *Today* and *Windows today*
  - from your projects: *Projects*, and *Project board*, a project's full board, where you can move, add and run cards
  - from Insights: *Key numbers*, *Usage over time*, *Estimate against actual*, *Cards per day*, *Where usage went*, *Models used* and *Where it's heading*
- **Choose what a box shows.** A box that can show an account, a project or a period has a sliders button for choosing which one. You can have one box per account or project.
- **Remove a box** with its ✕. **Undo** (<kbd>Ctrl</kbd> <kbd>Z</kbd>) takes back the last change, and **Reset** brings back the Cockpit as it came.
- **With the keyboard:** focus a box and use the arrow keys to move it. <kbd>Shift</kbd> with an arrow resizes it, and <kbd>Delete</kbd> removes it.

Each change is saved straight away on the Clauto server, so your computer, your phone and the app window all show the same Cockpit. In a narrow window the boxes stack in one column, in the order they read on the grid. There you can add and remove boxes, but moving and resizing needs a wider window. The Autopilot box is hidden in [simple mode](#simple-mode) and comes back in its place when you switch back.

### Prompt mode

The prompt composer is on the dashboard.

1. **Pick a provider**: Claude or Codex (ChatGPT). Follow-ups stay with the original provider and project.
2. **Pick a project** to run in.
3. **Type your prompt.** Claude shows an estimated range against your 5-hour window as you type, e.g. `~2–4% of 5h window`.
4. **Set the dial** to Low, Balanced or Max, or choose a model and effort yourself.
5. **Run.** The prompt is sent exactly as written. On Low, a short "work economically" note is appended after it.

After every Claude run, the actual usage is compared with the estimate. Prompts, autopilot tasks and Icebox idea runs each learn their own cost, so one kind doesn't skew another. Every run's page shows what it used next to what was estimated:

<p align="center">
  <img src="docs/screenshots/run-detail.png" alt="A run's details: Claude, sonnet at high effort, used 0.98% of the 5-hour window against an estimate of 0.3–1.4%, marked in range, with its duration and token counts" width="100%" />
</p>

### Simple mode

If you'd rather write every prompt yourself, turn on **Settings → Mode → Simple mode**, or pick *Simple* in the first-run checklist on the dashboard. You can switch back at any time. Your projects, boards, branches and history stay as they are.

Simple mode turns autopilot off and hides it everywhere: the autopilot panel on the Cockpit, the Queue, the play controls in the bottom bar, the per-project autopilot switches, and the Limits, Active hours and Smart picks settings. Everything else stays: the prompt composer with its estimates, the usage dials, Insights, the 5-hour window schedule, usage alerts, the board, Review & push, Run and Try it, the terminal, the desktop widget and phone access. With no autopilot budget to keep to, the dials measure each account against its own limit.

Cards still get branches of their own, so there is something to review and merge. Instead of autopilot picking them, you run them yourself:

1. On a project's board, press **▶** on a *This week* card, or choose **Run…** from any card's ⋯ menu.
2. **Write the prompt.** It starts as the card's own text. Whatever you write is sent in its place, and the card's self-check and review hold the work to it.
3. **Pick the model** with Low, Balanced or Max, or choose a model and effort yourself. The estimate updates as you go.
4. **Run.** The card moves to Doing, runs on its own `clauto/*` branch with the project's tests, is committed as you, and waits in Testing. [Review & push](#review--push) merges it as usual.

While a card runs, the bottom bar shows it with **Pause** and **Stop**. A paused card waits with its work parked on its branch until you press **Continue**, there or in its ⋯ menu. Only one card runs at a time. A card won't start while a prompt, a merge or a follow-up is running in its project, or while the repository has uncommitted changes.

### Projects

In **Projects → Add project**, set:

| Field | What it's for |
| :-- | :-- |
| **Project folder** | The git repo the AI works in. |
| **Kanban board** | The Obsidian Kanban `.md` file, a [plain Markdown task list](#plain-markdown-lists), or the folder it's in (a folder with no Kanban board falls back to its `TODO.md`, `TASKS.md`, `ROADMAP.md` or `BACKLOG.md`). Clauto reads and writes only this file in your vault, plus it reads the notes a card links to (see [Linked notes](#linked-notes)). Use *Create board / Add missing lanes* to get the standard lanes. You can also copy [`templates/Project Board.md`](templates/Project%20Board.md) into your vault's templates folder and make boards from it in Obsidian, or start from [`templates/Project Tasks.md`](templates/Project%20Tasks.md), a plain task list without the Kanban front matter and settings. Drop a `.md` file on the project's page to make it the board, and use *Edit* on the Board panel to change the file in Clauto. |
| **Test command** | Run after every card. A failure gets repair runs (two by default), then the card is blocked. **Tests** sets how long the command may run and how often it may run on one card. |
| **Base branch** | Every new card's `clauto/<slug>` branch starts here. |
| **Model & effort** | The **dial** (Low / Auto / Max), or a pinned model and effort, plus the autopilot provider. |
| **Allowed permissions** | The tool allowlist. See [Permissions](#permissions). |
| **Extra instructions** | Optional text added to every run in the project. |
| **Chats** | Whether a card may continue the chat of the card before it: *Auto* (a quick AI check decides whether the two are related), *Always* or *Never*, and how many cards one chat may hold. See [One chat for related cards](#one-chat-for-related-cards). |
| **Checking its work** | [Self-check](#self-check) for this project: as in Settings, always or never. |
| **Icebox ideas**, **Cards per day** | Whether autopilot keeps its own ideas in this project's Icebox, and the most cards it starts here per day (0 for no limit). |
| **Environment** *(optional)* | `NAME=value` lines set for the AI, the test command and the run commands of this project. |
| **Icon** *(optional)* | An image in the project folder to use instead of the icon Clauto finds. |
| **Push branch** *(optional)* | The branch *Review & push* merges finished cards into and pushes. Empty means the base branch. |
| **Run command** + **app address** *(optional)* | How to start the app, so you can [try a card](#trying-a-card) before merging it. |

The standard lanes:

```
 🧊 Icebox │ 📥 Backlog │ 📅 This week │ 🔨 Doing │ ⛔ Blocked │ 🧪 Testing │ ✅ Done
  ideas      yours        autopilot's     ─────── autopilot moves cards here ───────
                          queue
```

Projects are an **ordered list**, and autopilot goes through them by priority (drag to reorder). *Copy these settings to a new project*, at the foot of a project's settings, starts another project from the same choices.

On a project's **Board** tab you can work on the board without opening Obsidian: click a card to edit its title and text, drag it to another place or lane, add cards at the foot of a lane, or open a card's ⋯ menu to move it, **Run next** (it goes to the top of This week and autopilot takes this project first), **Answer & retry** a blocked card, or delete it. Each change is written to the board file straight away.

<details>
<summary><b>Tags, the dial and pinned models</b></summary>

<br />

A card can override the project's model and effort with a tag such as `#opus max` or `#sonnet`. **A tag always wins** and takes any Claude model, on the ladder or not:

```
#opus max            #sonnet              #fable high
#claude-opus-5-5 xhigh
#opus/max   #opus-max   #opus_max   #opus:max   #{{opus max}}
```

The dial reads **Low / Auto / Max**. On **Auto** (the default), autopilot sizes up each card and picks the cheapest option that does it well: a typo fix or a rename runs on the first rung above Haiku, and bigger cards climb to the strongest model and effort. A card is sized by what it asks for, not by how long it is (see [Picking the model](#picking-the-model)). **Low** and **Max** keep it to the cheaper or stronger part of the ladder.

</details>

<details>
<summary><b>Push branch, for teams</b></summary>

<br />

When several people run Clauto on the same repo, each can pick a push branch of their own (e.g. `alice/autopilot`) and open pull requests from it, so nobody pushes straight to `main`. If the branch doesn't exist yet, the first merge creates it from its copy on the remote, or else from the base branch. New cards always start from the configured base branch.

</details>

### Plain Markdown lists

You don't need Obsidian. Any `.md` file without Kanban front matter works as a task list: `## Section` headings with bullets under them (`- task`, `* task` or `- [ ] task`, with indented lines as the task's details).

- **Every section is work to do**, top to bottom, and its open tasks count as This week. Ticked tasks (`- [x]`) are skipped, and so are bullets in code blocks or front matter.
- **Clauto keeps its own sections at the end of the file.** It adds `## Doing`, `## Testing`, `## Blocked` and `## Done` there the first time a task goes to one of them. Tasks in Done get a ticked box.
- **Connecting a list tidies it once.** When you save a project with a new list, tasks already ticked off move into `## Done`, in their order. Tasks you tick later stay where they are and count as done.
- **A requeued task goes back to the top of the section it came from.** Clauto remembers that section in the task's hidden marker, and also tells the AI which section the task is from.
- **Sections named after a lane are left alone.** A `## Backlog` or `## Icebox` you write yourself isn't worked on. Add `## Icebox` if you want Clauto's ideas.
- **Ids and notes are HTML comments** (`<!-- clauto:1b8f1a -->`, `<!-- ↳ … -->`), so they stay hidden on GitHub, in VS Code's preview and in Obsidian.

```markdown
## Auth

- Rate limit the API

## Done

- [x] Add login page <!-- clauto:1b8f1a § Auth -->
  with a remember-me box
  <!-- ↳ 2026-10-10 14:02 · made the change · 3% (est 2–7%) · tests pass -->
```

A list inside the repo is fine: like a board, it's never committed as the AI's work.

### Desktop widget

<img src="docs/screenshots/widget.png" alt="The desktop widget opened from the edge of the screen: 35% of the 5-hour limit used on average, with Claude at 69% of its 5-hour limit and 19% of its week, and Codex at 0% and 39%, each with its reset time" width="300" align="right" />

Switch on **Desktop widget** at the top of the dashboard to put a small upright rectangle against the side of your screen, on top of every other window and outside the browser. It shows how well you are using each provider's **week**. Every provider you added gets its own bar; nothing is averaged, so one provider running hot is never hidden by another with room to spare.

- **The fill** rises from the bottom with how much of the week is used.
- **The white tick** is where the week should be by now to end right at your weekly cap: the cap shared out evenly over the week, or by your plan for each day if you set one.
- **The colour** is the provider's own (orange for Claude, green for Codex, violet for Antigravity), tinted by where the week is heading at its current pace, and the bar is ringed in the same state colour. **Yellow**: heading for 75% of the cap or less, so plan you pay for goes unused, shown as a dashed outline up to the tick. **Green**: heading to land near the cap. **Red**: heading 10% or more past the cap, so it runs out before the reset; the part above the tick is drawn brighter.
- **The lamp** at the top lights up in the worst of those, with its mark (↓, ✓ or ↑) for when colour isn't enough, and the line at the bottom counts down to the next weekly reset.

Folded it stays small, a thin bar per provider. Each step grows out of the one before rather than swapping pages: the same bars get bigger, the box widens, and the words appear around them.

- **Point at it** (it opens as soon as the pointer slows down over it; a cursor only passing over it, such as one flashing at the screen's edge in a full-screen game, changes nothing) for a glance: the verdict in words, and beside each provider's week bar its **5-hour bar** (in the usage blue, with autopilot's 5-hour budget marked, turning red past it), with both percentages and when the 5-hour window resets.
- **Click it** for the two bars, larger, with the words for each under it: the week's use, what is expected by now and when the week resets; the 5-hour use and when it resets. **Open Clauto** sits at the top beside a refresh button, which reads every provider's usage again at once, and a strip down the widget's outer side, its whole height, folds it back.
- **Details**, a button the widget's whole width, adds under each provider the week day by day (each day's use, the days ahead as the current pace would fill them, and a dashed line at an even day's share), where the week will land at the reset, what it will leave unused or when it reaches the cap, and whether autopilot's pacing is raising or lowering effort. The same button takes the details away again.

The widget opens downwards, with the details button at the bottom; placed low on the screen, it opens upwards with the button at the top. Click the fold strip and it folds at once; move the pointer away and it folds a little over half a second later. Drag it along the edge to move it up or down; drag it away from the edge to carry it to the other side of the screen, where it flows back into the edge.

The widget never takes the focus, so clicking it doesn't pull you out of what you're typing in, and the mouse goes straight through everywhere around it. It stays above ordinary windows, maximized ones included, and steps aside for the rest:

- **Full-screen apps, videos and games** cover it, borderless ones too, and get every click; it is back when they close or leave full screen.
- **Apps that keep themselves on top** stay above it.
- **Games that aim with the mouse** keep it, in a window too: while the game hides the cursor (Windows) or holds it (Linux), the widget doesn't react.

On Linux this works on GNOME, KDE Plasma, Xfce, Cinnamon, MATE and the like. Tiling window managers such as Sway or i3 give such a window a place of its own among the tiles, so there it stays always on top, full-screen apps included.

**On an OLED screen**, turn on *Settings → Running 24/7 → Protect an OLED screen*: the widget turns black, dims after a minute without you pointing at it, and goes out while nobody has used the computer for three minutes (on Linux under Wayland, only GNOME tells it so). On every screen it also wanders by a pixel a minute, so no part of it stays on the same pixels.

The widget is off by default. The first time you turn it on, Clauto downloads its desktop runtime ([Electron](https://www.electronjs.org), about 100 MB, once) into `desktop/node_modules`. After that it runs whenever Clauto runs, even with the Clauto window closed, until you switch it off on the dashboard or with *Turn off* in the widget. It appears on the computer Clauto runs on, so the switch isn't shown on a phone. On Linux, where Clauto's service can start before you sign in, the widget appears once your desktop is up. If the dashboard keeps saying there is no desktop session while you are signed in, run `systemctl --user import-environment DISPLAY WAYLAND_DISPLAY XAUTHORITY`; the widget follows within seconds.

<br clear="right" />

### Phone access

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/phone-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/phone-light.png" />
  <img src="docs/screenshots/phone-dark.png" alt="Clauto on a phone: the usage gauges and the autopilot panel, with a tab bar for Home, History, Runs, Projects and Settings" width="260" align="right" />
</picture>

The server listens on all interfaces:

| From | Access |
| --- | --- |
| this computer (`localhost`) | ✅ trusted |
| your Tailscale tailnet (`100.64.0.0/10`) | ✅ trusted |
| other LAN devices | 🔑 PIN once per device (long-lived cookie) |

Set the PIN (6–12 digits) in **Settings → Access**, or with `clauto set-pin`, which asks for it without echoing it. The PIN can only be changed from a trusted address. A tailnet address counts only when it arrives on the tailnet interface.

The API answers only to known host names, and accepts changes only as JSON from its own origin, so web pages you visit can't drive it through your browser. If you reach Clauto under another name, list it in `CLAUTO_ALLOWED_HOSTS` (comma-separated, `*.example.com` allowed) in the service's environment. See [SECURITY.md](SECURITY.md).

<br clear="right" />

#### Install it on your phone

Installing Clauto as an app needs HTTPS, which Tailscale gives your computer inside your tailnet.

1. Install [Tailscale](https://tailscale.com/download) on the computer and on your phone, signed in to the same account.
2. On the computer, open **Settings → Access → Phone app** and press **Set up phone access** (or run `clauto phone`). Clauto runs `tailscale serve` for you. If your tailnet hasn't turned on HTTPS certificates yet, it gives you the page to turn them on, once, and finishes by itself after.
3. Scan the QR code with the phone's camera and tap **Install**.

Clauto is then at `https://<your-pc>.<tailnet>.ts.net` and stays there across restarts. If you open Clauto on the phone at a plain tailnet address instead, it offers the secure one to install from, in a one-time toast and in the Clauto menu. Setting it up is only allowed from this computer or your tailnet, never turns on Tailscale Funnel, and warns you if Funnel publishes the address on the internet.

#### Live status notification

One notification on your phone that stays up to date. Collapsed, it shows the average usage and autopilot's state. Expanded, it shows each account's 5-hour and weekly usage with when it resets (`resets 14:30 · in 2h 10m`), and what autopilot is doing. Its buttons pause or start autopilot, stop it after the current task, or read the usage again. The events switched on in **Settings → Notifications** (a card ready or blocked, a limit hit, an error) show on top of it for 10 minutes and buzz once; everything else updates silently. When Clauto shuts down, it says so instead of leaving old numbers up.

1. Install Clauto on your phone (see above).
2. In the installed app, open **Settings → Notifications → Live status on this device** and allow notifications.

The status is sent with Web Push through your browser's push service (Google's on Android) and is encrypted end to end, so the push service can't read it. Updates are sent as soon as something on the notification changes, and every minute for the countdowns. The buttons reach Clauto directly, so they need your phone on the tailnet.

#### ntfy and other URLs

Clauto can also send each event to a URL: an [ntfy](https://ntfy.sh) topic, or any webhook that takes JSON. With ntfy you get a separate notification per event on your phone, with the project as a tag, a priority that matches the event (a blocked card or an error buzzes harder than a card ready to test), Clauto's icon, and a tap or an *Open* button that opens the project in Clauto. The live status above keeps working alongside it.

1. In **Settings → Notifications → ntfy or another URL**, enter the topic address, such as `http://localhost:8090/clauto` for ntfy running on this computer or `https://ntfy.sh/<a-long-random-name>`, and an access token if your server needs one. Clauto sends a test right away.
2. In the ntfy app on your phone, subscribe to the same topic. With ntfy on this computer, use this computer's tailnet address as the server (`http://100.x.y.z:8090`, shown under the address), so your phone reaches it over Tailscale.

Taps open Clauto at its secure tailnet address when *Phone app* is set up, otherwise at this computer's tailnet address; *More → Taps open Clauto at* sets your own. The **Webhook (JSON)** format posts `{source, kind, priority, title, body, text, project, url, at}` to the address (usage alerts add `event`: `reset`, `soon`, `level`, `start` or `slip`), with the token as `Authorization: Bearer`. The address and token stay on this computer (the app only shows enough of the address to recognise it) and can be changed only from this computer or your tailnet. A send that fails is retried twice and then shown under the address; it never holds up autopilot.

**Live status on ntfy.** Switch on *Live status on ntfy* under the address to also get the live status there: one notification with each account's 5-hour and weekly usage and when it resets, and what autopilot is doing, that replaces itself as things change (ntfy's sequence IDs; it needs a recent ntfy app on the phone). It doesn't buzz, its buttons pause, start or stop autopilot (your phone calls Clauto directly, over the tailnet), and it says when Clauto has stopped. Times are clock times (`resets 14:30`), since ntfy shows the text as it was sent. It updates within 20 seconds of a change and every 15 minutes regardless; on ntfy.sh, which limits free messages per day, at most every 5 minutes. Unlike the live status above, it doesn't need the installed app or the secure address, but ntfy can't pin it: swiped away, it comes back with the next update. Switching it off removes it from the phone.

The events themselves are chosen once under **What they're about** and go to every place that's on: this computer, the phone's live status and the URL. *Smaller news* (merges and pushes finished, new Icebox ideas, a provider back) is off by default. A terminal opened from another device is always sent.

**Usage alerts.** Switched on under *What they're about*, they tell you about each provider's limits, whether or not autopilot is running:

- **Resets.** A 5-hour window or the week reset, with what it ended at; when the provider had cut you off, that the limit is lifted.
- **Before a reset.** A reminder some minutes before a 5-hour window resets (15 by default) or some hours before the week does (off by default), with how much is left to use.
- **Usage levels.** When a 5-hour window or the week passes a percentage you choose (90% and 80% by default, up to five each), once per window.
- **Window schedule.** When Clauto starts a window on your schedule (off by default), and when the schedule slips (on): a window started at a time that pushes a goal back, with what started it (your prompt, autopilot, or something outside Clauto) and where the schedule carries on.
- **Only between.** A minimum and a maximum usage for the 5-hour window, and another pair for the week (0% to 100% by default). Alerts go out only inside the range: a reset by what the window ended at, a reminder or a level by what is used then. A minimum of 20% skips resets and reminders for windows you barely touched; a maximum of 70% keeps the reminders for windows with room left. A lifted limit is told above the maximum too.

Clauto checks every half minute. It remembers what it told across restarts, so an alert doesn't come twice, and a reset that happened while Clauto was stopped isn't sent late. With resets switched on, autopilot's own *Usage limit reset* notice is left out, so it isn't said twice.

#### Terminal on your phone

A project's **Terminal** button opens a shell in its folder. On this computer it opens a terminal window on the desktop. On your phone it opens the shell inside Clauto instead: it runs on this computer and shows on the phone, full screen, above the keyboard. A row of keys gives you what a phone keyboard lacks: Esc, Tab, Ctrl and Alt (tap one, then the key it goes with), the arrows, Home, End, Page Up, Page Down and paste.

- **It keeps running.** Locking the phone, losing the signal or reloading the page doesn't end the shell. Open it again and you're back where you were, with the scrollback. It ends when you end it (⋯ → *End the shell*), when it exits, when Clauto stops, or after an hour with no one watching. One shell per project, and up to six at once.
- **Off until you turn it on.** Turn on **Settings → Access → Terminal on your other devices**, or tap *Turn on* the first time you open it on the phone. Turning it off ends every shell another device opened.
- **Only your own devices.** Besides this computer, only a device on your tailnet that is signed in to the **same Tailscale account** as this computer can open it, as `tailscale whois` reports. A device someone shared into your tailnet, a tagged device, another account, and any PIN sign-in on the LAN are refused, even though they can use the rest of Clauto.
- **You'll know.** Each shell opened from another device shows a notification on this computer and in the app, naming the device. **Settings → Access** lists the running shells, with an *End* button for each.

Keystrokes go up as ordinary JSON requests and the screen comes down as a server-sent event stream, so the terminal passes through the same host, same-origin and sign-in checks as the rest of the API, and Tailscale's check on every request. It needs `python3` on this computer to run the shell; Linux and macOS for now.

> [!WARNING]
> **Before you open it up, know this:**
> - On a LAN the connection is plain HTTP.
> - Anyone with the PIN can control Clauto, and that includes running commands on this computer through project test and run commands and the AI tools. The in-app terminal itself never opens for a PIN sign-in.
> - Repeated wrong PINs lock PIN login for 15 minutes and send a notification.

> [!CAUTION]
> **Never expose Clauto to the internet**: no `tailscale funnel`, public tunnels or port forwarding. Behind a local proxy such as `tailscale serve`, a request is judged by the client address the proxy forwards.

---

## 🤖 Autopilot

> [!IMPORTANT]
> Autopilot only takes cards from **This week**, top card first. **Backlog is yours**, and so are your own Icebox cards.

### The life of a card

```mermaid
stateDiagram-v2
  direction LR
  state "📅 This week" as Week
  state "🔨 Doing" as Doing
  state "🧪 Testing" as Testing
  state "⛔ Blocked" as Blocked
  state "✅ Done" as Done
  state "📥 Backlog" as Backlog

  [*] --> Week: you plan it
  Week --> Doing: top card, fits the budget
  Doing --> Testing: tests pass · committed
  Doing --> Done: auto-Done on
  Doing --> Blocked: question · 2× error · 2× test fail · permission
  Blocked --> Week: you answer and drag it back
  Testing --> Done: Merge
  Testing --> Week: Redo it
  Testing --> Backlog: Discard
```

For **each card**, autopilot:

```mermaid
flowchart LR
  I["🧊 Top up<br/>Icebox ideas"] --> B{"Fits the<br/>budget?"}
  B -- no --> RA["Run ahead with a<br/>smaller card, or wait"]
  B -- yes --> BR["🌿 New branch<br/>clauto/#lt;slug#gt;"]
  BR --> D["🔨 Move to Doing"]
  D --> AI["🤖 Headless run<br/>with allowlist"]
  AI --> SC["🔍 Checks its own<br/>work against the card"]
  SC --> TC{"🧪 Test<br/>command"}
  TC -- fail --> FX["One fix attempt on<br/>the next stronger option"]
  FX --> TC
  TC -- pass --> CM["📝 Commit as you"]
  CM --> TS["🧪 Testing<br/>(or ✅ Done)"]
  FX -. "still fails after repairs" .-> BL["⛔ Blocked<br/>with the reason"]
```

1. **Branch.** A new card gets its own `clauto/<slug>` branch from the configured base branch, unless it continues the chat of the card before it, when it works on that card's branch (see [One chat for related cards](#one-chat-for-related-cards)). Branch names get a numeric suffix when needed. If the configured base is missing, the card is blocked with an explanation.
2. **Doing.** The card moves to Doing.
3. **Run.** The AI runs headless with the project's allowlist. It is told to do everything the card asks, in every place it applies, to build UI changes on the app's existing theme, styles and components, and to build and run the project's tests before it reports done. Then it goes over its own changes against the card once more in the same session (see [Self-check](#self-check)).
4. **Test.** The test command runs (through `sh`, or `cmd.exe` on Windows). If it fails, the AI gets up to two fix attempts in the same session, on stronger options within its effort cap (see [Retries](#retries)). Each repair is reviewed again when self-check or paired review is enabled.
5. **Commit.** Changes are committed on the branch, split the way the AI proposes (usually one commit, more only for independent changes). Anything it didn't assign goes into the last commit, so there are no stray extra commits. Then the branch it started from is checked out again.
6. **Testing.** The card moves to **Testing** (or **Done** if *auto-Done* is on and tests pass).

> [!NOTE]
> **Blocked.** A card goes to Blocked after bounded recovery cannot resolve a question, incomplete work, denied permission or failed review; after two CLI errors; or after tests still fail following two repair runs. Clauto writes why on the card and commits any partial work to the task branch. Answer on the card and drag it back to This week to retry it as a new round. The retry continues on the same branch, and the partial-work commit is folded into the final commits.

### One chat for related cards

By hand, you keep a follow-up in the same chat instead of explaining the project again. Autopilot does the same: a card that starts right after another one in the same project may **continue that card's chat** (the CLI session) and work **on the same branch**, with commits of its own.

- **Who decides.** On *Auto* (the default), a quick run on the provider's cheapest model, without tools, reads the new card and what the earlier one did (its title, summary and changed files) and says whether the new card builds on that work, changes the same code or belongs to the same change. Unsure means no. *Always* continues without asking, and *Never* gives every card a chat and a branch of its own. Choose per project under **Chats**. A card's own tag has the last word: `#same-chat` continues, `#new-chat` starts fresh.
- **When a chat can be continued.** The earlier card finished (Testing or Done) on the same provider, its branch still waits for review with nothing unfinished on it, the chat is small (under about 80,000 tokens), holds fewer cards than the project allows (5 by default) and ended within the last 6 hours. Otherwise the card gets a new chat on a new branch.
- **Review.** A branch with several cards shows once in [Review & push](#review--push), with each of them. Every card keeps its own commits, and they are merged or discarded together. A card that gets blocked on a shared branch takes its unfinished work to a branch of its own, so the finished cards stay ready.
- **Another round of the same card** (you answered its question, or sent it back from Testing) continues that card's own chat, so the AI still knows what it did and asked. With *Never*, every round starts fresh.

The card's note says whose chat it continued, and a run's page shows the card, the chat's id and every run of that chat.

### Icebox ideas

Before it starts a card, autopilot makes sure the project's Icebox holds **exactly 5 of its own ideas**.

- If some are missing, the AI looks through the repository (read-only, it can't change files) and suggests the missing ones, avoiding anything already on the board.
- These runs use the model and effort set for the provider under *Settings → Models* (Sonnet at medium effort on Claude, Codex's default model at medium on Codex), whatever the dial or the project's pinned model says.
- They're added at the bottom of the Icebox with a `↳ … · idea from Clauto` note. Only ideas Clauto added count toward the 5, so **your own Icebox cards are never touched**.
- When you move an idea out of the Icebox or delete it, a new one replaces it before the next card.
- If the AI returns no usable ideas, the card still goes ahead and the Icebox is tried again before the next one. Boards without an Icebox lane are skipped.

### Linked notes

If a card links to other notes (`[[Note]]`, `![[Note]]`, `[text](Note.md)`), Clauto reads them and adds them to the prompt under the card. They're resolved the way Obsidian does: by path, or by name anywhere in the vault, nearest to the board first.

| Rule | Limit |
| :-- | :-- |
| Depth | Only notes linked directly from the card. Links inside those notes aren't followed. |
| Skipped | Notes outside the vault, or in hidden folders (`.obsidian`, `.trash`) |
| Per note | 20k characters |
| Per card | At most 10 notes and 60k characters |

> [!IMPORTANT]
> **The AI never gets access to the vault itself.** Every Claude run (autopilot, prompts, probes) gets permission deny rules for each configured vault, so its own tools can't read, search, list or edit anything there. If a project folder sits inside a vault, only that folder is open to it.

### Card notes

Every move adds a **hidden Obsidian comment** to the card, so the history stays in the Markdown source without cluttering the rendered card:

```markdown
- [ ] Cache user avatars #sonnet
	%% ↳ 2026-09-27 14:02 · made the change · 3% (est 2–7%) · clauto/1b8f1a-cache-avatars@fa8792b · tests pass %%
```

### Picking the model

**A card's tag wins, then the project's pinned model and effort, then the project's dial.** Each provider has a ladder of models and efforts, cheapest first, which you can edit in **Settings → Models**:

<p align="center">
  <img src="docs/screenshots/models.png" alt="Settings → Models: Claude's ladder of nine steps, from Haiku at low effort through Sonnet to Opus at max effort, with a tab for Codex's ladder" width="640" />
</p>

On **Auto** the card is sized first, from what it asks for. Its first verb sets where it starts:

| First verb / kind | Starting size |
| :-- | :-- |
| typo, rename, version bump | ▁ small |
| adding tests or docs | ▂ a little more |
| a fix, or a plain noun phrase | ▄ middle |
| a feature: add, implement, build, support | ▆ higher |
| refactor, migration, rewrite, security, race condition | █ highest |

| Pushes the size up ⬆️ | Pulls it down ⬇️ |
| :-- | :-- |
| Steps, "should" and "must" lines | "just" |
| File and folder names, code blocks | "only" |
| A wide reach ("everywhere", "every list", "multiple screens") | "small" |
| Linked notes | |

"Add comment support" is a feature, "add comments to the parser" a chore. Clauto's own `↳` notes and the text of linked notes never count. The size picks a rung, starting above Haiku. On the default ladder:

| Card | Size | Auto picks |
| :-- | :-: | :-- |
| Fix a typo, rename foo to bar, add tests | ≤ .20 | sonnet low |
| Fix the login bug | .32 | sonnet medium |
| Add comment support to the editor | .42 | opus medium |
| A feature that affects multiple parts of the app | .52–.70 | opus high |
| A refactor across several files with a migration | .85 | opus xhigh |
| The biggest cards | 1 | opus max |

A pick that turns out too weak corrects itself: a failed run retries a step up, and [learning from outcomes](#learning-from-outcomes) moves later cards of that size up the ladder.

**Autopilot's range.** Under each ladder in **Settings → Models**, a horizontal graph lays out every model at every effort, weakest on the left and strongest on the right. Drag its two handles to set the weakest and strongest autopilot may use, for example *sonnet low → opus high*. Every pick autopilot makes itself stays inside it: the Auto pick, the effort dial's leaning, learning, pacing, retries and the paired reviewer. A card's tag and a project's pinned model still run as written.

Every card says how it was picked, on its *picked up* note and in the Autopilot panel:

```
opus/high · size .57 (feature, 3 criteria, 2 files) · +1 rung: 3 of last 6 mid cards needed a fix · Fast: effort ↓ · pacing: on track
```

In paired mode the reviewer is picked the same way, a rung below the implementer and under the same effort setting; only the effort of a tag or pin carries over to it, since the model is the implementer's.

### Effort dial

One dial for all of autopilot, with five stops. On **Auto** each card runs on what its project's dial (or pinned model, or tag) picks for it. The other stops start from that same pick and spend less or more on the card:

| Stop | Spend vs. Auto | Retries may climb to | "Work economically" note |
| :-- | :-: | :-: | :-: |
| 🐇 **Fastest** | ≈ ⅙ | Auto's own pick | ✅ |
| 🏃 **Fast** | ≈ ⅓ | Auto's own pick | ✅ |
| ⚖️ **Auto** | 1× | 1.6× | |
| 🔍 **Thorough** | 1.6× | 2.5× | |
| 🏔️ **Max** | 2.5× | 4× | |

Within that budget the card **keeps its model whenever it can and only the effort moves**, so a big card that Auto would run on Opus at max effort runs on Opus at medium on Fast, and at low on Fastest. Only a card whose model doesn't fit the budget at any effort moves to a cheaper model. A pinned or tagged model always stays, and a tag that names its effort (`#opus max`) runs exactly as written. A change applies from the next card.

### Learning from outcomes

For each project and size of card (small, medium, big), Clauto marks how its finished cards turned out:

| Outcome | Pushes future picks |
| :-- | :-: |
| ✨ Clean and cheaper than estimated | ⬇️ |
| ✅ Clean | · |
| 🔁 Passed only after a retry | ⬆️ |
| ⛔ Blocked after repeated run or test failures | ⬆️ |
| ↩️ Sent back by you (moved from Testing or Done to This week or Backlog, or discarded in *Review & push*) | ⬆️ |

- From **three cards** on, the pick for that size moves up to **two rungs**.
- It fades with a **half-life of three weeks** and starts over when you change the ladder.
- Tags and pins are your call and teach nothing. A failure under Fast or Fastest, or a success under Thorough or Max, counts half.
- A card whose last round failed or was sent back starts its next round **a rung above** what that round ran on.

This, [retries](#retries), the [self-check](#self-check), [pacing](#pacing) and [running ahead](#running-ahead) are switched in **Settings → Smart picks**:

<p align="center">
  <img src="docs/screenshots/smart-picks.png" alt="Settings → Smart picks: switches for Learn from outcomes, Retry on a stronger option and Pace by the week, and Run ahead set to 2 cards" width="640" />
</p>

### Self-check

When you prompt by hand, you read what the AI did and ask for what it missed before you try it. Unattended, nobody does, so once the AI says a card is done, autopilot continues the **same session** once: it reads its own `git diff` against the card, requirement by requirement, fixes what it missed, builds and runs the tests again, and proposes the commits for the whole card. Only then do the project's tests run.

It costs an extra run per implementation or test repair, including on Fast and Fastest. Paired cards use the other provider's review instead. A failed check does not count as reviewed: it retries up to twice, and a missing session starts a fresh review with the whole card. Turn self-check off with *Check its own work* in Settings, or decide it for one project under **Checking its work**.

The AI is asked to inspect the repository, turn the card into acceptance criteria, plan the implementation, finish each requirement and report what it actually verified. A successful CLI exit or a plain-text promise is not enough: Clauto requires a structured `done` report with a summary, verification evidence and no reported unfinished requirements. These reports complement the configured test command; they cannot prove the AI's claims by themselves.

### Retries

Failures are **counted apart**: CLI errors get one retry, failed tests get two repair runs (a project can change that under **Tests**), and incomplete or malformed results get up to two continuation runs. A CLI that prints nothing for 40 minutes, or runs for more than 6 hours, is stopped and counted as a CLI error instead of holding autopilot up. A `needs_input` answer first gets a chance to resolve routine choices from the repository or use a reasonable reversible default. If it still needs an external prerequisite, the exact question is written on the blocked card. Recovery never grants new permissions or bypasses a denied tool.

Implementation retries use the **next stronger option** within the card's effort cap (see the [effort dial](#effort-dial) table). Recovery drops the "work economically" note even when the selected model cannot escalate. Self-checks and paired reviews get up to two recovery runs on their selected option; persistent failures keep the work out of Testing.

A pinned model or a tag without an effort only gets more effort, and a tag that names its effort stays as written. The new pick is saved with the task, so a restart resumes on it. Turn it off with *Retry on a stronger option* in Settings.

Recovery counts and the exact next instruction, including test failures, survive pauses, quota waits and restarts. Every implementation, continuation and review run checks its provider's budget before starting; reaching the cap parks the card until it can continue.

### Budgets

| Limit | Default | What happens at it |
| :-- | :-: | :-- |
| **Budget per 5-hour window** (Codex: per usage window) | 60% | Autopilot waits for the window to reset. |
| **Weekly cap** | 80% | Autopilot stops completely until you change the limits (optionally, until the weekly reset). |
| **Cap by day** *(optional)* | ≈ 11.4% a day | A used-up day share waits for the next day to start, not for midnight. |

<p align="center">
  <img src="docs/screenshots/limits.png" alt="Settings → Autopilot limits: sliders for the budget per usage window and the weekly cap, each showing current use, with switches to plan the cap by day and to resume after the weekly reset" width="640" />
</p>

The budgets and caps are each account's own with *Per provider* limits, or the same for both with *Same for both*. Either way each account is measured against its own quota.

- **Before a card starts**, Clauto checks that the whole task fits what is left: the top of its first run's estimated range (the p75 once the estimate has learned from 12 or more of your runs, else the p90), plus what the later runs a task usually needs, learned from your finished tasks (fix runs, the review). A card that doesn't fit waits for the next window, or lets a smaller one [run ahead](#running-ahead). In a fresh window (5% used or less) a card starts regardless, or nothing big would ever run. In paired mode the second provider's run is checked against its own account.
- **With the cap planned by day**, each day gets a part of the week and the days add up to the weekly cap (with an 80% cap, about 11% a day when spread evenly). Raising one day lowers the others in proportion, and moving the cap scales them all. The days count from the weekly reset once Clauto knows it: a Thursday 09:00 reset starts the first day on Thursday at 09:00, and the shares are read from Thursday on.
- **Resets.** Clauto remembers the 5-hour and weekly reset times, checks the clock every minute while it waits, and continues once a reset has passed. If a limit is hit and the reset time is unknown, Claude's usage report (read every few minutes) shows when it's lifted. Without the report, Clauto waits 5 hours, the longest a window lasts, and then checks.
- **Starting the next window.** A 5-hour window only starts with the first message after the last one ended. **Settings → 5-hour windows** chooses who starts it: *Off* leaves it to your first message; *After each reset* (the default) has Clauto send each subscription account a one-line message on its weakest model at the lowest effort (Haiku for Claude, Gemini Flash for Antigravity, since its default model Argon only has a weekly limit and starts no 5-hour window, and the bottom rung of the Codex ladder) as soon as its window resets; *On my schedule* sends it when your goals need it (below). Clauto looks once a minute, right after reading each account's usage; a window that shows 0% used with a whole window still to go (4:59 left), as some providers report one nothing has started, counts as not started too. It never runs on API billing, with the week used up or while a limit is hit.
- **The window schedule.** Each goal is a time of day and what you want then: **a new window** at that time (a reset, say 18:00 when you get home), or **some time left** of a window that started earlier (3 h left at 08:00 starts the window at 06:00, so it resets at 11:00, during your day). Each goal has its days of the week and an optional name. Between two goals, as many whole windows as fit are lined up to **end on the later goal**, so the time left over comes first: a window you start in it only runs early, and every goal still holds. A stretch too short for a whole window before a goal is the one place a goal can be pushed back (a window started there runs past it). The schedule shows it hatched on the day's timeline, and under the timeline offers the smallest changes that close it, with the resets each gives. For example, with 3 h left at 08:00 and a new window at 15:00, 11:00–15:00 can't hold a window; *2 h left at 08:00* gives resets at 10:00, 15:00 and 20:00, and *a new window at 16:00* gives 11:00–16:00. Two goals under 5 hours apart are shown the same way. A day can be skipped or given goals of its own (*Skip today*, *Change this day only*), and with several providers they share one schedule, each on its own clock, or keep one each.
  - **Keeping to it.** The plan is worked out again from each reading, so a window your own prompt started, a provider that rounds its resets, or Clauto being off never puts it out of step: it carries on from where the clock stands. A goal's window that Clauto missed by up to 15 minutes still starts, if it ends before the next goal. Clauto learns how late each provider's resets run and sends its message that much earlier (up to 10 minutes). With *Autopilot keeps to the schedule* on (the default), autopilot waits through a stretch that would push a goal back instead of starting a window there; work inside a running window never waits. The prompt box says when sending now would push a goal back, and doesn't stop you.
  - **Plan my day.** Enter the hours you're at the computer, for weekdays, the weekend or every day, and how much of a window must fall in them to count (1 h by default). Since a window's quota doesn't depend on how long you spend in it, Clauto places as many separate windows as fit to touch your hours, splits your time between them as evenly as it goes, and keeps any goals you mark. For 08:00–17:00 and 18:00–23:00 that is four windows (05:30, 10:30, 15:30 and 20:30) instead of the three you get by starting at your first message.
  - **Where it shows.** While a schedule waits, the Cockpit's account card, the desktop widget (▸ and a countdown), the phone's live status and the ntfy status say when the next window starts.

### Running ahead

If the top card needs more than is left of the window budget, autopilot looks at the next few cards, in order, and starts the first that fits, with a `ran ahead of "…"` note on its card. The top card is checked first on every pass, so it starts as soon as it fits.

Only that wait lets a later card go first: the weekly cap, a used-up day share, an unavailable provider and a hit usage limit hold everything. *Run ahead* in Settings is how many cards to look at (2 by default, 0 turns it off, 3 at most).

### Pacing

With the plan's limits reported, autopilot leans each Auto or dial pick **one effort step**:

- ⬆️ **Up** when the week is heading well short of its cap with only a few days left (and this window has room), or when a 5-hour window is about to end with a good part of its budget unused.
- ⬇️ **Down** when the week is heading past the cap.

It goes by the week's average and its last three days, and the Usage panel shows the same projection:

```
On pace for ~58% by Thu 09:00 (cap 80%)
At this pace the budget runs out at 16:40
```

…and a "leaning up one step" chip. Tags and pins aren't leaned. Turn it off with *Pace by the week* in Settings.

### Controls

| Control | What it does |
| :-- | :-- |
| ⏸️ **Pause after this card** | Lets the running card finish, then stops. |
| ⏸️ **Pause now** | Stops right away without failing the card. The task continues where it left off when you start autopilot again. |
| ⏭️ **Skip this card** | Sets the card aside: what the AI did so far is kept on the card's branch, the card goes to the Backlog, and autopilot takes the next one. While the Icebox ideas run before a card, it skips those instead and the card starts. |
| ✅ **Take it as it is** | Commits what the AI has done so far and moves the card to Testing, without the checks and tests still to come. The card is then in *Review & push* like any other, marked as taken early. |
| ⏩ **Skip the self-check** (or **the review**) | While the AI goes over its own work, or the other provider reviews it: leaves the check out and goes straight to the tests. |
| ⏹️ **Stop now** | Kills the running task and moves its card to Blocked. |
| 💬 **Tell it something** | A note typed under the live output interrupts the current step, and the same chat carries on with it. While the tests run there is nothing to interrupt, so the note goes with the card's next step; until a run has taken it, the note is shown and can be taken back. |
| 🎚️ **Change the model** | The button beside the note box runs the rest of the card on another model or effort of its provider: the step in progress stops and the same chat carries on with the new pick. |
| ⏫ **Run next** | On a card in the Queue or on a board: it moves to the top of This week and autopilot takes its project first. Budgets and active hours still apply. |
| 🌙 **Active hours** | Optional. Limits when autopilot runs, e.g. only at night (default window 23:00–07:00 when enabled). |

- Every one of these is in the **Stop** menu, which offers what fits where the card is: a card that is being committed can no longer be skipped or taken early, and of two things asked of the same card (Pause now, then Stop now) the stronger one stands.
- **A paused card** has the same choices without resuming it: skip it, take it as it is, stop it, change its model, or leave it a note that it takes when it continues.
- **Cards that wait** (set aside for a provider's limit, waiting for your uncommitted changes to be put away, or left unfinished while autopilot is off) are listed under *Waiting to continue* with what each waits for. Each has a menu of its own: leave a note, skip its check, skip it, take it as it is, or stop it, without touching the others.
- The **Queue** page lists, for the next cards of every project, what each will run on, what it is expected to use and what it is waiting for, so nothing autopilot decides is a surprise.
- While a task waits (paused, outside active hours, or for a limit or an outage), its unfinished changes are **parked in a temporary commit** on its branch and your checkout goes back to the base branch, so your own work isn't mixed into the card's. Resuming restores them exactly as the AI left them; the temporary commit never reaches the final history. If you left uncommitted changes of your own in the meantime, the task waits for you to commit or stash them; cards in other projects go on meanwhile.
- A task held by its provider's limits (a usage limit, the window budget, the weekly cap or an outage) **steps aside** instead of holding up the board. Autopilot moves on to cards another provider can run, such as cards on Auto or in projects set to the other provider, and the task continues first as soon as its own provider has room again.
- If **three cards in a row** are blocked because their runs keep erroring (an expired login, a broken CLI), autopilot pauses with a notification instead of blocking the whole lane.

### Git safety

| | Guarantee |
| :-: | :-- |
| 🚫 | **Autopilot never pushes** unless you turn on *Allow pushing* for the project. Even then it only pushes `clauto/*` branches, never with force. The base branch (or the push branch, if set) is pushed only when you press **Push** in *Review & push*. |
| ✍️ | **Commits are yours.** Clauto removes any `Co-Authored-By` or "Generated with" lines, and Claude runs have attribution turned off. |
| ⏸️ | **A dirty working tree**, or a repo where git has no `user.name`/`user.email` to commit as, puts the project **on hold** with one notification, instead of blocking cards. It resumes by itself once that's fixed. |
| 🗂️ | **A board file inside the repo**, or in a subfolder of it, is never committed as the AI's work. |
| 🧱 | **A board missing a lane** autopilot needs (This week, Doing, Blocked, Testing, and Done with *auto-Done*) puts the project on hold with the missing lanes named. |
| 🔁 | **If the AI committed or switched branches anyway**, Clauto returns to the task branch and keeps its commits as the card's work. A branch with no changes never goes straight to Done. |
| 🪝 | **A commit your repository's hooks refuse** (a linter, a formatter, a rule for commit messages) goes back to the AI with what the hook printed, like a failing test, and counts as one of the card's repair runs. With none left, the card is blocked with the hook's words and its work kept on the branch. Hooks are never bypassed for a card's commits. |

### Crash safety

- Every step is written to SQLite **before** it happens.
- After a crash or restart, an interrupted task resumes its saved CLI session (`--resume`). If that session is gone, it starts afresh from the card. Finished work is never run again.
- CLI processes left running by a crash are stopped when Clauto starts again, so two runs never work in one checkout.

### Review & push

Every project has a **Review & push** button (on the Projects list and the project page), with a badge for the number of finished cards. It works like a pull request for everything autopilot finished. Below, "base branch" means the project's push branch when one is set.

```mermaid
flowchart LR
  L["📋 Finished clauto/* branches<br/>+ unpushed base commits"] --> P{"Your call"}
  P -- "Not yet" --> K["Everything stays<br/>on its branch"]
  P -- "Discard" --> X["Branch deleted · card to Backlog<br/>(or Redo it / Delete card)"]
  P -- "Merge" --> M["Replay ticked branches<br/>onto base, no merge commits"]
  M --> T{"🧪 Tests on<br/>the result"}
  T -- "fail or Cancel" --> RB["↩️ Base and branches<br/>back as they were"]
  T -- pass --> DN["✅ Cards to Done,<br/>branches deleted"]
  DN -- "Try it" --> TR["▶️ Run the<br/>merged result"]
  DN -- "Undo merge" --> K
  DN -- "Push" --> PU["⬆️ Push base<br/>(never force)"]
```

- The dialog lists each finished `clauto/*` branch with its card, lane, test result, commits and changed files. A branch that holds several related cards is listed once, with each of them (see [One chat for related cards](#one-chat-for-related-cards)). It also lists commits on the base branch that aren't pushed yet.
- Cards in Testing or Done are ticked, except one whose tests failed, which you tick yourself to merge it anyway. A branch is ready only while every card on it is still in Testing or Done. A branch with unfinished work (a card autopilot is still on, a blocked or skipped one, work in progress) or with a card you moved elsewhere can't be merged yet, and says what it waits for: merging would send its cards to Done.
- Click a file under *files changed* to read what changed in it. The pencil on a commit changes its message (the card's reference is kept), and the bin drops a commit; neither touches a commit that is already pushed.
- **Not yet** closes it. Everything stays on its branch, so you can keep working and come back later.
- **Discard** deletes the task branch locally and any pushed copies, and moves the card **To Backlog** by default. Choose **Redo it** to send it back to This week or **Delete card** to remove it from the board. If the card runs again, it gets a new branch from the project's current base branch (main by default), with none of the discarded work.
- **Merge** replays the ticked branches onto the base branch one by one, without merge commits, so every card's own commits stay in the history. Then it runs the test command on the result. Merged cards move to Done with a note, and their branches are deleted. Nothing is pushed yet.
  - A branch that conflicts with what's already on the base branch is skipped and kept, and its card stays where it is.
  - A merge is all or nothing. If the tests fail, if anything else goes wrong before they pass, or if you press **Cancel** while it runs, the base branch goes back to where it was and every branch to how it was before it was replayed, so each card can still be merged on its own. What the tests printed is shown under the error.
  - A board kept inside the repo and tracked there, with card moves that aren't committed, doesn't stand in the way of a merge, a revert or a dropped commit, and the board keeps its moves when the base branch is put back.
- **Undo merge** takes the last merge back whole while nothing was pushed or committed on top of it: the base branch returns to where it was, the branches come back, and the cards return to Testing to be refined or merged again. After a push, **Revert** on a commit undoes it with a new commit instead.
- The merged commits then show under *On the base branch, not pushed yet* (in a repo without a remote: *Merged into the base branch*, where they can be tried and reverted the same way). **Try it** there runs the merged result (see [Running a branch](#running-a-branch-or-trying-a-card)), and **Push** pushes the base branch (never with force). If the push fails (e.g. the remote moved on), the merge stays local and you can push again.
- With *Allow pushing* on, a merged card's branch is deleted here at once, and its copy on the remote once the base branch itself is pushed.
- Merging is refused while autopilot or a prompt is working in the project, or while the repo has uncommitted changes. Autopilot leaves the project alone while a merge runs.

### Refining a card

Close but not quite right? Press **Refine** on a card in *Review & push*, say what to change, and send it. You can keep prompting until the card is right, then merge it as usual.

- The follow-up runs on the card's branch, on the model and effort the card last ran on. It **continues the card's own AI session**, so the AI remembers the card and its work. If that session is gone, a new one starts from the card.
- What the AI changes is committed on the branch, the test command runs again, and the card gets a `refined in review` note. The card stays where it is.
- Its output streams into the dialog. **Stop** ends it, and anything it changed by then is kept as a work-in-progress commit, which you can drop.
- A follow-up that breaks the tests is still committed, but the branch shows *tests failed*. Prompt again to fix it, or drop the commit.
- While it runs, autopilot, prompts and merges leave the project alone. It uses the same checks as **Merge**: autopilot can't be working in the project and the repo can't have uncommitted changes.

### Running a branch or trying a card

Press **Run** on a project (in the Projects list, or on its page) and pick a branch from the menu: the base branch comes first, then your other branches (those only on a remote too), then autopilot's card branches. Or press **Try it** on a card in Testing (in the project's board panel, or in *Review & push*) to start that card's version of the app:

1. Clauto checks the card's branch out into a **separate folder** (a git worktree under `previews/` in its data folder), so your project folder and autopilot carry on undisturbed. The checkout is detached, so the branch can still be merged or discarded while it runs.
2. It runs the project's **run commands** there, e.g. `npm install && npm run dev`. Add more than one when the app needs several things running, such as `cd api && npm start` and `cd web && npm run dev`: they start side by side. One that finishes cleanly (an install, `docker compose up -d`) leaves the others running; one that fails stops them all. Dependencies aren't shared with your project folder, so install them in the commands. The folder is reused, so later installs are quick.
3. It opens the app in a new tab at the **app address** once that answers, or else at the first local address the command prints (`Local: http://localhost:5173/`). Opened from a phone, a `localhost` address points at the computer running Clauto.

One app runs per project: running another branch or card stops the first. With several commands, set the **app address** so the right one opens. **Stop** ends it, and so does stopping Clauto. If the command exits by itself, the notification shows the end of its output.

---

## 🔀 Providers and usage

### Claude, Codex, or both

Add the providers you use in **Settings → Providers & billing**. Clauto only checks, shows and runs the ones you add, so a CLI you don't have never shows up as an error. A first start adds the CLI it finds; **Auto** and **Both** appear once two are added. [docs/providers.md](docs/providers.md) describes how a new provider, such as Kimi or a local model, would fit in.

<p align="center">
  <img src="docs/screenshots/providers.png" alt="Settings → Providers & billing: the default provider, and Claude and Codex both connected, each billed through its subscription with an API key option" width="640" />
</p>

Choose **Claude** or **Codex (ChatGPT)** in the prompt composer. Each project's **Model & effort → Autopilot provider** selects one of:

| Mode | What happens |
| :-- | :-- |
| ⚖️ **Auto** | Each card runs on whichever account has more room left under its own limits. |
| 🟠 **Claude** | Every card runs on Claude. Existing projects continue using Claude. |
| 🟢 **Codex** | Every card runs on Codex. |
| 🤝 **Both** | One provider implements, the other reviews, on the same task branch. |

#### Auto

"Room left" is the lesser of the window budget and today's weekly cap still unused, after what the card is expected to need.

```mermaid
flowchart TD
  A["Card is next"] --> T{"Tag or<br/>pinned model?"}
  T -- "Claude model" --> C["Run on Claude"]
  T -- "on Codex's ladder" --> X["Run on Codex"]
  T -- no --> S{"Codex added<br/>and set up?"}
  S -- no --> C
  S -- yes --> H{"Which accounts are<br/>held back?"}
  H -- "both" --> W["⏳ Card waits"]
  H -- "only Codex" --> C
  H -- "only Claude" --> X
  H -- "neither" --> R{"Compare room left<br/>under each one's limits"}
  R -- "Claude has more" --> C
  R -- "Codex has more" --> X
  R -- "about even" --> D["Default provider<br/>(Settings → Providers & billing)"]
```

An account is **held back** when its cap is reached, its limit is hit, it's unavailable, or too little budget is left for the card. The card's *picked up* note says which account it went to and why:

```
auto → Codex: more room left (70% of its limits, Claude 35%)
```

#### Both

Choose **Claude implements → Codex reviews** or **Codex implements → Claude reviews**.

```mermaid
sequenceDiagram
  autonumber
  participant A as Autopilot
  participant I as Implementer
  participant R as Reviewer
  participant G as Task branch
  A->>I: Card + linked notes
  I->>G: Changes
  I-->>A: Implementation summary
  A->>R: Card, linked notes, summary, repository changes
  R->>G: Fixes concrete issues, checks missed requirements
  A->>G: Test command → commit
```

The runs are sequential on the same task branch. A paused or interrupted review resumes its own saved session, and both providers appear separately in Runs. Paired cards wait for room on both accounts.

#### Runs on: one switch for every project

The Autopilot panel's **Runs on** control overrides every project at once: **Per project** (the default) follows each project's own setting, while **Auto**, **Claude** and **Codex** apply to every project, paired ones included (they then run without the review). It applies from the next card, like the effort dial, and is also in the status popover and the command palette. Icebox ideas run on the account the card about to start uses, with that provider's Icebox model.

<details>
<summary><b>Usage with two accounts</b></summary>

<br />

The Usage panel defaults to **all accounts**: a compact table with a row per account and, on top, their **average**, each with its usage window and week as small gauges, the limit they are measured against and when they reset. The dropdown focuses on one account at full size, with where its use is heading. The top bar, usage-history chart, run list and run detail also identify the provider.

- Window budgets and weekly caps apply **separately to each account**.
- Under *Settings → Autopilot limits*, **Same for both** gives both accounts the same limits, and **Per provider** gives Claude and Codex their own (for example, to keep most of Claude for yourself and let autopilot use Codex freely).
- Codex quotas come from the official `codex app-server` `account/rateLimits/read` RPC, every five minutes and after runs, without sending a usage-check prompt. Unavailable readings show an explanation and the last successful reading's timestamp.
- Codex token counts are saved per run. Until Clauto has learned how tokens convert to quota from your runs, Codex shows no per-run quota estimate, rather than borrowing Claude's.
- Account percentages are **never summed**: the average is their mean, while each account keeps its own quota.

</details>

### Setting up Codex

```sh
npm install -g @openai/codex
codex login          # sign in with ChatGPT (not needed to bill an OpenAI API key instead)
```

To bill an OpenAI API key rather than your ChatGPT plan, see [Subscription or API key](#subscription-or-api-key). Restart the service after installing a CLI so it sees the updated `PATH`. `CLAUTO_CODEX_BIN` can override the executable path.

On Windows, Clauto explicitly prefers Codex's MXC sandbox with the elevated sandbox as a fallback. The unelevated restricted-token sandbox cannot enforce Clauto's vault read denials. If sandbox preparation fails, autopilot waits for the provider instead of blocking cards. Complete any required sandbox setup in Codex, then restart Clauto. Cards already blocked by an earlier startup failure can be moved back to **This week** to retry. See the [official Windows sandbox guide](https://developers.openai.com/codex/windows).

- **Settings → Providers & billing** shows how each account stands and has the default provider.
- **Settings → Models** has a ladder for each provider. Each step's model is chosen from a list: Claude's models, and the ones Codex lists for your ChatGPT account (read from the Codex CLI, which takes no usage). *Other model…* takes any name.
- Codex's ladder starts as the CLI's default model at each of its efforts; add smaller models so small cards can run on them. Clauto runs Codex at efforts up to xhigh, so Max maps to xhigh.
- A card can name a model on Codex's ladder with a tag, as with Claude.

**Sandboxing.** Codex uses a controlled permission profile with project writes, read-only git metadata and no command network access. Idea runs are read-only. Configured vault paths are denied, as with Claude. This requires a current CLI with permission-profile support; older versions fail without falling back to unrestricted execution. Claude's tool allowlist and auto-permission toggle apply only to Claude. Codex does not load the user's config or exec-policy rules, and inherited OpenAI API keys are removed, so runs use the ChatGPT login or the API key chosen in Settings and nothing else. Network-dependent setup commands may need to be run outside the Codex task first.

Protocol references: [non-interactive Codex](https://learn.chatgpt.com/docs/non-interactive-mode), [account rate limits](https://learn.chatgpt.com/docs/app-server), and [permission profiles](https://learn.chatgpt.com/docs/permissions).

### Subscription or API key

By default runs use the plan each CLI is logged in to: your Claude plan for Claude, your ChatGPT plan for Codex. In **Settings → Providers & billing** each provider can switch to **API key** on its own, and its runs will bill an API key per token instead: an Anthropic key for Claude, an OpenAI key for Codex. Everything still goes through Claude Code or the Codex CLI, so tools, permissions, sandboxing and resuming work the same way.

| | 🎟️ Subscription (default) | 🔑 API key |
| :-- | :-- | :-- |
| **Who pays** | The plan `claude` or `codex` is logged in to | The Anthropic or OpenAI API key, per token |
| **Limits** | 5-hour window and weekly limits from your plan | Dollar budgets you set for each provider (default $5 per window, $40 per week), counted as 100% |
| **Estimates** | % of the window | Also shown in dollars |

- Keys are stored in `clauto.db` and never sent to the web UI. They can only be set from this computer or your tailnet. If you don't enter a key, Clauto uses `ANTHROPIC_API_KEY` (Claude) or `CODEX_API_KEY` / `OPENAI_API_KEY` (Codex) from its own environment.
- With the subscription selected, those variables are removed from each run's environment so the plan is always the one that pays. With an API key, Codex runs get the key as `CODEX_API_KEY` and are forced to API login, so a saved ChatGPT login is never used instead. Codex needs no `codex login` on an API key.
- Claude's spend is the cost Claude Code reports for each run. Codex reports tokens but not their cost, so Clauto estimates each run's cost at list prices ($1.25 per million input tokens, $0.125 cached, $10 output). Check the OpenAI dashboard for the exact bill.
- A 429 from the API is a per-minute rate limit, so autopilot waits a minute and continues.

### Where the usage numbers come from

Every prompt, task and idea run is listed under **Runs**, with what it used next to its estimate:

<p align="center">
  <img src="docs/screenshots/runs.png" alt="The Runs page: a table of prompt, task and branch runs with their model, kind, start time, the share of the 5-hour window each used and its estimated range" width="100%" />
</p>

```mermaid
flowchart LR
  E["/usage endpoint<br/>(Claude Code's login)"] -- "every 1–5 min · costs no usage" --> M["Utilization<br/>5h + week"]
  S["claude -p stream-json"] -- "after every run" --> M
  T["~/.claude/projects<br/>transcripts"] -- "your own sessions" --> C["Cost units → %<br/>conversion"]
  M --> C
  C --> R["Regression on<br/>your runs"]
  R --> EST["📏 Estimate range<br/>+ budget checks"]
```

<details open>
<summary><b>Claude</b></summary>

<br />

Clauto reads the 5-hour and weekly utilization **every minute** while Clauto is open in a browser or the desktop widget is on, and every 5 minutes otherwise, from the same endpoint Claude Code's `/usage` screen uses, signed in with Claude Code's own login (`~/.claude/.credentials.json`, or the Keychain on macOS). This costs no usage and includes use from outside Clauto. When a reading fails (the login has expired, you're offline, or the endpoint turns Clauto away for asking too often), the next try waits the 5 minutes either way. Codex's numbers are read on the same schedule, from its own CLI. `claude -p --output-format stream-json` also reports the numbers after every run.

Clauto shows them as they are, and learns how cost units convert to % from how they move. Those numbers also move with your own Claude Code sessions, so Clauto compares each move with everything Claude Code spent on this machine, read from its transcripts (`~/.claude/projects`, priced at list price like a run). Your own sessions then teach the conversion too, instead of making Clauto's runs look far more expensive than they are. Only use from elsewhere (claude.ai, another computer) still inflates a measurement, and Clauto takes a low quantile of them so that doesn't skew it either.

If the login can't be read (for example, the token has expired and no run has renewed it yet), Clauto doesn't poll. It sends the cheapest possible prompt only right before autopilot starts a card, and only if no run has reported the limits in the last 5 minutes. That also covers checking a reset once it has passed. The refresh button does the same when you click it.

</details>

<details>
<summary><b>Codex</b></summary>

<br />

Codex has no dollar cost, so Clauto prices each run's tokens like a list price and sets them against the quota reading taken right after the run:

| Token kind | Price per million |
| :-- | --: |
| Uncached input | $1.25 |
| Cached input | $0.125 |
| Output | $10 |

It learns the conversion to % the same way (low quantile of the stretches it measures), and the estimator fits Codex's runs on their own. Until the conversion is learned Codex shows no quota estimate, and its cards aren't held back by one.

</details>

<details>
<summary><b>Estimates and forecasts</b></summary>

<br />

- Estimates start from built-in priors and are corrected by a **regression fitted on your own runs** from the first one on.
- Prompts, autopilot tasks and Icebox idea runs each learn their own cost.
- The dashboard shows how often actual usage lands inside the estimated range.
- The Usage panel says where use is heading: the window's pace from the last 90 minutes of readings, and the week's pace (its average mixed with the last three days) projected to the weekly reset.

</details>

---

## 🔒 Security and privacy

### Permissions

Each project has an **allowlist**: Read / Edit / Write / Glob / Grep, read-only git, `ls`, your test command, and whatever you add.

| Mode | Claude runs with | Outside the list |
| :-- | :-- | :-- |
| **Auto permissions** *(on by default for new projects)* | `--permission-mode auto` | Claude's own safety check approves actions outside the list and refuses risky ones. |
| **Auto permissions off** | `--permission-mode dontAsk` | Denied, and the card goes to Blocked with the denied tool named. |

> [!CAUTION]
> **Always denied, in every mode:**
> - **Pushing**, either way. Clauto pushes only when you allow it.
> - On autopilot cards, **git commands that commit, switch branches or rewrite history**: `commit`, `checkout`, `switch`, `branch`, `reset`, `rebase`, `merge`, `stash`, `tag`. Clauto does those itself.
> - **Your vault**: every run gets deny rules for each configured vault.

See also [Phone access](#phone-access) for who can reach Clauto, and [SECURITY.md](SECURITY.md) for its trust boundaries and how to report a vulnerability.

### Data and privacy

All state is in one SQLite file, **`clauto.db`**: settings, projects, runs, tasks, board history and usage snapshots. **Clauto has no telemetry.** The prompts, cards and files the AI works with go to Anthropic or OpenAI through their CLIs. Clauto itself only reads your usage limits from Anthropic. See the [privacy policy](PRIVACY.md), also on the **Privacy** page in the app.

| OS | Data folder |
| --- | --- |
| Linux | `~/.local/share/clauto` |
| macOS | `~/Library/Application Support/Clauto` |
| Windows | `%LOCALAPPDATA%\Clauto` |

**Settings → Privacy & data** offers:

| | |
| :-- | :-- |
| 🧹 **Retention** | Clear the prompts, replies and logs of runs older than a set number of days (off by default). Usage snapshots older than 90 days are always removed. |
| 📤 **Export** | A JSON file of everything, never including secrets. |
| 🗑️ **Clear** | Run contents, history or usage data. |

Deleting a project can also delete its history. `clauto uninstall --purge` removes everything.

Desktop notifications use `notify-send` on Linux, Notification Center on macOS and toast notifications on Windows. On macOS and Windows the server log is `clauto.log` in the data folder (`clauto logs` shows it on every OS). On Linux and macOS the data folder is readable only by you.

---

## 📚 Reference

### Accessibility

**Settings → Accessibility** applies right away, on that device only:

| Setting | What it does |
| --- | --- |
| Motion | Follow the system, reduce, or allow full motion |
| Text size | 90% to 150% |
| Contrast | Stronger text, borders and focus rings, and solid bars instead of translucent ones |
| Status colors | A color-blind safe palette; status also shows as a shape |
| Single-key shortcuts | On or off |
| Notification time | How long notifications stay up |

The app also follows the system's reduced motion, contrast and transparency settings. Everything works with a keyboard, and pages are announced to screen readers.

### Troubleshooting

| Symptom | Why | Fix |
| :-- | :-- | :-- |
| Project is **on hold** with uncommitted changes | The repo's working tree is dirty | Commit or stash your changes. It resumes by itself. |
| Project is **on hold** and git can't commit | No `user.name` / `user.email` for git | `git config --global user.name …` and `user.email …` |
| Project is **on hold** with missing lanes named | The board lacks This week, Doing, Blocked, Testing (or Done with *auto-Done*) | *Create board / Add missing lanes* in the project, or add them in Obsidian |
| Autopilot **paused itself** | Three cards in a row errored: often an expired login or a broken CLI | Run `claude` (or `codex login`) once, then start autopilot again |
| Cards are **waiting** | The window budget, weekly cap or day share is used up | The Usage panel says which limit and when it resets |
| A card is **Blocked** | A question, two errors, two test failures or a missing permission | Read the reason on the card, answer it, drag it back to *This week* |
| A new CLI **isn't found** | The service started before it was installed | `clauto restart` so the service sees the updated `PATH` |
| Codex shows **no estimate** | It hasn't learned the token → quota conversion yet | Run a few Codex cards or prompts; estimates appear by themselves |
| Can't install the PWA on a phone | Installing needs HTTPS | **Settings → Access → Phone app**, or `clauto phone` |
| The desktop widget says there's **no desktop session** (Linux) | No one has signed in yet, or your desktop doesn't tell systemd its display | Signed in: `systemctl --user import-environment DISPLAY WAYLAND_DISPLAY XAUTHORITY`; the widget follows within seconds |

### How it fits together

```mermaid
flowchart LR
  UI["🖥️ Web app / PWA<br/>Svelte 5"] --> API
  Phone["📱 Phone<br/>LAN + PIN · tailnet"] --> API

  API["⚙️ Hono API<br/>host + origin checks"] --> Loop["🤖 Autopilot loop"]
  API --> Est["📏 Estimator<br/>budgets · pacing"]

  Loop <-->|"cards · notes"| Vault[("🗂️ Obsidian vault<br/>Kanban board .md")]
  Loop <--> DB[("💾 clauto.db<br/>SQLite")]
  Est <--> DB
  Est -.->|"every 1–5 min<br/>no usage"| Limits["📊 Plan usage<br/>limits"]
  Loop -->|"headless run"| Claude["claude CLI"]
  Loop -->|"headless run"| Codex["codex CLI<br/>+ app-server"]

  Claude -->|"edit · test"| Repo[("📦 Project repo<br/>clauto/* branches<br/>committed as you")]
  Codex -->|"edit · test"| Repo

  classDef core fill:#3987e51f,stroke:#3987e5,stroke-width:1.5px
  classDef cli fill:#eb68341f,stroke:#eb6834,stroke-width:1.5px
  class API,Loop,Est,DB core
  class Claude,Codex cli
```

<p align="center"><sub>🔵 Clauto (one Node process) · 🟠 the AI CLIs you already use</sub></p>

| Layer | What's there |
| :-- | :-- |
| **Server** | `server/src`: Hono API, the autopilot loop, the Kanban parser and watcher, Claude and Codex CLI runners, the usage estimator, budgets, pacing and card sizing |
| **Web** | `web/src`: Svelte 5 + Tailwind v4, installable as a PWA, with a command palette, charts and a light/dark theme |
| **Desktop** | `desktop/`: Clauto's own window (one at a time, started by `clauto open`) and the optional widget, both on Electron. `app/`: the installable desktop app, which runs the server itself and updates from GitHub releases |
| **Shared** | `shared/types.ts`, `shared/limits.ts`: types and limit math used by both sides |
| **Storage** | One SQLite file through Node's built-in `node:sqlite`. No other database, no cloud. |

### Development

```sh
npm run dev       # API on :4712 (data in .clauto-dev/) + Vite UI on http://localhost:5173, on any OS
npm test          # server unit + end-to-end tests (fake CLI, temp git repos and boards)
npm run check     # tsc + svelte-check
npm run dist --prefix app   # the desktop app's installers for this computer, in app/dist/
```

Releases are built by GitHub Actions when a version tag is pushed; [docs/releasing.md](docs/releasing.md) walks through it.

The dev UI listens on this computer only. To try it from a phone, set `CLAUTO_DEV_HOST=1`; the API still asks that phone for the PIN.

| Layer | Choice |
| :-- | :-- |
| Runtime | Node ≥ 24.12, running TypeScript directly through type stripping |
| API | [Hono](https://hono.dev/) on `@hono/node-server` |
| Storage | SQLite through the built-in `node:sqlite` |
| UI | [Svelte 5](https://svelte.dev/) + [Vite](https://vite.dev/) + [Tailwind CSS v4](https://tailwindcss.com/), Inter and JetBrains Mono |
| Clauto's window and the desktop widget | [Electron](https://www.electronjs.org), downloaded on first use |
| Process spawning | `cross-spawn` for the `claude` and `codex` CLIs on every OS |
| Tests | `node --test`, with fake Claude and Codex CLIs, temporary git repos and boards |

<details>
<summary><b>Project layout</b></summary>

<br />

```
Clauto/
├── bin/                     # clauto / clauto.cmd: CLI wrappers around server/src/cli.ts
├── install.sh · install.ps1 · install.cmd
├── server/
│   ├── src/
│   │   ├── app.ts           # Hono API
│   │   ├── auth.ts          # trusted addresses, PIN, host + origin checks
│   │   ├── cli.ts           # `clauto` commands: serve, install, open, status, …
│   │   ├── service.ts       # systemd / launchd / Windows startup service
│   │   ├── db.ts            # SQLite schema, migrations, default settings
│   │   ├── providers.ts     # Claude vs Codex: ladders, limits, Auto provider
│   │   ├── pick.ts          # model + effort choice for prompts and cards
│   │   ├── runner.ts        # runs, sessions, resume
│   │   ├── widget.ts        # starts and stops the desktop widget, installs the desktop runtime
│   │   ├── appWindow.ts     # opens Clauto's window, once
│   │   ├── routes/          # the window, autopilot's controls and the chat views
│   │   ├── autopilot/       # loop, task, branches (one chat for related cards), git, ideas, ship (Review & push), preview (Try it), hours
│   │   ├── kanban/          # Obsidian Kanban parser, board writer, link resolver, watcher
│   │   ├── usage/           # estimator, calibrate, budget, forecast, lean (pacing), sizing, spend
│   │   ├── claude/          # claude CLI runner and usage API
│   │   └── codex/           # codex CLI runner, app-server RPC, model list, usage
│   └── test/                # unit + e2e tests, fake-cli/, fixtures/
├── web/
│   ├── public/              # icon, PWA manifest, service worker
│   └── src/
│       ├── routes/          # Dashboard, Projects, Runs, History, Settings, Privacy, Widget, …
│       ├── components/      # composer, now (autopilot + usage), runs, settings, widget, …
│       ├── shell/           # app shell, command palette, shortcuts, status
│       └── ui/              # gauges, meters, dialogs, menus, …
├── desktop/                 # Electron: Clauto's window (window.js) and the widget (widget.js, preload.cjs)
├── app/                     # the desktop app: main.js, updater.js, packaging (electron-builder.config.cjs)
├── .github/workflows/       # release.yml: builds and publishes a release when a version tag is pushed
├── scripts/                 # dev.mjs (npm run dev), release-notes.mjs
├── shared/                  # types.ts, limits.ts, review.ts
├── templates/               # Project Board.md (Obsidian Kanban), Project Tasks.md (plain list)
└── docs/                    # screenshots, provider notes, design prompts, releasing.md
```

</details>

---

## 📜 License

Copyright © 2026 qwzynx. All rights reserved. You may install and run Clauto for your own use; see [LICENSE](LICENSE) for the terms. Third-party components keep their own licenses ([THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)). Report security problems as described in [SECURITY.md](SECURITY.md). See the [CHANGELOG](CHANGELOG.md) for what's in the upcoming first release.

> [!NOTE]
> Clauto is not affiliated with or endorsed by Anthropic or OpenAI. Claude and Claude Code are trademarks of Anthropic; Codex and ChatGPT are trademarks of OpenAI.
