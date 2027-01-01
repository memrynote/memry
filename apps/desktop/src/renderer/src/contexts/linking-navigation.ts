import { createContext, useContext, useLayoutEffect } from 'react'

export const LinkingNavigationLock = createContext<(() => () => void) | null>(null)

export function useLinkingNavigationLock(locked: boolean): void {
  const lock = useContext(LinkingNavigationLock)
  useLayoutEffect(() => (locked ? lock?.() : undefined), [locked, lock])
}
