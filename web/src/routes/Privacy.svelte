<script lang="ts">
  import { onMount } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import BrandMark from '../ui/BrandMark.svelte';
  import PageHeader from '../ui/PageHeader.svelte';
  import Panel from '../ui/Panel.svelte';

  // The privacy policy, set as a page. It mirrors PRIVACY.md in the repository word for word: change the two together.
  // `standalone`: shown before sign-in (no app shell, no data), where the Settings links can't be followed yet.
  let { standalone = false }: { standalone?: boolean } = $props();

  const EFFECTIVE = 'October 10, 2026';
  const MAIL = 'mahan207gh@gmail.com';

  onMount(() => {
    if (!standalone) return;
    document.title = 'Privacy policy · Clauto';
    document.getElementById('page-title')?.focus({ preventScroll: true });
  });
</script>

{#snippet ext(href: string, text: string)}
  <a class="link" {href} target="_blank" rel="noopener noreferrer">{text}<Icon name="external" size={12} class="ext" /><span class="sr-only"> (opens in a new tab)</span></a>
{/snippet}

<!-- A named place in Settings: a link once you are inside the app. -->
{#snippet setting(text: string, hash: string)}
  {#if standalone}<strong>{text}</strong>{:else}<a class="link" href="#/settings/{hash}"><strong>{text}</strong></a>{/if}
{/snippet}

{#snippet policy()}
  <PageHeader title="Privacy policy" subtitle="Effective date: {EFFECTIVE}" back={standalone ? { href: '#/', label: 'Back to sign-in' } : undefined} />

  <Panel class="doc-panel" label="Privacy policy">
    <article class="doc">
      <p class="lead">
        Clauto is software you install and run on your own computer. It has no accounts, no servers of its own and no telemetry. This policy explains what Clauto stores on your computer, what leaves it and why, and how to delete it.
      </p>
      <p>In this policy, “we” means the publisher of Clauto (qwzynx), and “you” means the person who installs and uses it.</p>

      <section aria-labelledby="pp-short">
        <h2 id="pp-short">The short version</h2>
        <ul>
          <li><strong>We receive nothing.</strong> Clauto sends no analytics, crash reports, usage statistics or update checks to us or anyone else on our behalf.</li>
          <li><strong>Your data stays on your computer</strong>, in Clauto’s data folder and in your browser.</li>
          <li>
            <strong>The AI tools you choose see your work.</strong> Prompts and kanban cards go to Anthropic (through Claude Code) or OpenAI (through the Codex CLI), together with the notes cards link to and the files the AI reads in your project. Their own privacy policies apply.
          </li>
          <li><strong>You can export or delete everything</strong>: in {@render setting('Settings → Privacy & data', 'privacy')}, or by uninstalling with <code>clauto uninstall --purge</code>.</li>
        </ul>
      </section>

      <section aria-labelledby="pp-stores">
        <h2 id="pp-stores">What Clauto stores on your computer</h2>
        <p>Everything lives in one data folder:</p>
        <div class="tablewrap">
          <table>
            <caption class="sr-only">Where Clauto keeps its data folder, by operating system</caption>
            <thead>
              <tr><th scope="col">OS</th><th scope="col">Data folder</th></tr>
            </thead>
            <tbody>
              <tr><th scope="row">Linux</th><td><code>~/.local/share/clauto</code></td></tr>
              <tr><th scope="row">macOS</th><td><code>~/Library/Application Support/Clauto</code></td></tr>
              <tr><th scope="row">Windows</th><td><code>%LOCALAPPDATA%\Clauto</code></td></tr>
            </tbody>
          </table>
        </div>
        <p>It contains:</p>
        <ul>
          <li>
            <strong><code>clauto.db</code></strong>, a SQLite database with:
            <ul>
              <li>your settings and projects (folders, board paths, commands, instructions);</li>
              <li>each run: the prompt, the AI’s reply, a log of what it did (including the files and commands it used), token counts, cost and usage estimates;</li>
              <li>autopilot tasks: card titles, branches, summaries and why a card was blocked;</li>
              <li>a history of card moves on your boards;</li>
              <li>snapshots of your Claude and Codex usage percentages;</li>
              <li>
                security data: a salted hash of your LAN PIN, a secret used to sign device cookies, and your Anthropic and OpenAI API keys if you entered them. The keys are stored in this file unencrypted, protected only by your operating system’s file permissions. They are never sent to the web interface.
              </li>
            </ul>
          </li>
          <li><strong><code>clauto.log</code></strong>, the server log.</li>
          <li><strong><code>previews/</code></strong>, separate checkouts of your repositories, made when you use <strong>Try it</strong> on a card.</li>
          <li><strong><code>scratch/</code></strong>, a working folder for prompts that aren’t tied to a project.</li>
        </ul>
        <p>
          Clauto also writes to places you point it at: it moves cards and adds notes in your Obsidian kanban board, and it creates <code>clauto/*</code> branches and commits in your project repositories.
        </p>

        <h3>What Clauto reads</h3>
        <ul>
          <li><strong>Your kanban board</strong>, and the notes a card links to. Linked notes are copied into the prompt for that card. The AI is denied direct access to your vault.</li>
          <li><strong>Your project folders</strong>, through the AI tools and git.</li>
          <li>
            <strong>Claude Code’s login</strong>: <code>~/.claude/.credentials.json</code>, or the Keychain on macOS. Clauto uses the token only to read your usage limits from Anthropic (see below).
          </li>
          <li>
            <strong>Claude Code’s local transcripts</strong> in <code>~/.claude/projects</code>. Clauto reads only token counts and models from them, to learn how much each run costs. It keeps these figures in memory and does not store your conversations.
          </li>
        </ul>

        <h3>In your browser</h3>
        <ul>
          <li><strong>A cookie</strong> (<code>clauto_auth</code>) on devices that unlock Clauto with the PIN. It lasts one year and only proves that the device entered the PIN.</li>
          <li><strong>Local storage</strong> for interface preferences: theme, accessibility settings, filters, the last project and <strong>unsent prompt drafts</strong>.</li>
          <li><strong>A service worker cache</strong> with the app’s own files, so it opens quickly. It never caches your data.</li>
        </ul>
      </section>

      <section aria-labelledby="pp-leaves">
        <h2 id="pp-leaves">What leaves your computer, and why</h2>
        <div class="tablewrap">
          <table class="three">
            <caption class="sr-only">Where data goes, what is sent and when</caption>
            <thead>
              <tr><th scope="col">Where it goes</th><th scope="col">What is sent</th><th scope="col">When</th></tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row"><strong>Anthropic</strong>, through the Claude Code CLI</th>
                <td>Your prompts, the card and its linked notes, and whatever files and command output the AI reads while it works</td>
                <td>Every prompt and autopilot run that uses Claude</td>
              </tr>
              <tr>
                <th scope="row"><strong>OpenAI</strong>, through the Codex CLI</th>
                <td>The same, for runs that use Codex</td>
                <td>Every run that uses Codex</td>
              </tr>
              <tr>
                <th scope="row"><strong>Anthropic’s usage endpoint</strong> (<code>api.anthropic.com</code>)</th>
                <td>Claude Code’s login token. No prompts or content.</td>
                <td>Every minute while Clauto is open in a browser or the desktop widget is on, otherwise every 5 minutes, and before autopilot starts a card, to read your 5-hour and weekly usage</td>
              </tr>
              <tr>
                <th scope="row"><strong>Your git remotes</strong></th>
                <td>Commits on your branches</td>
                <td>Only when you press <strong>Push</strong> in Review &amp; push, or when you turn on <em>Allow pushing</em> for a project</td>
              </tr>
              <tr>
                <th scope="row"><strong>Your operating system’s notifications</strong></th>
                <td>Card titles and short status messages</td>
                <td>When a card is finished or blocked, a limit is hit, or an error happens. Your OS may sync notifications to other devices, depending on its own settings.</td>
              </tr>
              <tr>
                <th scope="row"><strong>The notification URL you configure</strong> (an ntfy topic or a webhook)</th>
                <td>Card titles, projects, short status messages, and a link back to Clauto</td>
                <td>Only after you add the address under Settings → Notifications, for the events switched on there. ntfy.sh or any other server you choose keeps them under its own terms.</td>
              </tr>
              <tr>
                <th scope="row"><strong>The app address you configure</strong></th>
                <td>A request to check that your app has started</td>
                <td>While a <strong>Try it</strong> preview starts</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p>
          The installer and <code>clauto update</code> download Clauto from GitHub, Node.js from nodejs.org, Claude Code from claude.ai and packages from the npm registry. They ask before installing anything other than Clauto and its packages. The first time you turn on the desktop widget, Clauto downloads Electron, its desktop runtime, from the npm registry and GitHub.
        </p>
        <p>What Anthropic and OpenAI do with the data you send them is governed by their own terms and privacy policies, and by your plan or API settings with them:</p>
        <ul>
          <li>Anthropic: {@render ext('https://www.anthropic.com/legal/privacy', 'https://www.anthropic.com/legal/privacy')}</li>
          <li>OpenAI: {@render ext('https://openai.com/policies/privacy-policy', 'https://openai.com/policies/privacy-policy')}</li>
        </ul>
        <p>Clauto is not affiliated with or endorsed by Anthropic or OpenAI.</p>
      </section>

      <section aria-labelledby="pp-access">
        <h2 id="pp-access">Access from other devices</h2>
        <p>Clauto’s web interface is open to this computer and to your Tailscale tailnet. Other devices on your local network must enter the PIN.</p>
        <p>On a local network the connection is plain HTTP. Anyone who has the PIN can control Clauto, and that includes running commands on this computer. So:</p>
        <ul>
          <li>use a PIN that isn’t easy to guess;</li>
          <li>change it if you think it has leaked;</li>
          <li>never expose Clauto to the internet (for example with <code>tailscale funnel</code> or a public tunnel).</li>
        </ul>
      </section>

      <section aria-labelledby="pp-keeping">
        <h2 id="pp-keeping">Keeping and deleting your data</h2>
        <ul>
          <li>
            <strong>Retention.</strong> By default Clauto keeps history until you delete it. In {@render setting('Settings → Privacy & data', 'privacy')} you can have it automatically clear the prompts, replies and logs of runs older than a set number of days. It keeps only the numbers it learns cost estimates from. Usage snapshots older than 90 days are removed automatically.
          </li>
          <li>
            <strong>Export.</strong> {@render setting('Settings → Privacy & data → Export', 'privacy')} downloads your settings, projects, runs, tasks and history as a JSON file. Secrets are never included.
          </li>
          <li><strong>Clear.</strong> You can clear run contents, history or usage data from the same place. This works only from this computer or your tailnet.</li>
          <li><strong>Projects.</strong> When you delete a project, you can choose to delete its runs, tasks and history too.</li>
          <li>
            <strong>Everything.</strong> <code>clauto uninstall --purge</code> removes the service, launchers and the whole data folder.
            {@render setting('Settings → Appearance → Clear saved drafts & UI preferences', 'appearance')}
            removes what this browser stored.
          </li>
        </ul>
        <p>Deleting data in Clauto does not delete what Anthropic or OpenAI already received. Use their own controls for that.</p>
      </section>

      <section aria-labelledby="pp-rights">
        <h2 id="pp-rights">Your rights</h2>
        <p>
          Because Clauto runs entirely on your computer, we do not collect, receive, store or sell any personal information about you. That means we hold nothing about you to access, correct or delete. You control all of the data above directly with the tools described in this policy.
        </p>
        <p>For data held by Anthropic or OpenAI, contact them directly.</p>
      </section>

      <section aria-labelledby="pp-children">
        <h2 id="pp-children">Children</h2>
        <p>Clauto is a developer tool. It is not directed at children under 16, and we do not knowingly collect information from anyone, including children.</p>
      </section>

      <section aria-labelledby="pp-changes">
        <h2 id="pp-changes">Changes to this policy</h2>
        <p>
          If Clauto’s handling of data changes, we will update this policy, change the effective date above, and note the change in <code>CHANGELOG.md</code>. The current version is always in <code>PRIVACY.md</code> in the repository and on the <strong>Privacy</strong> page in the app.
        </p>
      </section>

      <section aria-labelledby="pp-contact">
        <h2 id="pp-contact">Contact</h2>
        <p>Questions about this policy or Clauto’s handling of data: <a class="link" href="mailto:{MAIL}"><strong>{MAIL}</strong></a></p>
      </section>
    </article>
  </Panel>

  <Panel class="controls" labelledby="pp-controls">
    <div class="ctl">
      <span class="ctl-icon"><Icon name="shield-check" size={20} /></span>
      <div class="ctl-text">
        <h2 id="pp-controls" class="t-section">Your data controls</h2>
        {#if standalone}
          <p>Once you have unlocked Clauto, Settings → Privacy &amp; data lets you export your data, clear it, and choose how long it is kept.</p>
        {:else}
          <p>Export what Clauto stores, clear run contents, history or usage data, and choose how long it is kept.</p>
        {/if}
      </div>
      {#if !standalone}
        <a class="btn btn-secondary" href="#/settings/privacy"><Icon name="settings" size={16} />Open Privacy &amp; data</a>
      {/if}
    </div>
  </Panel>
{/snippet}

{#if standalone}
  <div class="backdrop" aria-hidden="true"></div>
  <main class="solo" aria-label="Privacy policy">
    <header class="solo-head"><BrandMark size={28} /><span>Clauto</span></header>
    <div class="wrap">{@render policy()}</div>
  </main>
{:else}
  <div class="wrap">{@render policy()}</div>
{/if}

<style>
  .wrap {
    max-width: calc(var(--prose) + 2 * 28px);
    min-width: 0;
  }
  .solo {
    position: relative;
    max-width: 920px;
    margin-inline: auto;
    padding: max(20px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right)) max(40px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left));
  }
  .solo-head {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-bottom: 20px;
    font-size: calc(16px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: -0.01em;
  }
  .wrap > :global(.controls) {
    margin-top: 16px;
  }
  .wrap :global(.doc-panel) {
    padding: 8px 28px 28px;
  }
  @media (max-width: 767.98px) {
    .wrap :global(.doc-panel) {
      padding: 4px 16px 20px;
    }
  }

  /* ---- the document ---- */
  .doc {
    max-width: var(--prose);
    font-size: calc(14.5px * var(--fs, 1));
    line-height: calc(24px * var(--fs, 1));
    color: var(--ink-1);
  }
  .doc p,
  .doc ul {
    margin-top: 12px;
  }
  .doc section {
    margin-top: 28px;
    padding-top: 24px;
    border-top: 1px solid var(--line-subtle);
  }
  .doc .lead {
    margin-top: 20px;
    font-size: calc(16px * var(--fs, 1));
    line-height: calc(26px * var(--fs, 1));
  }
  .doc h2 {
    font-size: calc(18px * var(--fs, 1));
    line-height: calc(26px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: -0.014em;
  }
  .doc h3 {
    margin-top: 24px;
    font-size: calc(15px * var(--fs, 1));
    line-height: calc(22px * var(--fs, 1));
    font-weight: 650;
  }
  .doc ul {
    padding-left: 1.25em;
    list-style: disc;
  }
  .doc ul ul {
    margin-top: 6px;
    list-style: circle;
  }
  .doc li {
    margin-top: 6px;
    padding-left: 2px;
    overflow-wrap: anywhere;
  }
  .doc li::marker {
    color: var(--ink-3);
  }
  .doc strong {
    font-weight: 650;
  }
  .doc code {
    padding: 1px 5px;
    border-radius: 5px;
    background: var(--surface-2);
    box-shadow: inset 0 0 0 1px var(--line-subtle);
    font-family: var(--font-mono);
    font-size: calc(12.5px * var(--fs, 1));
    overflow-wrap: anywhere;
  }
  .doc :global(.ext) {
    display: inline-block;
    margin-left: 3px;
    vertical-align: -1px;
    opacity: 0.7;
  }
  .doc .link {
    overflow-wrap: anywhere;
    text-decoration: underline;
    text-decoration-thickness: 1px;
    text-underline-offset: 3px;
  }

  /* ---- tables: they scroll sideways inside their frame when the column is narrow ---- */
  .tablewrap {
    margin-top: 12px;
    overflow-x: auto;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
  }
  table {
    width: 100%;
    border-collapse: separate;
    border-spacing: 0;
    font-size: calc(13.5px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
  }
  table.three {
    min-width: 36em;
  }
  thead th {
    padding: 8px 14px;
    background: var(--surface-2);
    color: var(--ink-3);
    font-size: calc(11px * var(--fs, 1));
    line-height: calc(14px * var(--fs, 1));
    font-weight: 600;
    letter-spacing: 0.06em;
    text-align: left;
    text-transform: uppercase;
    white-space: nowrap;
  }
  tbody th,
  tbody td {
    padding: 10px 14px;
    border-top: 1px solid var(--line-subtle);
    vertical-align: top;
    text-align: left;
    font-weight: 400;
    /* break-word, not anywhere: a short code name like api.anthropic.com keeps the column wide enough to stay whole */
    overflow-wrap: break-word;
  }
  tbody code {
    overflow-wrap: break-word;
  }
  tbody tr:first-child > * {
    border-top: 0;
  }
  tbody th {
    width: 30%;
    min-width: 7.5em;
  }
  table.three tbody th {
    width: 26%;
  }
  table.three tbody td:last-child {
    width: 32%;
  }

  /* ---- the controls panel ---- */
  .ctl {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px 16px;
  }
  .ctl-icon {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: var(--r-lg);
    background: var(--usage-wash);
    color: var(--usage-ink);
  }
  .ctl-text {
    flex: 1 1 18rem;
    min-width: 0;
  }
  .ctl-text p {
    margin-top: 2px;
    max-width: 62ch;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-2);
  }
</style>
