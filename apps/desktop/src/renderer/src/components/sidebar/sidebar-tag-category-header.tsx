import * as React from 'react'
import { ChevronDown, ChevronRight } from '@/lib/icons'
import {
  handleInlineRenameBlur,
  isF2RenameEvent,
  stopInlineRenameKeyPropagation
} from '@/lib/inline-rename-focus'
import { useT } from '@memry/i18n/renderer'

interface SidebarTagCategoryHeaderProps {
  name: string
  isExpanded: boolean
  canRename: boolean
  onToggle: () => void
  onRename: (name: string) => Promise<void> | void
}

export function SidebarTagCategoryHeader({
  name,
  isExpanded,
  canRename,
  onToggle,
  onRename
}: SidebarTagCategoryHeaderProps): React.JSX.Element {
  const { t } = useT('common')
  const { t: tNotes } = useT('notes')
  const [isRenaming, setIsRenaming] = React.useState(false)
  const [renameValue, setRenameValue] = React.useState('')
  const submittingRef = React.useRef(false)
  const buttonRef = React.useRef<HTMLButtonElement>(null)

  const renameInputRef = React.useCallback((el: HTMLInputElement | null) => {
    if (!el) return
    requestAnimationFrame(() => {
      el.focus()
      el.select()
    })
  }, [])

  const startRename = React.useCallback(() => {
    if (!canRename) return
    submittingRef.current = false
    setRenameValue(name)
    setIsRenaming(true)
  }, [canRename, name])

  const cancelRename = React.useCallback(() => {
    submittingRef.current = true
    setIsRenaming(false)
    setRenameValue('')
    requestAnimationFrame(() => {
      buttonRef.current?.focus()
    })
  }, [])

  const commitRename = React.useCallback(async () => {
    if (submittingRef.current) return
    submittingRef.current = true
    const trimmed = renameValue.trim()
    setIsRenaming(false)
    setRenameValue('')
    if (!trimmed || trimmed === name) return
    await onRename(trimmed)
  }, [name, onRename, renameValue])

  const chevron = isExpanded ? (
    <ChevronDown className="size-2.5 shrink-0" />
  ) : (
    <ChevronRight className="size-2.5 shrink-0 rtl:rotate-180" />
  )

  if (isRenaming) {
    return (
      <div className="flex items-center gap-1 px-2 py-0.5 text-sidebar-section-heading">
        {chevron}
        <input
          ref={renameInputRef}
          type="text"
          aria-label={tNotes('tree.actions.rename')}
          value={renameValue}
          onChange={(e) => setRenameValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              void commitRename()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              cancelRename()
            }
            stopInlineRenameKeyPropagation(e)
          }}
          onBlur={(e) => handleInlineRenameBlur(e, () => void commitRename())}
          onClick={(e) => e.stopPropagation()}
          className="flex-1 min-w-0 h-5 px-1 text-[11px] font-medium bg-background text-foreground border border-input rounded focus:outline-none"
        />
      </div>
    )
  }

  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={onToggle}
      onKeyDown={(e) => {
        if (!canRename || !isF2RenameEvent(e)) return
        e.preventDefault()
        startRename()
      }}
      className="flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold uppercase tracking-wide text-sidebar-section-heading hover:bg-muted transition-colors"
      aria-label={isExpanded ? t('action.collapse') : t('action.expand')}
    >
      {chevron}
      <span className="truncate">{name}</span>
    </button>
  )
}
