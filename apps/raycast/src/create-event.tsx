import { Form, Icon, List } from "@raycast/api";
import type { LaunchProps } from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { readiness } from "./cli/readiness";
import { ReadinessView } from "./cli/readiness-ui";
import { EventForm } from "./event-form";
import type { EventFormValues } from "./event-form";

export default function Command({ draftValues }: LaunchProps<{ draftValues: EventFormValues }>) {
  const { data: ready, error } = usePromise(readiness);
  if (error) {
    return (
      <List>
        <List.EmptyView icon={Icon.Warning} title="Could not reach MemryNote" description={error.message} />
      </List>
    );
  }
  if (!ready) return <Form isLoading />;
  if (ready.state !== "ready") return <ReadinessView readiness={ready} />;
  return <EventForm cli={ready.cli} draftValues={draftValues} />;
}
