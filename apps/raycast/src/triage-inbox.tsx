import {
  Action,
  ActionPanel,
  Alert,
  confirmAlert,
  Icon,
  Keyboard,
  List,
  open,
  showToast,
  Toast,
  useNavigation,
} from "@raycast/api";
import { showFailureToast, useCachedPromise, usePromise } from "@raycast/utils";
import { useState } from "react";
import type { Cli } from "./cli/locate";
import { readiness } from "./cli/readiness";
import { performAction, ReadinessView } from "./cli/readiness-ui";
import {
  convert,
  deleteItem,
  fileToFolder,
  folderChoices,
  inboxView,
  itemsInView,
  listInbox,
  setState,
  snooze,
  SNOOZE_PRESETS,
  triage,
} from "./inbox";
import type { InboxView } from "./inbox";
import { inboxItemLink, noteLink, taskLink } from "./links";
import type { Filed } from "./model/filing";
import type { InboxItem } from "./model/inbox-item";

const VIEWS: Record<InboxView, { title: string; icon: Icon; empty: string }> = {
  inbox: { title: "Inbox", icon: Icon.Tray, empty: "Inbox is empty" },
  snoozed: { title: "Snoozed", icon: Icon.Clock, empty: "Nothing is snoozed" },
  archived: { title: "Archived", icon: Icon.Box, empty: "Nothing is archived" },
};

const TYPE_ICONS: Record<string, Icon> = {
  link: Icon.Link,
  note: Icon.Text,
  image: Icon.Image,
  voice: Icon.Microphone,
  video: Icon.Video,
  clip: Icon.Paperclip,
  pdf: Icon.Document,
  social: Icon.Person,
  reminder: Icon.Bell,
};

export default function Command() {
  const { data: ready, error } = usePromise(readiness);
  if (error) {
    return (
      <List>
        <List.EmptyView icon={Icon.Warning} title="Could not reach MemryNote" description={error.message} />
      </List>
    );
  }
  if (!ready) return <List isLoading />;
  if (ready.state !== "ready") return <ReadinessView readiness={ready} />;
  return <Triage cli={ready.cli} />;
}

/** What a triage action is called in its toasts. */
type Step = { done: string; failed: string };

function Triage({ cli }: { cli: Cli }) {
  const [view, setView] = useState<InboxView>("inbox");
  const { data, isLoading, mutate } = useCachedPromise(listInbox, [cli], {
    failureToastOptions: { title: "Could not load the inbox" },
  });
  const items = itemsInView(data ?? [], view);

  /** Runs `run` for `item`: the row leaves the list at once, comes back if `run` fails, and the list revalidates. */
  async function act(item: InboxItem, step: Step, run: () => Promise<Filed | void>, confirm?: () => Promise<boolean>) {
    try {
      const result = await triage(
        run,
        (update) => mutate(update, { optimisticUpdate: (all) => (all ?? []).filter(({ id }) => id !== item.id) }),
        confirm,
      );
      if (!result.ran) return;
      const created = result.value ?? {};
      const link = created.noteId ? noteLink(created.noteId) : created.taskId ? taskLink(created.taskId) : undefined;
      await showToast({
        style: Toast.Style.Success,
        title: step.done,
        primaryAction: link
          ? { title: "Open in MemryNote", onAction: () => void performAction(openInApp(cli, link)) }
          : undefined,
      });
    } catch (failure) {
      console.warn(`${step.failed} (inbox item ${item.id})`, failure);
      await showFailureToast(failure, { title: step.failed });
    }
  }

  return (
    <List
      isLoading={isLoading}
      isShowingDetail={items.length > 0}
      searchBarPlaceholder={`Filter ${VIEWS[view].title}`}
      searchBarAccessory={
        <List.Dropdown tooltip="View" storeValue onChange={(value) => setView(inboxView(value) ?? "inbox")}>
          {Object.entries(VIEWS).map(([value, { title, icon }]) => (
            <List.Dropdown.Item key={value} title={title} value={value} icon={icon} />
          ))}
        </List.Dropdown>
      }
    >
      <List.EmptyView icon={VIEWS[view].icon} title={VIEWS[view].empty} />
      {items.map((item) => (
        <List.Item
          key={item.id}
          icon={TYPE_ICONS[item.type] ?? Icon.Tray}
          title={item.title || "Untitled"}
          keywords={item.tags}
          accessories={[{ date: new Date(item.createdAt), tooltip: "Captured" }]}
          detail={<ItemDetail item={item} />}
          actions={<ItemActions cli={cli} item={item} view={view} act={(...step) => void act(...step)} />}
        />
      ))}
    </List>
  );
}

type Act = (item: InboxItem, step: Step, run: () => Promise<Filed | void>, confirm?: () => Promise<boolean>) => void;

function ItemDetail({ item }: { item: InboxItem }) {
  return (
    <List.Item.Detail
      markdown={item.content || `## ${item.title || "Untitled"}`}
      metadata={
        <List.Item.Detail.Metadata>
          {item.sourceUrl && (
            <List.Item.Detail.Metadata.Link title="Source" target={item.sourceUrl} text={item.sourceUrl} />
          )}
          <List.Item.Detail.Metadata.Label title="Captured" text={new Date(item.createdAt).toLocaleString()} />
          {item.snoozedUntil && (
            <List.Item.Detail.Metadata.Label
              title="Snoozed Until"
              text={new Date(item.snoozedUntil).toLocaleString()}
            />
          )}
          {item.tags.length > 0 && (
            <List.Item.Detail.Metadata.TagList title="Tags">
              {item.tags.map((tag) => (
                <List.Item.Detail.Metadata.TagList.Item key={tag} text={tag} />
              ))}
            </List.Item.Detail.Metadata.TagList>
          )}
        </List.Item.Detail.Metadata>
      }
    />
  );
}

function ItemActions({ cli, item, view, act }: { cli: Cli; item: InboxItem; view: InboxView; act: Act }) {
  const { id } = item;
  const snoozeTo = (until: Date) =>
    act(item, { done: "Snoozed", failed: "Could not snooze" }, () => snooze(cli, id, until));
  return (
    <ActionPanel>
      <Action
        title="Open in MemryNote"
        icon={Icon.AppWindow}
        onAction={() => void performAction(openInApp(cli, inboxItemLink(id)))}
      />
      <Action.Push
        title="File to Folder"
        icon={Icon.Folder}
        shortcut={{ modifiers: ["cmd", "shift"], key: "f" }}
        target={
          <FolderPicker
            cli={cli}
            item={item}
            onPick={(folder) =>
              act(item, { done: `Filed to ${folder}`, failed: "Could not file" }, () => fileToFolder(cli, id, folder))
            }
          />
        }
      />
      <Action
        title="Convert to Note"
        icon={Icon.Document}
        shortcut={{ modifiers: ["cmd", "shift"], key: "n" }}
        onAction={() =>
          act(item, { done: "Converted to Note", failed: "Could not convert to a note" }, () =>
            convert(cli, id, "note"),
          )
        }
      />
      <Action
        title="Convert to Task"
        icon={Icon.CheckCircle}
        shortcut={{ modifiers: ["cmd", "shift"], key: "t" }}
        onAction={() =>
          act(item, { done: "Converted to Task", failed: "Could not convert to a task" }, () =>
            convert(cli, id, "task"),
          )
        }
      />
      {view !== "archived" && (
        <ActionPanel.Submenu title="Snooze" icon={Icon.Clock} shortcut={{ modifiers: ["cmd", "shift"], key: "l" }}>
          {SNOOZE_PRESETS.map(({ title, until }) => (
            <Action key={title} title={title} onAction={() => snoozeTo(until(new Date()))} />
          ))}
          <Action.PickDate title="Pick Date…" onChange={(date) => date && snoozeTo(date)} />
        </ActionPanel.Submenu>
      )}
      {view === "snoozed" && (
        <Action
          title="Unsnooze"
          icon={Icon.Undo}
          onAction={() =>
            act(item, { done: "Unsnoozed", failed: "Could not unsnooze" }, () => setState(cli, id, "unsnooze"))
          }
        />
      )}
      {view === "archived" ? (
        <Action
          title="Unarchive"
          icon={Icon.Undo}
          onAction={() =>
            act(item, { done: "Unarchived", failed: "Could not unarchive" }, () => setState(cli, id, "unarchive"))
          }
        />
      ) : (
        <Action
          title="Archive"
          icon={Icon.Box}
          shortcut={{ modifiers: ["cmd", "shift"], key: "a" }}
          onAction={() =>
            act(item, { done: "Archived", failed: "Could not archive" }, () => setState(cli, id, "archive"))
          }
        />
      )}
      {item.sourceUrl && (
        <Action.OpenInBrowser title="Open Source URL" url={item.sourceUrl} shortcut={Keyboard.Shortcut.Common.Open} />
      )}
      <Action.CopyToClipboard
        title="Copy Content"
        content={item.content || item.title}
        shortcut={Keyboard.Shortcut.Common.Copy}
      />
      <Action
        title="Delete"
        icon={Icon.Trash}
        style={Action.Style.Destructive}
        shortcut={Keyboard.Shortcut.Common.Remove}
        onAction={() =>
          act(
            item,
            { done: "Deleted", failed: "Could not delete" },
            () => deleteItem(cli, id),
            () =>
              confirmAlert({
                title: "Delete Inbox Item?",
                message: `"${item.title || "Untitled"}" will be deleted permanently.`,
                icon: Icon.Trash,
                primaryAction: { title: "Delete", style: Alert.ActionStyle.Destructive },
              }),
          )
        }
      />
    </ActionPanel>
  );
}

/** The folder list: the suggestions from the user's filing history first, then every folder. */
function FolderPicker({ cli, item, onPick }: { cli: Cli; item: InboxItem; onPick: (folder: string) => void }) {
  const { pop } = useNavigation();
  const { data, isLoading } = usePromise(folderChoices, [cli, item.id], {
    failureToastOptions: { title: "Could not load the folders" },
  });
  const pick = (folder: string) => {
    pop();
    onPick(folder);
  };
  return (
    <List isLoading={isLoading} navigationTitle={`File ${item.title || "Untitled"}`} searchBarPlaceholder="Folder">
      <List.EmptyView icon={Icon.Folder} title="No folders" description="Create a folder in MemryNote first." />
      <List.Section title="Suggested">
        {data?.suggestions.map(({ path, reason }) => (
          <List.Item
            key={`suggested:${path}`}
            icon={Icon.Stars}
            title={path}
            subtitle={reason}
            actions={
              <ActionPanel>
                <Action title="File Here" icon={Icon.Folder} onAction={() => pick(path)} />
              </ActionPanel>
            }
          />
        ))}
      </List.Section>
      <List.Section title="Folders">
        {data?.folders.map((path) => (
          <List.Item
            key={`folder:${path}`}
            icon={Icon.Folder}
            title={path}
            actions={
              <ActionPanel>
                <Action title="File Here" icon={Icon.Folder} onAction={() => pick(path)} />
              </ActionPanel>
            }
          />
        ))}
      </List.Section>
    </List>
  );
}

/** The app the CLI came from opens the link, not whichever build macOS picks for `memry://`. */
const openInApp = (cli: Cli, link: string) => ({ title: "Open in MemryNote", run: () => open(link, cli.app) });
