import { BrowserExtension, environment, showHUD, showToast, Toast } from "@raycast/api";
import { showFailureToast } from "@raycast/utils";
import { activeTabUrl, NO_ACTIVE_TAB, NO_BROWSER_EXTENSION } from "./capture";
import { readiness } from "./cli/readiness";
import { showReadinessFailure } from "./cli/readiness-ui";
import { runMemry } from "./cli/run";

export default async function Command() {
  if (!environment.canAccess(BrowserExtension)) {
    console.warn("Capture Browser Tab: no access to the Raycast browser extension");
    await showToast({ style: Toast.Style.Failure, ...NO_BROWSER_EXTENSION });
    return;
  }
  try {
    const url = activeTabUrl(await BrowserExtension.getTabs());
    if (!url) {
      await showToast({ style: Toast.Style.Failure, title: NO_ACTIVE_TAB });
      return;
    }
    const ready = await readiness();
    if (ready.state !== "ready") {
      await showReadinessFailure(ready);
      return;
    }
    await runMemry(ready.cli, ["inbox", "capture-link"], { positionals: [url] });
    await showHUD("Captured to Inbox");
  } catch (error) {
    await showFailureToast(error, { title: "Could not capture the browser tab" });
  }
}
