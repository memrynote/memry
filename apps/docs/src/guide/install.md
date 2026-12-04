---
description: Download and install memrynote on macOS, Windows, or Linux, including Homebrew, the installer files, updates and log locations.
---

# Install memrynote

Download the desktop app from **[memrynote.com/download/desktop](https://memrynote.com/download/desktop?utm_source=docs&utm_medium=referral&utm_campaign=install)**.
The download page detects your platform and offers the installer for it.

| Platform      | Installer file                        | How it installs                                                  |
| ------------- | ------------------------------------- | ---------------------------------------------------------------- |
| macOS (Apple) | `MemryNote-<version>-arm64.dmg`       | Open the disk image and drag MemryNote into **Applications**     |
| macOS (Intel) | `MemryNote-<version>-x64.dmg`         | Open the disk image and drag MemryNote into **Applications**     |
| Windows x64   | `MemryNote-Setup-win-x64.exe`         | Run the Setup. It installs the app in `%LOCALAPPDATA%\MemryNote` |
| Windows ARM64 | `MemryNote-win-arm64-Setup.exe`       | Run the Setup. It installs the app in `%LOCALAPPDATA%\MemryNote` |
| Linux         | `MemryNote-<version>-x86_64.AppImage` | Make the file executable and run it                              |
| Linux         | `MemryNote-<version>-amd64.deb`       | `sudo apt install ./MemryNote-<version>-amd64.deb`               |

All files are also attached to each release on [GitHub](https://github.com/memrynote/memry/releases).

## System requirements

| Platform | Requirement                                                                                                                                |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| macOS    | macOS 13 (Ventura) or later, on Apple Silicon or Intel                                                                                     |
| Windows  | Windows 10 version 1809 or later, on x64 or ARM64. memrynote installs the Microsoft Edge WebView2 runtime at first launch if it is missing |
| Linux    | x86-64 with glibc 2.35 or later and WebKitGTK 4.1, such as Ubuntu 22.04 or later                                                           |

The download page's **Windows** button gets the x64 installer, which Windows 11 on ARM also
runs under emulation. Use the **Windows ARM64** link for the native build. An x64 install on an
ARM64 PC moves to the ARM64 build by itself through an update.

memrynote needs the WebView2 runtime to show its window. If the runtime is missing at launch,
memrynote installs it and shows "MemryNote is installing the Microsoft Edge WebView2 Runtime it
needs to show its window. This can take up to two minutes." If that install fails, memrynote
shows "MemryNote can't start" with a link to Microsoft's download page.

On macOS you can also install with [Homebrew](https://brew.sh):

```sh
brew install --cask memrynote/tap/memry
```

The cask needs macOS 13 (Ventura) or later. On macOS 12, `brew upgrade` refuses the cask and
stops with an error, so Homebrew keeps the version you already have installed.

After installing, head to [First Run & Vault Setup](./first-run) to create your encrypted vault.

## Where the app keeps its files

Your notes live in your vault folder, which you choose during setup. The app keeps its own
settings, sign-in data and downloaded models in an app data folder, and writes its log to a
log folder:

| Platform | App data folder                                     | Log file                                           |
| -------- | --------------------------------------------------- | -------------------------------------------------- |
| macOS    | `~/Library/Application Support/com.memrynote.memry` | `~/Library/Logs/com.memrynote.memry/main.log`      |
| Windows  | `%APPDATA%\com.memrynote.memry`                     | `%LOCALAPPDATA%\com.memrynote.memry\logs\main.log` |
| Linux    | `~/.local/share/com.memrynote.memry`                | `~/.local/share/com.memrynote.memry/logs/main.log` |

On Linux both folders follow `$XDG_DATA_HOME` when it is set. The log rotates at 5 MiB. The
folder can also hold `main.1.log` to `main.4.log`, the older parts of the same log, with
`main.1.log` the newest.

## Linux requirements and troubleshooting

Linux builds target Ubuntu 22.04 or later on x86-64. Other distributions need glibc 2.35 or later
and WebKitGTK 4.1 (`libwebkit2gtk-4.1-0`). The `.deb` package installs WebKitGTK 4.1 and the other
libraries it needs. The AppImage needs WebKitGTK 4.1 installed on the system.

Run memrynote in a graphical desktop session with a Secret Service keyring, such as GNOME Keyring
or KWallet. memrynote stores your sign-in keys in that keyring. If the keyring is locked, unlock
it in your desktop's keyring application and restart memrynote. If the keyring was reset, keep
your vault and the app data folder intact.

If an AppImage cannot mount, check that your system has FUSE support.

## Automatic updates

memrynote checks for updates 10 seconds after its window opens, then every 4 hours. It reads the
releases of [memrynote/memry](https://github.com/memrynote/memry/releases) on GitHub. When an
update is downloaded, memrynote asks you to restart, and the update installs after the app quits.

**Settings → General → Updates** has two switches, **Automatically check for updates** and
**Automatically download updates**, and a **Check now** button. With automatic download off,
the button reads **Download Update** when a version is available, then **Restart to Install**.

The macOS app, the Windows install and the AppImage update themselves. The `.deb` package does
not: its Updates row reads "Available in packaged releases". To update a `.deb` install, download
the newer `.deb` and install it over the old one.

### When an update cannot install

On macOS, updates cannot install while the app runs from a read-only location. That location is
the mounted `.dmg` you downloaded, or a copy still in `~/Downloads`, which macOS runs from a
temporary read-only mount. memrynote then shows "Updates can't be installed while memrynote runs
from this location. Move memrynote to your Applications folder and open it again." Do that, and
updates start working.

After three failed attempts to install the same update, memrynote shows "MemryNote couldn't
finish installing {version}". Your vault is not touched by a failed update. The dialog offers:

- **Download {version} manually** opens the download page in your browser. Run the installer
  over your existing install. You do not need to uninstall first.
- **Try again** checks for the update again.
- **Copy details** copies the error for a report.

Report a failed update even when the manual install works, because the log holds the reason.
Send the `main.log` file from the [log folder](#where-the-app-keeps-its-files) with the report.
Remove personal paths and account details first. Never send a recovery phrase or a keyring
export.

## Updating from the previous version

<!-- legacy:start -->

This section is for readers who still run the Electron version of memrynote, the desktop app
released before this one.

The Electron version updates to the current app through its normal update. The update replaces
the app in place. The first launch after it moves your data into the current app. The Electron
version's data stays on disk, untouched, as a backup.

### First launch after the update

Before any vault opens, a window titled "Moving your data" says "This happens once. Keep
MemryNote open until it's done." A progress bar and a status line follow the steps:

1. "Preparing…" moves the app settings, the custom dictionary and the downloaded models.
2. "Moving your secrets…" copies your sign-in and encryption keys into the current app's
   keychain entries.
3. "Moving vault {current} of {total}…" imports each vault's database and the edits that had not
   synced yet.
4. "Checking your data…" compares the moved data with the Electron version's data.

When every check passes, the window says "Your data is ready" and "Opening MemryNote…". The app
then opens and shows "Your data moved to this version", with the path of the Electron version's
data. A later launch does not move anything again, except a vault the move could not read, such
as one on a drive that was not connected. That vault moves the first time you open it, so connect
its drive before you open it. A vault that shares its sync history with another vault is not
moved at all (see [Where the Electron version's data stays](#where-the-electron-version-s-data-stays)).

If a step fails, the window says "Your data wasn't moved" and "Nothing was lost. The previous
MemryNote app and its data are unchanged." Below that, "Failed check: {check}" names the check,
and a message says what to do. The most common messages:

| Message                                                                                                                | What to do                                          |
| ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| "The previous MemryNote app is still open. Quit it, then try again."                                                   | Quit the Electron version, then click **Try again** |
| "There isn't enough free disk space to move your data. Free some space, then try again."                               | Free disk space, then click **Try again**           |
| "A vault can't be read right now. Check that its drive is connected, then try again."                                  | Connect the drive, then click **Try again**         |
| "Some saved sign-in details couldn't be read. Try again. If it keeps happening, check that your keychain is unlocked." | Unlock the keychain, then click **Try again**       |

A message that ends with "send the report under Show details to support" needs our help. Keep
using the Electron version and send the report. **Show details** opens the report,
`electron-import-report.json` in the [app data folder](#where-the-app-keeps-its-files). Before the
first run writes it, **Show details** says "There's no report yet." The report holds counts and
check names, and vault paths, not note content.

### Where the Electron version's data stays

The update never changes the Electron version's data, so reinstalling the last Electron release
opens your vaults as they were at the moment of the move. Changes you make afterwards are in the
current app only, and reach the Electron version through sync. The backup is in two places:

- The Electron profile folder: `~/Library/Application Support/memrynote` on macOS,
  `%APPDATA%\memrynote` on Windows and `~/.config/memrynote` on Linux. An older install can use
  `@memry/desktop` in place of `memrynote`.
- In each vault, the Electron databases `.memry/data.db` and `.memry/index.db`, with their
  `-wal` and `-shm` files. The current app keeps its databases in `.memry/core/` instead.

Keep the profile folder. A vault the move could not read, such as one on a drive that was not
connected, moves the first time you open it, and that move reads the profile folder. Without the
folder, the vault does not open in the current app. A vault that shares its sync history with
another vault is never moved: opening it in the current app shows a message that says to keep
using the previous MemryNote app for it, and that app needs its profile folder. The current app
does not show when every vault has moved, so do not delete the profile folder. Leave the Electron
database files in each vault in place too, because the current app still reads them.

macOS 12 stays on the last Electron release, because the current app needs macOS 13. On macOS 12
the Electron version finds no newer update, and Homebrew keeps the version you have.

On Windows, an Electron install under `%LOCALAPPDATA%\Programs\MemryNote` came from the earlier
installer. The update installs the current app in `%LOCALAPPDATA%\MemryNote` beside it. A day
after the first launch that finds the old install, the current app removes the old folder and its
entry in **Settings → Apps**. Your vault, settings and search index stay where they are. A
memrynote pin on the taskbar may need to be pinned again, once.

The Electron version writes its log here. Send it if a problem happened before the update:

- **Windows**: `%APPDATA%\memrynote\logs\main.log`
- **macOS**: `~/Library/Logs/memrynote/main.log`
- **Linux**: `~/.config/memrynote/logs/main.log`

On Windows the Electron installer also writes an `install.log` in
`%LOCALAPPDATA%\Programs\memrynote` that names a file it could not move during an update.
<!-- legacy:end -->

## Run from source

Use the source workflow if you are contributing or testing local changes.

### Prerequisites

- Node.js 24.x, using the version pinned by `.nvmrc`
- pnpm 11.5.2, the version `packageManager` pins in the root `package.json`
- Git
- The Rust toolchain and the platform libraries listed in
  [Desktop app prerequisites](/contribute/desktop-tauri#prerequisites)

### Setup

```bash
git clone https://github.com/memrynote/memry.git
cd memry
nvm use
pnpm install
pnpm dev:tauri
```

## Sync Server Development

The sync server is a Cloudflare Workers app. Run it separately when working on sync
behavior.

```bash
pnpm dev:sync-server
```

## Before a Pull Request

Run the focused checks for the area you changed. For broad changes, use the full gates.

```bash
pnpm lint
pnpm typecheck
pnpm test
```
