import { createPortal } from 'react-dom'
import type { FootnoteHover } from './footnote-decorations'

export function FootnoteHoverCard({ hover }: { hover: FootnoteHover | null }) {
  if (!hover) return null
  return createPortal(
    <div
      role="tooltip"
      data-footnote-card=""
      className="pointer-events-none fixed z-50 flex max-w-[320px] gap-2 rounded-[8px] border border-border/40 bg-popover px-3 py-2 text-xs/[18px] shadow-[var(--shadow-dropdown)] animate-in fade-in-0 duration-150"
      style={{
        top: hover.anchor.top + 6,
        left: hover.anchor.left,
        color: 'var(--text-primary)'
      }}
    >
      <span className="shrink-0 font-semibold" style={{ color: 'var(--text-tertiary)' }}>
        {hover.number}
      </span>
      <span className="whitespace-pre-wrap break-words">{hover.text}</span>
    </div>,
    document.body
  )
}
