# AI providers

Clauto runs coding agents through CLIs on your computer. Each CLI, with the account it bills, is a
**provider**. Today there are three: Claude (Claude Code), Codex (the Codex CLI), and Antigravity (`agy`). This page describes
how providers are added in the app, and how a new one (Kimi, a local model) would be built.

## Providers are added, not assumed

`Settings.providers` lists the providers you added, in order, and is never empty. Clauto only checks,
shows and runs those:

- **Usage checks** (`app.ts` `syncUsage`, `Runner.syncCodexUsage`, `Autopilot.syncUsage`) skip a provider
  that isn't added, so it never reports itself as missing or not logged in.
- **Runs** (`Runner.execute`) refuse one that isn't added, and `/api/estimate`, `/api/prompt`,
  `/api/usage/refresh` and `/api/autopilot/provider` answer 400 with how to add it.
- **Autopilot** gives a provider that isn't added a gate of kind `off` (`Autopilot.gate`). A project on it,
  a pair that needs it, or an unfinished task on it waits with "Codex isn't added. Add it in Settings…"
  instead of failing cards. Auto picks among added providers only, and a card tag naming a model of one that
  isn't added has no say.
- **The UI** lists added providers only (`providers()` in `web/src/lib/store.svelte.ts`). With one added,
  choices between providers disappear: no default provider, no Auto, no account tabs, no prompt picker.
- **Removing** a provider keeps its ladder, limits and API key, so adding it again picks up where it was.
  Its errors and outage state are cleared, and autopilot's override falls back to *Per project* if it named it.

### Migration

`Db.settleProviders` runs once at start (`createApp({ installed })` from `clauto serve`):

- Settings saved before this existed keep Claude, plus Codex if it ever ran, reported usage, has a key,
  is the default or is a project's provider.
- A first start adds the first CLI found on PATH (Claude before Codex), or Claude if neither is.

After that the saved list belongs to the user.

## What a provider is made of

| Piece | Where | What it holds |
| --- | --- | --- |
| Info | `PROVIDER_INFO` in `shared/types.ts` | Names, blurb, efforts, what its short window is called. Read by server and UI. |
| Adapter | `ADAPTERS` in `server/src/providers.ts` | The CLI binary, `run()` (spawn, parse the event stream into `RunEvent`s and a `RunResult`), whose API keys it takes and how to recognise one. |
| Usage | `UsageTracker` per provider (`runner.usageFor`) | Window and week %, from the provider's own report, from Clauto's spend count with an API key, or estimated. |
| Settings | `Settings` | Its ladder, Icebox model, billing, API budgets and (optionally) its own limits. |

Adding the id to the `Provider` union makes TypeScript point at every `Record<Provider, …>` that needs an
entry, which covers most of the work.

## Building a new provider

There are two shapes, and the second is much cheaper.

### 1. Its own agent CLI

The provider ships a coding agent with a non-interactive, machine-readable mode (as `claude -p
--output-format stream-json` and `codex exec --json` are). Write `server/src/<id>/<id>.ts` with
`run<Id>(opts)` that:

- builds the arguments from `RunOptions`: model, effort, prompt on stdin, resume id, JSON schema, and the
  permission rules. Read-only runs, denied vault paths and "never push" must be enforced by the CLI's own
  sandbox or permission system. If it has none, the provider must not run autopilot tasks;
- maps its events to `session` / `text` / `tool` / `info`, and its final message to tokens, cost or quota,
  and `rateLimited` / `unavailable` / `killed`.

Then add the adapter entry, its `PROVIDER_INFO`, a fake CLI in `server/test/fake-cli/` and tests like
`codex.test.ts`.

### 2. An existing CLI pointed at another model

Many models can be driven by a CLI Clauto already runs:

- **Kimi**: Moonshot offers an Anthropic-compatible endpoint, so Claude Code can run Kimi models with
  `ANTHROPIC_BASE_URL` and a Moonshot key.
- **Local models**: Ollama, LM Studio or a llama.cpp server expose OpenAI- or Anthropic-compatible APIs on
  localhost. Codex can use them as a custom model provider (or `--oss`), and Claude Code through a base URL.

Such a provider reuses `runClaude` or `runCodex` with a different environment:

```ts
kimi: {
  bin: claudeBin,
  run: (o) => runClaude({ ...o, env: { ANTHROPIC_BASE_URL: 'https://api.moonshot.ai/anthropic' } }),
  keyVendor: 'Moonshot',
  keyLooksRight: (k) => /^sk-[\w-]{20,}$/.test(k),
},
```

That needs `RunOptions.env` (merged over `claudeEnv` / `codexEnv`), and for local models a configurable
endpoint and model list (`/api/models/options` can ask the server's `/v1/models`). Check each endpoint's
documentation for the exact URL and which agent features (tool use, thinking, structured output) it supports.

## How it would be billed and limited

Every provider fits one of three usage sources, which decides what the gates check:

| Source | Example | Window and week mean | Gates |
| --- | --- | --- | --- |
| Quota | Claude or ChatGPT plan | % the provider reports | Budget, weekly cap, day plan, rate limits |
| Spend | Any API key, Kimi | USD spent against budgets you set | Same, in dollars |
| Unmetered | A local model | Nothing to spend | Active hours and one task at a time only |

Quota and spend exist today. Unmetered would be a new `UsageState.source` (`'local'` is taken, so e.g.
`'free'`): `gate()` skips the budget and cap checks, `room()` treats the account as always roomy (so Auto
should weigh it with a preference setting rather than room), and the estimator counts time or tokens
instead of %. The Settings card shows no billing switch, only the endpoint and models.

## What is still shaped for two providers

These work today and only need changing when a third provider lands. Doing them earlier would change most
of the code for nothing anyone can see:

- **Per-provider settings are flat keys** (`codexLadder`, `codexIdeas`, `codexLimits`, `codexBilling`,
  `codexApiWindowUsd`, …). A third provider should move them to
  `providerSettings: Record<Provider, { ladder, ideas, billing, apiWindowUsd, apiWeekUsd, limits?, endpoint? }>`,
  with `Db.getSettings` mapping the old keys once, and `providerSettings()` / `limitsFor()` reading the map.
- **Usage checks are per-provider code**: `Runner.syncCodexUsage` and the Claude branch of
  `Autopilot.syncUsage` become `adapter.readUsage()` returning `RateInfo | null` plus an error.
- **Units**: `codexUnits` and the Claude cost units become `adapter.units(tokens, cost)`.
- **Pairs** use `otherProvider()`. With three, a paired project names its reviewer
  (`reviewProvider` next to `leadProvider`).
- **Auto** already ranks any number of open accounts by room left (`Autopilot.decide`).
- **State and stats**: `apiKeyHint` / `codexApiKeyHint` and `usageSeries` / `codexUsageSeries` become maps
  keyed by provider; `billing.ts` keeps one meta key per provider (`metaKey('apiKey', p)`).
- **Settings UI**: the Claude and Codex cards are written out by hand. A third should turn them into one
  `ProviderCard` component that renders the billing options the adapter describes.

## Checklist for a new provider

1. Add the id to `Provider` and its `PROVIDER_INFO` entry.
2. Add its adapter (its own `run`, or an existing one with an `env`), and a fake CLI with tests.
3. Give it a usage source: a quota reader, API spend, or unmetered.
4. Move per-provider settings to `providerSettings` if this is the third provider (see above).
5. Add its card to Settings → Providers & billing; everything else lists it once it is added.
6. Run `npm test` and `npm run check`.
