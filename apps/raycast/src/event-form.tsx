import { Action, ActionPanel, Form, Icon, showToast, Toast, useNavigation } from "@raycast/api";
import { showFailureToast, useForm, usePromise } from "@raycast/utils";
import { allDayDate, createEvent, eventChanges, eventProblems, getEvent, updateEvent } from "./agenda";
import type { EventDraft, EventFields } from "./agenda";
import type { Cli } from "./cli/locate";
import { performAction } from "./cli/readiness-ui";
import { fromLocalDate, localDate } from "./dates";
import { calendarEventLink } from "./links";
import type { CalendarEvent } from "./model/calendar";
import { openInApp } from "./open-in-app";

export type EventFormValues = {
  title: string;
  start: Date | null;
  end: Date | null;
  allDay: boolean;
  location: string;
  description: string;
};

const BLANK: EventFormValues = { title: "", start: null, end: null, allDay: false, location: "", description: "" };

const pickerValue = (stored: string, allDay: boolean) =>
  allDay ? fromLocalDate(allDayDate(stored)) : new Date(stored);

const valuesOf = (event: CalendarEvent): EventFormValues => ({
  title: event.title,
  start: pickerValue(event.startAt, event.isAllDay),
  end: event.endAt ? pickerValue(event.endAt, event.isAllDay) : null,
  allDay: event.isAllDay,
  location: event.location,
  description: event.description,
});

/** Edit Event: the form, filled from `events get` once it answers; a failed read says why instead of an empty form. */
export function EditEvent({ cli, id, onSaved }: { cli: Cli; id: string; onSaved: () => void }) {
  const { data, isLoading, error } = usePromise(getEvent, [cli, id], {
    failureToastOptions: { title: "Could not load the event" },
  });
  if (isLoading) return <Form isLoading />;
  if (error) {
    return (
      <Form>
        <Form.Description title="Could not load the event" text={`${error.message}\n\nGo back and try again.`} />
      </Form>
    );
  }
  if (!data) {
    return (
      <Form>
        <Form.Description title="Event not found" text="This event was deleted. Reopen the agenda to refresh it." />
      </Form>
    );
  }
  return <EventForm cli={cli} event={data} onSaved={onSaved} />;
}

/**
 * Create Event, and Edit Event when `event` is given. Create writes every field and clears the form;
 * Edit writes only the fields the user changed, then `onSaved` and back to the list.
 */
export function EventForm({
  cli,
  event,
  draftValues,
  onSaved,
}: {
  cli: Cli;
  event?: CalendarEvent;
  draftValues?: Partial<EventFormValues>;
  onSaved?: () => void;
}) {
  const { pop } = useNavigation();
  const { handleSubmit, itemProps, values, reset, setValidationError } = useForm<EventFormValues>({
    initialValues: event ? valuesOf(event) : { ...BLANK, ...draftValues },
    async onSubmit(form) {
      const draft: EventDraft = {
        title: form.title.trim(),
        description: form.description,
        location: form.location,
        start: form.start ?? undefined,
        end: form.end ?? undefined,
        allDay: form.allDay,
      };
      const problems = eventProblems(draft, event);
      for (const field of ["title", "start", "end"] as const) {
        const problem = problems[field];
        if (problem) setValidationError(field, problem);
      }
      const { start } = draft;
      if (Object.keys(problems).length > 0 || !start) return false;
      const complete: EventFields = { ...draft, start };
      if (event) return save(event, complete);
      const toast = await showToast({ style: Toast.Style.Animated, title: "Creating event" });
      try {
        const created = await createEvent(cli, complete);
        reset(BLANK);
        toast.style = Toast.Style.Success;
        toast.title = "Created event";
        toast.message = created.title;
        const link = calendarEventLink(created.id, localDate(complete.start));
        toast.primaryAction = { title: "Open in MemryNote", onAction: () => void performAction(openInApp(cli, link)) };
      } catch (failure) {
        console.warn("Could not create the event", failure);
        await showFailureToast(failure, { title: "Could not create the event" });
      }
    },
  });

  async function save(before: CalendarEvent, fields: EventFields) {
    const changes = eventChanges(before, fields);
    if (Object.keys(changes).length === 0) return pop();
    try {
      const saved = await updateEvent(cli, before.id, changes);
      onSaved?.();
      pop();
      await showToast({ style: Toast.Style.Success, title: "Saved event", message: saved.title });
    } catch (failure) {
      console.warn(`Could not save event ${before.id}`, failure);
      await showFailureToast(failure, { title: "Could not save the event" });
    }
  }

  const type = values.allDay ? Form.DatePicker.Type.Date : Form.DatePicker.Type.DateTime;
  return (
    <Form
      enableDrafts={!event}
      navigationTitle={event ? "Edit Event" : "Create Event"}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title={event ? "Save Event" : "Create Event"}
            icon={event ? Icon.CheckCircle : Icon.PlusCircle}
            onSubmit={handleSubmit}
          />
        </ActionPanel>
      }
    >
      <Form.TextField title="Title" placeholder="What is happening" {...itemProps.title} />
      <Form.DatePicker title="Starts" type={type} {...itemProps.start} />
      <Form.DatePicker title="Ends" info="Optional. Must be after Starts." type={type} {...itemProps.end} />
      <Form.Checkbox label="All Day" {...itemProps.allDay} />
      <Form.TextField title="Location" placeholder="Optional" {...itemProps.location} />
      <Form.TextArea title="Description" placeholder="Optional" {...itemProps.description} />
    </Form>
  );
}
