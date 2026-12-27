import { type ReactNode, type RefObject, useRef, useState } from 'react'

import { useT } from '@memry/i18n/renderer'

import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { AtSign, Check, FileText, Globe, Monitor, Paperclip, Plus } from '@/lib/icons'
import { cn } from '@/lib/utils'

import { PROMPT_FILE_EXTENSIONS } from './memry-file-block'

/** Gap between the composer box and a panel that opens above it. */
export const COMPOSER_PANEL_GAP = 6

const itemClass = 'min-h-8 gap-2.5 py-0 ps-2 pe-2 text-foreground [&>svg]:size-4 [&>svg]:shrink-0'

interface ComposerAddMenuProps {
  disabled: boolean
  /** The menu opens above this box, so it never covers the draft. */
  boxRef: RefObject<HTMLElement | null>
  /** Null when no note is open, which leaves the row out. */
  currentNoteIncluded: boolean | null
  webSearch: boolean
  computerAccess: boolean
  /** False on the built-in connection, which has vault tools only. */
  canGrantAccess: boolean
  onToggleCurrentNote: () => void
  onMention: () => void
  onFiles: (files: File[]) => void
  onToggleWebSearch: () => void
  onToggleComputerAccess: () => void
  onFocusPrompt: () => void
}

function ToggleItem({
  icon,
  label,
  checked,
  disabledReason,
  onToggle
}: {
  icon: ReactNode
  label: string
  checked: boolean
  disabledReason?: string
  onToggle: () => void
}): React.JSX.Element {
  return (
    <DropdownMenuCheckboxItem
      checked={checked}
      disabled={disabledReason !== undefined}
      onSelect={onToggle}
      // The check goes at the end, so the shared item's own indicator at the start is hidden.
      className={cn(itemClass, '[&>span:first-child]:hidden [&>svg]:text-muted-foreground')}
    >
      {icon}
      <span className="flex-1">
        {label}
        {disabledReason && (
          <span className="block pb-1 text-[11px] leading-4 text-muted-foreground">
            {disabledReason}
          </span>
        )}
      </span>
      {checked && <Check aria-hidden="true" />}
    </DropdownMenuCheckboxItem>
  )
}

/** The `+` button: everything that can be added to the next message, or granted to its turn. */
export function ComposerAddMenu(props: ComposerAddMenuProps): React.JSX.Element {
  const { t } = useT('common')
  const inputRef = useRef<HTMLInputElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  // Set by a pick and run once the menu has closed, when Radix would return focus to the button.
  const afterCloseRef = useRef<(() => void) | null>(null)
  const [sideOffset, setSideOffset] = useState(COMPOSER_PANEL_GAP)

  const pick = (action: () => void, afterClose = props.onFocusPrompt): void => {
    action()
    afterCloseRef.current = afterClose
  }
  const handleOpenChange = (open: boolean): void => {
    const box = props.boxRef.current?.getBoundingClientRect()
    const trigger = triggerRef.current?.getBoundingClientRect()
    if (open && box && trigger) setSideOffset(trigger.top - box.top + COMPOSER_PANEL_GAP)
  }
  const accessReason = props.canGrantAccess
    ? undefined
    : t('agentChat.composer.unavailable.vaultToolsOnly')

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        multiple
        hidden
        accept={PROMPT_FILE_EXTENSIONS.join(',')}
        data-testid="agent-file-input"
        onChange={(event) => {
          const picked = Array.from(event.target.files ?? [])
          event.target.value = ''
          if (picked.length > 0) props.onFiles(picked)
        }}
      />
      <DropdownMenu onOpenChange={handleOpenChange}>
        <DropdownMenuTrigger asChild>
          <button
            ref={triggerRef}
            type="button"
            aria-label={t('agentChat.composer.add')}
            title={t('agentChat.composer.add')}
            disabled={props.disabled}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-[7px] text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 data-[state=open]:bg-accent data-[state=open]:text-accent-foreground"
          >
            <Plus className="size-4" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side="top"
          align="start"
          sideOffset={sideOffset}
          className="min-w-60 rounded-xl p-1.5"
          onCloseAutoFocus={(event) => {
            const afterClose = afterCloseRef.current
            if (!afterClose) return
            afterCloseRef.current = null
            event.preventDefault()
            afterClose()
          }}
        >
          {props.currentNoteIncluded !== null && (
            <ToggleItem
              icon={<FileText aria-hidden="true" />}
              label={t('agentChat.composer.currentNote')}
              checked={props.currentNoteIncluded}
              onToggle={() => pick(props.onToggleCurrentNote)}
            />
          )}
          <DropdownMenuItem className={itemClass} onSelect={() => pick(() => {}, props.onMention)}>
            <AtSign aria-hidden="true" />
            {t('agentChat.composer.mentionContext')}
          </DropdownMenuItem>
          <DropdownMenuItem
            className={itemClass}
            onSelect={() => pick(() => inputRef.current?.click())}
          >
            <Paperclip aria-hidden="true" />
            {t('agentChat.composer.files.attach')}
          </DropdownMenuItem>
          <DropdownMenuSeparator className="mx-0 my-1.5" />
          <ToggleItem
            icon={<Globe aria-hidden="true" />}
            label={t('agentChat.composer.webSearch.label')}
            checked={props.webSearch}
            disabledReason={accessReason}
            onToggle={() => pick(props.onToggleWebSearch)}
          />
          <ToggleItem
            icon={<Monitor aria-hidden="true" />}
            label={t('agentChat.composer.access.computerAccess')}
            checked={props.computerAccess}
            disabledReason={accessReason}
            onToggle={() => pick(props.onToggleComputerAccess)}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}
