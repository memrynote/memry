# MemryNote

Capture ideas, find notes, triage your inbox, manage tasks and events, and add to your journal on macOS.

## Capture your first idea

1. Install [MemryNote for Mac](https://memrynote.com/download/desktop) **2026.1215.0 or newer** (Tauri, not Electron). Open the app and create or open a vault.
2. Install **MemryNote** in the Raycast Store when available. If you have several vaults and no default, choose **Vault** in **Raycast Settings > Extensions > MemryNote**.
3. In Raycast, find **Capture to Inbox**. Press Tab to enter the **Text or link** argument, type `Check the trail map`, and press Return.
4. Look for **Captured to Inbox**. Run **Triage Inbox** and find your text in **Inbox**.

A single HTTP or HTTPS URL saves as a link. With no argument, the command uses selected text. Only **Capture Browser Tab** needs the [Raycast browser extension](https://www.raycast.com/browser-extension).

## Optional preferences

- **Vault**: Select the vault folder that contains `.memry`, not the hidden folder itself. Leave it blank to use the default vault in **MemryNote Settings > Command Line**, or your only vault.
- **CLI Path**: Leave it blank. Raycast finds the installed app and uses its built-in command line. You don't need to install a terminal command. If it can't find the app, it looks for an existing `memrynote` command. To override both, select a trusted MemryNote app or command. An invalid override stops the search.

## If a command stops

- **MemryNote is not installed**: Install the Mac app. If the message names **CLI Path**, correct or clear that preference instead.
- **Update MemryNote to 2026.1215.0 or newer**: Install the current Tauri build. Check that **CLI Path** doesn't point to an old copy.
- **Open MemryNote and create or open a vault**: The app has no registered vault. Open one in MemryNote.
- **The Vault preference is not a MemryNote vault**: Select the folder containing `.memry` or clear **Vault**.
- **Choose a vault**: Several vaults are registered without a default. Set **Vault** or choose a default in MemryNote.
- **Nothing to capture. Type text or select some first.** Enter the argument if Raycast can't read your selection.
