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

- Server: `lean` in `server/src/usage/lean.ts`; `Autopilot.choiceFor` and `setEffort` in `server/src/autopilot/loop.ts`. The setting lives in `AutopilotStatus.effort` and is saved in the `autopilotEffort` meta key, so it survives restarts.
- API: `POST /api/autopilot/effort` with `{ "effort": "fastest" | "fast" | "auto" | "thorough" | "max" }`.
- UI: `web/src/components/AutopilotDial.svelte`, the semi-circle `UsageDial` resting on its five detents (`UsageDial` takes a `stops` list for that). It sits next to the controls on the dashboard's Autopilot panel and in the status panel.

## Usage estimates

What a run will cost is estimated in cost units (USD at list price) and converted to % of the 5-hour window and the week. The cost-unit side was already learning from your runs. The conversion was not, and more data wouldn't have fixed it:

- The window moves with all your Claude use, but the conversion was learned from Clauto's runs alone. One stretch where Clauto spent $1.35 while your own sessions spent about $22 taught it 43% of the window per dollar. The real figure is about 2.3%, so every estimate in % was roughly 18× too high, and autopilot held back tasks that would have fit.
- Claude reports the same reset time a few milliseconds apart between readings. The learner took each change as a new window and restarted, so it almost never finished a measurement.

Now `server/src/usage/spend.ts` reads Claude Code's own transcripts (`~/.claude/projects/**.jsonl`) for everything spent on this machine, priced like a run (Opus 5.5 and Fable 5.1 cache reads are cheaper, fast mode costs double). `UsageTracker` (`server/src/usage/limits.ts`) compares each 5-minute usage poll with that total, so your own sessions teach the conversion too. Readings count as the same window when their resets agree to within 10 minutes. Ratios learned the old way are dropped once (meta version 3). Replaying the last two days of your polls gives 2.34% of the window and 0.33% of the week per dollar.

`Estimator` (`server/src/usage/estimator.ts`) also learns a cost per kind of run (prompt, task, Icebox ideas, branch check), with priors measured on real runs, so autopilot's helper runs no longer skew what a prompt or a task is expected to cost.
