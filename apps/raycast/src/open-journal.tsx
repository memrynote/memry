import { Action, ActionPanel, Detail, Form, Icon, Keyboard, showToast, Toast, useNavigation } from "@raycast/api";
import { showFailureToast, useCachedPromise, useForm, usePromise } from "@raycast/utils";
import { useState } from "react";
import type { Cli } from "./cli/locate";
import { readiness } from "./cli/readiness";
import { performAction, ReadinessView } from "./cli/readiness-ui";
import { localDate } from "./dates";
import { appendToEntry, entryMarkdown, getEntry, shiftDay } from "./journal";
import { journalLink } from "./links";
import { openInApp } from "./open-in-app";

export default function Command() {
  const { data: ready, error } = usePromise(readiness);
  if (error) return <Detail markdown={`## Could not reach MemryNote\n\n${error.message}`} />;
  if (!ready) return <Detail isLoading />;
  if (ready.state !== "ready") return <ReadinessView readiness={ready} />;
  return <JournalDay cli={ready.cli} />;
}

function JournalDay({ cli }: { cli: Cli }) {
  const [date, setDate] = useState(() => localDate());
  const {
    data: entry,
    error,
    isLoading,
    revalidate,
  } = useCachedPromise(getEntry, [cli, date], {
    failureToastOptions: { title: "Could not load the journal" },
  });
  const markdown = error
    ? `## Could not load ${date}\n\n${error.message}`
    : isLoading && !entry
      ? ""
      : entryMarkdown(date, entry);
  const blank = !entry?.content.trim();
  const append = (
    <Action.Push
      title="Append to Entry"
      icon={Icon.Plus}
      shortcut={Keyboard.Shortcut.Common.New}
      target={<AppendForm cli={cli} date={date} onAppended={revalidate} />}
    />
  );
  return (
    <Detail
      isLoading={isLoading}
      navigationTitle={date}
      markdown={markdown}
      actions={
        <ActionPanel>
          {blank && append}
          <Action
            title="Open in MemryNote"
            icon={Icon.AppWindow}
            onAction={() => void performAction(openInApp(cli, journalLink(date)))}
          />
          {!blank && append}
          <Action
            title="Previous Day"
            icon={Icon.ArrowLeft}
            shortcut={{ modifiers: ["opt"], key: "arrowLeft" }}
            onAction={() => setDate(shiftDay(date, -1))}
          />
          <Action
            title="Next Day"
            icon={Icon.ArrowRight}
            shortcut={{ modifiers: ["opt"], key: "arrowRight" }}
            onAction={() => setDate(shiftDay(date, 1))}
          />
          <Action
            title="Go to Today"
            icon={Icon.Calendar}
            shortcut={{ modifiers: ["cmd"], key: "t" }}
            onAction={() => setDate(localDate())}
          />
          {entry && (
            <Action.CopyToClipboard
              title="Copy as Markdown"
              content={entry.content}
              shortcut={{ modifiers: ["cmd", "shift"], key: "m" }}
            />
          )}
        </ActionPanel>
      }
    />
  );
}

function AppendForm({ cli, date, onAppended }: { cli: Cli; date: string; onAppended: () => void }) {
  const { pop } = useNavigation();
  const { handleSubmit, itemProps } = useForm<{ text: string }>({
    validation: { text: (value) => (value?.trim() ? undefined : "Enter text to add") },
    async onSubmit({ text }) {
      try {
        await appendToEntry(cli, date, text);
        onAppended();
        pop();
        await showToast({ style: Toast.Style.Success, title: "Added to Journal" });
      } catch (failure) {
        console.warn(`Could not add to the entry for ${date}`, failure);
        await showFailureToast(failure, { title: "Could not add to the entry" });
      }
    },
  });
  return (
    <Form
      navigationTitle={`Append to ${date}`}
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Append to Entry" icon={Icon.Plus} onSubmit={handleSubmit} />
        </ActionPanel>
      }
    >
      <Form.TextArea title="Text" placeholder="Added as a new line at the end of the entry" {...itemProps.text} />
    </Form>
  );
}
