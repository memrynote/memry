import { MemryMark } from '@/v2/components/V2Primitives'
import type { MigrationStepVisual } from './types'

function FolderGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      <path
        d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2h8.5A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z"
        fill="#5AA0E8"
      />
    </svg>
  )
}

export function MigrationStepVisualCard({ visual }: { visual: MigrationStepVisual }) {
  if (visual.kind === 'vault-copy') {
    return (
      <div className="flex min-h-[184px] flex-col justify-between gap-2.5 rounded-[16px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] p-4 shadow-[var(--v2-obj-shadow)]">
        <div className="flex items-center gap-2.5">
          <span className="flex size-7.5 shrink-0 items-center justify-center rounded-[8px] bg-[var(--v2-badge-warm-bg)]">
            <MemryMark width={16} height={13} />
          </span>
          <span className="v2-font-ui text-[13px] font-bold leading-4 text-[var(--v2-ink)]">
            {visual.heading}
          </span>
        </div>
        <p className="v2-font-ui text-[11.5px] leading-4 text-[var(--v2-ink-soft)]">
          {visual.body}
        </p>
        <div className="flex gap-1.5 pt-1">
          <span className="v2-font-ui flex h-7 flex-1 items-center justify-center rounded-[7px] bg-[var(--v2-ink)] text-[11px] font-semibold text-[var(--v2-paper)]">
            {visual.primaryAction}
          </span>
          <span className="v2-font-ui flex h-7 flex-1 items-center justify-center rounded-[7px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] text-[11px] font-medium text-[var(--v2-ink)]">
            {visual.secondaryAction}
          </span>
        </div>
      </div>
    )
  }

  if (visual.kind === 'importer-drop') {
    return (
      <div className="flex min-h-[184px] flex-col justify-between gap-3 rounded-[16px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] p-4 shadow-[var(--v2-obj-shadow)]">
        <div className="flex items-center justify-between gap-2">
          <span className="v2-font-ui text-[12.5px] font-semibold text-[var(--v2-ink)]">
            {visual.sourceName}
          </span>
          <span className="v2-feature-badge" data-badge-tone="peach">
            {visual.formatLabel}
          </span>
        </div>
        <div className="flex items-center gap-2.5 rounded-[10px] border border-dashed border-[var(--v2-rule-strong)] bg-[var(--v2-surface-subtle)] px-3 py-2.5">
          <FolderGlyph />
          <span className="v2-font-mono min-w-0 flex-1 truncate text-[11.5px] text-[var(--v2-ink)]">
            {visual.filename}
          </span>
        </div>
        <div className="v2-font-ui flex items-center justify-between text-[11px] text-[var(--v2-word-green)]">
          <span>Settings → Import</span>
          <span className="font-medium">{visual.status}</span>
        </div>
      </div>
    )
  }

  if (visual.kind === 'markdown-preview') {
    return (
      <div className="flex min-h-[184px] flex-col gap-2.5 rounded-[16px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] p-4 shadow-[var(--v2-obj-shadow)]">
        <div className="flex items-center justify-between gap-2 border-b border-[var(--v2-rule)] pb-1.5">
          <span className="v2-font-ui truncate text-[11px] font-semibold text-[var(--v2-ink)]">
            {visual.filename}
          </span>
          <span className="v2-font-ui shrink-0 text-[10px] text-[var(--v2-ink-faint)]">
            {visual.badge}
          </span>
        </div>
        <div className="v2-font-mono flex flex-col text-[11.5px] leading-[18px] text-[var(--v2-ink-soft)]">
          <span className="text-[var(--v2-ink-faint)]">---</span>
          {visual.frontmatter.map((line) => (
            <span key={line} className="truncate">
              {line}
            </span>
          ))}
          <span className="text-[var(--v2-ink-faint)]">---</span>
          {visual.bodyLines.map((line) => (
            <span
              key={`${line.before}-${line.link ?? ''}-${line.after ?? ''}`}
              className="truncate"
            >
              {line.before}
              {line.link && (
                <span className="font-medium text-[var(--v2-badge-warm-accent)]">{line.link}</span>
              )}
              {line.after}
            </span>
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="flex min-h-[184px] flex-col justify-between gap-2.5 rounded-[16px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] p-4 shadow-[var(--v2-obj-shadow)]">
      <div className="flex items-center justify-between">
        <span className="v2-font-ui text-[14px] font-semibold text-[var(--v2-ink)]">Sync</span>
        <span className="v2-font-ui inline-flex h-5.5 items-center gap-1.5 rounded-full bg-[var(--v2-paper-sunk)] px-2.5 text-[11px] text-[var(--v2-ink-soft)]">
          <span className="size-1.5 rounded-full bg-[var(--v2-ink-faint)]" />
          {visual.statusLabel}
        </span>
      </div>
      <p className="v2-font-ui text-[12px] leading-[17px] text-[var(--v2-ink-soft)]">
        {visual.body}
      </p>
      <div className="flex flex-col gap-1.5 pt-1">
        <span className="v2-font-ui flex h-8 items-center justify-center rounded-[8px] bg-[var(--v2-ink)] text-[12px] font-medium text-[var(--v2-paper)]">
          {visual.ctaLabel}
        </span>
        <span className="v2-font-ui text-center text-[11px] text-[var(--v2-ink-faint)]">
          {visual.footnote}
        </span>
      </div>
    </div>
  )
}
