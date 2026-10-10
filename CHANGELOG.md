# Changelog

## Unreleased

### Desktop widget
- **Usage on your desktop.** A switch on the dashboard puts a small always-on-top circle on the side of the screen, outside the browser, growing out of the screen's edge. It shows how much of the 5-hour limit is used, averaged over your accounts, in a ring that goes from green to amber, orange and red as it nears the limit. It stays faint until you point at it. Click it and it opens where it is into a panel grown out of the same edge, with every provider's 5-hour and weekly use and when each resets. Drag it along the edge, or away from it to the other side. It never takes the focus, lets the mouse through around it, and stays above full-screen apps and borderless games. It is off by default. The first time it is turned on, Clauto downloads Electron (about 100 MB) to run it. Its *Open Clauto* opens Clauto as its own app window, as the launcher does, not a browser tab.
- **Usage every minute while you look.** Usage is read every minute while Clauto is open in a browser or the desktop widget is on, and every 5 minutes otherwise, as before. A reading that fails waits 5 minutes before the next try. The privacy policy says so (effective October 10, 2026).

### Providers
- **Add the providers you use.** *Settings → Providers & billing* lists the providers you added, each with a *Remove* button, and offers the rest under *Add a provider*. Clauto only checks, shows and runs added providers, so a missing Codex (or Claude) no longer reports errors. With one added, the default provider, Auto, account tabs and provider pickers step aside. Existing setups keep the providers they used; a first start adds the CLI it finds. Removing one keeps its settings and key for later. A project still set to a removed provider waits and says why. See `docs/providers.md` for how future providers (Kimi, local models) would plug in.
- **Auto provider.** A project can run on **Auto**: each card goes to whichever account, Claude or Codex, has more room left under its own limits, and to the default provider when they're about even. A held-back account is passed over, a card's `#model` tag or the project's pinned model picks its provider, and the card's note says why.
- **Runs on.** The Autopilot panel (and the status popover and command palette) can run every project on Auto, Claude or Codex at once, or leave each project to its own setting.
- **Limits per provider.** *Settings → Autopilot limits* can give Claude and Codex their own window budget, weekly cap and daily plan, or keep the same for both.
- **Codex models.** Codex has a model ladder of its own, and its own Icebox ideas model, in place of the single Codex model. An existing Codex model becomes its ladder. A Claude tag or pin no longer reaches a Codex run, and Codex never gets a "max" effort.
- **Usage panel.** With every account in view, usage is a compact table: a row per account and their average on top, each with small window and week gauges, its limit and its reset.
- **Model lists.** *Settings → Models* chooses each model from a list: Claude's models, and the ones Codex lists for your account. *Other model…* still takes any name.
- **Cap by day.** Each day of the plan is a part of the week, and the days add up to the weekly cap: with an 80% cap they add up to 80%. Raising one day lowers the others in proportion, moving the cap scales them all, and plans saved before keep their proportions.
- **Codex on an API key.** Codex can bill an OpenAI API key instead of your ChatGPT plan, set in *Providers & billing* as Claude's can. Its window and week become dollar budgets of its own. Codex reports tokens, not cost, so spend is estimated at list prices. The key is only ever passed to Codex runs, and no `codex login` is needed.
- **Settings.** *Providers & billing* shows how each account stands. *Models* is split by provider, with what applies to both underneath, and *Smart picks* is a section of its own. *Usage data* covers Codex too.

## 1.0.0 (2026-10-04)

The first public release.

### Autopilot: model choice and usage
- **Card sizing.** Cards are sized from what they ask for: the first verb, steps, criteria, file names and how far the change reaches. Clauto's own history notes and the text of linked notes no longer count.
- **Learning from outcomes.** For each project and card size, Clauto learns how cards turned out (clean, retried, blocked, or sent back by you) and moves future picks up or down by up to two rungs. A card that failed, or that you sent back, starts its next round a rung higher.
- **Retries.** A retry runs on the next stronger option, within what Auto would spend on the card. Run errors and test failures are counted separately, so one of each no longer blocks a card before it got its fix attempt.
- **Budget checks.**
  - Budget checks cover the whole task, including the fix and review runs a task usually needs, using a tighter range once estimates are calibrated.
  - When the top card doesn't fit what is left of the window, up to two smaller cards behind it may run first.
- **Pacing.** Pacing leans a card's effort one step up when the week is heading well short of its cap, or one step down when it is heading past it.
- **Weekly reset.** The weekly cap planned by day follows your account's real weekly reset.
- **Codex.** Codex runs now learn their share of Codex's quota, so Codex cards get estimates and budget checks too.
- **Explanations.** Every card explains how its model was picked. The Usage panel says where the window and week are heading at the current pace.
- **Settings.** All of this can be tuned in **Settings → Models → Smart picks**.

### Autopilot: fixes
- **Windows.**
  - A board file inside the repository no longer counts as uncommitted changes, which used to hold the project forever.
  - Projects in a repository subfolder work.
- **Multi-paragraph cards.** A blank line inside a card no longer cuts it short or leaves part of it behind when the card moves.
- **Missing lanes and deleted cards.**
  - A missing lane holds the project with an explanation.
  - A card deleted mid-run is handled once, instead of being retried every few seconds.
- **Waiting tasks.**
  - A waiting or paused task parks its changes on its branch, so your checkout stays clean.
  - Two wake-ups can no longer start two tasks at once.
  - Pause always reaches the running task.
- **Process cleanup.**
  - Test commands that leave helper processes behind no longer hang autopilot.
  - CLI processes orphaned by a crash are cleaned up at the next start.
- **Git.**
  - The AI can no longer commit, switch branches or rewrite history on its own.
  - If it does anyway, its commits are kept as the card's work.
- **Failure handling.**
  - Repeated failures from outside the card pause autopilot instead of blocking every card.
  - A lost CLI session restarts from the card.
- **Prompts.** Clearer instructions on history notes, scope and tests; test failures send the start and the end of the output.

### Security
- The API refuses unknown host names (DNS rebinding) and cross-site or non-JSON changes (CSRF).
- Requests through a local proxy are judged by the client it forwards for. Tailnet trust requires a connection on the tailnet interface.
- New PINs are 6–12 digits and are typed without echo.
- Repeated wrong PINs lock PIN login for 15 minutes and notify you.
- `clauto set-pin` signs other devices out right away.
- Settings and projects are validated field by field, so a bad value can no longer crash the service.
- On Linux and macOS the data folder is readable only by you.
- The dev server listens on localhost only unless you opt in.

### Privacy
- New privacy policy, in `PRIVACY.md` and on the **Privacy** page in the app.
- **Settings → Privacy & data**:
  - optional retention for run contents;
  - export of all data as JSON;
  - clearing runs, history or usage data.
- Deleting a project can also delete its history.

### Accessibility
- **Settings → Accessibility**: motion, text size (90–150%), contrast, color-blind safe status colors, single-key shortcuts, and notification time.
- **Contrast.** Text and control borders meet WCAG AA contrast.
- **Assistive tech.** Notifications are announced once, and touch targets are at least 44 px. PIN fields are masked, and dialogs move focus to their content.

### Interface
- **Pages.** Smoother page transitions, list animations, dialog and palette exits, and swipe-down to close sheets on phones.
- **Notifications.** Notifications can carry an action, such as Undo.
- **Lists.** Runs and History load more on demand.
- **Getting started.** A checklist on the dashboard helps first-time setup.
- **Fixes.**
  - Unsaved changes in Settings and project pages are guarded.
  - The theme stays in sync everywhere.
  - Settings links scroll to their section.
  - Plus several smaller fixes (log view, dialogs, reorder, effort dial, cleared preferences).

### Project
- Licensed for personal use (see `LICENSE`).
- Added `SECURITY.md` and `THIRD_PARTY_NOTICES.md`.
- The whole test suite passes on Windows.
