// The notes of a GitHub release (.github/workflows/release.yml): which file to download, then the version's
// section of CHANGELOG.md. `node scripts/release-notes.mjs 1.2.0` prints them; a pre-release such as 1.2.0-rc.1
// takes 1.2.0's section, which may still be headed "Unreleased: 1.2.0". A beta from main (1.2.1-beta.14) takes the
// Unreleased section when no section names its version yet.
import { readFileSync } from 'node:fs';

const version = process.argv[2];
if (!version) {
  console.error('usage: node scripts/release-notes.mjs <version>');
  process.exit(1);
}
const base = version.replace(/-.*/, '');
const escaped = base.replace(/\./g, '\\.');
const heading = new RegExp(`^## .*(^|[^\\d.])v?${escaped}(?![\\d.]*\\d)`);

const lines = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8').split('\n');
const beta = /-beta\.\d+$/.test(version);
let start = lines.findIndex((l) => heading.test(l));
if (start < 0 && beta) start = lines.findIndex((l) => /^## Unreleased/.test(l));
let changes = '';
if (start >= 0) {
  const end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
  changes = lines
    .slice(start + 1, end < 0 ? undefined : end)
    .join('\n')
    .trim();
} else {
  console.error(`CHANGELOG.md has no section for ${base}: the notes only say which file to download.`);
}

const commit = process.env.GITHUB_SHA?.slice(0, 7);
const intro = beta
  ? `A beta of Clauto, built from \`main\`${commit ? ` at ${commit}` : ''}: the newest changes, tested less than a release. An installed Clauto updates to it from *Settings → About* (once 1.0.0 is out, with *Beta updates* turned on there).\n\n`
  : '';

const notes = `${intro}## Download

| System | File |
| :-- | :-- |
| **Windows** 10 and 11 | \`Clauto-${version}-win-x64.exe\` |
| **macOS**, Apple silicon (M1 and later) | \`Clauto-${version}-mac-arm64.dmg\` |
| **macOS**, Intel | \`Clauto-${version}-mac-x64.dmg\` |
| **Debian, Ubuntu, Mint** | \`Clauto-${version}-linux-amd64.deb\` (\`arm64.deb\` on ARM) |
| **Fedora, RHEL, openSUSE** | \`Clauto-${version}-linux-x86_64.rpm\` (\`aarch64.rpm\` on ARM) |
| **Any other Linux** | \`Clauto-${version}-linux-x86_64.AppImage\` (\`arm64.AppImage\` on ARM) |

Clauto needs Claude Code or the Codex CLI, logged in, and git for autopilot: see [Requirements](https://github.com/qwzynx/Clauto#requirements).
Once installed, Clauto updates itself from Settings (on macOS, Settings links to the new download).

<details>
<summary><b>First start on macOS and Windows</b></summary>

These builds aren't signed with an Apple or Microsoft certificate yet, so the system asks once:

- **macOS:** open Clauto, then go to *System Settings → Privacy & Security* and click **Open Anyway**. Or run \`xattr -dr com.apple.quarantine /Applications/Clauto.app\`.
- **Windows:** in the *Windows protected your PC* box, click **More info → Run anyway**.

</details>
`;

process.stdout.write(changes ? `${notes}\n## What's new\n\n${changes}\n` : notes);
