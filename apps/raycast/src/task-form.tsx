import { Action, ActionPanel, Color, Form, Icon, showToast, Toast, useNavigation } from "@raycast/api";
import { showFailureToast, useForm, usePromise } from "@raycast/utils";
import type { Cli } from "./cli/locate";
import { performAction } from "./cli/readiness-ui";
import { fromLocalDate } from "./dates";
import { taskLink } from "./links";
import { isPriority, PRIORITIES } from "./model/task";
import type { Task } from "./model/task";
import { openInApp } from "./open-in-app";
import { createTask, dueFields, listProjects, taskChanges, updateTask } from "./tasks";
import type { TaskFields } from "./tasks";

export type TaskFormValues = {
  title: string;
  description: string;
  due: Date | null;
  priority: string;
  projectId: string;
};

/** `tasks create` puts a task without `--project` here (`crates/memrynote-cli/src/tasks.rs` `create`). */
const INBOX_PROJECT = "inbox";

const BLANK: TaskFormValues = { title: "", description: "", due: null, priority: "0", projectId: INBOX_PROJECT };

const valuesOf = (task: Task): TaskFormValues => ({
  title: task.title,
  description: task.description,
  due: task.dueDate ? fromLocalDate(task.dueDate, task.dueTime) : null,
  priority: String(task.priority),
  projectId: task.projectId,
});

/**
 * Create Task, and Edit Task when `task` is given. Create writes every field and clears the form;
 * Edit writes only the fields the user changed, then `onSaved` and back to the list.
 */
export function TaskForm({
  cli,
  task,
  draftValues,
  onSaved,
}: {
  cli: Cli;
  task?: Task;
  draftValues?: Partial<TaskFormValues>;
  onSaved?: (task: Task) => void;
}) {
  const { pop } = useNavigation();
  const { data: projects, isLoading } = usePromise(listProjects, [cli], {
    failureToastOptions: { title: "Could not load the projects" },
  });
  const initial = task ? valuesOf(task) : { ...BLANK, ...draftValues };
  const { handleSubmit, itemProps, reset, setValidationError } = useForm<TaskFormValues>({
    initialValues: initial,
    validation: { title: (value) => (value?.trim() ? undefined : "Enter a title") },
    async onSubmit(values) {
      const priority = Number(values.priority);
      // An untouched picker keeps the task's own date and time.
      const untouched = task && values.due?.getTime() === initial.due?.getTime();
      const fields: TaskFields = {
        title: values.title,
        description: values.description,
        projectId: values.projectId,
        priority: isPriority(priority) ? priority : 0,
        ...(untouched
          ? { dueDate: task.dueDate, dueTime: task.dueTime }
          : dueFields(values.due, Form.DatePicker.isFullDay(values.due))),
      };
      if (task) return save(task, fields);
      const toast = await showToast({ style: Toast.Style.Animated, title: "Creating task" });
      try {
        const created = await createTask(cli, fields);
        reset(BLANK);
        toast.style = Toast.Style.Success;
        toast.title = "Created task";
        toast.message = created.title;
        toast.primaryAction = {
          title: "Open in MemryNote",
          onAction: () => void performAction(openInApp(cli, taskLink(created.id))),
        };
      } catch (failure) {
        console.warn("Could not create the task", failure);
        await showFailureToast(failure, { title: "Could not create the task" });
      }
    },
  });

  async function save(before: Task, fields: TaskFields) {
    let changes: Partial<TaskFields>;
    try {
      changes = taskChanges(before, fields);
    } catch (refusal) {
      setValidationError("due", refusal instanceof Error ? refusal.message : String(refusal));
      return;
    }
    if (Object.keys(changes).length === 0) return pop();
    try {
      const saved = await updateTask(cli, before.id, changes);
      onSaved?.(saved);
      pop();
      await showToast({ style: Toast.Style.Success, title: "Saved task", message: saved.title });
    } catch (failure) {
      console.warn(`Could not save task ${before.id}`, failure);
      await showFailureToast(failure, { title: "Could not save the task" });
    }
  }

  // An archived project is not offered, unless it is the one the edited task is in.
  const choices = (projects ?? []).filter((project) => !project.archived || project.id === task?.projectId);
  return (
    <Form
      isLoading={isLoading}
      enableDrafts={!task}
      navigationTitle={task ? "Edit Task" : "Create Task"}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title={task ? "Save Task" : "Create Task"}
            icon={task ? Icon.CheckCircle : Icon.PlusCircle}
            onSubmit={handleSubmit}
          />
        </ActionPanel>
      }
    >
      <Form.TextField title="Title" placeholder="What needs doing" {...itemProps.title} />
      <Form.TextArea title="Description" placeholder="Optional" {...itemProps.description} />
      <Form.DatePicker
        title="Due Date"
        info="Pick a day, and a time if the task has one."
        type={Form.DatePicker.Type.DateTime}
        {...itemProps.due}
      />
      <Form.Dropdown title="Priority" {...itemProps.priority}>
        {PRIORITIES.map((title, value) => (
          <Form.Dropdown.Item key={title} title={title} value={String(value)} icon={PRIORITY_ICONS[value]} />
        ))}
      </Form.Dropdown>
      <Form.Dropdown title="Project" {...itemProps.projectId}>
        {choices.length === 0 && <Form.Dropdown.Item title="Inbox" value={INBOX_PROJECT} icon={Icon.Tray} />}
        {choices.map((project) => (
          <Form.Dropdown.Item
            key={project.id}
            title={project.name}
            value={project.id}
            icon={project.isInbox ? Icon.Tray : { source: Icon.Folder, tintColor: project.color }}
          />
        ))}
      </Form.Dropdown>
    </Form>
  );
}

/** The flag of a priority by number; none for priority 0. */
export const PRIORITY_ICONS: (Form.Dropdown.Item.Props["icon"] | undefined)[] = [
  undefined,
  { source: Icon.Flag, tintColor: Color.Blue },
  { source: Icon.Flag, tintColor: Color.Yellow },
  { source: Icon.Flag, tintColor: Color.Orange },
  { source: Icon.Flag, tintColor: Color.Red },
];
