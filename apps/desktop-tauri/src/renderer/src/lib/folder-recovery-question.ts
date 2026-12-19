/**
 * The questions a folder delete asks when the OS trash refuses the folder (#3813), in the
 * order they were asked; `FolderRecoveryConfirm` shows the first.
 *
 * @module lib/folder-recovery-question
 */

export interface FolderRecoveryQuestion {
  /** New for every question, so the dialog shows each one afresh. */
  id: number
  folder: string
  recoveryRoot: string
  answer: (confirm: boolean) => void
}

const questions: FolderRecoveryQuestion[] = []
let asked = 0
const listeners = new Set<() => void>()

function changed(): void {
  for (const listener of listeners) listener()
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const current = (): FolderRecoveryQuestion | null => questions[0] ?? null

/**
 * Resolves true when the user confirmed moving `folder` into `recoveryRoot` as a recoverable
 * whole-folder move.
 */
export function askFolderRecovery(folder: string, recoveryRoot: string): Promise<boolean> {
  return new Promise((resolve) => {
    asked += 1
    questions.push({ id: asked, folder, recoveryRoot, answer: resolve })
    if (questions.length === 1) changed()
  })
}

/**
 * Answers `question` once: a button and the close it causes both answer, and only the first
 * reaches the question; the next one in line is not answered for it.
 */
export function answer(question: FolderRecoveryQuestion | null, confirm: boolean): void {
  if (!question || questions[0] !== question) return
  questions.shift()
  question.answer(confirm)
  changed()
}
