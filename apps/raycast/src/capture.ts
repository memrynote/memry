import type { CliInput } from "./cli/run";

export const NOTHING_TO_CAPTURE = "Nothing to capture. Type text or select some first.";

/** The text to capture: the argument, else the selection. Whitespace alone is nothing. */
export async function captureText(
  argument: string | undefined,
  selection: () => Promise<string>,
): Promise<string | undefined> {
  if (argument?.trim()) return argument;
  try {
    const selected = await selection();
    return selected.trim() ? selected : undefined;
  } catch (error) {
    // Raycast rejects when the frontmost app has no selection, and when Accessibility is denied.
    console.warn("No selected text to capture", error);
    return undefined;
  }
}

/** Text that is exactly one http(s) URL is a link capture; anything else is captured as text, byte for byte. */
export function captureRequest(text: string): { args: string[]; input: CliInput } {
  const trimmed = text.trim();
  if (/^https?:\/\/\S+$/i.test(trimmed) && URL.canParse(trimmed)) {
    return { args: ["inbox", "capture-link"], input: { positionals: [trimmed] } };
  }
  return { args: ["inbox", "capture"], input: { positionals: [text] } };
}

export const NO_BROWSER_EXTENSION = {
  title: "The Raycast browser extension is not available",
  message: "Install it from raycast.com/browser-extension, or copy the page's link and use Capture to Inbox.",
};

export const NO_ACTIVE_TAB = "No browser tab is active";

/** The active tab's URL; with several browser windows, the first window's. */
export function activeTabUrl(tabs: { url: string; active: boolean }[]): string | undefined {
  return tabs.find((tab) => tab.active && tab.url.trim() !== "")?.url;
}
