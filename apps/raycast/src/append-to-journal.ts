import { getSelectedText, showHUD, showToast, Toast } from "@raycast/api";
import type { LaunchProps } from "@raycast/api";
import { showFailureToast } from "@raycast/utils";
import { captureText } from "./capture";
import { readiness } from "./cli/readiness";
import { showReadinessFailure } from "./cli/readiness-ui";
import { appendToToday, NOTHING_TO_ADD } from "./journal";

export default async function Command(props: LaunchProps<{ arguments: Arguments.AppendToJournal }>) {
  const text = await captureText(props.arguments.text, getSelectedText);
  if (text === undefined) {
    await showToast({ style: Toast.Style.Failure, title: NOTHING_TO_ADD });
    return;
  }
  try {
    const ready = await readiness();
    if (ready.state !== "ready") {
      await showReadinessFailure(ready);
      return;
    }
    await appendToToday(ready.cli, text);
    await showHUD("Added to Journal");
  } catch (error) {
    await showFailureToast(error, { title: "Could not add to Journal" });
  }
}
