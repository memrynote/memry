import { useState } from 'react'
import { FEATURE_MODULES } from '@/v2/data/landing-v2-data'
import type { BentoVisualSpec } from './types'

function FolderGlyph({ muted = false }: { muted?: boolean }) {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      <path
        d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2h8.5A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z"
        fill={muted ? 'var(--v2-ink-faint)' : '#5AA0E8'}
      />
    </svg>
  )
}

function FileGlyph() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      aria-hidden="true"
      className="shrink-0 text-[var(--v2-ink-faint)]"
    >
      <path d="M6 3h9l4 4v14H6z" />
      <path d="M14 3v5h5" />
    </svg>
  )
}

function ModuleTogglesVisual({
  subtitle,
  initialOff,
  footerNote
}: Extract<BentoVisualSpec, { kind: 'module-toggles' }>) {
  const [enabledMap, setEnabledMap] = useState<Record<string, boolean>>(() => {
    const offSet = new Set(initialOff ?? ['calendar', 'canvas'])
    const map: Record<string, boolean> = {}
    for (const mod of FEATURE_MODULES) {
      map[mod.id] = !offSet.has(mod.id)
    }
    return map
  })

  const toggle = (id: string) => {
    setEnabledMap((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  const enabledList = FEATURE_MODULES.filter((mod) => enabledMap[mod.id])
  const disabledLabels = FEATURE_MODULES.filter((mod) => !enabledMap[mod.id]).map((m) =>
    m.label.toLowerCase()
  )

  return (
    <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-[1fr_184px]">
      <div className="flex flex-col rounded-[14px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-4 pb-1.5 pt-3.5 shadow-[var(--v2-obj-shadow)]">
        <div className="v2-font-ui text-[13px] font-semibold leading-4 text-[var(--v2-ink)]">
          Features
        </div>
        <div className="v2-font-ui pb-2 pt-0.5 text-[11px] leading-3.5 text-[var(--v2-ink-faint)]">
          {subtitle}
        </div>
        {FEATURE_MODULES.map((mod) => {
          const on = enabledMap[mod.id]
          return (
            <button
              key={mod.id}
              type="button"
              role="switch"
              aria-checked={on}
              aria-label={`Toggle ${mod.label}`}
              onClick={() => toggle(mod.id)}
              className="flex h-11 cursor-pointer items-center gap-2.5 border-t border-[var(--v2-rule)] px-1 text-start transition-colors hover:bg-[color-mix(in_oklab,var(--v2-ink)_3%,transparent)] focus-visible:rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span
                  className={`v2-font-ui text-[13px] font-medium leading-4 ${
                    on ? 'text-[var(--v2-ink)]' : 'text-[var(--v2-ink-faint)]'
                  }`}
                >
                  {mod.label}
                </span>
                <span className="v2-font-ui truncate text-[11px] leading-3.5 text-[var(--v2-ink-faint)]">
                  {mod.description}
                </span>
              </span>
              <span
                className={`flex h-[19px] w-8 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                  on
                    ? 'justify-end bg-[var(--v2-accent)]'
                    : 'justify-start bg-[var(--v2-rule-strong)]'
                }`}
              >
                <span className="size-[15px] rounded-full bg-white shadow-sm" />
              </span>
            </button>
          )
        })}
      </div>

      <div className="flex flex-col rounded-[14px] border border-[var(--v2-rule)] bg-[var(--v2-surface-subtle)] px-2.5 py-3">
        <div className="v2-font-ui px-2 pb-1.5 text-[11px] leading-3.5 text-[var(--v2-ink-faint)]">
          Your sidebar
        </div>
        <div className="v2-font-ui flex h-7 items-center gap-2 px-2 text-[12px] text-[var(--v2-ink)]">
          <span className="size-1.5 rounded-full bg-[var(--v2-accent)]" />
          <span>Home</span>
        </div>
        {enabledList.map((mod) => (
          <div
            key={mod.id}
            className="v2-font-ui flex h-7 items-center gap-2 px-2 text-[12px] text-[var(--v2-ink)]"
          >
            <span className="size-1.5 rounded-full bg-[var(--v2-ink-soft)]" />
            <span>{mod.label}</span>
          </div>
        ))}
        <p className="v2-font-ui mt-auto px-2 pt-3 text-[11px] leading-4 text-[var(--v2-ink-faint)]">
          {disabledLabels.length > 0
            ? `No ${disabledLabels.slice(0, 2).join(', no ')}, no empty space.`
            : footerNote}
        </p>
      </div>
    </div>
  )
}

function ProjectHubVisual({
  projectName,
  accentColor,
  progressPercent,
  progressLabel,
  items
}: Extract<BentoVisualSpec, { kind: 'project-hub' }>) {
  return (
    <div className="flex flex-col overflow-hidden rounded-[16px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-4 pb-3 pt-3.5 shadow-[var(--v2-obj-shadow)]">
      <div className="flex items-center gap-2">
        <span
          className="size-2.5 shrink-0 rounded-[3px]"
          style={{ backgroundColor: accentColor }}
          aria-hidden="true"
        />
        <span className="v2-font-ui text-[14px] font-semibold leading-4.5 text-[var(--v2-ink)]">
          {projectName}
        </span>
      </div>

      <div className="mt-2.5 flex flex-col gap-1">
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--v2-paper-sunk)]">
          <div
            className="h-full rounded-full bg-[var(--v2-accent)]"
            style={{ width: `${progressPercent}%` }}
          />
        </div>
        <span className="v2-font-ui text-[11px] leading-3.5 text-[var(--v2-ink-faint)]">
          {progressLabel}
        </span>
      </div>

      <div className="v2-font-ui mt-2.5 flex gap-3 border-b border-[var(--v2-rule)] text-[11px]">
        <span className="border-b-2 border-[var(--v2-accent)] pb-1.5 font-semibold text-[var(--v2-ink)]">
          Overview
        </span>
        <span className="pb-1.5 text-[var(--v2-ink-faint)]">Tasks</span>
        <span className="pb-1.5 text-[var(--v2-ink-faint)]">Notes</span>
        <span className="pb-1.5 text-[var(--v2-ink-faint)]">Files</span>
        <span className="pb-1.5 text-[var(--v2-ink-faint)]">Events</span>
      </div>

      <div className="mt-1.5 flex flex-col">
        {items.map((item) => {
          const dotColor =
            item.icon === 'task'
              ? '#F59E0B'
              : item.icon === 'note'
                ? '#4DB6A5'
                : item.icon === 'event'
                  ? '#4AA3C7'
                  : '#DC2626'
          return (
            <div key={item.label} className="v2-font-ui flex h-7 items-center gap-2 text-[12px]">
              <span
                className="size-2 shrink-0 rounded-full"
                style={{ backgroundColor: dotColor }}
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1 truncate text-[var(--v2-ink)]">{item.label}</span>
              <span className="shrink-0 text-[11px] text-[var(--v2-ink-faint)]">{item.meta}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function CipherSyncVisual({
  leftDevice,
  rightDevice,
  cipherSample,
  caption,
  contrastTag
}: Extract<BentoVisualSpec, { kind: 'cipher-sync' }>) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <div className="v2-font-ui inline-flex h-8.5 items-center gap-1.5 rounded-[9px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-2.5 text-[12px] font-semibold text-[var(--v2-ink)] shadow-[var(--v2-obj-shadow)]">
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            aria-hidden="true"
            className="text-[var(--v2-badge-warm-accent)]"
          >
            <rect x="4" y="5" width="16" height="11" rx="1.5" />
            <path d="M2 19h20" />
          </svg>
          <span>{leftDevice}</span>
        </div>
        <span className="h-px flex-1 border-t border-dashed border-[var(--v2-rule-strong)]" />
        <div className="v2-font-ui inline-flex h-8.5 items-center gap-1.5 rounded-[9px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-2.5 text-[12px] font-semibold text-[var(--v2-ink)] shadow-[var(--v2-obj-shadow)]">
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            aria-hidden="true"
            className="text-[var(--v2-badge-warm-accent)]"
          >
            <rect x="7" y="3" width="10" height="18" rx="2" />
          </svg>
          <span>{rightDevice}</span>
        </div>
      </div>

      <div className="flex flex-col gap-1.5 rounded-[12px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] p-3 shadow-[var(--v2-obj-shadow)]">
        <div className="flex items-center justify-between gap-2">
          <span className="v2-font-ui inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--v2-word-blue)]">
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <rect x="4" y="11" width="16" height="10" rx="2" />
              <path d="M8 11V7a4 4 0 0 1 8 0v4" />
            </svg>
            What the server sees
          </span>
          <span className="v2-feature-badge" data-badge-tone="sky">
            {contrastTag}
          </span>
        </div>
        <p className="v2-font-mono break-all text-[11px] leading-4 text-[var(--v2-ink-soft)]">
          {cipherSample}
        </p>
      </div>

      <p className="v2-font-ui text-center text-[11px] leading-3.5 text-[var(--v2-ink-faint)]">
        {caption}
      </p>
    </div>
  )
}

function PlatformsSourceVisual({
  badgeNote,
  highlightOs,
  licenseNote
}: Extract<BentoVisualSpec, { kind: 'platforms-source' }>) {
  const rows = [
    { name: 'macOS', pkg: '.dmg · brew', highlight: highlightOs === 'all' },
    { name: 'Windows', pkg: '.exe · installer', highlight: true },
    { name: 'Linux', pkg: '.AppImage · .deb', highlight: true }
  ]

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_210px]">
      <div className="flex flex-col overflow-hidden rounded-[16px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] shadow-[var(--v2-obj-shadow)]">
        <div className="v2-font-ui flex h-9 items-center justify-between px-3.5">
          <span className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--v2-ink-faint)]">
            Downloads
          </span>
          <span className="text-[11px] font-medium text-[var(--v2-word-green)]">{badgeNote}</span>
        </div>
        {rows.map((row) => (
          <div
            key={row.name}
            className="flex h-11 items-center gap-3 border-t border-[var(--v2-rule)] px-3.5"
          >
            <span
              className={`size-2 rounded-full ${
                row.highlight ? 'bg-[var(--v2-green)]' : 'bg-[var(--v2-ink-faint)]'
              }`}
              aria-hidden="true"
            />
            <span className="v2-font-ui flex-1 text-[13px] font-semibold text-[var(--v2-ink)]">
              {row.name}
            </span>
            <span className="v2-font-mono text-[11px] text-[var(--v2-ink-faint)]">{row.pkg}</span>
          </div>
        ))}
      </div>

      <div className="flex flex-col justify-between gap-4 rounded-[16px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] p-4 shadow-[var(--v2-obj-shadow)]">
        <div className="flex flex-col gap-1.5">
          <span className="v2-font-ui text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--v2-ink-faint)]">
            Source
          </span>
          <span className="v2-font-mono text-[12.5px] font-medium text-[var(--v2-ink)]">
            memrynote/memry
          </span>
          <span className="v2-font-ui text-[11.5px] leading-4 text-[var(--v2-ink-soft)]">
            Local-first core, auditable crypto, plain .md files.
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span className="v2-feature-badge" data-badge-tone="sage">
            AGPL-3.0
          </span>
          <span className="v2-font-ui text-[11px] text-[var(--v2-ink-faint)]">{licenseNote}</span>
        </div>
      </div>
    </div>
  )
}

function MarkdownFinderVisual({
  vaultName,
  contrastBadge,
  entries
}: Extract<BentoVisualSpec, { kind: 'markdown-finder' }>) {
  return (
    <div className="flex flex-col overflow-hidden rounded-[14px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] shadow-[var(--v2-obj-shadow)]">
      <div className="flex h-8.5 items-center justify-between border-b border-[var(--v2-rule)] px-3">
        <div className="flex items-center gap-1.5">
          <span className="size-2 rounded-full bg-[var(--v2-rule-strong)]" />
          <span className="size-2 rounded-full bg-[var(--v2-rule-strong)]" />
          <span className="size-2 rounded-full bg-[var(--v2-rule-strong)]" />
        </div>
        <div className="v2-font-ui flex items-center gap-1.5 text-[11px] font-medium text-[var(--v2-ink-soft)]">
          <FolderGlyph />
          <span>{vaultName}</span>
        </div>
        <span className="v2-feature-badge hidden sm:inline-flex" data-badge-tone="sky">
          {contrastBadge}
        </span>
      </div>
      <div className="flex flex-col p-1.5">
        {entries.map((entry) => (
          <div
            key={entry.name}
            className={`v2-font-ui flex h-8 items-center gap-2 rounded-[7px] pe-2.5 text-[12.5px] ${
              entry.indent ? 'ps-7' : 'ps-2.5'
            } ${
              entry.active
                ? 'bg-[color-mix(in_oklab,var(--v2-word-blue)_14%,transparent)] font-semibold text-[var(--v2-ink)]'
                : 'font-medium text-[var(--v2-ink)]'
            }`}
          >
            {entry.isFolder ? <FolderGlyph muted={entry.muted} /> : <FileGlyph />}
            <span className="min-w-0 flex-1 truncate">{entry.name}</span>
            <span className="shrink-0 text-[11px] font-normal text-[var(--v2-ink-faint)]">
              {entry.meta}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

function JournalDayContextVisual({
  dateLabel,
  filename,
  entrySnippet,
  tasks,
  eventLabel
}: Extract<BentoVisualSpec, { kind: 'journal-day-context' }>) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1.25fr_1fr]">
      <div className="flex flex-col gap-2.5 rounded-[14px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] p-4 shadow-[var(--v2-obj-shadow)]">
        <div className="flex items-center justify-between gap-2 border-b border-[var(--v2-rule)] pb-2">
          <span className="v2-font-ui text-[13px] font-semibold text-[var(--v2-ink)]">
            {dateLabel}
          </span>
          <span className="v2-font-mono text-[10.5px] text-[var(--v2-ink-faint)]">{filename}</span>
        </div>
        <p className="v2-font-ui text-[12.5px] leading-[1.55] text-[var(--v2-ink-soft)]">
          {entrySnippet}
        </p>
      </div>

      <div className="flex flex-col justify-between gap-2.5 rounded-[14px] border border-[var(--v2-rule)] bg-[var(--v2-surface-subtle)] p-3.5">
        <div className="flex flex-col gap-1.5">
          <span className="v2-font-ui text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[var(--v2-ink-faint)]">
            Day context
          </span>
          {tasks.map((task) => (
            <div
              key={task.label}
              className="v2-font-ui flex items-center gap-2 text-[12px] text-[var(--v2-ink)]"
            >
              <span
                className={`size-3 shrink-0 rounded-full border ${
                  task.done
                    ? 'border-[var(--v2-green)] bg-[var(--v2-green)]'
                    : 'border-[var(--v2-rule-strong)]'
                }`}
                aria-hidden="true"
              />
              <span className={task.done ? 'text-[var(--v2-ink-faint)] line-through' : ''}>
                {task.label}
              </span>
            </div>
          ))}
        </div>
        <div className="v2-font-ui rounded-[8px] bg-[color-mix(in_oklab,var(--v2-word-blue)_12%,transparent)] px-2.5 py-1.5 text-[11.5px] font-medium text-[var(--v2-word-blue)]">
          {eventLabel}
        </div>
      </div>
    </div>
  )
}

function CanvasWorkspaceVisual({
  boardFile,
  noteCardTitle,
  noteCardBody,
  taskCardTitle,
  taskItems,
  eventBadge
}: Extract<BentoVisualSpec, { kind: 'canvas-workspace' }>) {
  return (
    <div className="relative overflow-hidden rounded-[16px] border border-[var(--v2-rule)] bg-[var(--v2-surface-subtle)] p-4 shadow-[var(--v2-obj-shadow)]">
      <div className="mb-3 flex items-center justify-between gap-2">
        <span className="v2-font-mono text-[11px] text-[var(--v2-ink-soft)]">{boardFile}</span>
        <span className="v2-feature-badge" data-badge-tone="lilac">
          Live cards · plain file
        </span>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="rounded-[12px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] p-3 shadow-sm">
          <span className="v2-feature-badge mb-1.5" data-badge-tone="mint">
            Live Note
          </span>
          <p className="v2-font-ui text-[13px] font-semibold text-[var(--v2-ink)]">
            {noteCardTitle}
          </p>
          <p className="v2-font-ui mt-1 text-[11.5px] leading-4 text-[var(--v2-ink-soft)]">
            {noteCardBody}
          </p>
        </div>
        <div className="flex flex-col justify-between gap-2 rounded-[12px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] p-3 shadow-sm">
          <div>
            <span className="v2-feature-badge mb-1.5" data-badge-tone="peach">
              Live Tasks
            </span>
            <p className="v2-font-ui text-[13px] font-semibold text-[var(--v2-ink)]">
              {taskCardTitle}
            </p>
            <ul className="v2-font-ui mt-1 space-y-1 text-[11.5px] text-[var(--v2-ink-soft)]">
              {taskItems.map((item) => (
                <li key={item} className="flex items-center gap-1.5">
                  <span className="size-1.5 rounded-full bg-[var(--v2-accent)]" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>
          <span className="v2-font-ui rounded-md bg-[color-mix(in_oklab,var(--v2-word-blue)_12%,transparent)] px-2 py-1 text-[11px] font-medium text-[var(--v2-word-blue)]">
            {eventBadge}
          </span>
        </div>
      </div>
    </div>
  )
}

function DocumentVsOutlinerVisual({
  docTitle,
  tags,
  paragraphs,
  backlinks,
  contrastCaption
}: Extract<BentoVisualSpec, { kind: 'document-vs-outliner' }>) {
  return (
    <div className="flex flex-col gap-3 rounded-[16px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] p-4 shadow-[var(--v2-obj-shadow)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--v2-rule)] pb-2.5">
        <span className="v2-font-ui text-[13.5px] font-semibold text-[var(--v2-ink)]">
          {docTitle}
        </span>
        <div className="flex flex-wrap gap-1.5">
          {tags.map((tag) => (
            <span key={tag} className="v2-feature-badge" data-badge-tone="stone">
              {tag}
            </span>
          ))}
        </div>
      </div>
      <div className="v2-font-ui space-y-2 text-[12.5px] leading-[1.55] text-[var(--v2-ink-soft)]">
        {paragraphs.map((p) => (
          <p key={p}>{p}</p>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--v2-rule)] pt-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="v2-font-ui text-[11px] text-[var(--v2-ink-faint)]">Backlinks:</span>
          {backlinks.map((link) => (
            <span
              key={link}
              className="v2-font-mono rounded-md bg-[var(--v2-paper-sunk)] px-1.5 py-0.5 text-[10.5px] text-[var(--v2-badge-warm-accent)]"
            >
              {link}
            </span>
          ))}
        </div>
        <span className="v2-font-ui text-[11px] text-[var(--v2-ink-faint)]">{contrastCaption}</span>
      </div>
    </div>
  )
}

function CaptureInboxVisual({
  items,
  footer
}: Extract<BentoVisualSpec, { kind: 'capture-inbox' }>) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col overflow-hidden rounded-[14px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] shadow-[var(--v2-obj-shadow)]">
        {items.map((item, idx) => {
          const tone =
            item.kind === 'clip'
              ? 'sky'
              : item.kind === 'pdf'
                ? 'rose'
                : item.kind === 'voice'
                  ? 'lilac'
                  : 'sage'
          return (
            <div
              key={item.title}
              className={`flex items-center justify-between gap-3 px-3.5 py-2.5 ${
                idx > 0 ? 'border-t border-[var(--v2-rule)]' : ''
              }`}
            >
              <div className="min-w-0">
                <p className="v2-font-ui truncate text-[12.5px] font-semibold text-[var(--v2-ink)]">
                  {item.title}
                </p>
                <p className="v2-font-ui truncate text-[11px] text-[var(--v2-ink-faint)]">
                  {item.detail}
                </p>
              </div>
              <span className="v2-feature-badge shrink-0" data-badge-tone={tone}>
                {item.badge}
              </span>
            </div>
          )
        })}
      </div>
      <p className="v2-font-ui text-center text-[11px] text-[var(--v2-ink-faint)]">{footer}</p>
    </div>
  )
}

function LocalVaultZeroCapVisual({
  vaultPath,
  metricValue,
  metricLabel,
  crossedOut
}: Extract<BentoVisualSpec, { kind: 'local-vault-zero-cap' }>) {
  return (
    <div className="flex flex-col gap-3 rounded-[14px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] p-4 shadow-[var(--v2-obj-shadow)]">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[28px] font-semibold leading-none tracking-[-0.04em] text-[var(--v2-ink)]">
          {metricValue}
        </span>
        <span className="v2-font-ui text-[12px] text-[var(--v2-ink-soft)]">{metricLabel}</span>
      </div>
      <div className="flex h-10 items-center gap-2 rounded-[9px] border-[1.5px] border-[var(--v2-green)] px-3">
        <FolderGlyph />
        <span className="v2-font-mono min-w-0 flex-1 truncate text-[12px] text-[var(--v2-ink)]">
          {vaultPath}
        </span>
        <span className="flex size-4.5 shrink-0 items-center justify-center rounded-full bg-[var(--v2-green)] text-white">
          <svg
            width="10"
            height="10"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="3.5"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="m5 12 5 5 9-10" />
          </svg>
        </span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {crossedOut.map((item) => (
          <span
            key={item}
            className="v2-feature-badge line-through opacity-80"
            data-badge-tone="sage"
          >
            {item}
          </span>
        ))}
      </div>
    </div>
  )
}

export function AlternativeBentoVisual({ visual }: { visual: BentoVisualSpec }) {
  switch (visual.kind) {
    case 'module-toggles':
      return <ModuleTogglesVisual {...visual} />
    case 'project-hub':
      return <ProjectHubVisual {...visual} />
    case 'cipher-sync':
      return <CipherSyncVisual {...visual} />
    case 'platforms-source':
      return <PlatformsSourceVisual {...visual} />
    case 'markdown-finder':
      return <MarkdownFinderVisual {...visual} />
    case 'journal-day-context':
      return <JournalDayContextVisual {...visual} />
    case 'canvas-workspace':
      return <CanvasWorkspaceVisual {...visual} />
    case 'document-vs-outliner':
      return <DocumentVsOutlinerVisual {...visual} />
    case 'capture-inbox':
      return <CaptureInboxVisual {...visual} />
    case 'local-vault-zero-cap':
    default:
      return <LocalVaultZeroCapVisual {...visual} />
  }
}
