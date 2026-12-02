// Wipes a secret (the recovery phrase) from the clipboard some time after it was copied.
// WebKit (macOS, Linux) refuses navigator.clipboard.writeText outside a user gesture, so a
// timer cannot wipe it there: once the delay is over, the wipe runs inside the user's next
// click or key press. It runs only while the clipboard still holds the secret, so text the
// user copied in the meantime survives.
import { commands } from '../../../generated/bindings'
import { createLogger } from './logger'

const log = createLogger('ClearClipboard')

const GESTURES = ['pointerdown', 'keydown'] as const

interface Job {
  text: string
  timer: ReturnType<typeof setTimeout> | null
  armed: boolean
}

let current: Job | null = null

function disarm(job: Job): void {
  if (job.timer) clearTimeout(job.timer)
  job.timer = null
  if (job.armed) {
    for (const type of GESTURES) window.removeEventListener(type, wipe, { capture: true })
  }
  job.armed = false
  if (current === job) current = null
}

function wipe(): void {
  if (current) disarm(current)
  navigator.clipboard
    .writeText('')
    .catch((error: unknown) => log.warn('clipboard clear refused', error))
}

function arm(job: Job): void {
  if (current !== job) return
  job.armed = true
  for (const type of GESTURES) window.addEventListener(type, wipe, { capture: true })
}

function check(job: Job): void {
  if (job.timer) clearTimeout(job.timer)
  job.timer = null
  commands.shellClipboardReadText().then(
    (text) => {
      if (text === job.text) arm(job)
      else disarm(job)
    },
    (error: unknown) => {
      // Unverifiable: wiping someone else's text beats leaving the secret behind.
      log.warn('clipboard read failed; clearing at the next gesture', error)
      arm(job)
    }
  )
}

/** Clears `text` from the clipboard `delayMs` from now, at the user's next click or key press. */
export function scheduleClipboardClear(text: string, delayMs: number): void {
  if (current) disarm(current)
  const job: Job = { text, timer: null, armed: false }
  job.timer = setTimeout(() => check(job), delayMs)
  current = job
}

/** Skips the rest of the delay: the next click or key press clears the clipboard. */
export function hurryClipboardClear(): void {
  if (current?.timer) check(current)
}

/** For click and key handlers, before any await: clears now when due, otherwise hurries. */
export function clearClipboardInGesture(): void {
  if (current?.armed) wipe()
  else hurryClipboardClear()
}
