/**
 * Cancel a checklist item without deleting it, and restore it.
 *
 * The item keeps its place and its text; only the `checkListItem` block's
 * `canceled` prop changes, which the vault file carries as a trailing
 * `{canceled}` marker (`@memry/shared/plain-checkbox`). Same rules as iOS
 * (`apps/ios/Memry/Editor/EditorSession.swift`, `toggleChecklistCanceled` and
 * `toggleChecklistBox`):
 * - canceling a ticked item clears its tick, so the two states never meet;
 * - clicking a canceled item's box restores it instead of ticking it.
 * Each is one `updateBlock`, so one undo puts both props back.
 *
 * @module note/content-area/checklist-cancel
 */

import { Plugin } from 'prosemirror-state'
import { isMac } from '@/lib/shortcut-catalog'

/* oxlint-disable typescript/no-explicit-any -- the note editor's BlockNote
   schema generics; every caller holds the editor any-typed at this seam. */

/** Cancels or restores a checklist item. False when the block is not a checklist item. */
export function toggleChecklistCanceled(editor: any, blockId: string): boolean {
  const block = editor.getBlock(blockId)
  if (block?.type !== 'checkListItem') return false
  const canceled = block.props?.canceled !== true
  const props =
    canceled && block.props?.checked === true ? { canceled, checked: false } : { canceled }
  editor.updateBlock(blockId, { props })
  return true
}

export function cancelShortcutLabel(): string {
  return isMac ? '⌘⇧X' : 'Ctrl+Shift+X'
}

// The physical X key, so the chord works on layouts whose X key types another
// letter (Cyrillic, Greek, Hebrew).
function isCancelChord(event: KeyboardEvent): boolean {
  const mod = isMac ? event.metaKey : event.ctrlKey
  return mod && event.shiftKey && !event.altKey && event.code === 'KeyX'
}

const CANCELED_BOX =
  '.bn-block-content[data-content-type="checkListItem"][data-canceled="true"] input[type="checkbox"]'

/**
 * Names the canceled state on each canceled item's checkbox, which the strike
 * through shows only to sighted users, and takes the name off a restored one.
 */
function labelCanceledBoxes(root: HTMLElement, label: string): void {
  for (const box of root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) {
    if (box.matches(CANCELED_BOX)) box.setAttribute('aria-label', label)
    else if (box.getAttribute('aria-label') === label) box.removeAttribute('aria-label')
  }
}

/**
 * ⌘⇧X / Ctrl+Shift+X toggles the checklist item under the caret, and a click
 * on a canceled item's box restores it. The click is caught in the capture
 * phase, ahead of the checkbox's own toggle, which `preventDefault` cancels.
 */
export function createChecklistCancelPlugin(editor: any, labels: { canceled: string }): Plugin {
  const onClick = (event: MouseEvent): void => {
    const box = event.target
    if (!(box instanceof HTMLInputElement) || box.type !== 'checkbox') return
    const content = box.closest('.bn-block-content[data-content-type="checkListItem"]')
    if (content?.getAttribute('data-canceled') !== 'true' || !editor.isEditable) return
    const blockId = content.closest('[data-id]')?.getAttribute('data-id')
    if (!blockId) return
    event.preventDefault()
    editor.updateBlock(blockId, { props: { canceled: false } })
  }
  return new Plugin({
    props: {
      handleKeyDown: (_view, event) => {
        if (!isCancelChord(event)) return false
        const blockId: string | undefined = editor.getTextCursorPosition()?.block?.id
        if (!blockId) return false
        if (!toggleChecklistCanceled(editor, blockId)) return false
        event.preventDefault()
        return true
      }
    },
    view: (view) => {
      view.dom.addEventListener('click', onClick, true)
      labelCanceledBoxes(view.dom, labels.canceled)
      return {
        update: (next, prev) => {
          if (next.state.doc !== prev.doc) labelCanceledBoxes(next.dom, labels.canceled)
        },
        destroy: () => view.dom.removeEventListener('click', onClick, true)
      }
    }
  })
}
