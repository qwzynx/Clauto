# Autopilot effort dial

## Original prompt

> I want a slider (same style as others (the semi circle)) that lets the user choose how much effort it wants the autopilot to work. There would be 3 options: auto, fast, (something like great quality but better name). The auto would go with the most automated one and defaults to the effort set by project. The fast and good quality one would suggest but still the AI picks the best option.
>
> At the end commit and push and put this prompt somewhere so I can refrence back to it again

## What was built

One setting for all of autopilot, with three positions:

- **Auto** (default): each project's own dial and pinned model/effort decide. On a project dial set to Auto, the pick aims at the best result: the smallest card starts from the middle of the ladder and bigger cards climb to the strongest rung.
- **Fast**: every project's dial is set to Low. The card's complexity still moves the pick along the whole model ladder, so a big card can still get a strong model. Low also adds the economy note to the prompt.
- **Thorough**: every project's dial is set to Max, with the card's complexity still moving the pick.

In Fast and Thorough, a project's pinned effort is ignored but its pinned model stays. A `#model effort` tag on a card always wins. A change applies from the next card on; a running task keeps the model it started with.

- Server: `Autopilot.choiceFor` and `setEffort` in `server/src/autopilot/loop.ts`. The setting lives in `AutopilotStatus.effort` and is saved in the `autopilotEffort` meta key, so it survives restarts.
- API: `POST /api/autopilot/effort` with `{ "effort": "fast" | "auto" | "thorough" }`.
- UI: `web/src/components/AutopilotDial.svelte`, the semi-circle `UsageDial` resting on its three detents. It sits next to the controls on the dashboard's Autopilot panel and in the status panel.
