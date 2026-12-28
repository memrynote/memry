import { useSyncExternalStore } from 'react'
import type { TaskSelectionType } from '@/App'

interface TaskUiStoreState {
  taskSelectedId: string
  taskSelectedType: TaskSelectionType
  selectedTaskIds: Set<string>
}

const listeners = new Set<() => void>()

let state: TaskUiStoreState = {
  taskSelectedId: 'all',
  taskSelectedType: 'view',
  selectedTaskIds: new Set()
}

function emitChange(): void {
  listeners.forEach((listener) => listener())
}

function updateState(nextState: TaskUiStoreState): void {
  state = nextState
  emitChange()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function getSnapshot(): TaskUiStoreState {
  return state
}

export function getSelectedTaskIds(): Set<string> {
  return state.selectedTaskIds
}

export function setTaskSelection(id: string, type: TaskSelectionType): void {
  updateState({
    ...state,
    taskSelectedId: id,
    taskSelectedType: type
  })
}

export function setSelectedTaskIds(ids: Set<string>): void {
  updateState({
    ...state,
    selectedTaskIds: ids
  })
}

export function useTaskUiStore() {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  return {
    ...snapshot,
    setSelection: setTaskSelection,
    setSelectedTaskIds
  }
}
