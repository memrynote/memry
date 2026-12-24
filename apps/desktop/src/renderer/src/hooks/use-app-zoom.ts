import { useLayoutEffect, useRef } from 'react'
import { useAppCommands } from '@/commands'
import { useGeneralSettings } from '@/hooks/use-general-settings'
import { windowApi } from '@/services/window-service'
import { clampZoomFactor, stepZoomFactor, ZOOM_FACTOR_DEFAULT } from '@memry/contracts/app-zoom'

/**
 * The owner of `view.zoomIn`, `view.zoomOut` and `view.actualSize`, the single
 * place that sets the app-wide zoom. The keystrokes (⌘0 / ⌘= / ⌘- and the ⌘+
 * alias) and the View menu items reach it through `runCommand`; the chords are
 * rebindable from Settings → Shortcuts.
 */
export function useAppZoom(): void {
  const { settings, isLoading, updateSettings } = useGeneralSettings()

  const zoomFactor = clampZoomFactor(settings.zoomFactor)

  // `settings` only catches up after each write resolves and re-renders, so a
  // quick second keystroke would step from the old zoom and lose a stop. While
  // writes are in flight, and until the render that follows the last one, the
  // next step starts from the zoom the window was last given.
  const pending = useRef<{ target: number | null; writes: number }>({ target: null, writes: 0 })
  useLayoutEffect(() => {
    if (pending.current.writes === 0) pending.current.target = null
  })
  const step = (direction: 1 | -1): number =>
    stepZoomFactor(pending.current.target ?? zoomFactor, direction)

  // Applied before the write is awaited so the keystroke lands instantly; the
  // settings round trip only has to catch up before the next launch.
  const applyZoom = async (factor: number): Promise<void> => {
    // `settings` holds the defaults until the first read resolves, so a ⌘+ in
    // that window would step from 100% and persist it over whatever the user
    // actually saved. Dropping the command is the only harmless option.
    if (isLoading) return
    pending.current.target = factor
    pending.current.writes += 1
    windowApi.setZoomFactor(factor)
    try {
      await updateSettings({ zoomFactor: factor })
    } finally {
      pending.current.writes -= 1
    }
  }

  useAppCommands('zoom', {
    'view.zoomIn': { run: () => applyZoom(step(1)) },
    'view.zoomOut': { run: () => applyZoom(step(-1)) },
    'view.actualSize': { run: () => applyZoom(ZOOM_FACTOR_DEFAULT) }
  })
}
