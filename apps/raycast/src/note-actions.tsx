import { Action, ActionPanel, Form, Icon, Keyboard, List, showToast, Toast, useNavigation } from "@raycast/api";
import { showFailureToast, useForm, usePromise } from "@raycast/utils";
import type { Cli } from "./cli/locate";
import type { Note } from "./model/note";
import type { SearchHit } from "./model/search-hit";
import { appendToNote, listFolders, moveNote, renameNote, VAULT_ROOT } from "./notes";

/** What a pushed note action is called in its toasts. */
type Step = { busy: string; done: string; failed: string };

/**
 * Append, Rename and Move, after Copy as Markdown on a note row. Each waits for the CLI: on success
 * it goes back to the list, which `onChanged` revalidates; on failure the view stays with what the
 * user typed. Delete Note is the list's own, since it updates the rows at once.
 */
export function NoteActions({
  cli,
  hit,
  onChanged,
  onDelete,
}: {
  cli: Cli;
  hit: SearchHit;
  onChanged: () => void;
  onDelete: () => void;
}) {
  return (
    <ActionPanel.Section>
      <Action.Push
        title="Append to Note"
        icon={Icon.PlusTopRightSquare}
        shortcut={{ modifiers: ["cmd", "shift"], key: "a" }}
        target={<AppendForm cli={cli} hit={hit} onChanged={onChanged} />}
      />
      <Action.Push
        title="Rename Note"
        icon={Icon.Pencil}
        shortcut={Keyboard.Shortcut.Common.Edit}
        target={<RenameForm cli={cli} hit={hit} onChanged={onChanged} />}
      />
      <Action.Push
        title="Move to Folder"
        icon={Icon.Folder}
        shortcut={{ modifiers: ["cmd", "shift"], key: "f" }}
        target={<MoveToFolder cli={cli} hit={hit} onChanged={onChanged} />}
      />
      <Action
        title="Delete Note"
        icon={Icon.Trash}
        style={Action.Style.Destructive}
        shortcut={Keyboard.Shortcut.Common.Remove}
        onAction={onDelete}
      />
    </ActionPanel.Section>
  );
}

/** Runs `write`, then back to the list with a success toast; a failure toast keeps the view. */
function useNoteWrite(hit: SearchHit, onChanged: () => void) {
  const { pop } = useNavigation();
  return async (step: Step, write: () => Promise<Note>) => {
    const toast = await showToast({ style: Toast.Style.Animated, title: step.busy });
    try {
      const note = await write();
      onChanged();
      pop();
      toast.style = Toast.Style.Success;
      toast.title = step.done;
      toast.message = note.title || "Untitled";
    } catch (failure) {
      console.warn(`${step.failed} (note ${hit.id})`, failure);
      await showFailureToast(failure, { title: step.failed });
    }
  };
}

function AppendForm({ cli, hit, onChanged }: { cli: Cli; hit: SearchHit; onChanged: () => void }) {
  const write = useNoteWrite(hit, onChanged);
  const { handleSubmit, itemProps } = useForm<{ text: string }>({
    validation: { text: (value) => (value?.trim() ? undefined : "Enter the text to append") },
    onSubmit: ({ text }) =>
      write({ busy: "Appending to note", done: "Appended to note", failed: "Could not append to the note" }, () =>
        appendToNote(cli, hit.id, text),
      ),
  });
  return (
    <Form
      navigationTitle={`Append to ${hit.title || "Untitled"}`}
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Append to Note" icon={Icon.PlusTopRightSquare} onSubmit={handleSubmit} />
        </ActionPanel>
      }
    >
      <Form.TextArea title="Text" placeholder="Added to the end of the note" {...itemProps.text} />
    </Form>
  );
}

function RenameForm({ cli, hit, onChanged }: { cli: Cli; hit: SearchHit; onChanged: () => void }) {
  const write = useNoteWrite(hit, onChanged);
  const { handleSubmit, itemProps } = useForm<{ title: string }>({
    initialValues: { title: hit.title },
    validation: { title: (value) => (value?.trim() ? undefined : "Enter a title") },
    onSubmit: ({ title }) =>
      write({ busy: "Renaming note", done: "Renamed note", failed: "Could not rename the note" }, () =>
        renameNote(cli, hit.id, title),
      ),
  });
  return (
    <Form
      navigationTitle="Rename Note"
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Rename Note" icon={Icon.Pencil} onSubmit={handleSubmit} />
        </ActionPanel>
      }
    >
      <Form.TextField title="Title" {...itemProps.title} />
    </Form>
  );
}

function MoveToFolder({ cli, hit, onChanged }: { cli: Cli; hit: SearchHit; onChanged: () => void }) {
  const write = useNoteWrite(hit, onChanged);
  const { data: folders, isLoading } = usePromise(listFolders, [cli], {
    failureToastOptions: { title: "Could not load the folders" },
  });
  const move = (folder: string) =>
    write({ busy: "Moving note", done: "Moved note", failed: "Could not move the note" }, () =>
      moveNote(cli, hit.id, folder),
    );
  return (
    <List isLoading={isLoading} navigationTitle={`Move ${hit.title || "Untitled"}`} searchBarPlaceholder="Folder">
      <List.Item
        title="Vault Root"
        icon={Icon.HardDrive}
        actions={
          <ActionPanel>
            <Action title="Move Here" icon={Icon.Folder} onAction={() => void move(VAULT_ROOT)} />
          </ActionPanel>
        }
      />
      {(folders ?? []).map((folder) => (
        <List.Item
          key={folder}
          title={folder}
          icon={Icon.Folder}
          actions={
            <ActionPanel>
              <Action title="Move Here" icon={Icon.Folder} onAction={() => void move(folder)} />
            </ActionPanel>
          }
        />
      ))}
    </List>
  );
}
