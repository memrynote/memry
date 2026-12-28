import { Form, Icon, List } from "@raycast/api";
import type { LaunchProps } from "@raycast/api";
import { ReadinessView, useReadiness } from "./cli/readiness-ui";
import { TaskForm } from "./task-form";
import type { TaskFormValues } from "./task-form";

export default function Command({ draftValues }: LaunchProps<{ draftValues: TaskFormValues }>) {
  const { data: ready, error } = useReadiness();
  if (error) {
    return (
      <List>
        <List.EmptyView icon={Icon.Warning} title="Could not reach MemryNote" description={error.message} />
      </List>
    );
  }
  if (!ready) return <Form isLoading />;
  if (ready.state !== "ready") return <ReadinessView readiness={ready} />;
  return <TaskForm cli={ready.cli} draftValues={draftValues} />;
}
