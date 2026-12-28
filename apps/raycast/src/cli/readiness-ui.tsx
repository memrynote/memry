import { Action, ActionPanel, Detail, open, openExtensionPreferences, showToast, Toast } from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { useMemo } from "react";
import { cachedReadiness, DOWNLOAD_URL, MIN_APP_VERSION, readiness as checkReadiness } from "./readiness";
import type { Readiness } from "./readiness";

/**
 * Returns the validated cached readiness synchronously on render 0 so view commands mount
 * `useCachedPromise` immediately, falling back to the async `readiness()` probe only on a miss.
 */
export function useReadiness(): { data: Readiness | undefined; error: Error | undefined } {
  const cached = useMemo(() => cachedReadiness(), []);
  const probe = usePromise(checkReadiness, [], { execute: !cached });
  return cached ? { data: cached, error: undefined } : { data: probe.data, error: probe.error };
}

type NotReady = Exclude<Readiness, { state: "ready" }>;

/** What a non-ready state tells the user, and the one action that fixes it. */
export type ReadinessNotice = {
  title: string;
  message?: string;
  action: { title: string; run: () => Promise<void> };
};

const download = { title: "Download MemryNote", run: () => open(DOWNLOAD_URL) };
const preferences = { title: "Open Extension Preferences", run: openExtensionPreferences };

export function readinessNotice(readiness: NotReady): ReadinessNotice {
  if (readiness.state === "not-installed") {
    return readiness.cliPath
      ? {
          title: "MemryNote is not installed",
          message: `Nothing runs at the CLI Path ${readiness.cliPath}. Fix it, or clear it to use the installed app.`,
          action: preferences,
        }
      : { title: "MemryNote is not installed", message: "Install MemryNote for Mac.", action: download };
  }
  if (readiness.state === "too-old") {
    return {
      title: `Update MemryNote to ${MIN_APP_VERSION} or newer`,
      message: "This version has no command line the extension can use.",
      action: download,
    };
  }
  if (readiness.state === "no-vault") {
    const { app, vault } = readiness;
    if (vault) {
      return {
        title: "The Vault preference is not a MemryNote vault",
        message: `${vault} has no vault. Choose a vault folder, or clear the preference to use the default vault.`,
        action: preferences,
      };
    }
    return {
      title: "Open MemryNote and create or open a vault",
      action: app ? { title: "Open MemryNote", run: () => open(app) } : preferences,
    };
  }
  return {
    title: "Choose a vault",
    message: "Choose a vault in the extension preferences, or set a default in MemryNote Settings > Command Line.",
    action: preferences,
  };
}

/** Runs a notice's action; a failure (no app opens the link, say) becomes a failure toast. */
export async function performAction(action: ReadinessNotice["action"]): Promise<void> {
  try {
    await action.run();
  } catch (error) {
    console.warn(`${action.title} failed`, error);
    await showToast({
      style: Toast.Style.Failure,
      title: `Could not run ${action.title}`,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

/** The state as a failure toast, for no-view commands. */
export async function showReadinessFailure(readiness: NotReady): Promise<void> {
  const { title, message, action } = readinessNotice(readiness);
  console.warn(`MemryNote is not ready: ${readiness.state}`);
  await showToast({
    style: Toast.Style.Failure,
    title,
    message,
    primaryAction: { title: action.title, onAction: () => void performAction(action) },
  });
}

/** The state as a screen, for view commands. */
export function ReadinessView({ readiness }: { readiness: NotReady }) {
  const { title, message, action } = readinessNotice(readiness);
  return (
    <Detail
      markdown={`## ${title}\n\n${message ?? ""}`}
      actions={
        <ActionPanel>
          <Action title={action.title} onAction={() => void performAction(action)} />
        </ActionPanel>
      }
    />
  );
}
