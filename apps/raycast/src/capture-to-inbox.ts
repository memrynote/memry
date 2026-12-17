import { getSelectedText, showHUD, showToast, Toast } from "@raycast/api";
import type { LaunchProps } from "@raycast/api";
import { showFailureToast } from "@raycast/utils";
import { captureRequest, captureText, NOTHING_TO_CAPTURE } from "./capture";
import { readiness } from "./cli/readiness";
import { showReadinessFailure } from "./cli/readiness-ui";
import { runMemry } from "./cli/run";

export default async function Command(props: LaunchProps<{ arguments: Arguments.CaptureToInbox }>) {
  const text = await captureText(props.arguments.text, getSelectedText);
  if (text === undefined) {
    await showToast({ style: Toast.Style.Failure, title: NOTHING_TO_CAPTURE });
    return;
  }
  try {
    const ready = await readiness();
    if (ready.state !== "ready") {
      await showReadinessFailure(ready);
      return;
    }
    const { args, input } = captureRequest(text);
    await runMemry(ready.cli, args, input);
    await showHUD("Captured to Inbox");
  } catch (error) {
    await showFailureToast(error, { title: "Could not capture to Inbox" });
  }
}
