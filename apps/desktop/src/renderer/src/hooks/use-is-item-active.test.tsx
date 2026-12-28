import React, { useEffect } from 'react'
import { act, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { TabProvider, useTabActions } from '@/contexts/tabs'
import { useIsItemActive } from './use-is-item-active'

// Reads isActiveItem while rendering, the way the app rail and bookmark list do.
function Probe({
  onRender,
  actionsRef
}: {
  onRender: () => void
  actionsRef: { current: ReturnType<typeof useTabActions> | null }
}): React.JSX.Element {
  const isActive = useIsItemActive()
  const actions = useTabActions()
  onRender()

  useEffect(() => {
    actionsRef.current = actions
  }, [actions, actionsRef])

  return (
    <div>
      <span data-testid="journal">
        {isActive({ type: 'journal', title: 'Journal', path: '/journal' }) ? 'on' : 'off'}
      </span>
      <span data-testid="note-a">
        {isActive({ type: 'note', title: 'Note A', path: '/notes/note-a', entityId: 'note-a' })
          ? 'on'
          : 'off'}
      </span>
      <span data-testid="note-b">
        {isActive({ type: 'note', title: 'Note B', path: '/notes/note-b', entityId: 'note-b' })
          ? 'on'
          : 'off'}
      </span>
    </div>
  )
}

describe('useIsItemActive', () => {
  it('reflects active tab changes immediately and ignores non-identity mutations', () => {
    const onRender = vi.fn()
    const actionsRef: { current: ReturnType<typeof useTabActions> | null } = { current: null }

    render(
      <TabProvider>
        <Probe onRender={onRender} actionsRef={actionsRef} />
      </TabProvider>
    )

    expect(screen.getByTestId('journal')).toHaveTextContent('off')
    expect(onRender).toHaveBeenCalledTimes(1)

    act(() => {
      actionsRef.current?.openTab({
        type: 'note',
        title: 'Note A',
        icon: 'file-text',
        path: '/notes/note-a',
        entityId: 'note-a',
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false
      })
    })
    expect(screen.getByTestId('note-a')).toHaveTextContent('on')
    const rendersAfterNoteA = onRender.mock.calls.length

    const activeTabId = actionsRef.current?.getActiveTabSnapshot()?.id
    expect(activeTabId).toBeTruthy()

    // Non-identity mutations on the active tab (isModified, title, viewState, pin)
    // and background opens must not re-render useIsItemActive callers.
    act(() => {
      if (activeTabId) {
        actionsRef.current?.setTabModified(activeTabId, true)
        actionsRef.current?.setTabModified(activeTabId, false)
        actionsRef.current?.updateTabTitle(activeTabId, 'Note A Renamed')
        actionsRef.current?.saveTabState(activeTabId, {
          scrollPosition: 240,
          viewState: { cursor: 42 }
        })
        actionsRef.current?.pinTab(activeTabId)
      }
      actionsRef.current?.openTab(
        {
          type: 'note',
          title: 'Note B',
          icon: 'file-text',
          path: '/notes/note-b',
          entityId: 'note-b',
          isPinned: false,
          isModified: false,
          isPreview: false,
          isDeleted: false
        },
        { background: true }
      )
    })
    expect(onRender).toHaveBeenCalledTimes(rendersAfterNoteA)
    expect(screen.getByTestId('note-a')).toHaveTextContent('on')
    expect(screen.getByTestId('note-b')).toHaveTextContent('off')

    // Switching active tab to journal updates immediately.
    act(() => {
      actionsRef.current?.openTab({
        type: 'journal',
        title: 'Journal',
        icon: 'book-open',
        path: '/journal',
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false
      })
    })
    expect(screen.getByTestId('journal')).toHaveTextContent('on')
    expect(screen.getByTestId('note-a')).toHaveTextContent('off')
  })

  it('tracks active group switches in split view and entityId updates on draft save', () => {
    const onRender = vi.fn()
    const actionsRef: { current: ReturnType<typeof useTabActions> | null } = { current: null }

    render(
      <TabProvider>
        <Probe onRender={onRender} actionsRef={actionsRef} />
      </TabProvider>
    )

    let firstGroupId = ''
    let secondGroupId: string | null = null

    act(() => {
      firstGroupId = actionsRef.current?.getState().activeGroupId ?? ''
      actionsRef.current?.openTab({
        type: 'note',
        title: 'Note A',
        icon: 'file-text',
        path: '/notes/note-a',
        entityId: 'note-a',
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false
      })
      secondGroupId =
        actionsRef.current?.splitView('horizontal', firstGroupId, {
          cloneActiveTab: false
        }) ?? null
      if (secondGroupId) {
        actionsRef.current?.openTab(
          {
            type: 'note',
            title: 'Note B',
            icon: 'file-text',
            path: '/notes/note-b',
            entityId: 'note-b',
            isPinned: false,
            isModified: false,
            isPreview: false,
            isDeleted: false
          },
          { groupId: secondGroupId }
        )
      }
    })

    expect(screen.getByTestId('note-b')).toHaveTextContent('on')
    expect(screen.getByTestId('note-a')).toHaveTextContent('off')

    // Switching focus back to the first split pane flips the active highlight.
    act(() => {
      actionsRef.current?.setActiveGroup(firstGroupId)
    })
    expect(screen.getByTestId('note-a')).toHaveTextContent('on')
    expect(screen.getByTestId('note-b')).toHaveTextContent('off')

    // Draft-to-saved entity assignment updates active identity.
    act(() => {
      actionsRef.current?.openTab({
        type: 'note',
        title: 'Untitled',
        icon: 'file-text',
        path: '/notes/draft-1',
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false
      })
    })
    const draftTabId = actionsRef.current?.getActiveTabSnapshot()?.id
    expect(draftTabId).toBeTruthy()

    act(() => {
      if (draftTabId) {
        actionsRef.current?.setTabEntity(draftTabId, 'note-b', '/notes/note-b')
      }
    })
    expect(screen.getByTestId('note-b')).toHaveTextContent('on')
  })
})
