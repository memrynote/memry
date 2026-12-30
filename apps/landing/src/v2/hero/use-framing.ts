import { useSyncExternalStore } from 'react'
import type { RoomFraming } from './room-scene'

// `hero.css` lays the page out on the same two queries, before any script has run.
const POCKET = '(max-width: 639px)'
const UPRIGHT = '(max-aspect-ratio: 19/20)'

function subscribe(onChange: () => void) {
  const queries = [POCKET, UPRIGHT].map((query) => window.matchMedia(query))
  for (const query of queries) query.addEventListener('change', onChange)
  return () => {
    for (const query of queries) query.removeEventListener('change', onChange)
  }
}

function current(): RoomFraming {
  if (window.matchMedia(POCKET).matches) return 'pocket'
  return window.matchMedia(UPRIGHT).matches ? 'portrait' : 'duo'
}

/** Which framing of the room this screen gets. */
export function useFraming(): RoomFraming {
  return useSyncExternalStore(subscribe, current, () => 'duo')
}
