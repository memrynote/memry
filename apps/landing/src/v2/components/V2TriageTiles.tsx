import { useEffect, useRef, useState } from 'react'
import type { TriageTarget } from '../types'
import { BentoTile } from './V2Primitives'

type FolderSuggestion = {
  readonly id: 'recipes' | 'cooking' | 'travel'
  readonly icon: string
  readonly label: string
  readonly match: string
}

type TriagePreviewSpec = {
  readonly label: string
  readonly title: string
  readonly primaryChip: string
  readonly secondaryChip: {
    readonly text: string
    readonly tone: 'sky' | 'neutral'
    readonly dot: boolean
  }
}

type TriageOutcome =
  | { readonly kind: 'filed'; readonly targetLabel: string }
  | { readonly kind: 'archived' }

const FOLDER_SUGGESTIONS: readonly FolderSuggestion[] = [
  { id: 'recipes', icon: '📚', label: 'Recipes', match: 'Strong match' },
  { id: 'cooking', icon: '🍳', label: 'Weeknight cooking', match: 'Likely match' },
  { id: 'travel', icon: '✈️', label: 'Travel', match: 'Weak match' }
]

const TRIAGE_TARGETS: readonly TriageTarget[] = ['note', 'task', 'event', 'reminder']

const TRIAGE_PREVIEWS: Record<TriageTarget, TriagePreviewSpec> = {
  note: {
    label: 'Note',
    title: 'Alfama dinner spots',
    primaryChip: 'travel / Alfama dinner',
    secondaryChip: { text: '#lisbon', tone: 'sky', dot: false }
  },
  task: {
    label: 'Task',
    title: 'Book the sardine place in Alfama',
    primaryChip: 'Tomorrow',
    secondaryChip: { text: 'Lisbon', tone: 'sky', dot: true }
  },
  event: {
    label: 'Event',
    title: 'Dinner at the sardine place',
    primaryChip: 'Fri · 8:00 PM',
    secondaryChip: { text: 'Work calendar', tone: 'sky', dot: true }
  },
  reminder: {
    label: 'Reminder',
    title: 'Book the sardine place in Alfama',
    primaryChip: 'Tomorrow · 9:00 AM',
    secondaryChip: { text: 'Notify once', tone: 'neutral', dot: false }
  }
}

export function FolderSuggestionsTile() {
  const [selectedId, setSelectedId] = useState<FolderSuggestion['id']>('recipes')
  const [filedFolder, setFiledFolder] = useState<string | null>(null)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
      }
    }
  }, [])

  const handleSelectFolder = (folder: FolderSuggestion) => {
    setSelectedId(folder.id)
    setFiledFolder(folder.label)
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
    }
    timerRef.current = window.setTimeout(() => {
      setFiledFolder(null)
      timerRef.current = null
    }, 2400)
  }

  return (
    <BentoTile
      title="It knows where things go."
      description="Suggestions come from a model on your device and learn how you file."
    >
      <div className="v2-obj v2-font-ui flex flex-col overflow-hidden">
        <div className="flex flex-col gap-2 px-3 py-[14px]">
          <div className="flex items-center justify-between px-[2px] pb-[2px]">
            <span className="text-[11px] font-semibold leading-[14px] tracking-[0.06em] text-[var(--v2-ink-faint)]">
              FILE TO
            </span>
            <span className="flex items-center gap-1 text-[var(--v2-word-orange)]">
              <svg
                width="11"
                height="11"
                viewBox="0 0 24 24"
                aria-hidden="true"
                className="shrink-0"
              >
                <path
                  d="M12 2l2.2 6.8L21 11l-6.8 2.2L12 20l-2.2-6.8L3 11l6.8-2.2z"
                  fill="currentColor"
                />
              </svg>
              <span className="text-[11px] font-semibold leading-[14px]">AI</span>
            </span>
          </div>

          {FOLDER_SUGGESTIONS.map((folder) => {
            const isSelected = folder.id === selectedId
            return (
              <button
                key={folder.id}
                type="button"
                aria-pressed={isSelected}
                onClick={() => handleSelectFolder(folder)}
                className={`flex h-[40px] w-full shrink-0 cursor-pointer items-center gap-[9px] rounded-[9px] border px-[11px] text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                  isSelected
                    ? 'border-[color-mix(in_oklab,var(--v2-word-orange)_45%,transparent)] bg-[color-mix(in_oklab,var(--v2-word-orange)_12%,transparent)]'
                    : 'border-[var(--v2-rule)] bg-transparent hover:border-[var(--v2-rule-strong)] hover:bg-[color-mix(in_oklab,var(--v2-ink)_4%,transparent)]'
                }`}
              >
                <span aria-hidden="true" className="text-[14px] leading-[18px]">
                  {folder.icon}
                </span>
                <span className="min-w-0 flex-1 truncate text-[13px] font-medium leading-[16px] text-[var(--v2-ink)]">
                  {folder.label}
                </span>
                {isSelected && (
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    aria-hidden="true"
                    className="shrink-0 text-[var(--v2-word-orange)]"
                  >
                    <path
                      d="m5 12 5 5 9-10"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                    />
                  </svg>
                )}
                <span
                  className={`shrink-0 text-[11px] leading-[14px] ${
                    isSelected ? 'text-[var(--v2-word-orange)]' : 'text-[var(--v2-ink-faint)]'
                  }`}
                >
                  {folder.match}
                </span>
              </button>
            )
          })}

          <output className="flex items-center gap-[6px] px-[2px] pt-1">
            {filedFolder ? (
              <>
                <svg
                  width="11"
                  height="11"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  className="shrink-0 text-[var(--v2-word-orange)]"
                >
                  <path
                    d="m5 12 5 5 9-10"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                  />
                </svg>
                <span className="text-[11px] font-medium leading-[14px] text-[var(--v2-word-orange)]">
                  Filed to {filedFolder}
                </span>
              </>
            ) : (
              <>
                <svg
                  width="11"
                  height="11"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  className="shrink-0 text-[var(--v2-ink-faint)]"
                >
                  <rect
                    x="4"
                    y="11"
                    width="16"
                    height="10"
                    rx="2"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  />
                  <path
                    d="M8 11V7a4 4 0 0 1 8 0v4"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  />
                </svg>
                <span className="text-[11px] leading-[14px] text-[var(--v2-ink-faint)]">
                  Runs on this device
                </span>
              </>
            )}
          </output>
        </div>
      </div>
    </BentoTile>
  )
}

export function ConvertTargetTile() {
  const [target, setTarget] = useState<TriageTarget>('task')
  const [outcome, setOutcome] = useState<TriageOutcome | null>(null)
  const preview = TRIAGE_PREVIEWS[target]

  const handleTargetChange = (nextTarget: TriageTarget) => {
    setTarget(nextTarget)
    setOutcome(null)
  }

  return (
    <BentoTile
      title="Turn it into anything."
      description="One capture becomes a note, a task, an event or a reminder."
    >
      <div className="v2-obj v2-font-ui flex flex-col overflow-hidden">
        <div className="flex flex-col gap-3 px-3 pb-3 pt-[14px]">
          <fieldset
            aria-label="Choose capture conversion type"
            className="m-0 flex gap-[2px] rounded-[9px] border-0 bg-[color-mix(in_oklab,var(--v2-ink)_6%,transparent)] p-[3px]"
          >
            {TRIAGE_TARGETS.map((item) => {
              const isActive = item === target
              return (
                <button
                  key={item}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => handleTargetChange(item)}
                  className={`flex h-[30px] flex-1 cursor-pointer items-center justify-center rounded-[7px] text-[12px] leading-[16px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                    isActive
                      ? 'bg-[var(--v2-sheet)] font-semibold text-[var(--v2-word-orange)] shadow-[0_1px_2px_rgb(0_0_0/0.16)]'
                      : 'text-[var(--v2-ink-soft)] hover:text-[var(--v2-ink)]'
                  }`}
                >
                  {TRIAGE_PREVIEWS[item].label}
                </button>
              )
            })}
          </fieldset>

          <div className="flex flex-col gap-2 p-1">
            <p className="text-[14px] font-semibold leading-[18px] text-[var(--v2-ink)]">
              {preview.title}
            </p>
            <div className="flex flex-wrap gap-[6px]">
              <span className="flex h-[22px] items-center rounded-[6px] bg-[color-mix(in_oklab,var(--v2-word-orange)_16%,transparent)] px-2 text-[11px] leading-[14px] text-[var(--v2-word-orange)]">
                {preview.primaryChip}
              </span>
              <span
                className={`flex h-[22px] items-center gap-[5px] rounded-[6px] px-2 text-[11px] leading-[14px] ${
                  preview.secondaryChip.tone === 'sky'
                    ? 'bg-[color-mix(in_oklab,var(--v2-word-blue)_16%,transparent)] text-[var(--v2-word-blue)]'
                    : 'bg-[color-mix(in_oklab,var(--v2-ink)_8%,transparent)] text-[var(--v2-ink-soft)]'
                }`}
              >
                {preview.secondaryChip.dot && (
                  <span className="h-[6px] w-[6px] shrink-0 rounded-[2px] bg-[var(--v2-word-blue)]" />
                )}
                <span>{preview.secondaryChip.text}</span>
              </span>
            </div>
          </div>

          {outcome ? (
            <output className="flex h-[34px] items-center justify-between rounded-[8px] border border-[color-mix(in_oklab,var(--v2-word-orange)_45%,transparent)] bg-[color-mix(in_oklab,var(--v2-word-orange)_12%,transparent)] px-3">
              <span className="flex items-center gap-[6px] text-[12px] font-medium leading-[16px] text-[var(--v2-word-orange)]">
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  className="shrink-0"
                >
                  <path
                    d="m5 12 5 5 9-10"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                  />
                </svg>
                <span>
                  {outcome.kind === 'filed'
                    ? `Filed as ${outcome.targetLabel}`
                    : 'Archived from inbox'}
                </span>
              </span>
              <button
                type="button"
                onClick={() => setOutcome(null)}
                className="cursor-pointer text-[11px] font-semibold text-[var(--v2-ink)] underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
              >
                Reset
              </button>
            </output>
          ) : (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setOutcome({ kind: 'archived' })}
                className="flex h-[34px] flex-1 cursor-pointer items-center justify-center rounded-[8px] border border-[var(--v2-rule-strong)] text-[12px] leading-[16px] text-[var(--v2-ink)] transition-colors hover:bg-[color-mix(in_oklab,var(--v2-ink)_5%,transparent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
              >
                Archive
              </button>
              <button
                type="button"
                onClick={() => setOutcome({ kind: 'filed', targetLabel: preview.label })}
                className="flex h-[34px] flex-[1.4] cursor-pointer items-center justify-center gap-[6px] rounded-[8px] bg-[var(--v2-ink)] text-[12px] font-semibold leading-[16px] text-[var(--v2-paper)] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
              >
                <span>File</span>
                <span className="text-[11px] font-normal leading-[14px] opacity-60">⌘⏎</span>
              </button>
            </div>
          )}

          <p className="text-center text-[11px] leading-[14px] text-[var(--v2-ink-faint)]">
            ⌘⏎ file · 1-5 folder · Esc close
          </p>
        </div>
      </div>
    </BentoTile>
  )
}
