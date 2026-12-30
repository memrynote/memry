import { useState } from 'react'
import { BentoTile, ChapterHeading, RailChapter } from '@/v2/components/V2Primitives'
import {
  FOLDER_VIEW_ROWS,
  FOLDER_VIEW_ROWS_BY_BUDGET,
  SLASH_BLOCK_OPTIONS,
  VERSION_SNAPSHOTS,
  type FolderViewRow
} from './notes-data'

const STATUS_CYCLE: readonly {
  readonly label: FolderViewRow['status']
  readonly tone: FolderViewRow['statusTone']
}[] = [
  { label: 'Booked', tone: 'sage' },
  { label: 'Planning', tone: 'peach' },
  { label: 'Done', tone: 'lilac' }
]

function TypedPropertiesTile() {
  const [statusIdx, setStatusIdx] = useState(0)
  const activeStatus = STATUS_CYCLE[statusIdx] ?? STATUS_CYCLE[0]

  return (
    <BentoTile
      title="Typed properties."
      description="Text, number, date, checkbox, URL, status, select, multi-select, relation and project. Saved as YAML frontmatter."
    >
      <div className="v2-obj v2-font-ui flex flex-col overflow-hidden">
        <div className="flex flex-col px-4 pb-2.5 pt-3">
          <div className="flex h-8 items-center">
            <span className="flex w-[104px] shrink-0 items-center gap-2 text-[12.5px] text-[var(--v2-ink-soft)]">
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                aria-hidden="true"
                className="shrink-0"
              >
                <path
                  d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              Status
            </span>
            <button
              type="button"
              onClick={() => setStatusIdx((prev) => (prev + 1) % STATUS_CYCLE.length)}
              title="Click to cycle status"
              className="v2-feature-badge cursor-pointer transition-transform active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
              data-badge-tone={activeStatus.tone}
            >
              {activeStatus.label}
            </button>
          </div>

          <div className="flex h-8 items-center">
            <span className="flex w-[104px] shrink-0 items-center gap-2 text-[12.5px] text-[var(--v2-ink-soft)]">
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                aria-hidden="true"
                className="shrink-0"
              >
                <path
                  d="M4 5h16v15H4zM4 10h16M9 3v4M15 3v4"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              Date
            </span>
            <span className="text-[12.5px] text-[var(--v2-ink)]">Fri, Aug 7</span>
          </div>

          <div className="flex h-8 items-center">
            <span className="flex w-[104px] shrink-0 items-center gap-2 text-[12.5px] text-[var(--v2-ink-soft)]">
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                aria-hidden="true"
                className="shrink-0"
              >
                <path
                  d="M4 7h16M4 12h10M4 17h7"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              Budget
            </span>
            <span className="text-[12.5px] text-[var(--v2-ink)]">€ 640</span>
          </div>

          <div className="flex h-8 items-center">
            <span className="flex w-[104px] shrink-0 items-center gap-2 text-[12.5px] text-[var(--v2-ink-soft)]">
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                aria-hidden="true"
                className="shrink-0"
              >
                <path
                  d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              Project
            </span>
            <span
              className="v2-feature-badge inline-flex items-center gap-1.5"
              data-badge-tone="sky"
            >
              <span className="size-1.5 shrink-0 rounded-full bg-[var(--v2-word-blue)]" />
              Lisbon Weekend
            </span>
          </div>
        </div>

        <div className="v2-font-mono flex flex-col gap-0.5 border-t border-[var(--v2-rule)] bg-[var(--v2-surface-subtle)] px-4 pb-3.5 pt-3 text-[11px] leading-[17px]">
          <span className="text-[var(--v2-ink-faint)]">---</span>
          <span className="text-[var(--v2-ink)]">status: {activeStatus.label}</span>
          <span className="text-[var(--v2-ink)]">date: 2026-08-07</span>
          <span className="text-[var(--v2-ink)]">budget: 640</span>
          <span className="text-[var(--v2-ink)]">tags: [travel, lisbon]</span>
          <span className="text-[var(--v2-ink-faint)]">---</span>
        </div>
      </div>
    </BentoTile>
  )
}

type FolderLayout = 'table' | 'list' | 'gallery'

function FolderViewsTile() {
  const [layout, setLayout] = useState<FolderLayout>('table')
  const [sortBy, setSortBy] = useState<'date' | 'budget'>('date')
  const [onlyPlanned, setOnlyPlanned] = useState(false)

  const ordered = sortBy === 'date' ? FOLDER_VIEW_ROWS : FOLDER_VIEW_ROWS_BY_BUDGET
  const rows = ordered.filter((r) =>
    !onlyPlanned ? true : r.status === 'Booked' || r.status === 'Planning'
  )

  return (
    <BentoTile
      title="Folder views."
      description="Show a folder as a table, list or gallery. Sort, filter, group and add formula columns. The same view fits inside a note as a View block."
      titleMaxWidthClass="lg:max-w-[520px]"
    >
      <div className="v2-obj v2-font-ui flex flex-col overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--v2-rule)] px-3.5 py-3">
          <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[var(--v2-ink)]">
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              aria-hidden="true"
              className="shrink-0 text-[var(--v2-ink-soft)]"
            >
              <path
                d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            travel
          </span>

          <div
            role="tablist"
            aria-label="Folder layout"
            className="ms-1 flex gap-0.5 rounded-[8px] bg-[var(--v2-surface-muted)] p-0.5"
          >
            {(
              [
                { id: 'table', label: 'Table' },
                { id: 'list', label: 'List' },
                { id: 'gallery', label: 'Gallery' }
              ] as const
            ).map((tab) => {
              const active = layout === tab.id
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setLayout(tab.id)}
                  className={`h-6 cursor-pointer rounded-[6px] px-2.5 text-[11px] leading-3.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                    active
                      ? 'bg-[var(--v2-sheet)] font-medium text-[var(--v2-ink)] shadow-xs'
                      : 'text-[var(--v2-ink-soft)] hover:text-[var(--v2-ink)]'
                  }`}
                >
                  {tab.label}
                </button>
              )
            })}
          </div>

          <div className="ms-auto flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSortBy((prev) => (prev === 'date' ? 'budget' : 'date'))}
              className="h-[26px] cursor-pointer rounded-[7px] border border-[var(--v2-rule-strong)] px-2 text-[11px] text-[var(--v2-ink-soft)] transition-colors hover:text-[var(--v2-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
            >
              Sort: {sortBy === 'date' ? 'Date' : 'Budget'}
            </button>
            <button
              type="button"
              aria-pressed={onlyPlanned}
              onClick={() => setOnlyPlanned((prev) => !prev)}
              className={`h-[26px] cursor-pointer rounded-[7px] border px-2 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                onlyPlanned
                  ? 'border-[var(--v2-badge-warm-border)] bg-[var(--v2-badge-warm-bg)] text-[var(--v2-badge-warm-fg)]'
                  : 'border-[var(--v2-rule-strong)] text-[var(--v2-ink-soft)] hover:text-[var(--v2-ink)]'
              }`}
            >
              Filter: Status
            </button>
          </div>
        </div>

        {layout === 'table' && (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[490px] border-collapse text-start">
              <thead>
                <tr className="border-b border-[var(--v2-rule)] bg-[var(--v2-surface-subtle)] text-[11px] font-semibold text-[var(--v2-ink-soft)]">
                  <th className="h-[34px] px-3 text-start font-semibold">Name</th>
                  <th className="h-[34px] px-3 text-start font-semibold">Status</th>
                  <th className="h-[34px] px-3 text-start font-semibold">Date</th>
                  <th className="h-[34px] px-3 text-start font-semibold">Budget</th>
                  <th className="h-[34px] px-3 text-start font-semibold">
                    <span className="me-1 italic text-[var(--v2-word-orange)]">ƒ</span>
                    Per night
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--v2-rule)] text-[12.5px]">
                {rows.map((row) => (
                  <tr key={row.id} className="h-[38px]">
                    <td className="px-3 font-medium text-[var(--v2-ink)]">{row.name}</td>
                    <td className="px-3">
                      <span className="v2-feature-badge" data-badge-tone={row.statusTone}>
                        {row.status}
                      </span>
                    </td>
                    <td className="px-3 text-[var(--v2-ink)]">{row.dateLabel}</td>
                    <td className="px-3 text-[var(--v2-ink)] tabular-nums">€ {row.budget}</td>
                    <td className="v2-font-mono px-3 text-[12px] text-[var(--v2-ink)] tabular-nums">
                      {row.nights ? `€ ${Math.round(row.budget / row.nights)}` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {layout === 'list' && (
          <ul className="divide-y divide-[var(--v2-rule)]">
            {rows.map((row) => (
              <li key={row.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-[13px] font-medium text-[var(--v2-ink)]">
                    {row.name}
                  </p>
                  <p className="truncate text-[11.5px] text-[var(--v2-ink-soft)]">{row.summary}</p>
                </div>
                <div className="flex shrink-0 items-center gap-2.5">
                  <span className="v2-feature-badge" data-badge-tone={row.statusTone}>
                    {row.status}
                  </span>
                  <span className="v2-font-mono text-[11.5px] text-[var(--v2-ink-soft)]">
                    € {row.budget}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}

        {layout === 'gallery' && (
          <div className="grid grid-cols-1 gap-2.5 p-3.5 sm:grid-cols-2">
            {rows.map((row) => (
              <div
                key={row.id}
                className="flex flex-col gap-1.5 rounded-[12px] border border-[var(--v2-rule)] bg-[var(--v2-surface-subtle)] p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-medium text-[var(--v2-ink)]">{row.name}</span>
                  <span className="v2-feature-badge" data-badge-tone={row.statusTone}>
                    {row.status}
                  </span>
                </div>
                <p className="text-[11.5px] leading-4 text-[var(--v2-ink-soft)]">{row.summary}</p>
                <p className="v2-font-mono pt-1 text-[11px] text-[var(--v2-ink-faint)]">
                  {row.dateLabel} · € {row.budget}
                </p>
              </div>
            ))}
          </div>
        )}
      </div>
    </BentoTile>
  )
}

export function NotesPropertiesChapter() {
  return (
    <RailChapter id="notes-properties">
      <ChapterHeading line1="Give notes a shape." line2="List them anywhere." />
      <div className="grid w-full max-w-[1080px] grid-cols-1 gap-3 lg:grid-cols-[408fr_660fr]">
        <TypedPropertiesTile />
        <FolderViewsTile />
      </div>
    </RailChapter>
  )
}

function SlashMenuTile() {
  const [selectedId, setSelectedId] = useState<string>(SLASH_BLOCK_OPTIONS[0].id)
  const activeOption =
    SLASH_BLOCK_OPTIONS.find((item) => item.id === selectedId) ?? SLASH_BLOCK_OPTIONS[0]

  return (
    <BentoTile
      title="Type / for blocks."
      description="Tables, code with highlighting, math, Mermaid diagrams, whiteboards, images, PDFs, audio and video."
    >
      <div className="v2-obj v2-font-ui flex flex-col p-1.5">
        <div className="flex h-7 items-center px-2.5 text-[12.5px]">
          <span className="text-[var(--v2-ink)]">/</span>
          <span className="ms-1 text-[var(--v2-ink-faint)]">type to filter</span>
        </div>
        {SLASH_BLOCK_OPTIONS.map((item) => {
          const isActive = item.id === selectedId
          return (
            <button
              key={item.id}
              type="button"
              onMouseEnter={() => setSelectedId(item.id)}
              onClick={() => setSelectedId(item.id)}
              className={`flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-[7px] px-2.5 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                isActive
                  ? 'bg-[color-mix(in_oklab,var(--v2-word-orange)_16%,transparent)]'
                  : 'hover:bg-[color-mix(in_oklab,var(--v2-ink)_5%,transparent)]'
              }`}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                aria-hidden="true"
                className={`shrink-0 ${
                  isActive ? 'text-[var(--v2-word-orange)]' : 'text-[var(--v2-ink-soft)]'
                }`}
              >
                <path
                  d={item.iconPath}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-[var(--v2-ink)]">
                {item.label}
              </span>
              {item.tag && (
                <span className="shrink-0 text-[10.5px] text-[var(--v2-ink-faint)]">
                  {item.tag}
                </span>
              )}
            </button>
          )
        })}
        <p className="mt-1 border-t border-[var(--v2-rule)] px-2.5 pb-1 pt-2 text-[11px] leading-4 text-[var(--v2-ink-soft)]">
          {activeOption.preview}
        </p>
      </div>
    </BentoTile>
  )
}

function CheckboxesAreTasksTile() {
  const [checked, setChecked] = useState(false)

  return (
    <BentoTile
      title="Checkboxes are tasks."
      description="A new checkbox in a note becomes a real task in Tasks, linked back to the note."
    >
      <div className="v2-font-ui flex flex-col gap-2.5">
        <div className="v2-obj flex flex-col gap-1.5 px-4 py-3.5">
          <span className="text-[11px] leading-3.5 text-[var(--v2-ink-faint)]">Lisbon weekend</span>
          <button
            type="button"
            aria-pressed={checked}
            onClick={() => setChecked((prev) => !prev)}
            className="flex cursor-pointer items-center gap-2.5 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
          >
            <span
              className={`flex size-4 shrink-0 items-center justify-center rounded-[5px] border transition-colors ${
                checked
                  ? 'border-[var(--v2-green)] bg-[var(--v2-green)] text-white'
                  : 'border-[var(--v2-rule-strong)]'
              }`}
            >
              {checked && (
                <svg width="10" height="10" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    d="m5 12 5 5 9-10"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
            </span>
            <span
              className={`text-[13.5px] leading-[18px] ${
                checked ? 'text-[var(--v2-ink-faint)] line-through' : 'text-[var(--v2-ink)]'
              }`}
            >
              Ferry to Cacilhas, 10:00
            </span>
          </button>
        </div>

        <div className="flex justify-center text-[var(--v2-ink-faint)]">
          <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M12 5v14M6 13l6 6 6-6"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>

        <div className="v2-obj flex flex-col gap-1.5 px-4 py-3.5">
          <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--v2-ink-soft)]">
            TASKS · TODAY
          </span>
          <button
            type="button"
            aria-pressed={checked}
            onClick={() => setChecked((prev) => !prev)}
            className="flex cursor-pointer items-center gap-2.5 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
          >
            <span
              className={`flex size-4 shrink-0 items-center justify-center rounded-[5px] border transition-colors ${
                checked
                  ? 'border-[var(--v2-green)] bg-[var(--v2-green)] text-white'
                  : 'border-[var(--v2-rule-strong)]'
              }`}
            >
              {checked && (
                <svg width="10" height="10" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    d="m5 12 5 5 9-10"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
            </span>
            <span
              className={`text-[13.5px] leading-[18px] ${
                checked ? 'text-[var(--v2-ink-faint)] line-through' : 'text-[var(--v2-ink)]'
              }`}
            >
              Ferry to Cacilhas, 10:00
            </span>
          </button>
          <div className="flex items-center gap-1.5 ps-[26px] text-[11.5px] text-[var(--v2-word-orange)]">
            <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
              <path d="M6 3h9l4 4v14H6z" fill="none" stroke="currentColor" strokeWidth="2" />
            </svg>
            <span>Lisbon weekend</span>
          </div>
        </div>
      </div>
    </BentoTile>
  )
}

function VersionHistoryTile() {
  const [selectedId, setSelectedId] = useState<string>(VERSION_SNAPSHOTS[1].id)
  const [restoredId, setRestoredId] = useState<string | null>(null)
  const activeSnap = VERSION_SNAPSHOTS.find((s) => s.id === selectedId) ?? VERSION_SNAPSHOTS[1]

  return (
    <BentoTile
      title="Version history."
      description="Snapshots save as you write. Open an older version, read it, and restore it."
    >
      <div className="v2-obj v2-font-ui flex flex-col gap-0.5 p-2">
        {VERSION_SNAPSHOTS.map((snap) => {
          const isSelected = snap.id === selectedId
          return (
            <button
              key={snap.id}
              type="button"
              aria-label={`${snap.label} (${snap.words} words)`}
              aria-pressed={isSelected}
              onClick={() => {
                setSelectedId(snap.id)
                setRestoredId(null)
              }}
              className={`flex h-11 w-full cursor-pointer items-center gap-2.5 rounded-[9px] border px-3 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                isSelected
                  ? 'border-[var(--v2-badge-warm-border)] bg-[var(--v2-badge-warm-bg)]'
                  : 'border-transparent hover:bg-[color-mix(in_oklab,var(--v2-ink)_4%,transparent)]'
              }`}
            >
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                aria-hidden="true"
                className={`shrink-0 ${
                  isSelected ? 'text-[var(--v2-word-orange)]' : 'text-[var(--v2-ink-faint)]'
                }`}
              >
                <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2" />
                <path
                  d="M12 7v5l3 2"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
              </svg>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[12.5px] font-medium leading-4 text-[var(--v2-ink)]">
                  {snap.label}
                </p>
                <p className="truncate text-[10.5px] leading-3.5 text-[var(--v2-ink-faint)]">
                  Auto-saved · {snap.words} words
                </p>
              </div>
            </button>
          )
        })}

        <p className="px-2 pt-1.5 text-[11px] leading-4 text-[var(--v2-ink-soft)]">
          {restoredId === activeSnap.id
            ? `Restored snapshot from ${activeSnap.label}.`
            : activeSnap.excerpt}
        </p>

        <div className="flex gap-2 px-1 pb-0.5 pt-2">
          <button
            type="button"
            onClick={() => setRestoredId(null)}
            className="flex h-[34px] flex-1 cursor-pointer items-center justify-center rounded-[9px] border border-[var(--v2-rule-strong)] text-[12.5px] font-medium text-[var(--v2-ink)] transition-colors hover:bg-[color-mix(in_oklab,var(--v2-ink)_5%,transparent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
          >
            Preview
          </button>
          <button
            type="button"
            onClick={() => setRestoredId(activeSnap.id)}
            className="flex h-[34px] flex-1 cursor-pointer items-center justify-center rounded-[9px] bg-[var(--v2-ink)] text-[12.5px] font-medium text-[var(--v2-ground)] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
          >
            {restoredId === activeSnap.id ? 'Restored' : 'Restore'}
          </button>
        </div>
      </div>
    </BentoTile>
  )
}

export function NotesBlocksChapter() {
  return (
    <RailChapter id="notes-blocks">
      <ChapterHeading line1="More than text." line2="All of it built in." />
      <div className="grid w-full max-w-[1080px] grid-cols-1 gap-3 lg:grid-cols-3">
        <SlashMenuTile />
        <CheckboxesAreTasksTile />
        <VersionHistoryTile />
      </div>
    </RailChapter>
  )
}
