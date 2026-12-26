import {
  Action,
  ActionPanel,
  Alert,
  Clipboard,
  confirmAlert,
  Detail,
  Icon,
  Keyboard,
  List,
  open,
  showHUD,
  showToast,
  Toast,
} from "@raycast/api";
import { showFailureToast, useCachedPromise, usePromise } from "@raycast/utils";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Cli } from "./cli/locate";
import { readiness } from "./cli/readiness";
import { performAction, ReadinessView } from "./cli/readiness-ui";
import { listWrite } from "./list-write";
import { HIT_KINDS, hitKind } from "./model/search-hit";
import type { HitKind, SearchHit } from "./model/search-hit";
import { NoteActions } from "./note-actions";
import { deleteNote, recentNotes } from "./notes";
import {
  getNote,
  hitLink,
  LatestSearch,
  MAX_QUERY_CHARS,
  queryTooLong,
  refreshAfterWrite,
  searchHits,
  writeThenRefresh,
} from "./search";
import type { Query, Reload } from "./search";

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

const without = (id: string) => (hits: SearchHit[]) => hits.filter((hit) => hit.id !== id);

function SearchList({ cli }: { cli: Cli }) {
  const [query, setQuery] = useState<Query>({ text: "", type: "all" });
  /** The query typed now, for a refresh that runs after a write the user kept typing through. */
  const current = useRef(query);
  const [results, setResults] = useState<{ hits: SearchHit[]; searching: boolean }>({ hits: [], searching: false });
  const latest = useMemo(() => new LatestSearch(), []);
  useEffect(() => () => latest.cancel(), [latest]);
  const recent = useCachedPromise(recentNotes, [cli], {
    failureToastOptions: { title: "Could not load the recent notes" },
  });

  function search(next: Query) {
    current.current = next;
    setQuery(next);
    // The CLI refuses longer text; running it would leave the previous hits on screen.
    if (!next.text.trim() || queryTooLong(next.text)) {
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
  const tooLong = queryTooLong(query.text);
  const reload: Reload = { recent: () => recent.revalidate(), search };
  const refresh = () => refreshAfterWrite(current.current, reload);

  /** Removes the row from both lists at once, deletes after the destructive confirmation, then reloads; Cancel runs nothing. */
  const deleteHit = (hit: SearchHit) =>
    void (async () => {
      const change = without(hit.id);
      try {
        const result = await listWrite(
          () => deleteNote(cli, hit.id),
          (update) => {
            setResults((previous) => ({ ...previous, hits: change(previous.hits) }));
            const removed = recent.mutate(update, {
              optimisticUpdate: (rows) => rows && change(rows),
              shouldRevalidateAfter: false,
            });
            return writeThenRefresh(removed, () => current.current, reload);
          },
          () =>
            confirmAlert({
              title: "Delete Note?",
              message: `"${hit.title || "Untitled"}" will be deleted.`,
              icon: Icon.Trash,
              primaryAction: { title: "Delete", style: Alert.ActionStyle.Destructive },
            }),
        );
        if (result.ran) await showToast({ style: Toast.Style.Success, title: "Deleted note", message: hit.title });
      } catch (failure) {
        console.warn(`Could not delete note ${hit.id}`, failure);
        await showFailureToast(failure, { title: "Could not delete the note" });
      }
    })();

  const row = (hit: SearchHit) => (
    <List.Item
      key={`${hit.kind}:${hit.id}`}
      icon={KIND[hit.kind].icon}
      title={hit.title || "Untitled"}
      subtitle={hit.snippet}
      accessories={[{ text: KIND[hit.kind].label }]}
      actions={<HitActions cli={cli} hit={hit} onChanged={refresh} onDelete={() => deleteHit(hit)} />}
    />
  );
  return (
    <List
      isLoading={results.searching || (blank && recent.isLoading)}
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
      <List.EmptyView
        icon={tooLong ? Icon.Warning : Icon.MagnifyingGlass}
        title={
          tooLong
            ? `Search text must be ${MAX_QUERY_CHARS} characters or fewer`
            : blank
              ? "Type to search MemryNote"
              : "No matches"
        }
      />
      {blank ? <List.Section title="Recent Notes">{(recent.data ?? []).map(row)}</List.Section> : results.hits.map(row)}
    </List>
  );
}

function HitActions({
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
          void performAction({
            title: "Copy Link",
            run: async () => {
              await Clipboard.copy(await hitLink(hit, (id) => getNote(cli, id)));
              await showHUD("Copied Link");
            },
          })
        }
      />
      {hasBody && <CopyMarkdownAction cli={cli} hit={hit} />}
      {hit.kind === "note" && <NoteActions cli={cli} hit={hit} onChanged={onChanged} onDelete={onDelete} />}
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
        void performAction({
          title: "Open in MemryNote",
          run: async () => open(await hitLink(hit, (id) => getNote(cli, id)), cli.app),
        })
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
        void performAction({
          title: "Copy as Markdown",
          run: async () => {
            await Clipboard.copy((await getNote(cli, hit.id)).content);
            await showHUD("Copied as Markdown");
          },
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
