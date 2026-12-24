import { BrowserExtension, environment, showHUD, showToast, Toast } from "@raycast/api";
import { showFailureToast } from "@raycast/utils";
import { NO_BROWSER_EXTENSION, tabToCapture } from "./capture";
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
    const tab = tabToCapture(await BrowserExtension.getTabs());
    if ("failure" in tab) {
      await showToast({ style: Toast.Style.Failure, title: tab.failure });
      return;
    }
    const ready = await readiness();
    if (ready.state !== "ready") {
      await showReadinessFailure(ready);
      return;
    }
    await runMemry(ready.cli, ["inbox", "capture-link"], { positionals: [tab.url] });
    await showHUD("Captured to Inbox");
  } catch (error) {
    await showFailureToast(error, { title: "Could not capture the browser tab" });
  }
}
