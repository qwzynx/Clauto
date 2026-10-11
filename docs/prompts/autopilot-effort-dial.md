# Autopilot effort dial

## Original prompt

> I want a slider (same style as others (the semi circle)) that lets the user choose how much effort it wants the autopilot to work. There would be 3 options: auto, fast, (something like great quality but better name). The auto would go with the most automated one and defaults to the effort set by project. The fast and good quality one would suggest but still the AI picks the best option.
>
> At the end commit and push and put this prompt somewhere so I can refrence back to it again

## Follow-up prompt (five stops, and usage estimates)

> Change the way autopilot and prompt guess how much usage it is going to use, so it is far more accurate. I know that it is currently getting data to fix it. If that is enough leave it alone. For the effort semicircle slider, it should have 5 stages instead of 3. It shouldn't fully change to way cheaper models, it should consider the task, then decide what the best option is relative to the effort chosen. For example, if a task is given that is really important but the effort is set to fast, if it would have chose opus max on auto, it should choose opus medium or low instead.

## What was built

One setting for all of autopilot, with five stops: **Fastest**, **Fast**, **Auto** (default), **Thorough** and **Max**.

- **Auto**: each card runs on what its project picks for it: a `#model effort` tag, else the project's pinned model and effort, else the project's dial sizing the card up. On a dial set to Auto, the smallest card starts from the middle of the ladder and bigger cards climb to the strongest rung.
- **The other stops** start from that same pick and give the card a budget relative to it: Fastest about 0.15×, Fast 0.3×, Thorough 1.6×, Max 2.5× (each effort step costs about 1.6×). The pick is the strongest option within the budget (up to 25% over, so a near miss keeps the stronger option), where a stronger model beats more effort on a weaker one. So the card keeps its model and only the effort moves, unless its model can't fit the budget at any effort. Leaning down never picks anything stronger than Auto's pick, leaning up nothing weaker. The options are the card's model at every effort plus the ladder's rungs, or only the card's model when a pin or a tag chose it.
- A tag that names its effort always runs as written. Fastest and Fast add the economy note to the prompt. A change applies from the next card on; a running task keeps the model it started with.

On the default ladder:

| Auto picks | Fastest | Fast | Thorough | Max |
| --- | --- | --- | --- | --- |
| sonnet high (small card) | sonnet low | sonnet low | sonnet xhigh | opus medium |
| opus medium | sonnet low | sonnet high | opus high | opus xhigh |
| opus high | sonnet medium | opus low | opus xhigh | opus max |
| opus max (big card) | opus low | opus medium | opus max | opus max |

- Server: `lean` in `server/src/usage/lean.ts`; `route` in `server/src/usage/route.ts` (see the second upgrade below), `Autopilot.plan` and `setEffort` in `server/src/autopilot/loop.ts`. The setting lives in `AutopilotStatus.effort` and is saved in the `autopilotEffort` meta key, so it survives restarts.
- API: `POST /api/autopilot/effort` with `{ "effort": "fastest" | "fast" | "auto" | "thorough" | "max" }`.
- UI: `web/src/components/AutopilotDial.svelte`, the semi-circle `UsageDial` resting on its five detents (`UsageDial` takes a `stops` list for that). It sits next to the controls on the dashboard's Autopilot panel and in the status panel.

## Usage estimates

What a run will cost is estimated in cost units (USD at list price) and converted to % of the 5-hour window and the week. The cost-unit side was already learning from your runs. The conversion was not, and more data wouldn't have fixed it:

- The window moves with all your Claude use, but the conversion was learned from Clauto's runs alone. One stretch where Clauto spent $1.35 while your own sessions spent about $22 taught it 43% of the window per dollar. The real figure is about 2.3%, so every estimate in % was roughly 18× too high, and autopilot held back tasks that would have fit.
- Claude reports the same reset time a few milliseconds apart between readings. The learner took each change as a new window and restarted, so it almost never finished a measurement.

Now `server/src/usage/spend.ts` reads Claude Code's own transcripts (`~/.claude/projects/**.jsonl`) for everything spent on this machine, priced like a run (Opus 5.5 and Fable 5.1 cache reads are cheaper, fast mode costs double). `UsageTracker` (`server/src/usage/limits.ts`) compares each 5-minute usage poll with that total, so your own sessions teach the conversion too. Readings count as the same window when their resets agree to within 10 minutes. Ratios learned the old way are dropped once (meta version 3). Replaying the last two days of your polls gives 2.34% of the window and 0.33% of the week per dollar.

`Estimator` (`server/src/usage/estimator.ts`) also learns a cost per kind of run (prompt, task, Icebox ideas, branch check), with priors measured on real runs, so autopilot's helper runs no longer skew what a prompt or a task is expected to cost.

## Follow-up prompt (smarter model choices and understanding usage)

> Make autopilot "smarter with model choices and understanding usages". Tags (`#opus max`) and pinned project models stay authoritative throughout; a tag that names an effort runs exactly as written.

## What was built (second upgrade)

Everything a card runs on now goes through one pure function, `route` (`server/src/usage/route.ts`): `size → dial/auto rung → learned offset (±2) → floor from the previous round → lean(stop, pace) → why`. Both `Autopilot.plan` (the implementer) and `TaskRunner.review` (the paired reviewer, which used to ignore the effort setting, pins and tags) call it. A tag or a pin is never moved by learning, the previous round or pacing; autopilot's effort still turns a pinned or tagged card's effort, and a tag that names its effort is exactly as written.

- **Sizing** (`usage/sizing.ts`, `sizeCard(own, notes)`): the card is read as work, not as a prompt. The title's first verb (or the words after a `Prefix:`) sets the starting point: mechanical .04 (typo, rename, bump, reword, version/docs/deps), light .10 (add tests, document, explain), fix .32, a plain noun phrase .36, feature .42 (add, implement, build, support, enable, allow), heavy .50 plus .05 per further heavy word (refactor, migrate, rewrite, redesign, rework, overhaul, integrate, optimize, security, race condition). "comment", "typo" and "rename" only make a card mechanical as the object of a light verb (`add comments to …`, `fix typo`), so "Add comment support" is a feature. Length (log-scaled, up to .15), criteria (steps, checklist items, up to 3 "should/must/needs to/ensure"; .03 each, up to .15), file and folder names (.03 each, up to .12, links to notes excluded), a code block (.05), a wide reach (.10) and linked notes (up to .05) add; "just/only/single/small/…" subtract up to .12. A mechanical card is capped at .20. Clauto's `↳` history lines and the text of linked notes never count (`taskPrompt` returns `own` and `notes` for this; the cost features still use the whole prompt). On Auto the rung is about `round(4 + 4·size)` on the default ladder.

  | Card | Size | Auto picks |
  | --- | --- | --- |
  | Fix a typo in README.md | .06 | sonnet high |
  | Rename foo to bar everywhere | .09 | sonnet high |
  | Add tests for the parser | .10 | sonnet high |
  | Fix the login bug | .32 | opus medium |
  | Add comment support to the editor | .42 | opus high |
  | Add CSV export (4 bullets, 2 files, "every table") | .70 | opus xhigh |
  | Refactor across 3 files, migrate, race condition | .85 | opus xhigh |

- **Learning from outcomes** (`usage/calibrate.ts`, `Calibrator`): each finished task gets a mark, once (`tasks.outcome`): `F` blocked after two run errors or two test failures (+0.5), `R` sent back by the user from Testing or Done to This week or Backlog, or discarded in Review & push (+0.75; it replaces the mark it had, once), `f` passed only after a retry (+0.25), `c` clean and at most 0.7× the first run's estimate (−0.20), `.` clean (−0.08), `-` says nothing (a question, a stop, a permission, a tag or a pin). The state per project is `sizing:<project>` in meta: for small (<.3), medium (<.6) and big cards an offset, a count (both halve every 21 days, lazily), and the last 8 marks. From 3 cards on, `trunc(clamp(offset, ±2))` rungs are added to the Auto pick (on a dial that isn't Auto, within the dial's band ±1). Failures under Fast or Fastest and successes under Thorough or Max count half. A new ladder starts over. If a card's last round was `F` or `R`, its next round starts a rung above what that round ran on. Settling runs when a task ends (`finish`, `block`), the rework mark when the user's move is logged (`TaskRunner.logEvent`, which Review & push's discard also goes through), and `catchUp` at boot.
- **Retries** (`stepUp` in `usage/lean.ts`, `TaskRunner.escalate`): run errors and test failures are counted apart (`run_errors`, `test_fails`; `attempts` stays as the total) and a card is blocked when either reaches 2, so one of each no longer blocks it with no fix attempt. A retry goes on the next option above the current one by relative cost, no more than `cap = cost(Auto's pick) × {fastest 1, fast 1, auto 1.6, thorough 2.5, max 4} × 1.25`, which is stored in `tasks.cap` so a restart escalates the same way. A pin or a tag without an effort only gets more effort, Haiku has no effort to raise, and a tag that names its effort has no room (its cap is its own cost). The retry drops the economy note, saves `tasks.model` and `tasks.effort` (a resume rebuilds the choice from them), shows `retrying on opus/high`, and adds `↑ opus/high after failing tests` to the task's reason. Claude runs always pass `--model` and `--effort` along with `--resume`; Codex only changes its effort.
- **Budgets** (`usage/budget.ts`): the gate takes the need of the whole task, `at(q) + (M − 1)·mid` with `at(q) = mid·exp(z·σ)`, `σ = ln(hi/mid)/1.2816`, p75 once the estimate is calibrated on 12 or more runs, else p90, and `M` the decayed mean over the last 60 finished tasks of everything the task's runs spent over its first run (shrunk toward 1.3, or 1.9 when paired, and kept in 1..3). It returns why it said no (`fit`, `cap`, `day`, `down`, `limit`, `budget`). **Pacing** compares the week's use with its cap (average mixed with the last 72 hours) and leans each Auto or dial pick one step: up with plenty of cap left and few days to go, or with a window about to end with 25% or more of its budget unused; down when the week is heading 10 points past the cap; down wins. **Run ahead** (`Autopilot.plan`, `lookahead`, `BoardStore.topCards` and `claim`): when only the window budget (`fit`) holds the top card, up to `lookahead` cards behind it are planned in order and the first that fits starts, with a `ran ahead of …` note. **Plan days** (`shared/limits.ts`): with the weekly reset known, days run from it and the shares rotate to start on its weekday; a used-up share waits for the next plan day.
- **Codex** (`codexUnits`, `Runner.execute`, `Estimator`): `(input·1.25 + cached·0.125 + output·10)/1e6`. After a Codex run the quota is read again and the run's units are recorded against it, so the same learner that handles Claude's stretches learns Codex's % per unit (priors 1.5 and 0.15), and the estimator fits Codex's runs by their units. Until the conversion is learned Codex has no quota estimate and its cards aren't held back by one.
- **Explanations and forecast**: `tasks.size`, `pick_src`, `why`, `stop` and `cap` are stored; the card's *picked up* note adds the first of the reasons; `AutopilotStatus.current` has `pick` and `why`; `AppState.forecast` (`usage/forecast.ts`) has the window's pace from its last 90 minutes, the week's projection, and what pacing does, shown in the Usage panel.
- **Settings**: `lookahead` (0 to 3, 2 by default), and the switches `pacing`, `calibrate` and `escalate`, all on by default.

Tests: `server/test/sizing.test.ts`, `route.test.ts`, `calibrate.test.ts`, `budget.test.ts`, the Codex test in `codex.test.ts`, and the end-to-end tests at the end of `autopilot.e2e.test.ts` (the fake Claude CLI has a new `[error-once]` marker, the fake Codex CLI `FAKE_CODEX_COUNTER` and `FAKE_CODEX_SCALE`).

## Follow-up prompt (cheaper picks and a range)

> I want more clever but cheaper autopilot. For example, the auto should use opus 5.5 high for 1 feature that affects multiple other parts. should even go as low as sonnet 5.5 low for things like renaming. In the setting you should add the option for the user to limit autopilot's use of some models. it should be a linear horizontal graph. for example on the very left is the weakest model and lowest effort and you set it to lets say sonnet 5.5 low and on the very right it starts from the strongest and highest effort and you could set it to opus5.5 high.

## What was built (third upgrade)

The tables above show the picks from before this upgrade. Auto now starts cheaper and relies on retries and learning to climb when a card needs it.

- **Cheaper Auto** (`rungIndex` and `AUTO_CURVE` in `server/src/usage/presets.ts`): on Auto a card's size places it between the first rung that isn't Haiku (`autoFloor`; Haiku is weak at a whole coding task, and on Claude's prices Sonnet at low effort costs less anyway) and the top of the ladder, along a curve through (0, 0), (.2, 0), (.5, .6) and (1, .94). Every mechanical card (capped at .20) sits on the bottom rung, a fix or a plain feature in the middle, and a feature that reaches into several parts on the upper rungs. The project dial's position inside the Auto region still nudges the pick. "multiple", "several", "various", "app-wide", "cross-cutting" and "other/different/many parts/pages/screens/…" now count as a wide reach in `sizeCard`.

  | Card | Size | Before | Now |
  | --- | --- | --- | --- |
  | Fix a typo / rename / bump / add tests | ≤ .20 | sonnet high | sonnet low |
  | Fix the login bug | .32 | opus medium | sonnet medium |
  | Fix the off-by-one (with a linked note) | .35 | opus medium | sonnet high |
  | Add comment support to the editor | .42 | opus high | opus medium |
  | Add dark mode that affects multiple parts of the app | .52 | opus high | opus high |
  | Add CSV export (4 bullets, 2 files, "every table") | .70 | opus xhigh | opus high |
  | Refactor across 3 files, migrate, race condition | .85 | opus xhigh | opus xhigh |
  | The biggest cards | 1 | opus max | opus max |

- **Range** (`Settings.range`, `Settings.codexRange`, both `{ min: Rung | null, max: Rung | null }`; null leaves that end open). `modelScale` in `shared/scale.ts` lays the ladder out as a line, weakest first: each model in the order the ladder first lists it, at each effort the provider has (Haiku only at the steps the ladder gives it). `rangeOf` in `server/src/usage/lean.ts` clamps a pick into the range and tells retries what they may climb to. `route` clamps after leaning, so Auto's pick, the effort dial, learning, a failed round's floor, pacing and the paired reviewer all stay inside it, and its reason ends in `range ≤ opus/high` or `range ≥ sonnet/low` when the range moved it. `TaskRunner.escalate` passes the range to `stepUp`. A tag or a pin is never held to the range. An end that names something no longer on the ladder counts as open.
- **API**: `PUT /api/settings` takes `range` and `codexRange`; either end may be a `{ model, effort }` or null. Codex's "max" is stored as xhigh.
- **UI**: `web/src/components/settings/ModelRange.svelte`, under each provider's ladder in Settings → Models. A bar for every step of the scale, growing to the right; the steps inside the range are filled. Two handles to drag (or move with the arrow keys, Page Up/Down a model at a time, Home/End); *Allow all* opens both ends.

Tests: the new cases at the end of `server/test/route.test.ts` (cheaper Auto, the range, the scale), the updated tables in `sizing.test.ts` and `usage.test.ts`, and the range checks in `api.test.ts`.
