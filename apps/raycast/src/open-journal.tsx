import {
  Action,
  ActionPanel,
  Clipboard,
  Detail,
  Form,
  Icon,
  Keyboard,
  showToast,
  Toast,
  useNavigation,
} from "@raycast/api";
import { showFailureToast, useForm, usePromise } from "@raycast/utils";
import { useRef, useState } from "react";
import type { Cli } from "./cli/locate";
import { readiness } from "./cli/readiness";
import { preferences } from "./cli/run";
import { performAction, ReadinessView } from "./cli/readiness-ui";
import { localDate } from "./dates";
import { activeVault, appendToEntry, entryMarkdown, getEntry, shiftDay } from "./journal";
import { journalLink } from "./links";
import { openInApp } from "./open-in-app";

export default function Command() {
  const { cliPath, vault } = preferences();
  return <JournalSession key={JSON.stringify([cliPath, vault])} />;
}

function JournalSession() {
  const [date, setDate] = useState(() => localDate());
  const { data: ready, error } = usePromise(readiness);
  if (error) return <Detail markdown={`## Could not reach MemryNote\n\n${error.message}`} />;
  if (!ready) return <Detail isLoading />;
  if (ready.state !== "ready") return <ReadinessView readiness={ready} />;
  return <JournalDay key={date} cli={ready.cli} date={date} setDate={setDate} />;
}

function JournalDay({ cli, date, setDate }: { cli: Cli; date: string; setDate: (date: string) => void }) {
  const {
    data: day,
    error,
    isLoading,
    revalidate,
  } = usePromise(getEntry, [cli, date], {
    failureToastOptions: { title: "Could not load the journal" },
  });
  const { push } = useNavigation();
  const [invalid, setInvalid] = useState(false);
  if (invalid) return <Detail markdown="## Vault changed or unavailable\n\nReopen Journal to load the active vault." />;
  if (error) return <Detail navigationTitle={date} markdown={`## Could not load ${date}\n\n${error.message}`} />;
  if (isLoading || !day) return <Detail isLoading navigationTitle={date} />;
  const { vault, entry } = day;

  async function checkVault() {
    try {
      if ((await activeVault(cli)) === vault) return;
    } catch (failure) {
      console.warn("Could not verify the journal vault", failure);
    }
    setInvalid(true);
    throw new Error("The vault changed or is unavailable. Reopen Journal.");
  }

  function guarded(title: string, run: () => void | Promise<void>) {
    return () =>
      void performAction({
        title,
        run: async () => {
          await checkVault();
          await run();
        },
      });
  }

  function refresh() {
    setInvalid(false);
    return revalidate();
  }

  function openForm() {
    let refreshed = false;
    function onAppended() {
      refreshed = true;
      return refresh();
    }
    push(<AppendForm cli={cli} date={date} vault={vault} checkVault={checkVault} onAppended={onAppended} />, () => {
      if (!refreshed) void refresh();
    });
  }

  const blank = !entry?.content.trim();
  const append = (
    <Action
      title="Append to Entry"
      icon={Icon.Plus}
      shortcut={Keyboard.Shortcut.Common.New}
      onAction={guarded("Append to Entry", openForm)}
    />
  );
  return (
    <Detail
      navigationTitle={date}
      markdown={entryMarkdown(date, entry)}
      actions={
        <ActionPanel>
          {blank && append}
          <Action
            title="Open in MemryNote"
            icon={Icon.AppWindow}
            onAction={guarded("Open in MemryNote", openInApp(cli, journalLink(date)).run)}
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
            onAction={() => {
              const today = localDate();
              if (date === today) void refresh();
              else setDate(today);
            }}
          />
          {entry && (
            <Action
              title="Copy as Markdown"
              icon={Icon.Clipboard}
              onAction={guarded("Copy as Markdown", () => Clipboard.copy(entry.content))}
              shortcut={{ modifiers: ["cmd", "shift"], key: "m" }}
            />
          )}
        </ActionPanel>
      }
    />
  );
}

function AppendForm({
  cli,
  date,
  vault,
  checkVault,
  onAppended,
}: {
  cli: Cli;
  date: string;
  vault: string;
  checkVault: () => Promise<void>;
  onAppended: () => Promise<unknown>;
}) {
  const { pop } = useNavigation();
  const submitted = useRef(false);
  const [saved, setSaved] = useState(false);
  const { handleSubmit, itemProps } = useForm<{ text: string }>({
    validation: { text: (value) => (value?.trim() ? undefined : "Enter text to add") },
    async onSubmit({ text }) {
      if (submitted.current) return false;
      submitted.current = true;
      try {
        await checkVault();
      } catch (error) {
        submitted.current = false;
        console.warn("Journal draft not saved", error);
        await showToast({
          style: Toast.Style.Failure,
          title: "Vault changed or unavailable. Entry not saved.",
          message: "Switch back to the original vault and submit again, or copy your text before going back.",
        });
        return false;
      }
      try {
        await appendToEntry(cli, vault, date, text);
      } catch (failure) {
        submitted.current = false;
        console.warn(`Could not add to the entry for ${date}`, failure);
        await showFailureToast(failure, { title: "Could not add to the entry" });
        return false;
      }

      setSaved(true);
      let message: string | undefined;
      try {
        // usePromise can resolve revalidate with an Error instead of rejecting.
        const result = await onAppended();
        if (result instanceof Error) throw result;
      } catch (error) {
        console.warn(`Journal saved for ${date}, refresh failed`, error);
        message = "Reopen Journal to see the saved entry.";
      }
      try {
        await Promise.resolve(pop());
      } catch (error) {
        console.warn(`Journal saved for ${date}, navigation failed`, error);
      }
      try {
        await showToast({ style: Toast.Style.Success, title: "Added to Journal", message });
      } catch (error) {
        console.warn(`Journal saved for ${date}, toast failed`, error);
      }
      return true;
    },
  });
  if (saved)
    return <Detail markdown={`## Added to Journal\n\nYour entry for ${date} was saved. Go back to the journal.`} />;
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
