# Clauto

Usage-aware prompting and an Obsidian Kanban autopilot for **Claude Code and Codex (ChatGPT)**.

1. **Prompt mode.** Choose Claude or Codex, then type a prompt. Claude shows an estimated usage range (`~2–4% of 5h window`); Codex records tokens and reads your ChatGPT quotas separately. A dial with Low / Balanced / Max picks the model and effort, or you choose them yourself. Your prompt is sent exactly as written. The only addition is a short "work economically" note on Low, appended after it. After each Claude run, Clauto compares actual usage with the estimate and uses the difference to improve future estimates.
2. **Autopilot.** Clauto takes the top card of *This week* on each project's board and moves it **This week → Doing → Testing**, or to **Blocked** with the reason written on the card. It stays within a budget per 5-hour window and a weekly cap.

Everything runs locally: one Node process, one SQLite file, and the `claude` and/or `codex` CLIs you already use. It works on Linux, macOS and Windows.

## Requirements

- Node ≥ 24.12 (the TypeScript server runs directly with Node's type stripping, with no build step)
- `claude` (Claude Code) and/or the current `codex` CLI on your `PATH`, already logged in
- git, with your name and email set (`git config --global user.name "Your Name"` and `git config --global user.email you@example.com`), since autopilot commits as you

Only git has to be there beforehand (`winget install Git.Git` on Windows, `xcode-select --install` on macOS, your package manager on Linux). If Node or Claude Code is missing, the installer offers to install it for you.

## Install

One command:

**Linux and macOS**

```sh
curl -fsSL https://raw.githubusercontent.com/qwzynx/Clauto/main/install.sh | bash
```

**Windows** (PowerShell or Command Prompt)

```bat
powershell -ExecutionPolicy Bypass -c "irm https://raw.githubusercontent.com/qwzynx/Clauto/main/install.ps1 | iex"
```

This clones Clauto into `~/.clauto` (Windows: `%LOCALAPPDATA%\Programs\Clauto`; set `CLAUTO_DIR` to choose another folder) and runs the installer from there. Running it again updates that copy.

If you already have a checkout, run `./install.sh` (Linux, macOS) or `install.cmd` (Windows, or double-click it) in it instead.

That's it. The installer:
- checks for git, and stops with how to install it if it's missing (it never installs git itself)
- asks before installing anything else, and installs nothing if you say no (Enter means no; pass `--yes` to agree up front):
  - **Node.js**: only offered if there's no Node ≥ 24.12 already. It downloads the official build from nodejs.org, checks its checksum and unpacks it into `.runtime/node` in the checkout, so no admin rights are needed and your system Node stays as it is. The `clauto` command and the service use it from there.
  - **Claude Code**: with its official installer. Run `claude` once afterwards to log in.
- installs dependencies and builds the UI
- adds a `clauto` command in `~/.local/bin` (on Windows it also puts that folder on your `PATH`)
- adds **Clauto** to your app launcher: the app menu on Linux, `~/Applications` (Spotlight, Launchpad) on macOS, the Start menu on Windows
- sets up a background service, so Clauto runs 24/7, restarts if it crashes or its server code changes (after the running task finishes) and starts when you log in:

  | OS | Service |
  | --- | --- |
  | Linux | systemd user service; optionally also starts on boot, before login |
  | macOS | launchd agent (`~/Library/LaunchAgents/com.clauto.server.plist`) |
  | Windows | hidden launcher in your Startup folder that keeps the server running |

- asks for a PIN for phones on your LAN (and on Linux, whether to start on boot)
- opens the app

Flags: `--boot` / `--no-boot` skip the start-on-boot question (Linux), `--no-service` starts Clauto only on demand, `--port 4711` picks the port, and `--yes` installs a missing Node or Claude Code without asking. Pass them to `install.cmd` the same way on Windows, or to the one-liner with `curl … | bash -s -- --no-service`.

## Everyday use

| Command | What it does |
| --- | --- |
| `clauto open` | start if needed and open Clauto as an app window (same as the launcher icon) |
| `clauto status` | what autopilot is doing and current usage |
| `clauto start` / `stop` / `restart` | control the background server |
| `clauto logs -f` | follow the server log |
| `clauto set-pin` | set or change the PIN for LAN devices |
| `clauto update` | `git pull`, reinstall, rebuild and restart |
| `clauto uninstall [--purge]` | remove the service, command and launcher entry (`--purge` also deletes your data) |

With Chrome, Edge, Brave or Chromium installed, `clauto open` opens Clauto as its own app window; otherwise it opens in your default browser. Closing that window doesn't stop anything, because the background service does the work.

### Phone access

The server listens on all interfaces:

| From | Access |
| --- | --- |
| this computer (`localhost`) | trusted |
| your Tailscale tailnet (`100.64.0.0/10`) | trusted |
| other LAN devices | PIN once per device (long-lived cookie) |

Set the PIN (6–12 digits) in **Settings → Access**, or with `clauto set-pin`, which asks for it without echoing it. The PIN can only be changed from a trusted address. To install the PWA on a phone you need HTTPS, e.g. `tailscale serve 4711`. A tailnet address counts only when it arrives on the tailnet interface.

**Before you open it up, know this:**
- On a LAN the connection is plain HTTP.
- Anyone with the PIN can control Clauto, and that includes running commands on this computer through project test and run commands and the AI tools.
- Repeated wrong PINs lock PIN login for 15 minutes and send a notification.

Never expose Clauto to the internet: no `tailscale funnel`, public tunnels or port forwarding. Behind a local proxy such as `tailscale serve`, a request is judged by the client address the proxy forwards.

The API answers only to known host names, and accepts changes only as JSON from its own origin, so web pages you visit can't drive it through your browser. If you reach Clauto under another name, list it in `CLAUTO_ALLOWED_HOSTS` (comma-separated, `*.example.com` allowed) in the service's environment. See [SECURITY.md](SECURITY.md).

## Projects

In **Projects → Add project**, set:

- **Project folder**: the git repo the AI works in.
- **Kanban board**: the Obsidian Kanban `.md` file, or the folder it's in. Clauto reads and writes only this file in your vault, plus it reads the notes a card links to (see *Linked notes* below). Use *Create board / Add missing lanes* to get the standard lanes: Icebox, Backlog, This week, Doing, Blocked, Testing, Done. You can also copy [`templates/Project Board.md`](templates/Project%20Board.md) into your vault's templates folder and make boards from it in Obsidian.
- **Test command**, **base branch**, the **dial** (or a pinned model and effort; a card can override either with a tag like `#opus max` or `#sonnet`), **allowed permissions**, and optional extra instructions. A tag always wins and takes any Claude model, on the ladder or not (`#fable high`, `#claude-opus-5-5 xhigh`); the effort can also be written `#opus/max`, `#opus-max`, `#opus_max` or `#{{opus max}}`. The dial reads Low / Auto / Max. On Auto (the default), autopilot sizes up each card and picks what does it best: even a typo fix starts from the middle of the ladder, and bigger cards climb to the strongest model and effort. A card is sized by what it asks for, not by how long it is (see *Picking the model* below). Low and Max keep it to the cheaper or stronger part of the ladder.
- **Push branch** (optional): the branch *Review & push* merges finished cards into and pushes. Leave it empty to use the base branch. When several people run Clauto on the same repo, each can pick a branch of their own (e.g. `alice/autopilot`) and open pull requests from it, so nobody pushes straight to `main`. If the branch doesn't exist yet, the first merge creates it from its copy on the remote, or else from the base branch. New cards always start from the configured base branch.
- **Run command** and **app address** (optional): how to start the app, so you can try a card before merging it (see *Trying a card* below).

Projects are an ordered list, and autopilot goes through them by priority (drag to reorder).

## Claude, Codex, or both

Choose **Claude** or **Codex (ChatGPT)** in the prompt composer. Follow-ups stay with the original provider and project. Each project's **Model & effort → Autopilot provider** selects **Auto**, Claude, Codex, or **Both**. Existing projects continue using Claude.

- **Auto** runs each card on whichever account has more room left under its own limits: the lesser of the window budget and today's weekly cap still unused, after what the card is expected to need. When both have about as much room, it takes the default provider (*Settings → Providers & billing*). An account that is held back (cap reached, limit hit, unavailable, or too little budget left for the card) is passed over, and a card only waits when both are. A card's `#model` tag, or the project's pinned model, picks its provider instead: a Claude model runs on Claude, a model on Codex's ladder on Codex. While Codex isn't set up, Auto uses Claude. The card's *picked up* note says which account it went to and why, e.g. `auto → Codex: more room left (70% of its limits, Claude 35%)`.
- In **Both** mode, choose either **Claude implements → Codex reviews** or **Codex implements → Claude reviews**. The reviewer sees the original card, linked notes, implementation summary and repository changes. It fixes concrete issues and checks missed requirements before Clauto runs the test command and commits. Runs are sequential on the same task branch. A paused or interrupted review resumes its own saved session, and both providers appear separately in Runs.

The Autopilot panel's **Runs on** control overrides every project at once: **Per project** (the default) follows each project's own setting, while **Auto**, **Claude** and **Codex** apply to every project, paired ones included (they then run without the review). It applies from the next card, like the effort dial, and is also in the status popover and the command palette. Icebox ideas run on the account the card about to start uses, with that provider's Icebox model.

For Codex, install with `npm install -g @openai/codex`, then run `codex login` and sign in with ChatGPT. **Settings → Providers & billing** shows how each account stands and has the default provider. **Settings → Models** has a ladder for each provider: each step's model is chosen from a list: Claude's models, and the ones Codex lists for your ChatGPT account (read from the Codex CLI, which takes no usage). *Other model…* takes any name. Codex's ladder starts as the CLI's default model at each of its efforts; add smaller models so small cards can run on them. Clauto runs Codex at efforts up to xhigh, so Max maps to xhigh. A card can name a model on Codex's ladder with a tag, as with Claude. `CLAUTO_CODEX_BIN` can override the executable path. Restart the service after installing a CLI so it sees the updated PATH.

The Usage panel defaults to **all accounts**: a compact table with a row per account and, on top, their **average**, each with its usage window and week as small gauges, the limit they are measured against and when they reset. The dropdown focuses on one account at full size, with where its use is heading. The top bar, usage-history chart, run list and run detail also identify the provider. Window budgets and weekly caps apply separately to each account; paired cards wait for room on both. Under *Settings → Autopilot limits*, **Same for both** gives both accounts the same limits, and **Per provider** gives Claude and Codex their own (for example, to keep most of Claude for yourself and let autopilot use Codex freely). Codex quotas come from the official `codex app-server` `account/rateLimits/read` RPC, every five minutes and after runs, without sending a usage-check prompt. Unavailable readings show an explanation and the last successful reading's timestamp. Codex token counts are saved per run. It has no dollar cost, so Clauto prices the tokens like a list price and sets them against how far the quota moved, as it does for Claude (see *Where the usage numbers come from*). Until it has learned that conversion from your runs Codex shows no per-run quota estimate, rather than borrowing Claude's. Account percentages are never summed: the Usage panel's average is their mean, while each account keeps its own quota.

Codex uses a controlled permission profile with project writes, read-only git metadata and no command network access. Idea runs are read-only. Configured vault paths are denied, as with Claude. This requires a current CLI with permission-profile support; older versions fail without falling back to unrestricted execution. Claude's tool allowlist and auto-permission toggle apply only to Claude. Codex does not load the user's config or exec-policy rules, and inherited OpenAI API keys are removed so ChatGPT login is used. Network-dependent setup commands may need to be run outside the Codex task first.

Protocol references: [non-interactive Codex](https://learn.chatgpt.com/docs/non-interactive-mode), [account rate limits](https://learn.chatgpt.com/docs/app-server), and [permission profiles](https://learn.chatgpt.com/docs/permissions).

## How autopilot works

- It only takes cards from **This week**, top card first. Backlog is yours, and so are your own Icebox cards.
- **Icebox ideas:** before it starts a card, autopilot makes sure the project's Icebox holds exactly 5 of its own ideas. If some are missing, the AI looks through the repository (read-only, it can't change files) and suggests the missing ones. These runs use the model and effort set for the provider under *Settings → Models* (Sonnet at medium effort on Claude, Codex's default model at medium on Codex), whatever the dial or the project's pinned model says, avoiding anything already on the board. They're added at the bottom of the Icebox with a `↳ … · idea from Clauto` note. Only ideas Clauto added count toward the 5, so your own Icebox cards are never touched. When you move an idea out of the Icebox or delete it, a new one replaces it before the next card. If the AI returns no usable ideas, the card still goes ahead and the Icebox is tried again before the next one. Boards without an Icebox lane are skipped.
- **Each card:**
  - Each new card gets its own `clauto/<slug>` branch from the configured base branch, including related cards. Branch names get a numeric suffix when needed. If the configured base is missing, the card is blocked with an explanation.
  - The card moves to Doing.
  - The AI runs headless with the project's allowlist. It is told to do everything the card asks, in every place it applies, to build UI changes on the app's existing theme, styles and components, and to build and run the project's tests before it reports done.
  - The test command runs (through `sh`, or `cmd.exe` on Windows). If it fails, the AI gets one fix attempt in the same session, on the next stronger option (see *Retries*).
  - Changes are committed on the branch, split the way the AI proposes (usually one commit, more only for independent changes). Anything it didn't assign goes into the last commit, so there are no stray extra commits. Then the branch it started from is checked out again.
  - The card moves to **Testing** (or **Done** if *auto-Done* is on and tests pass).
- **Blocked:** a card goes to Blocked when the AI asks a question, its runs error twice or its tests fail twice, or it needs a permission you haven't allowed. Clauto writes why on the card and commits any partial work to the task branch. Answer on the card and drag it back to This week to retry it as a new round. The retry continues on the same branch, and the partial-work commit is folded into the final commits.
- **Linked notes:** if a card links to other notes (`[[Note]]`, `![[Note]]`, `[text](Note.md)`), Clauto reads them and adds them to the prompt under the card. They're resolved the way Obsidian does: by path, or by name anywhere in the vault, nearest to the board first. The AI never gets access to the vault itself: every Claude run (autopilot, prompts, probes) gets permission deny rules for each configured vault, so its own tools can't read, search, list or edit anything there. If a project folder sits inside a vault, only that folder is open to it. Only notes linked directly from the card are read. Links inside those notes aren't followed, and notes outside the vault or in hidden folders (`.obsidian`, `.trash`) are skipped. Each note is capped at 20k characters, with at most 10 notes and 60k characters per card.
- **Card notes:** every move adds a hidden Obsidian comment to the card, e.g. `%% ↳ 2026-09-27 14:02 · made the change · 3% (est 2–7%) · clauto/1b8f1a-cache-avatars@fa8792b · tests pass %%`. The history stays in the Markdown source without cluttering the rendered card.
- **Git safety:**
  - Autopilot never pushes unless you turn on *Allow pushing* for the project. Even then it only pushes `clauto/*` branches, never with force. The base branch (or the push branch, if set) is pushed only when you press **Merge & push** in *Review & push*.
  - Commits are yours: Clauto removes any `Co-Authored-By` or "Generated with" lines, and Claude runs have attribution turned off.
  - A dirty working tree, or a repo where git has no `user.name`/`user.email` to commit as, puts the project on hold, with one notification, instead of blocking cards. It resumes by itself once that's fixed.
  - A board file that lives inside the repo, or in a subfolder of it, is never committed as the AI's work.
  - A board that lacks one of the lanes autopilot needs (This week, Doing, Blocked, Testing, and Done with *auto-Done*) puts the project on hold with the missing lanes named.
  - If the AI committed or switched branches anyway, Clauto returns to the task branch and keeps its commits as the card's work. A branch with no changes never goes straight to Done.
- **Effort:** one dial for all of autopilot, with five stops: Fastest, Fast, Auto, Thorough and Max. On **Auto** each card runs on what its project's dial (or pinned model, or tag) picks for it. The other stops start from that same pick and spend less or more on the card: about a sixth, a third, 1.6× or 2.5× as much. Within that budget the card keeps its model whenever it can and only the effort moves, so a big card that Auto would run on Opus at max effort runs on Opus at medium on Fast, and at low on Fastest. Only a card whose model doesn't fit the budget at any effort moves to a cheaper model. A pinned or tagged model always stays, and a tag that names its effort (`#opus max`) runs exactly as written. Fastest and Fast also add the "work economically" note. A change applies from the next card.
- **Picking the model:** a card's tag wins, then the project's pinned model and effort, then the project's dial. On Auto the card is sized first, from what it asks for. Its first verb sets where it starts: a typo, rename or version bump is small, adding tests or docs a little more, a fix or a plain noun phrase sits in the middle, a feature (add, implement, build, support) higher, and a refactor, migration, rewrite, security or race-condition card highest. Steps, "should" and "must" lines, file and folder names, code blocks, a wide reach ("everywhere", "every list") and linked notes push it up; "just", "only" and "small" pull it down. "Add comment support" is a feature, "add comments to the parser" a chore. Clauto's own `↳` notes and the text of linked notes never count. The size picks a rung: a typo starts from the middle of the ladder, a big refactor near the top. Every card says how it was picked, on its *picked up* note and in the Autopilot panel, e.g. `opus/high · size .57 (feature, 3 criteria, 2 files) · +1 rung: 3 of last 6 mid cards needed a fix · Fast: effort ↓ · pacing: on track`. In paired mode the reviewer is picked the same way, a rung below the implementer and under the same effort setting; only the effort of a tag or pin carries over to it, since the model is the implementer's.
- **Learning from outcomes:** for each project and size of card (small, medium, big), Clauto marks how its finished cards turned out: clean and cheaper than estimated, clean, passed only after a retry, blocked after failing twice, or sent back by you (moved from Testing or Done to This week or Backlog, or discarded in *Review & push*). From three cards on, the pick for that size moves up to two rungs: up after failures, down after clean and cheap cards. It fades with a half-life of three weeks and starts over when you change the ladder. Tags and pins are your call and teach nothing, and a failure under Fast or Fastest, or a success under Thorough or Max, counts half. A card whose last round failed or was sent back starts its next round a rung above what that round ran on. Turn it off with *Learn from outcomes* in Settings.
- **Retries:** a run that errors and tests that fail are counted apart, and a card is blocked when either happens twice. Each retry goes on the next stronger option instead of the same one: more effort, or a stronger model, but never above what Auto would spend on that card (1.6× on Auto, 2.5× on Thorough, 4× on Max; Fast and Fastest don't climb past Auto's own pick) and not without dropping the "work economically" note. A pinned model or a tag without an effort only gets more effort, and a tag that names its effort stays as written. The new pick is saved with the task, so a restart resumes on it. Turn it off with *Retry on a stronger option* in Settings.
- **Running ahead:** if the top card needs more than is left of the window budget (see *Budgets*), autopilot looks at the next few cards, in order, and starts the first that fits, with a `ran ahead of "…"` note on its card. The top card is checked first on every pass, so it starts as soon as it fits. Only that wait lets a later card go first: the weekly cap, a used-up day share, an unavailable provider and a hit usage limit hold everything. *Run ahead* in Settings is how many cards to look at (2 by default, 0 turns it off, 3 at most).
- **Pacing:** with the plan's limits reported, autopilot leans each Auto or dial pick one effort step. Up when the week is heading well short of its cap with only a few days left (and this window has room), or when a 5-hour window is about to end with a good part of its budget unused; down when the week is heading past the cap. It goes by the week's average and its last three days, and the Usage panel shows the same projection (`On pace for ~58% by Thu 09:00 (cap 80%)`, `At this pace the budget runs out at 16:40`, and a "leaning up one step" chip). Tags and pins aren't leaned. Turn it off with *Pace by the week* in Settings.
- **Controls:**
  - **Pause** stops right away without failing the card, and the task continues where it left off when you start autopilot again.
  - **Stop now** kills the running task and moves its card to Blocked.
  - **Active hours** (optional) limit when autopilot runs, e.g. only at night.
  - While a task waits (paused, outside active hours, or for a limit or an outage), its unfinished changes are parked in a temporary commit on its branch and your checkout goes back to the base branch, so your own work isn't mixed into the card's. Resuming restores them exactly as the AI left them; the temporary commit never reaches the final history. If you left uncommitted changes of your own in the meantime, the task waits for you to commit or stash them.
  - If three cards in a row are blocked because their runs keep erroring (an expired login, a broken CLI), autopilot pauses with a notification instead of blocking the whole lane.
- **Budgets:**
  - The budgets and caps below are each account's own with *Per provider* limits, or the same for both with *Same for both*. Either way each account is measured against its own quota.
  - Autopilot uses up to *Budget per 5-hour window* (Codex: per usage window), then waits for the window to reset. Before a card starts it checks that the whole task fits what is left: the top of its first run's estimated range (the p75 once the estimate has learned from 12 or more of your runs, else the p90), plus what the later runs a task usually needs, learned from your finished tasks (fix runs, the review). A card that doesn't fit waits for the next window, or lets a smaller one run ahead. In a fresh window (5% used or less) a card starts regardless, or nothing big would ever run. In paired mode the second provider's run is checked against its own account.
  - Reaching the *Weekly cap* stops it completely until you change the limits (optionally, until the weekly reset). With the cap planned by day, each day gets a part of the week and the days add up to the weekly cap (with an 80% cap, about 11% a day when spread evenly): raising one day lowers the others in proportion, and moving the cap scales them all. The days count from the weekly reset once Clauto knows it (a Thursday 09:00 reset starts the first day on Thursday at 09:00, and the shares are read from Thursday on), and a used-up day share waits for the next day to start, not for midnight.
  - Clauto remembers the 5-hour and weekly reset times, checks the clock every minute while it waits, and continues once a reset has passed. If a limit is hit and the reset time is unknown, Claude's usage report (read every 5 minutes) shows when it's lifted. Without the report, Clauto waits 5 hours, the longest a window lasts, and then checks.
- **Crash safety:**
  - Every step is written to SQLite before it happens.
  - After a crash or restart, an interrupted task resumes its saved CLI session (`--resume`). If that session is gone, it starts afresh from the card. Finished work is never run again.
  - CLI processes left running by a crash are stopped when Clauto starts again, so two runs never work in one checkout.

## Review & push

Every project has a **Review & push** button (on the Projects list and the project page). It shows a badge with the number of finished cards. It works like a pull request for everything autopilot finished. Below, "base branch" means the project's push branch when one is set:

- The dialog lists each finished `clauto/*` branch with its card, lane, test result, commits and changed files. It also lists commits on the base branch that aren't pushed yet.
- Cards in Testing or Done are ticked. Cards with partial work from a blocked round aren't ticked by default.
- **Not yet** closes it. Everything stays on its branch, so you can keep working and come back later.
- **Discard** throws away the task branch and moves the card **To Backlog** by default. Choose **Redo it** to send it back to This week or **Delete card** to remove it from the board.
- **Merge & push** replays the ticked branches onto the base branch one by one, without merge commits, then runs the test command on the result and pushes the base branch (never with force). Merged cards move to Done with a note, and their branches are deleted.
  - A branch that conflicts with what's already on the base branch is skipped and kept, and its card stays where it is.
  - If the tests fail, the base branch is reset to where it was and nothing is pushed.
  - If the push fails (e.g. the remote moved on), the merge stays local and the dialog offers to push again.
- Merging is refused while autopilot or a prompt is working in the project, or while the repo has uncommitted changes. Autopilot leaves the project alone while a merge runs.

### Trying a card

Press **Try it** on a card in Testing (in the project's board panel, or in *Review & push*) to start that version of the app:

- Clauto checks the card's branch out into a separate folder (a git worktree under `previews/` in its data folder), so your project folder and autopilot carry on undisturbed. The checkout is detached, so the branch can still be merged or discarded while it runs.
- It runs the project's **run command** there, e.g. `npm install && npm run dev`. Dependencies aren't shared with your project folder, so install them in the command. The folder is reused, so later installs are quick.
- It opens the app in a new tab at the **app address** once that answers, or else at the first local address the command prints (`Local: http://localhost:5173/`). Opened from a phone, a `localhost` address points at the computer running Clauto.
- One app runs per project: trying another card stops the first. **Stop** ends it, and so does stopping Clauto. If the command exits by itself, the notification shows the end of its output.

## Subscription or API key

By default runs use the Claude plan that `claude` is logged in to. In **Settings → Claude account** you can switch to **API key**, and runs will bill an Anthropic API key per token instead. Everything still goes through Claude Code, so tools, permissions and resuming work the same way.

- The key is stored in `clauto.db` and never sent to the web UI. It can only be set from this computer or your tailnet. If you don't enter a key, Clauto uses `ANTHROPIC_API_KEY` from its own environment. With the subscription selected, `ANTHROPIC_API_KEY` is removed from each run's environment so the plan is always the one that pays.
- An API key has no 5-hour or weekly limits, so you set dollar budgets for both. They count as 100%, and autopilot's budget and weekly cap are shares of them. Spend is the cost Claude Code reports for each run, and estimates are also shown in dollars.
- A 429 from the API is a per-minute rate limit, so autopilot waits a minute and continues.

## Where the usage numbers come from

Clauto reads the 5-hour and weekly utilization every 5 minutes from the same endpoint Claude Code's `/usage` screen uses, signed in with Claude Code's own login (`~/.claude/.credentials.json`, or the Keychain on macOS). This costs no usage and includes use from outside Clauto. `claude -p --output-format stream-json` also reports the numbers after every run. Clauto shows them as they are, and learns how cost units convert to % from how they move. Those numbers also move with your own Claude Code sessions, so Clauto compares each move with everything Claude Code spent on this machine, read from its transcripts (`~/.claude/projects`, priced at list price like a run). Your own sessions then teach the conversion too, instead of making Clauto's runs look far more expensive than they are. Only use from elsewhere (claude.ai, another computer) still inflates a measurement, and Clauto takes a low quantile of them so that doesn't skew it either. If the login can't be read (for example, the token has expired and no run has renewed it yet), Clauto doesn't poll. It sends the cheapest possible prompt only right before autopilot starts a card, and only if no run has reported the limits in the last 5 minutes. That also covers checking a reset once it has passed. The refresh button does the same when you click it.

Estimates start from built-in priors and are corrected by a regression fitted on your own runs from the first one on. Prompts, autopilot tasks and Icebox idea runs each learn their own cost, so one kind doesn't skew another. The dashboard shows how often actual usage lands inside the estimated range.

Codex has no dollar cost, so Clauto prices each run's tokens like a list price ($1.25 per million uncached input tokens, $0.125 cached, $10 output) and sets them against the quota reading taken right after the run. It learns the conversion to % the same way (low quantile of the stretches it measures), and the estimator fits Codex's runs on their own. Until the conversion is learned Codex shows no quota estimate, and its cards aren't held back by one. The Usage panel also says where use is heading: the window's pace from the last 90 minutes of readings, and the week's pace (its average mixed with the last three days) projected to the weekly reset.

## Permissions

Each project has an allowlist: Read/Edit/Write/Glob/Grep, read-only git, `ls`, your test command, and whatever you add.

- **Auto permissions** (on by default for new projects): Claude runs with `--permission-mode auto`. Claude's own safety check approves actions outside the list and refuses risky ones.
- **Auto permissions off:** runs get `--permission-mode dontAsk`. Anything outside the list is denied, and the card goes to Blocked with the denied tool named.
- **Always denied:**
  - Pushing, either way. Clauto pushes only when you allow it.
  - On autopilot cards, git commands that commit, switch branches or rewrite history (commit, checkout, switch, branch, reset, rebase, merge, stash, tag). Clauto does those itself.

## Data and privacy

All state is in one SQLite file, `clauto.db`: settings, projects, runs, tasks, board history and usage snapshots. Clauto has no telemetry. The prompts, cards and files the AI works with go to Anthropic or OpenAI through their CLIs. Clauto itself only reads your usage limits from Anthropic. See the [privacy policy](PRIVACY.md), also on the **Privacy** page in the app.

**Settings → Privacy & data** offers:
- **Retention:** clear the prompts, replies and logs of runs older than a set number of days (off by default). Usage snapshots older than 90 days are always removed.
- **Export:** a JSON file of everything, never including secrets.
- **Clear:** run contents, history or usage data.

Deleting a project can also delete its history. `clauto uninstall --purge` removes everything.

| OS | Data folder |
| --- | --- |
| Linux | `~/.local/share/clauto` |
| macOS | `~/Library/Application Support/Clauto` |
| Windows | `%LOCALAPPDATA%\Clauto` |

Desktop notifications use `notify-send` on Linux, Notification Center on macOS and toast notifications on Windows. On macOS and Windows the server log is `clauto.log` in the data folder (`clauto logs` shows it on every OS). On Linux and macOS the data folder is readable only by you.

## Accessibility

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

## Development

```sh
npm run dev       # API on :4712 (data in .clauto-dev/) + Vite UI on http://localhost:5173, on any OS
npm test          # server unit + end-to-end tests (fake CLI, temp git repos and boards)
npm run check     # tsc + svelte-check
```

The dev UI listens on this computer only. To try it from a phone, set `CLAUTO_DEV_HOST=1`; the API still asks that phone for the PIN.

Layout: `server/src` (Hono API, autopilot, kanban parser, Claude and Codex CLI runners), `web/src` (Svelte 5 + Tailwind v4), `shared/types.ts`.

## License

Copyright © 2026 qwzynx. All rights reserved. You may install and run Clauto for your own use; see [LICENSE](LICENSE) for the terms. Third-party components keep their own licenses ([THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)). Report security problems as described in [SECURITY.md](SECURITY.md).

Clauto is not affiliated with or endorsed by Anthropic or OpenAI. Claude and Claude Code are trademarks of Anthropic; Codex and ChatGPT are trademarks of OpenAI.
