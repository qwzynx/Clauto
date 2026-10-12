# Privacy Policy

**Effective date: October 10, 2026**

Clauto is software you install and run on your own computer. It has no accounts, no servers of its own and no telemetry. This policy explains what Clauto stores on your computer, what leaves it and why, and how to delete it.

In this policy, "we" means the publisher of Clauto (qwzynx), and "you" means the person who installs and uses it.

## The short version

- **We receive nothing.** Clauto sends no analytics, crash reports, usage statistics or update checks to us or anyone else on our behalf.
- **Your data stays on your computer**, in Clauto's data folder and in your browser.
- **The AI tools you choose see your work.** Prompts and kanban cards go to Anthropic (through Claude Code) or OpenAI (through the Codex CLI), together with the notes cards link to and the files the AI reads in your project. Their own privacy policies apply.
- **You can export or delete everything**: in **Settings → Privacy & data**, or by uninstalling with `clauto uninstall --purge`.

## What Clauto stores on your computer

Everything lives in one data folder:

| OS | Data folder |
| --- | --- |
| Linux | `~/.local/share/clauto` |
| macOS | `~/Library/Application Support/Clauto` |
| Windows | `%LOCALAPPDATA%\Clauto` |

It contains:

- **`clauto.db`**, a SQLite database with:
  - your settings and projects (folders, board paths, commands, instructions);
  - each run: the prompt, the AI's reply, a log of what it did (including the files and commands it used), token counts, cost and usage estimates;
  - autopilot tasks: card titles, branches, summaries and why a card was blocked;
  - a history of card moves on your boards;
  - snapshots of your Claude and Codex usage percentages;
  - security data: a salted hash of your LAN PIN, a secret used to sign device cookies, and your Anthropic and OpenAI API keys if you entered them. The keys are stored in this file unencrypted, protected only by your operating system's file permissions. They are never sent to the web interface.
- **`clauto.log`**, the server log.
- **`previews/`**, separate checkouts of your repositories, made when you use **Try it** on a card.
- **`scratch/`**, a working folder for prompts that aren't tied to a project.

Clauto also writes to places you point it at: it moves cards and adds notes in your Obsidian kanban board, and it creates `clauto/*` branches and commits in your project repositories.

### What Clauto reads

- **Your kanban board**, and the notes a card links to. Linked notes are copied into the prompt for that card. The AI is denied direct access to your vault.
- **Your project folders**, through the AI tools and git.
- **Claude Code's login**: `~/.claude/.credentials.json`, or the Keychain on macOS. Clauto uses the token only to read your usage limits from Anthropic (see below).
- **Claude Code's local transcripts** in `~/.claude/projects`. Clauto reads only token counts and models from them, to learn how much each run costs. It keeps these figures in memory and does not store your conversations.

### In your browser

- **A cookie** (`clauto_auth`) on devices that unlock Clauto with the PIN. It lasts one year and only proves that the device entered the PIN.
- **Local storage** for interface preferences: theme, accessibility settings, filters, the last project and **unsent prompt drafts**.
- **A service worker cache** with the app's own files, so it opens quickly. It never caches your data.

## What leaves your computer, and why

| Where it goes | What is sent | When |
| --- | --- | --- |
| **Anthropic**, through the Claude Code CLI | Your prompts, the card and its linked notes, and whatever files and command output the AI reads while it works | Every prompt and autopilot run that uses Claude |
| **OpenAI**, through the Codex CLI | The same, for runs that use Codex | Every run that uses Codex |
| **Anthropic's usage endpoint** (`api.anthropic.com`) | Claude Code's login token. No prompts or content. | Every minute while Clauto is open in a browser, the desktop widget is on or a phone shows the live status, otherwise every 5 minutes, and before autopilot starts a card, to read your 5-hour and weekly usage |
| **Your git remotes** | Commits on your branches | Only when you press **Merge & push**, or when you turn on *Allow pushing* for a project |
| **Your operating system's notifications** | Card titles and short status messages | When a card is finished or blocked, a limit is hit, or an error happens. Your OS may sync notifications to other devices, depending on its own settings. |
| **The app address you configure** | A request to check that your app has started | While a **Try it** preview starts |
| **Your browser's push service** (Google's on Android) | The live status: each account's usage and reset times, autopilot's state, and the current card's title, project and step. It is encrypted end to end, so the push service can't read it. | Only after you turn on **Live status on this device** in Settings → Notifications: whenever it changes, and every minute. Turning it off stops it. |

The installer and `clauto update` download Clauto from GitHub, Node.js from nodejs.org, Claude Code from claude.ai and packages from the npm registry. They ask before installing anything other than Clauto and its packages. The first time you turn on the desktop widget, Clauto downloads Electron, its desktop runtime, from the npm registry and GitHub.

What Anthropic and OpenAI do with the data you send them is governed by their own terms and privacy policies, and by your plan or API settings with them:

- Anthropic: https://www.anthropic.com/legal/privacy
- OpenAI: https://openai.com/policies/privacy-policy

Clauto is not affiliated with or endorsed by Anthropic or OpenAI.

## Access from other devices

Clauto's web interface is open to this computer and to your Tailscale tailnet. Other devices on your local network must enter the PIN.

On a local network the connection is plain HTTP. Anyone who has the PIN can control Clauto, and that includes running commands on this computer. So:

- use a PIN that isn't easy to guess;
- change it if you think it has leaked;
- never expose Clauto to the internet (for example with `tailscale funnel` or a public tunnel).

## Keeping and deleting your data

- **Retention.** By default Clauto keeps history until you delete it. In **Settings → Privacy & data** you can have it automatically clear the prompts, replies and logs of runs older than a set number of days. It keeps only the numbers it learns cost estimates from. Usage snapshots older than 90 days are removed automatically.
- **Export.** **Settings → Privacy & data → Export** downloads your settings, projects, runs, tasks and history as a JSON file. Secrets are never included.
- **Clear.** You can clear run contents, history or usage data from the same place. This works only from this computer or your tailnet.
- **Projects.** When you delete a project, you can choose to delete its runs, tasks and history too.
- **Everything.** `clauto uninstall --purge` removes the service, launchers and the whole data folder. **Settings → Appearance → Clear saved drafts & UI preferences** removes what this browser stored.

Deleting data in Clauto does not delete what Anthropic or OpenAI already received. Use their own controls for that.

## Your rights

Because Clauto runs entirely on your computer, we do not collect, receive, store or sell any personal information about you. That means we hold nothing about you to access, correct or delete. You control all of the data above directly with the tools described in this policy.

For data held by Anthropic or OpenAI, contact them directly.

## Children

Clauto is a developer tool. It is not directed at children under 16, and we do not knowingly collect information from anyone, including children.

## Changes to this policy

If Clauto's handling of data changes, we will update this policy, change the effective date above, and note the change in `CHANGELOG.md`. The current version is always in `PRIVACY.md` in the repository and on the **Privacy** page in the app.

## Contact

Questions about this policy or Clauto's handling of data: **mahan207gh@gmail.com**
