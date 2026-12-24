import { useEffect, useRef } from 'react'
import { isInputFocused, isRichTextFocused } from '@/hooks/use-keyboard-shortcuts'
import { isLinux, isMac, isShortcutRecording } from '@/hooks/use-keyboard-shortcuts-base'
import { armPaneChord, takePaneChordKey, type PaneChordFallback } from '@/hooks/pane-chord'
import { seedSearchPalette } from '@/components/search/search-palette-seed'
import { useFolderNoteShortcuts, useShortcutOverrides } from '@/lib/shortcut-bindings'
import { isFolderNoteRunnable, runFolderNote } from './folder-note-runner'
import { focusOwnsLocalCommandMenu } from './local-command-menu'
import {
  isPaneChordPrefix,
  resolveChord,
  resolveFolderChord,
  type KeydownEnv,
  type KeyPhase
} from './resolve-chord'
import { isKeyboardBlocked, runCommand } from './run-command'
import { isCommandAvailable } from './store'

function isTypingTarget(target: EventTarget | null): boolean {
  const element = target instanceof HTMLElement ? target : null
  return (
    element?.tagName === 'INPUT' ||
    element?.tagName === 'TEXTAREA' ||
    element?.isContentEditable === true ||
    isInputFocused()
  )
}

const PHASES: readonly KeyPhase[] = ['capture', 'bubble']

/** What ⌘K alone means once the pane chord it starts falls through: the command bound to it. */
function chordFallback(e: KeyboardEvent, env: KeydownEnv): PaneChordFallback | null {
  const id = resolveChord(e, env, 'capture') ?? resolveChord(e, env, 'bubble')
  if (id === null) return null
  return (typed) => {
    if (typed !== null && id === 'nav.search') seedSearchPalette(typed)
    void runCommand(id, 'keyboard')
  }
}

/** Whether the pane chord takes this key: the key after ⌘K, or ⌘K itself outside a field. */
function takesPaneChord(e: KeyboardEvent, env: KeydownEnv): boolean {
  if (takePaneChordKey(e, env.isMac)) return true
  if (env.isRecording || env.isBlocked || env.isInInput || env.focusOwnsLocalCommandMenu) {
    return false
  }
  if (!isPaneChordPrefix(e, env.isMac)) return false
  return armPaneChord(chordFallback(e, env))
}

/**
 * The one keyboard dispatcher for commands, on two window listeners. A command
 * flagged `capture` runs ahead of every field and editor. The rest run in the
 * bubble phase, so a focused widget that handles a chord and stops propagation
 * (Excalidraw's ⌘[ and ⌘]) keeps it. A key is consumed only when its command is
 * available and not blocked, which is exactly when `runCommand` will run it.
 * Anything else passes through untouched.
 *
 * A folder's "new note" chord (Settings → Shortcuts) is not a command but is
 * dispatched here too, in the bubble phase and only when no command took the key.
 *
 * ⌘K outside a text field starts a pane chord (`pane-chord.ts`) ahead of every
 * command, and a pending chord takes the next key first. In a field, ⌘K runs its
 * command at once.
 */
export function useCommandDispatcher(): void {
  const overrides = useShortcutOverrides()
  const overridesRef = useRef(overrides)
  const folderNoteShortcuts = useFolderNoteShortcuts()
  const folderNoteShortcutsRef = useRef(folderNoteShortcuts)

  useEffect(() => {
    overridesRef.current = overrides
    folderNoteShortcutsRef.current = folderNoteShortcuts
  }, [overrides, folderNoteShortcuts])

  useEffect(() => {
    const listen = (phase: KeyPhase): (() => void) => {
      const onKeyDown = (e: KeyboardEvent): void => {
        const env: KeydownEnv = {
          isMac,
          isLinux,
          isRecording: isShortcutRecording(),
          isBlocked: isKeyboardBlocked(),
          isInInput: isTypingTarget(e.target),
          isRichTextFocused: isRichTextFocused(),
          focusOwnsLocalCommandMenu: focusOwnsLocalCommandMenu(),
          overrides: overridesRef.current,
          folderShortcuts: folderNoteShortcutsRef.current,
          isAvailable: isCommandAvailable
        }
        // Immediate: a capture listener bound after this one (the large-file viewer's ⌘F)
        // must not also act on the key a chord took.
        if (phase === 'capture' && takesPaneChord(e, env)) {
          e.preventDefault()
          e.stopImmediatePropagation()
          return
        }

        const id = resolveChord(e, env, phase)
        if (id !== null) {
          e.preventDefault()
          e.stopPropagation()
          void runCommand(id, 'keyboard')
          return
        }

        if (phase !== 'bubble') return
        const folder = resolveFolderChord(e, env, env.folderShortcuts)
        if (folder === null || !isFolderNoteRunnable()) return
        e.preventDefault()
        e.stopPropagation()
        runFolderNote(folder)
      }
      const capture = phase === 'capture'
      window.addEventListener('keydown', onKeyDown, { capture })
      return () => window.removeEventListener('keydown', onKeyDown, { capture })
    }

    const stops = PHASES.map(listen)
    return () => stops.forEach((stop) => stop())
  }, [])
}
