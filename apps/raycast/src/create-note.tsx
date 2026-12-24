import { Action, ActionPanel, Form, Icon, List, showToast, Toast } from "@raycast/api";
import type { LaunchProps } from "@raycast/api";
import { showFailureToast, useForm, usePromise } from "@raycast/utils";
import { useRef } from "react";
import type { Cli } from "./cli/locate";
import { readiness } from "./cli/readiness";
import { performAction, ReadinessView } from "./cli/readiness-ui";
import { noteLink } from "./links";
import { createNote, DEFAULT_FOLDER, listFolders } from "./notes";
import type { NoteFormValues } from "./notes";
import { openInApp } from "./open-in-app";

export default function Command({ draftValues }: LaunchProps<{ draftValues: NoteFormValues }>) {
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
  return <NoteForm cli={ready.cli} draftValues={draftValues} />;
}

const BLANK: NoteFormValues = { title: "", folder: DEFAULT_FOLDER, tags: "", content: "" };

function NoteForm({ cli, draftValues }: { cli: Cli; draftValues?: Partial<NoteFormValues> }) {
  const { data: folders, isLoading } = usePromise(listFolders, [cli], {
    failureToastOptions: { title: "Could not load the folders" },
  });
  /** Set by Create and Open before it submits. */
  const openAfter = useRef(false);
  const { handleSubmit, itemProps, reset } = useForm<NoteFormValues>({
    initialValues: { ...BLANK, ...draftValues },
    validation: { title: (value) => (value?.trim() ? undefined : "Enter a title") },
    async onSubmit(values) {
      const andOpen = openAfter.current;
      const toast = await showToast({ style: Toast.Style.Animated, title: "Creating note" });
      try {
        const created = await createNote(cli, values);
        reset(BLANK);
        const open = openInApp(cli, noteLink(created.id));
        toast.style = Toast.Style.Success;
        toast.title = "Created note";
        toast.message = created.title;
        toast.primaryAction = { title: open.title, onAction: () => void performAction(open) };
        if (andOpen) await performAction(open);
      } catch (failure) {
        console.warn("Could not create the note", failure);
        await showFailureToast(failure, { title: "Could not create the note" });
      }
    },
  });

  // A drafted folder that is gone still shows, so the form never silently changes it.
  const choices = [...(folders ?? [])];
  const drafted = itemProps.folder.value;
  if (folders && drafted && drafted !== DEFAULT_FOLDER && !choices.includes(drafted)) choices.unshift(drafted);
  return (
    <Form
      isLoading={isLoading}
      enableDrafts
      navigationTitle="Create Note"
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Create Note" icon={Icon.PlusCircle} onSubmit={handleSubmit} />
          <Action.SubmitForm
            title="Create and Open"
            icon={Icon.AppWindow}
            shortcut={{ modifiers: ["cmd", "shift"], key: "return" }}
            onSubmit={async (values: NoteFormValues) => {
              // Cleared on every exit, a refused validation included, so a later Create Note never opens.
              openAfter.current = true;
              try {
                return await handleSubmit(values);
              } finally {
                openAfter.current = false;
              }
            }}
          />
        </ActionPanel>
      }
    >
      <Form.TextField title="Title" placeholder="Note title" {...itemProps.title} />
      <Form.Dropdown
        title="Folder"
        info="Default Folder is the one set in MemryNote Settings > General, the vault root unless you changed it."
        {...itemProps.folder}
      >
        <Form.Dropdown.Item title="Default Folder" value={DEFAULT_FOLDER} icon={Icon.HardDrive} />
        {choices.map((folder) => (
          <Form.Dropdown.Item key={folder} title={folder} value={folder} icon={Icon.Folder} />
        ))}
      </Form.Dropdown>
      <Form.TextField title="Tags" placeholder="work, ideas" info="Separate tags with commas." {...itemProps.tags} />
      <Form.TextArea title="Content" placeholder="Markdown" enableMarkdown {...itemProps.content} />
    </Form>
  );
}
