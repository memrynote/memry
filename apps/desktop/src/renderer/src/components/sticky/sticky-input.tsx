import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { useT } from '@memry/i18n/renderer'
import { extractStickyPasteText } from './sticky-paste'

const MAX_TEXTAREA_HEIGHT = 240

interface StickyInputProps {
  value: string
  onChange: (value: string) => void
  placeholder: string
  disabled: boolean
  textareaRef: React.RefObject<HTMLTextAreaElement | null>
}

interface PendingCaret {
  expectedValue: string
  caret: number
}

/** The sticky's writing area; grows with its text up to a cap, then scrolls. */
export function StickyInput({
  value,
  onChange,
  placeholder,
  disabled,
  textareaRef
}: StickyInputProps): React.JSX.Element {
  const { t } = useT('inbox')
  const pendingCaretRef = useRef<PendingCaret | null>(null)

  useEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) return
    textarea.style.height = 'auto'
    textarea.style.height = `${Math.min(textarea.scrollHeight, MAX_TEXTAREA_HEIGHT)}px`
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- value re-triggers the textarea auto-grow
  }, [value, textareaRef])

  useLayoutEffect(() => {
    const pending = pendingCaretRef.current
    if (!pending) return
    pendingCaretRef.current = null
    if (value !== pending.expectedValue) return
    textareaRef.current?.setSelectionRange(pending.caret, pending.caret)
  }, [value, textareaRef])

  const handlePaste = useCallback(
    (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const pasted = extractStickyPasteText(e.clipboardData)
      if (pasted === null) return

      // Let native textarea paste handle unchanged plain text (CRLF normalized
      // natively by `<textarea>`) so the browser keeps its native undo stack.
      const rawPlain = e.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n')
      if (pasted === rawPlain) return

      e.preventDefault()
      const textarea = e.currentTarget
      const start = textarea.selectionStart ?? value.length
      const end = textarea.selectionEnd ?? value.length
      const next = `${value.slice(0, start)}${pasted}${value.slice(end)}`
      const caret = start + pasted.length
      if (next === value) {
        textarea.setSelectionRange(caret, caret)
        return
      }
      pendingCaretRef.current = { expectedValue: next, caret }
      onChange(next)
    },
    [value, onChange]
  )

  return (
    <div className="px-4 py-2">
      <textarea
        ref={textareaRef}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onPaste={handlePaste}
        placeholder={placeholder}
        disabled={disabled}
        rows={3}
        aria-label={t('sticky.inputLabel')}
        className="min-h-[66px] max-h-[240px] w-full resize-none bg-transparent font-sans text-[15px]/[22px] text-inherit placeholder:text-muted-foreground/70 focus:outline-none disabled:opacity-50"
      />
    </div>
  )
}
