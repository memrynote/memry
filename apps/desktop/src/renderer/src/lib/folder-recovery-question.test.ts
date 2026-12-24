import { describe, expect, it, vi } from 'vitest'
import { answer, askFolderRecovery, current, subscribe } from './folder-recovery-question'

describe('folder-recovery-question', () => {
  it('queues questions FIFO and answers each question at most once', async () => {
    const changes = vi.fn()
    const unsubscribe = subscribe(changes)

    const first = askFolderRecovery('Work', '.memry/folder-recovery')
    const second = askFolderRecovery('Archive', '.memry/folder-recovery')

    const q1 = current()
    expect(q1?.folder).toBe('Work')
    expect(q1?.recoveryRoot).toBe('.memry/folder-recovery')

    answer(q1, true)
    // A second answer for the already-answered question must not touch the next one in line.
    answer(q1, false)
    expect(await first).toBe(true)

    const q2 = current()
    expect(q2?.folder).toBe('Archive')
    expect(q2?.id).not.toBe(q1?.id)

    answer(q2, false)
    expect(await second).toBe(false)
    expect(current()).toBeNull()
    expect(changes).toHaveBeenCalled()
    unsubscribe()
  })
})
