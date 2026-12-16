import { BrowserExtension, environment, getPreferenceValues, showHUD, showToast } from "@raycast/api";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Command from "./capture-browser-tab";
import { NO_ACTIVE_TAB, NO_BROWSER_EXTENSION, NOT_A_WEB_PAGE } from "./capture";
import { cliBinary, sandbox } from "./cli/test-support";
import { listInbox } from "./inbox";

vi.mock("@raycast/api", () => ({
  BrowserExtension: { getTabs: vi.fn() },
  environment: { canAccess: vi.fn() },
  getPreferenceValues: vi.fn(),
  open: vi.fn(),
  openExtensionPreferences: vi.fn(),
  showHUD: vi.fn(),
  showToast: vi.fn(),
  Toast: { Style: { Failure: "failure" } },
}));
vi.mock("@raycast/utils", () => ({
  showFailureToast: vi.fn((error: unknown) => {
    throw error;
  }),
}));

const tabs = [
  { id: 1, url: "chrome://newtab/", active: true },
  { id: 2, url: "https://example.com/background", active: false },
  { id: 3, url: "https://example.com/active?q=1", title: "Active", active: true },
];

const cli = () => ({ file: cliBinary(), prefix: [] });

/** The command through the real `memrynote-cli` binary, found as the CLI Path, and a sandbox vault. */
describe("Capture Browser Tab", () => {
  beforeAll(() => {
    const { vault } = sandbox();
    vi.mocked(getPreferenceValues).mockReturnValue({ vault, cliPath: cliBinary() });
  });
  beforeEach(() => vi.clearAllMocks());

  it("captures the active tab's URL to the inbox", async () => {
    vi.mocked(environment.canAccess).mockReturnValue(true);
    vi.mocked(BrowserExtension.getTabs).mockResolvedValue(tabs);
    await Command();
    expect(environment.canAccess).toHaveBeenCalledWith(BrowserExtension);
    expect(showHUD).toHaveBeenCalledWith("Captured to Inbox");
    expect((await listInbox(cli())).map((item) => [item.type, item.sourceUrl])).toEqual([
      ["link", "https://example.com/active?q=1"],
    ]);
  });

  it("fails naming Capture to Inbox when the browser extension is unavailable, without reading tabs", async () => {
    vi.mocked(environment.canAccess).mockReturnValue(false);
    await Command();
    expect(BrowserExtension.getTabs).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith({ style: "failure", ...NO_BROWSER_EXTENSION });
    expect(NO_BROWSER_EXTENSION.message).toContain("Capture to Inbox");
    expect(showHUD).not.toHaveBeenCalled();
  });

  it("fails when no tab is active", async () => {
    vi.mocked(environment.canAccess).mockReturnValue(true);
    vi.mocked(BrowserExtension.getTabs).mockResolvedValue([{ id: 1, url: "https://x.com", active: false }]);
    await Command();
    expect(showToast).toHaveBeenCalledWith({ style: "failure", title: NO_ACTIVE_TAB });
  });

  it("fails without running the CLI when the active tab is not a web page", async () => {
    vi.mocked(environment.canAccess).mockReturnValue(true);
    vi.mocked(BrowserExtension.getTabs).mockResolvedValue([{ id: 1, url: "chrome://settings", active: true }]);
    const before = await listInbox(cli());
    await Command();
    expect(showToast).toHaveBeenCalledWith({ style: "failure", title: NOT_A_WEB_PAGE });
    expect(await listInbox(cli())).toEqual(before);
  });
});
