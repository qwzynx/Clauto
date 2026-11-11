# Changelog

All notable changes to Clauto are recorded here.

## Unreleased: 1.0.0

Clauto has no tagged release yet. The installer and `clauto update` follow the `main` branch. Everything below will be part of the first release, 1.0.0.

### Prompt mode
- **Usage estimates.** Before a prompt is sent, Claude shows an estimated range against the 5-hour window, such as `~2–4% of 5h window`. After every run the actual usage is compared with the estimate, and a regression fitted on your own runs corrects the next ones. Prompts, autopilot tasks and Icebox idea runs each learn their own cost.
- **One dial.** *Low / Balanced / Max* picks the model and effort, or you choose them yourself. The prompt is sent exactly as written; on Low a short "work economically" note is appended after it.

### Autopilot
- **Kanban autopilot.** The top card of *This week* moves to Doing, runs headless on its own `clauto/*` branch with the project's allowlist, has to pass the test command, and is committed as you. It then goes to Testing, or to Blocked with the reason written on the card.
- **Plain Markdown lists.** Any `.md` task list works as a board, not only Obsidian Kanban.
- **Edit the board in the app.** On a project's Board tab, click a card to edit its title and text, drag it to another place or lane, add cards with *Add a card* at the foot of a lane, or open a card's ⋯ menu to move it to the top, the bottom or another lane, run it next, answer and retry a blocked card, or delete it; the menu is the way on a phone. Each change is written to the board file straight away and shows in the board history as your move, like an edit made in Obsidian. A card autopilot is working on stays where it is, and a board that changed in the meantime is reloaded instead of edited.
- **One chat for related cards.** A card that starts right after another one in the same project may continue that card's chat and work on its branch, with commits of its own. A quick check on the cheapest model decides whether the two are related; a project can set *Always* or *Never*, and a card's `#same-chat` or `#new-chat` tag has the last word. A chat is continued only while it is small, recent and its branch waits for review; a card blocked on a shared branch takes its unfinished work to a branch of its own. Another round of the same card continues that card's own chat.
- **Icebox ideas.** Autopilot keeps five of its own ideas in each project's Icebox, suggested from a read-only look at the repository. Your own Icebox cards are never touched.
- **Linked notes.** Notes a card links to are read into its prompt. The AI itself never gets access to the vault.
- **Card sizing.** Cards are sized from what they ask for: the first verb, steps, criteria, file names and how far the change reaches. The size picks a rung on the model ladder, cheapest first: a rename runs on Sonnet at low effort, a feature that reaches into several parts on Opus at high. Every card explains how its model was picked.
- **Autopilot's range.** A two-handled graph in Settings → Models sets the weakest and strongest model and effort autopilot may pick on its own, per provider, retries and reviews included. Tags and pinned models run as written.
- **Effort dial.** Five stops, *Fastest* to *Max*, spend less or more than Auto on each card, keeping its model where possible and moving the effort.
- **Learning from outcomes.** For each project and card size, Clauto learns how cards turned out (clean, retried, blocked, or sent back by you) and moves future picks up or down by up to two rungs.
- **Self-check.** Review the whole card, including on Fast and after test repairs. Failed checks retry instead of counting as reviewed; lost sessions restart the review. Paired cards use the other provider, and self-check can be turned off in Settings.
- **Completion and recovery.** Require explicit completion, verification evidence and no reported remaining work. Premature questions and partial or malformed results get bounded continuation, with routine choices resolved from the repository. Recovery instructions and counts survive restarts, and every AI run checks its provider's budget.
- **Retries.** A failed CLI run gets one retry; failed tests get two repair runs. Implementation retries use stronger options within the card's cap, and drop economy instructions even when escalation is unavailable. Run errors, incomplete output, reviews and test failures are counted separately.
- **Budgets.** A budget per 5-hour window and a weekly cap, optionally planned by day from your account's real weekly reset. Budget checks cover the whole task, including the fix and review runs it usually needs. When the top card doesn't fit, a smaller card behind it may run first.
- **Starting the next window.** When a 5-hour window resets, Clauto sends each subscription account its cheapest message (weakest model, lowest effort) so the next window starts right away. On by default; switch it off in Settings → Autopilot limits.
- **Pacing.** Effort leans one step up when the week is heading well short of its cap, or one step down when it is heading past it.
- **Controls.** Pause now or after the current card, skip the running card (its work is kept, the card goes to the Backlog and the next one starts), stop it, tell the running card something (the note interrupts the step and the same chat carries on with it), run a chosen card next, and optional active hours. A waiting task parks its changes on its branch so your checkout stays clean.
- **Switching providers at a limit.** A task stopped by one provider's limits steps aside, and autopilot keeps working on cards another provider can run. The task continues as soon as its provider has room again.
- **README files stay yours.** Card work never changes README files: the AI is told to leave them alone, any edit it makes is undone before committing, and a README conflict keeps the base branch's version.
- **The Queue.** For the next cards of every project: what each will run on, what it is expected to use, and what it is waiting for.
- **Per-project choices.** Self-check, the test command's time limit and repair runs, Icebox ideas, cards per day, extra environment variables and the project's icon can be set for one project. Its settings can be copied to a new project.
- **Run watchdog.** A CLI that prints nothing for 40 minutes, or runs for more than 6 hours, is stopped and counted as a run error.
- **Crash safety.** Every step is written to SQLite before it happens; an interrupted task resumes its saved CLI session, and CLI processes orphaned by a crash are cleaned up at the next start.
- **Git safety.** No pushing unless you allow it, never with force. The AI can't commit, switch branches or rewrite history on its own, and commits carry no AI attribution. A dirty tree or a board missing a lane puts the project on hold with an explanation.

### Review & push
- **Review & push.** One dialog per project lists finished branches with their tests, commits and files; a branch that holds several related cards is listed once, with each of them. *Merge* replays them onto the base branch, keeping each card's own commits, and runs the tests on the result. Nothing is pushed yet: *Try it* runs the merged result, then *Push* sends it. *Discard* sends a card back.
- **Automatic conflict resolution.** When a branch conflicts with the base branch, Clauto has the AI resolve it on a cheap but capable model (Sonnet at medium effort on the default ladder, one rung stronger for big conflicts or a retry, within autopilot's range), then continues the rebase and runs the tests on the merged result. Only conflicts it can't settle are left for you, with the reason.
- **Try it.** Runs a card's branch in a separate worktree and opens the app, without touching your checkout.
- **Run any branch.** *Run* on a project, in the Projects list or on its page, starts the app from a branch picked from a menu: the base branch, your other local and remote branches, or a card's. A project can have several run commands, such as a backend and a frontend, which start side by side.
- **Refine.** Prompt more on a finished card before merging it. The follow-up continues the card's own AI session on its branch, is committed there and runs the tests again, and the card stays in review until it's right.

### Claude and Codex
- **Add the providers you use.** Clauto only checks, shows and runs the providers added in *Settings → Providers & billing*. See `docs/providers.md` for how future providers would plug in.
- **Auto provider.** Each card runs on whichever account, Claude or Codex, has more room left under its own limits. A card's `#model` tag or the project's pinned model picks its provider.
- **Both.** One provider implements and the other reviews, on the same task branch.
- **Runs on.** One switch runs every project on Auto, Claude or Codex, or leaves each to its own setting.
- **Per-provider settings.** Each provider has its own model ladder, Icebox ideas model and, optionally, its own window budget, weekly cap and daily plan.
- **Codex usage.** Codex quotas are read from `codex app-server` without spending usage, and Codex runs learn their share of the quota so its cards get estimates and budget checks too.
- **Subscription or API key.** Each provider can bill an API key instead of a plan. Its limits become dollar budgets; Codex spend is estimated at list prices.

### Usage
- **Usage panel.** A row per account and their average, each with window and week gauges, its limit, its reset and where its use is heading.
- **Resets.** Every reset shows when it happens and how long until then, such as `resets 14:30 · in 2h 10m`: in the usage panel, the status bar and panel, the limit banners, autopilot's next check and the desktop widget.
- **Readings.** Usage is read every minute while Clauto is open in a browser, the desktop widget is on or a phone shows the live status, and every 5 minutes otherwise, from the same endpoint Claude Code's `/usage` screen uses. Reading it costs no usage.

### Desktop widget
- **Weekly pace on your desktop.** An optional always-on-top rectangle on the side of the screen shows how well each provider's week is being used. Every provider gets its own upright bar, never an average: the week's use rises from the bottom, a white tick marks where the week should be by now to end right at the cap, and the bar keeps the provider's colour, tinted yellow when the week is heading well short of the cap, green when it is used well and red when it will run out before the reset. A lamp at the top lights up in the worst of them, and the bottom counts down to the next weekly reset. Rest the pointer on it and each provider's 5-hour bar joins its week bar with the numbers and the 5-hour reset; click it for both bars larger with the words for each and Open Clauto, folded again by a strip down its outer side; or use the full-width details button for the week day by day, where it will land and what autopilot's pacing is doing. Each step grows out of the last instead of changing pages. It opens downwards with the details button at the bottom, or upwards with it at the top when it sits low on the screen. It never takes the focus and stays above full-screen apps and borderless games, and a cursor only passing over it, as when turning fast in a full-screen game, neither opens it nor takes the game's clicks. Off by default; the first time it is turned on, Clauto downloads Electron (about 100 MB) to run it.

### Interface
- **One window.** `clauto open` and the launcher open Clauto in a window of its own, on the desktop runtime the widget uses; opening it again, from the launcher, the command line or the widget, brings that window forward instead of adding another. Without the runtime it is a browser app window, still only one. *Settings → Running 24/7 → Clauto's window* chooses between them.
- **Web app and PWA.** Svelte 5 interface with a command palette, keyboard shortcuts, charts and a light and dark theme. Installable on a phone over your LAN with a PIN, or over Tailscale.
- **Navigation that fits the device.** On a computer the pages sit in the top bar; on a phone or a touch tablet they sit under the thumb, in a pill floating over the bottom of the screen, where a smaller pill slides to the page you are on; with the phone turned sideways the pill is slimmer, each icon beside its name. On tablets and small laptop windows the dashboard rearranges its panels instead of squeezing them, and a new page slides in from the side it sits on.
- **The Clauto menu.** The mark at the start of the top bar opens updates (a dot on it says one is waiting), the theme, search, shortcuts and the privacy policy. Updates are also in Settings → About.
- **Controls that stay put.** Buttons, menus and switches are pills in three sizes, and choosing an option, switching a view or a tab never moves the controls around it or changes the page's length. On a small phone, a switch whose labels don't fit in equal parts gives each option the width of its label instead of cutting it short, and nothing is wider than the screen.
- **Live status on your phone.** One notification, kept up to date by Web Push: the average usage and autopilot's state, and, expanded, every account's usage with when it resets and what autopilot is doing. Its buttons pause or start autopilot, stop it after the current task, or read the usage again. Events switched on in Settings (a card ready or blocked, a limit, an error) show on top of it and buzz once, it names the card autopilot takes next, and it says when Clauto has stopped. Turned on per device in Settings → Notifications; it needs the installed app.
- **Terminal on your phone.** A project's Terminal button opens a shell in its folder inside Clauto when you're not at the computer: full screen above the keyboard, with a row of keys for Esc, Tab, Ctrl, Alt, the arrows and paste, in the app's light or dark colors. The shell runs on the computer and keeps running when the phone sleeps or loses its connection; opening it again brings the screen and scrollback back. It ends when you end it, when it exits, or after an hour with no one watching. Linux and macOS, using `python3` for the terminal, so there is nothing native to compile.
- **Install on your phone in three steps.** Settings → Access → Phone app (or `clauto phone`) sets up `tailscale serve` for you and shows a QR code: scan it with the phone and tap Install. When the tailnet needs HTTPS turned on first, it links the exact page and finishes by itself after. A phone on a plain tailnet address is offered the secure one; Clauto never turns on Funnel and warns when Funnel publishes the address.
- **No address along the bottom.** Links inside Clauto, many of them styled as buttons, no longer make the browser print their address in the corner of the window when the pointer rests on them. They still open with a click or Enter, and a Ctrl-, ⌘-, Shift- or middle-click opens a new tab; links that leave Clauto keep showing where they go.
- **Getting started.** A checklist on the dashboard helps first-time setup.
- **The Cockpit on one screen.** On a computer the Cockpit fits the window without scrolling: the sidebar folds to a rail of icons there (one click opens it, and it stays open), and the Autopilot panel stands in for the player bar. Each account gets a pod of dials for its 5-hour window and its week: the used arc, a pale arc to where the last 90 minutes' pace lands by the reset, a thin inner arc for the time gone and an orange notch where autopilot stops, beside its pace, where it lands and how fresh the reading is. A limit turns the pod red in place, and the account with the most budget left offers a prompt on it. Autopilot has a panel of its own, apart from the projects it works in: a dial for the card's five stages and how long it has run (or until when it waits), the live output with times or the next cards across every project, and along its foot the effort as five bars, which account it runs on and which projects are on. Each project is a card with its board as a square per card, the card that comes next, and Push, Run and Terminal. Today shows your prompts, autopilot's moves and yours as three lanes across the day's hours, which also filter the timeline under them; a row opens to its note, the estimate against what it used and each model's share. On a phone the same panels stack.

### Accessibility
- **Settings → Accessibility**: motion, text size (90–150%), contrast, color-blind safe status colors, single-key shortcuts and notification time.
- Text and control borders meet WCAG AA contrast, touch targets are at least 44 px, and pages are announced to screen readers.

### Security
- The API refuses unknown host names (DNS rebinding) and cross-site or non-JSON changes (CSRF).
- Requests through a local proxy are judged by the client it forwards for. Tailnet trust requires a connection on the tailnet interface.
- The in-app terminal is off for other devices until you turn it on, and then opens only on tailnet devices signed in to the same Tailscale account as the computer (`tailscale whois`, on every request); never for shared-in or tagged devices or a PIN sign-in. Each shell opened from another device notifies you, and turning it off ends them.
- PINs are 6–12 digits and typed without echo. Repeated wrong PINs lock PIN login for 15 minutes and notify you.
- Settings and projects are validated field by field. On Linux and macOS the data folder is readable only by you.

### Privacy
- No telemetry. Privacy policy in `PRIVACY.md` and on the **Privacy** page in the app.
- **Settings → Privacy & data**: optional retention for run contents, export of all data as JSON, and clearing runs, history or usage data.

### Platforms
- Linux, macOS and Windows, with a one-command installer, a `clauto` command, a launcher entry and a background service on each.
- Licensed for personal use (see `LICENSE`). Third-party components are listed in `THIRD_PARTY_NOTICES.md`.
