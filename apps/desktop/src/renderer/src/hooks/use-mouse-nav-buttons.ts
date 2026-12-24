import { useCallback, useEffect, useRef } from 'react'
import type { AppNavigationCommandEvent } from '@memry/contracts/ipc-channels'
import { useTabs } from '@/contexts/tabs'
import { windowApi } from '@/services/window-service'

const BACK_BUTTON = 3
const FORWARD_BUTTON = 4
const MOUSE_NAV_EVENTS = ['mousedown', 'mouseup', 'auxclick'] as const

/** How far one side-button press has got: its mousedown, or its mouseup, was seen. */
type PressStage = 'down' | 'up'

const commandFromMouseButton = (button: number): AppNavigationCommandEvent | null => {
  if (button === BACK_BUTTON) return { direction: 'back' }
  if (button === FORWARD_BUTTON) return { direction: 'forward' }
  return null
}

const commandFromBrowserKey = (key: string): AppNavigationCommandEvent | null => {
  if (key === 'BrowserBack' || key === 'GoBack') return { direction: 'back' }
  if (key === 'BrowserForward' || key === 'GoForward') return { direction: 'forward' }
  return null
}

/**
 * Whether this press event starts a press the page has not acted on. A press steps once, on the
 * first of its mousedown, mouseup and auxclick that arrives: WebKitGTK delivers the mousedown and
 * the mouseup over 100 ms apart, so no time window can pair them (#7356).
 */
const startsPress = (stages: Map<number, PressStage>, type: string, button: number): boolean => {
  const stage = stages.get(button)
  if (type === 'mousedown') {
    stages.set(button, 'down')
    return true
  }
  if (type === 'mouseup') {
    stages.set(button, 'up')
    return stage !== 'down'
  }
  stages.delete(button)
  return stage === undefined
}

export const useMouseNavButtons = (): void => {
  const { navBack, navForward, state } = useTabs()
  const activeGroupId = state.activeGroupId
  const pressStagesRef = useRef(new Map<number, PressStage>())

  const navigate = useCallback(
    (command: AppNavigationCommandEvent): void => {
      if (command.direction === 'back') navBack(activeGroupId)
      else navForward(activeGroupId)
    },
    [activeGroupId, navBack, navForward]
  )

  // WebView2 keeps the side buttons and browser keys from the window, so no `WM_APPCOMMAND`
  // arrives (#7358). The page hands them to the shell, which raises the same
  // `AppNavigationRequestedEvent` as Electron's `app-command` (electron-final:src/main/index.ts:976),
  // and that event is the one path that navigates. Elsewhere the page navigates itself.
  const request = useCallback(
    (command: AppNavigationCommandEvent): void => {
      if (navigator.platform.startsWith('Win')) windowApi.requestNavigation(command.direction)
      else navigate(command)
    },
    [navigate]
  )

  useEffect(() => {
    const onMouseNavigation = (e: MouseEvent): void => {
      const command = commandFromMouseButton(e.button)
      if (!command) return

      e.preventDefault()
      e.stopPropagation()
      if (startsPress(pressStagesRef.current, e.type, e.button)) request(command)
    }

    MOUSE_NAV_EVENTS.forEach((eventName) =>
      window.addEventListener(eventName, onMouseNavigation, true)
    )
    return () => {
      MOUSE_NAV_EVENTS.forEach((eventName) =>
        window.removeEventListener(eventName, onMouseNavigation, true)
      )
    }
  }, [request])

  useEffect(() => {
    const onBrowserKey = (e: KeyboardEvent): void => {
      const command = commandFromBrowserKey(e.key)
      if (!command) return

      e.preventDefault()
      e.stopPropagation()
      request(command)
    }

    window.addEventListener('keydown', onBrowserKey, true)
    return () => {
      window.removeEventListener('keydown', onBrowserKey, true)
    }
  }, [request])

  useEffect(() => windowApi.onAppNavigationCommand(navigate), [navigate])
}

export default useMouseNavButtons
