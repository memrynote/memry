import { Action, ActionPanel, Clipboard, Detail, Icon, Keyboard, List, open, showHUD } from "@raycast/api";
import { showFailureToast, usePromise } from "@raycast/utils";
import { useEffect, useMemo, useState } from "react";
import type { Cli } from "./cli/locate";
import { readiness } from "./cli/readiness";
import { ReadinessView } from "./cli/readiness-ui";
import { HIT_KINDS, hitKind } from "./model/search-hit";
import type { HitKind, SearchHit } from "./model/search-hit";
import { getNote, hitLink, LatestSearch, searchHits } from "./search";
import type { SearchType } from "./search";

const KIND: Record<HitKind, { label: string; plural: string; icon: Icon }> = {
  note: { label: "Note", plural: "Notes", icon: Icon.Document },
  journal: { label: "Journal", plural: "Journal", icon: Icon.Calendar },
  task: { label: "Task", plural: "Tasks", icon: Icon.CheckCircle },
  inbox: { label: "Inbox", plural: "Inbox", icon: Icon.Tray },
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
  if (!ready) return <List isLoading searchBarPlaceholder="Search MemryNote" />;
  if (ready.state !== "ready") return <ReadinessView readiness={ready} />;
  return <SearchList cli={ready.cli} />;
}

type Query = { text: string; type: SearchType };

function SearchList({ cli }: { cli: Cli }) {
  const [query, setQuery] = useState<Query>({ text: "", type: "all" });
  const [results, setResults] = useState<{ hits: SearchHit[]; searching: boolean }>({ hits: [], searching: false });
  const latest = useMemo(() => new LatestSearch(), []);
  useEffect(() => () => latest.cancel(), [latest]);

  function search(next: Query) {
    setQuery(next);
    if (!next.text.trim()) {
      latest.cancel();
      setResults({ hits: [], searching: false });
      return;
    }
    setResults((previous) => ({ ...previous, searching: true }));
    latest
      .run((signal) => searchHits(cli, next.text, next.type, signal))
      .then(
        (result) => {
          if (!result.stale) setResults({ hits: result.value, searching: false });
        },
        (failure: unknown) => {
          // The previous results stay on screen.
          setResults((previous) => ({ ...previous, searching: false }));
          void showFailureToast(failure, { title: "Could not search MemryNote" });
        },
      );
  }

  const blank = query.text.trim() === "";
  return (
    <List
      isLoading={results.searching}
      filtering={false}
      throttle
      onSearchTextChange={(text) => search({ ...query, text })}
      searchBarPlaceholder="Search MemryNote"
      searchBarAccessory={
        <List.Dropdown
          tooltip="Type"
          storeValue
          onChange={(value) => search({ ...query, type: hitKind(value) ?? "all" })}
        >
          <List.Dropdown.Item title="All" value="all" />
          {HIT_KINDS.map((kind) => (
            <List.Dropdown.Item key={kind} title={KIND[kind].plural} value={kind} icon={KIND[kind].icon} />
          ))}
        </List.Dropdown>
      }
    >
      <List.EmptyView icon={Icon.MagnifyingGlass} title={blank ? "Type to search MemryNote" : "No matches"} />
      {!blank &&
        results.hits.map((hit) => (
          <List.Item
            key={`${hit.kind}:${hit.id}`}
            icon={KIND[hit.kind].icon}
            title={hit.title || "Untitled"}
            subtitle={hit.snippet}
            accessories={[{ text: KIND[hit.kind].label }]}
            actions={<HitActions cli={cli} hit={hit} />}
          />
        ))}
    </List>
  );
}

function HitActions({ cli, hit }: { cli: Cli; hit: SearchHit }) {
  const hasBody = hit.kind === "note" || hit.kind === "journal";
  return (
    <ActionPanel>
      <OpenAction cli={cli} hit={hit} />
      {hasBody && (
        <Action.Push
          title="Show Preview"
          icon={Icon.Eye}
          shortcut={Keyboard.Shortcut.Common.ToggleQuickLook}
          target={<NotePreview cli={cli} hit={hit} />}
        />
      )}
      <Action
        title="Copy Link"
        icon={Icon.Link}
        shortcut={Keyboard.Shortcut.Common.Copy}
        onAction={() =>
          void attempt("Could not copy the link", async () => {
            await Clipboard.copy(await hitLink(hit, (id) => getNote(cli, id)));
            await showHUD("Copied Link");
          })
        }
      />
      {hasBody && <CopyMarkdownAction cli={cli} hit={hit} />}
    </ActionPanel>
  );
}

function OpenAction({ cli, hit }: { cli: Cli; hit: SearchHit }) {
  return (
    <Action
      title="Open in MemryNote"
      icon={Icon.AppWindow}
      // The app the CLI came from opens the link, not whichever build macOS picks for `memry://`.
      onAction={() =>
        void attempt("Could not open in MemryNote", async () =>
          open(await hitLink(hit, (id) => getNote(cli, id)), cli.app),
        )
      }
    />
  );
}

function CopyMarkdownAction({ cli, hit }: { cli: Cli; hit: SearchHit }) {
  return (
    <Action
      title="Copy as Markdown"
      icon={Icon.Clipboard}
      shortcut={{ modifiers: ["cmd", "shift"], key: "m" }}
      onAction={() =>
        void attempt("Could not copy the note", async () => {
          await Clipboard.copy((await getNote(cli, hit.id)).content);
          await showHUD("Copied as Markdown");
        })
      }
    />
  );
}

function NotePreview({ cli, hit }: { cli: Cli; hit: SearchHit }) {
  const { data: note, isLoading } = usePromise(getNote, [cli, hit.id], {
    onError: (failure) => void showFailureToast(failure, { title: "Could not load the note" }),
  });
  return (
    <Detail
      isLoading={isLoading}
      navigationTitle={note?.title || hit.title}
      markdown={note?.content ?? ""}
      actions={
        <ActionPanel>
          <OpenAction cli={cli} hit={hit} />
          <CopyMarkdownAction cli={cli} hit={hit} />
        </ActionPanel>
      }
    />
  );
}

async function attempt(title: string, action: () => Promise<void>): Promise<void> {
  try {
    await action();
  } catch (failure) {
    console.warn(title, failure);
    await showFailureToast(failure, { title });
  }
}
