# Changelog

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
- Added `SECURITY.md`, `THIRD_PARTY_NOTICES.md` and CI on Linux, macOS and Windows.
- The whole test suite passes on Windows.
