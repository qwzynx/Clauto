# Releasing Clauto

A release is a Git tag plus the desktop app built for every system, attached to a GitHub release. GitHub Actions
does the building: you push a tag, and about twenty minutes later the release is on the
[Releases page](https://github.com/qwzynx/Clauto/releases) with an installer for each system.

## The short version

```sh
# 1. Set the version and write down what changed
npm pkg set version=1.2.0          # root package.json: the one version for all of Clauto
$EDITOR CHANGELOG.md                # rename "## Unreleased" to "## 1.2.0 (2026-12-01)"
git commit -am "Release 1.2.0"
git push origin main

# 2. Tag it: pushing the tag starts the release
git tag v1.2.0
git push origin v1.2.0
```

Then watch it under **Actions → Release** on GitHub. When it's green, the release is published.

To try a release first, tag a **pre-release**: `v1.2.0-rc.1`, `v1.2.0-beta.2`, anything with a `-` in it. It is
published the same way but marked *Pre-release*: it's on the Releases page, and installed apps don't offer it as an
update. Delete it afterwards on the release's page (and the tag with `git push origin :v1.2.0-rc.1`) if you like.

## What happens when you push a tag

[`.github/workflows/release.yml`](../.github/workflows/release.yml) runs three jobs:

| Job | Runs on | What it does |
| :-- | :-- | :-- |
| **Type check and tests** | Linux | `npm run check` and `npm test`, the same as on your machine |
| **Build** (×4, at the same time) | Linux x64, Linux arm64, Windows, macOS | Sets the version from the tag, builds the web UI, bundles the server and the app (`app/build.mjs`) and packages them with [electron-builder](https://www.electron.build) (`app/electron-builder.config.cjs`) |
| **Publish the release** | Linux | Only once all of the above passed: creates the GitHub release, attaches every file, and writes the notes from `CHANGELOG.md` (`scripts/release-notes.mjs`) |

Each system builds its own installers because each one's tools only run there: a `.dmg` needs macOS, the Windows
installer is easiest on Windows. If any job fails, nothing is published: fix it, delete the tag
(`git tag -d v1.2.0 && git push origin :v1.2.0`), and tag again.

What a release contains:

| File | For |
| :-- | :-- |
| `Clauto-1.2.0-win-x64.exe` | Windows 10 and 11 (also runs on ARM Windows) |
| `Clauto-1.2.0-mac-arm64.dmg`, `-mac-x64.dmg` | macOS on Apple silicon and on Intel (the `.zip` files hold the same app) |
| `Clauto-1.2.0-linux-amd64.deb`, `-arm64.deb` | Debian, Ubuntu, Mint, Pop!_OS |
| `Clauto-1.2.0-linux-x86_64.rpm`, `-aarch64.rpm` | Fedora, RHEL, openSUSE |
| `Clauto-1.2.0-linux-x86_64.AppImage`, `-arm64.AppImage` | Any other Linux. Needs FUSE 2 (`sudo apt install libfuse2t64` on Ubuntu 24.04 and Debian 13) |
| `latest.yml`, `latest-mac.yml`, `latest-linux*.yml`, `*.blockmap` | Not for people: the update information installed apps read |

### How the installed app updates

The app checks for updates from *Settings → Updates*, the same button a Git checkout uses. Instead of `git pull` it
reads the newest release's `latest*.yml` (`app/updater.js`, with
[electron-updater](https://www.electron.build/auto-update)), downloads that system's file, quits, installs it and
starts again. Pre-releases are skipped unless the app itself is a pre-release.

- **Windows, AppImage, .deb, .rpm:** fully automatic. The .deb and .rpm ask for your password to install.
- **macOS:** Apple only lets an app replace itself when it is signed with a Developer ID (see below). Until then,
  the button says **Download** and opens the release's page.

This only works while people can see the releases: **the repository has to be public** (or the releases have to
live in a public repository of their own). Release files of a private repository are visible only to its
collaborators, so on anyone else's computer the update check finds nothing.

## Trying it without releasing

- **On your machine:** `npm run dist --prefix app` builds the installers for this computer into `app/dist/`;
  `npm run build && npm run pack --prefix app` builds just the unpacked app (`app/dist/linux-unpacked/` and the like), quicker to try.
  An installed Clauto and the one you're trying share port 4711 and the data folder, so start the test copy with
  `CLAUTO_PORT=4799 CLAUTO_DATA_DIR=/tmp/clauto-try`. On its first start it also takes over the background service
  `clauto install` set up, so try it with a different `HOME` if you don't want that.
- **On GitHub, without a release:** *Actions → Release → Run workflow* runs the tests and the four builds and keeps
  the installers as downloads on the run's page (under *Artifacts*, for two weeks). Nothing is published.
- **An update, end to end:** build two versions into two folders, serve the newer one's folder
  (`python3 -m http.server 8000 --directory newer/`) and start the older app with
  `CLAUTO_UPDATE_FEED=http://localhost:8000/`. *Settings → Updates* then finds and installs the newer one.

## Signing (later)

Unsigned builds work, but the system warns once on first start:

- **macOS** says it can't check the app for malicious software. Users open it from *System Settings → Privacy &
  Security → Open Anyway*. The release notes explain this.
- **Windows** SmartScreen says *Windows protected your PC*. Users click *More info → Run anyway*. The warning fades
  on its own as more people download a release.

To remove the warnings, sign the builds. electron-builder signs on its own when it finds these secrets
(*Settings → Secrets and variables → Actions* on GitHub), passed to the Build step's `env:` in the workflow:

| System | What you need | Secrets |
| :-- | :-- | :-- |
| macOS | An [Apple Developer](https://developer.apple.com/programs/) membership (99 USD a year) and a *Developer ID Application* certificate. Signing also turns on macOS self-updates. | `CSC_LINK` (the .p12, base64), `CSC_KEY_PASSWORD`; for notarization `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` |
| Windows | A code-signing certificate, or [Azure Trusted Signing](https://learn.microsoft.com/azure/trusted-signing/) (a few dollars a month) | `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD`, or the `azureSignOptions` settings |

Once macOS builds are signed, drop the `byHand` exception in `app/updater.js` so Macs update themselves too.

## Costs

GitHub Actions is free for public repositories. A private one has a monthly allowance of minutes (2,000 on the Free
plan), where a macOS minute counts as ten and a Windows minute as two. One release is roughly 150 to 200 of those
minutes, most of them macOS's.
