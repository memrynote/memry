import { Action, ActionPanel, Alert, Color, confirmAlert, Icon, Keyboard, List, showToast, Toast } from "@raycast/api";
import type { Image } from "@raycast/api";
import { showFailureToast, useCachedPromise, usePromise } from "@raycast/utils";
import { agendaDays, canDeleteEvent, canEditEvent, deleteEvent, itemLink, listAgenda, timeLabel } from "./agenda";
import type { Cli } from "./cli/locate";
import { readiness } from "./cli/readiness";
import { performAction, ReadinessView } from "./cli/readiness-ui";
import { EditEvent, EventForm } from "./event-form";
import { listWrite } from "./list-write";
import type { AgendaItem, SourceType } from "./model/calendar";
import { openInApp } from "./open-in-app";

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
  return <ShowAgenda cli={ready.cli} />;
}

const ICONS: Record<SourceType, Image.ImageLike> = {
  event: { source: Icon.Calendar, tintColor: Color.Blue },
  external_event: { source: Icon.Calendar, tintColor: Color.SecondaryText },
  task: Icon.Circle,
  reminder: Icon.Bell,
  inbox_snooze: Icon.Tray,
  note: Icon.Document,
  note_date: Icon.Document,
  other: Icon.Dot,
};

const KINDS: Record<SourceType, string> = {
  event: "Event",
  external_event: "Calendar event (read-only)",
  task: "Task",
  reminder: "Reminder",
  inbox_snooze: "Snoozed inbox item",
  note: "Note",
  note_date: "Note date",
  other: "Calendar item",
};

/** An upcoming occurrence is read-only, like every task row, and opens its task. */
const kindIcon = (item: AgendaItem): { value: Image.ImageLike; tooltip: string } =>
  item.isOccurrence
    ? { value: Icon.Repeat, tooltip: "Upcoming occurrence of a repeating task" }
    : { value: ICONS[item.sourceType], tooltip: KINDS[item.sourceType] };

function ShowAgenda({ cli }: { cli: Cli }) {
  const { data, isLoading, mutate, revalidate } = useCachedPromise(listAgenda, [cli], {
    failureToastOptions: { title: "Could not load the agenda" },
  });
  const createAction = (
    <Action.Push
      title="Create Event"
      icon={Icon.PlusCircle}
      shortcut={Keyboard.Shortcut.Common.New}
      target={<EventForm cli={cli} onSaved={() => revalidate()} />}
    />
  );

  const remove = (item: AgendaItem) =>
    void (async () => {
      try {
        const result = await listWrite(
          () => deleteEvent(cli, item.sourceId),
          (update) =>
            mutate(update, {
              optimisticUpdate: (agenda) =>
                agenda && { ...agenda, items: agenda.items.filter((other) => other.sourceId !== item.sourceId) },
            }),
          () =>
            confirmAlert({
              title: "Delete Event?",
              message: `"${item.title || "Untitled"}" will be deleted permanently.`,
              icon: Icon.Trash,
              primaryAction: { title: "Delete", style: Alert.ActionStyle.Destructive },
            }),
        );
        if (result.ran) await showToast({ style: Toast.Style.Success, title: "Deleted event", message: item.title });
      } catch (failure) {
        console.warn(`Could not delete event ${item.sourceId}`, failure);
        await showFailureToast(failure, { title: "Could not delete the event" });
      }
    })();

  return (
    <List isLoading={isLoading} searchBarPlaceholder="Filter the next 7 days">
      <List.EmptyView
        icon={Icon.Calendar}
        title="Nothing in the next 7 days"
        description="No events, tasks or dated notes from today through the next six days."
        actions={<ActionPanel>{createAction}</ActionPanel>}
      />
      {data &&
        agendaDays(data).map((day) => (
          <List.Section key={day.date} title={day.title} subtitle={String(day.items.length)}>
            {day.items.map((item) => (
              <List.Item
                key={item.id}
                icon={kindIcon(item)}
                title={item.title || "Untitled"}
                subtitle={timeLabel(item)}
                keywords={item.sourceTitle ? [item.sourceTitle] : []}
                accessories={item.sourceTitle ? [{ text: item.sourceTitle, tooltip: "Calendar" }] : []}
                actions={
                  <ActionPanel>
                    <Action
                      title="Open in MemryNote"
                      icon={Icon.AppWindow}
                      onAction={() => void performAction(openInApp(cli, itemLink(item)))}
                    />
                    {canEditEvent(item) && (
                      <Action.Push
                        title="Edit Event"
                        icon={Icon.Pencil}
                        shortcut={Keyboard.Shortcut.Common.Edit}
                        target={<EditEvent cli={cli} id={item.sourceId} onSaved={() => revalidate()} />}
                      />
                    )}
                    {createAction}
                    <Action.CopyToClipboard
                      title="Copy Title"
                      content={item.title}
                      shortcut={Keyboard.Shortcut.Common.CopyName}
                    />
                    <Action.CopyToClipboard
                      title="Copy Link"
                      content={itemLink(item)}
                      shortcut={Keyboard.Shortcut.Common.Copy}
                    />
                    {canDeleteEvent(item) && (
                      <Action
                        title="Delete Event"
                        icon={Icon.Trash}
                        style={Action.Style.Destructive}
                        shortcut={Keyboard.Shortcut.Common.Remove}
                        onAction={() => remove(item)}
                      />
                    )}
                  </ActionPanel>
                }
              />
            ))}
          </List.Section>
        ))}
    </List>
  );
}
