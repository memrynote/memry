import { open, openExtensionPreferences, showToast } from "@raycast/api";
import { describe, expect, it, vi } from "vitest";
import { DOWNLOAD_URL } from "./readiness";
import { performAction, readinessNotice } from "./readiness-ui";

vi.mock("@raycast/api", () => ({
  open: vi.fn(),
  openExtensionPreferences: vi.fn(),
  showToast: vi.fn(),
  Toast: { Style: { Failure: "failure" } },
}));

describe("readinessNotice", () => {
  it("names the fix for every state, with an action that performs it", async () => {
    const cases = [
      [{ state: "not-installed" }, "MemryNote is not installed", "Download MemryNote"],
      [{ state: "not-installed", cliPath: "/x" }, "MemryNote is not installed", "Open Extension Preferences"],
      [{ state: "too-old" }, "Update MemryNote to 2026.1215.0 or newer", "Download MemryNote"],
      [{ state: "no-vault", app: "/A.app" }, "Open MemryNote and create or open a vault", "Open MemryNote"],
      [
        { state: "no-vault", vault: "/v" },
        "The Vault preference is not a MemryNote vault",
        "Open Extension Preferences",
      ],
      [{ state: "ambiguous-vault" }, "Choose a vault", "Open Extension Preferences"],
    ] as const;
    for (const [readiness, title, action] of cases) {
      const notice = readinessNotice(readiness);
      expect(notice.title).toBe(title);
      expect(notice.action.title).toBe(action);
    }
    await readinessNotice({ state: "too-old" }).action.run();
    expect(open).toHaveBeenCalledWith(DOWNLOAD_URL);
    await readinessNotice({ state: "no-vault", app: "/A.app" }).action.run();
    expect(open).toHaveBeenCalledWith("/A.app");
    await readinessNotice({ state: "ambiguous-vault" }).action.run();
    expect(openExtensionPreferences).toHaveBeenCalled();
    expect(readinessNotice({ state: "ambiguous-vault" }).message).toBe(
      "Choose a vault in the extension preferences, or set a default in MemryNote Settings > Command Line.",
    );
  });
});

describe("performAction", () => {
  it("shows a failure toast when the action rejects", async () => {
    vi.mocked(open).mockRejectedValueOnce(new Error("no handler"));
    await performAction(readinessNotice({ state: "too-old" }).action);
    expect(showToast).toHaveBeenCalledWith({
      style: "failure",
      title: "Could not run Download MemryNote",
      message: "no handler",
    });
  });
});
