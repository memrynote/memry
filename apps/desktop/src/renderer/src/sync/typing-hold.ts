import type * as Y from 'yjs'
import { createLogger } from '@/lib/logger'

const log = createLogger('TypingHold')

/**
 * ProseMirror commits a composition's last text up to 20 ms after `compositionend`
 * (`scheduleComposeEnd(view, 20)` in prosemirror-view); a wait for the composition to end waits
 * past that, so the text is in the doc when the typing is sent.
 */
const COMPOSITION_SETTLE_MS = 50

/**
 * This window's hold of new typing in one note's document while the host applies an outside
 * edit of its file (`editor/typing.rs`): from the host's barrier until the edit's frame applies,
 * the host's release frame, or the hold's own deadline. Every editor of the document
 * in the window refuses, meanwhile, the transactions that would change it
 * (`createTypingHoldPlugin`), except those of a composition that ran when the hold began, and
 * says when a composition runs.
 */
export class TypingHold {
  private barrier: number | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private isComposing = false
  private settleTimer: ReturnType<typeof setTimeout> | null = null
  private activeComposer: symbol | null = null
  private composingAtHold = false
  private feeding = false
  private readonly compositionSettled = new Set<() => void>()
  private readonly afterCompositionSettled = new Set<() => void>()
  private readonly beforeFeeds = new Set<(external: boolean) => void>()
  private readonly afterFeeds = new Set<(external: boolean) => void>()
  private readonly releases = new Set<() => void>()

  get held(): boolean {
    return this.barrier !== null
  }

  /** True during an active IME composition and its post-`compositionend` settle window. */
  get composing(): boolean {
    return this.isComposing || this.settleTimer !== null
  }

  /** True while `owner` owns the current (active or settling) composition on this hold. */
  isActiveComposer(owner: symbol): boolean {
    return this.activeComposer === owner
  }

  /** True if `owner` is allowed to end the current composition (owns it, or no owner was given). */
  canEndComposition(owner?: symbol): boolean {
    if (!this.composing) return false
    return owner === undefined || this.activeComposer === null || this.activeComposer === owner
  }

  /** True while an outside edit's frame applies: every editor maps its selection through it. */
  get feedingEdit(): boolean {
    return this.feeding
  }

  /**
   * A composition that ran when the hold began goes on: it is never cut. One that begins during
   * the hold is held like typing.
   */
  get takesComposition(): boolean {
    return this.composingAtHold
  }

  /** Holds typing for `barrier` until its release, or `ms` at most. */
  hold(barrier: number, ms: number): void {
    this.clearTimer()
    this.barrier = barrier
    this.composingAtHold = this.composing
    this.timer = setTimeout(() => this.release(barrier), ms)
  }

  /**
   * Ends the hold of `barrier`, or any hold, and tells the editors, which replay the typing they
   * refused. The release of an earlier barrier ends none.
   */
  release(barrier?: number): void {
    if (barrier !== undefined && barrier !== this.barrier) return
    const held = this.held
    this.end()
    if (held) this.released()
  }

  /**
   * Ends any hold without a replay: the document's binding lets go of it, and typing that went in
   * now would reach no host. The editors log what they refused when they go.
   */
  end(): void {
    this.barrier = null
    this.clearTimer()
  }

  /** Runs `listener` after each release, the edit's frame applied first. */
  onRelease(listener: () => void): () => void {
    this.releases.add(listener)
    return () => this.releases.delete(listener)
  }

  /** Runs `listener` once an active composition and its settle window finish. */
  onCompositionSettled(listener: () => void): () => void {
    this.compositionSettled.add(listener)
    return () => this.compositionSettled.delete(listener)
  }

  /** Runs `listener` right after every `onCompositionSettled` drain finishes. */
  onAfterCompositionSettled(listener: () => void): () => void {
    this.afterCompositionSettled.add(listener)
    return () => this.afterCompositionSettled.delete(listener)
  }

  /** Runs `listener` right before a feed or deferred batch mutates the document. */
  onBeforeFeed(listener: (external: boolean) => void): () => void {
    this.beforeFeeds.add(listener)
    return () => this.beforeFeeds.delete(listener)
  }

  /** Runs `listener` right after a feed or deferred batch mutates the document, before releases. */
  onAfterFeed(listener: (external: boolean) => void): () => void {
    this.afterFeeds.add(listener)
    return () => this.afterFeeds.delete(listener)
  }

  /**
   * Resolves once no hold is on: at once, or after the release that ends this one, its replays
   * done.
   */
  settled(): Promise<void> {
    if (!this.held) return Promise.resolve()
    return new Promise((resolve) => {
      const stop = this.onRelease(() => {
        stop()
        resolve()
      })
    })
  }

  /**
   * Applies an outside edit's frame: the hold ends, `apply` runs as the edit's feed, and then the
   * editors replay their refused typing over the edit. A throwing `apply` still releases: the
   * hold already ended, and the editors' replays and every `settled()` wait on the release.
   */
  feed(apply: () => void): void {
    this.notifyFlagged(this.beforeFeeds, true, 'before-feed')
    this.end()
    this.feeding = true
    try {
      apply()
    } finally {
      this.feeding = false
      this.notifyFlagged(this.afterFeeds, true, 'after-feed')
      this.released()
    }
  }

  /** Applies deferred non-external frames once a composition settles, bracketing with feed hooks. */
  applyDeferred(apply: () => void): void {
    this.notifyFlagged(this.beforeFeeds, false, 'before-feed')
    try {
      apply()
    } finally {
      this.notifyFlagged(this.afterFeeds, false, 'after-feed')
    }
  }

  /** One throwing listener does not keep the release from the others. */
  private released(): void {
    this.notify(
      this.releases,
      'A typing hold release listener threw; the other listeners still run'
    )
  }

  private notifyCompositionSettled(): void {
    this.notify(
      this.compositionSettled,
      'A composition settled listener threw; the other listeners still run'
    )
    this.notify(
      this.afterCompositionSettled,
      'A composition cleanup listener threw; the other listeners still run'
    )
    if (!this.composing) this.activeComposer = null
  }

  private notify(listeners: Set<() => void>, message: string): void {
    for (const listener of listeners) {
      try {
        listener()
      } catch (error) {
        log.error(message, { listeners: listeners.size, error })
      }
    }
  }

  private notifyFlagged(
    listeners: Set<(external: boolean) => void>,
    external: boolean,
    phase: string
  ): void {
    for (const listener of listeners) {
      try {
        listener(external)
      } catch (error) {
        log.error(`A typing hold ${phase} listener threw; the other listeners still run`, {
          listeners: listeners.size,
          error
        })
      }
    }
  }

  /**
   * A composition that begins after the one that ran at hold start ended is held like typing.
   * That one's end does not clear `composingAtHold`: ProseMirror commits its last text after the
   * plugin hears `compositionend`. Starting a new composition inside the settle window cancels
   * the pending settle timer so deferred frames do not drain into the new composition, and hands
   * active composer ownership to `owner`.
   */
  compositionStarted(owner?: symbol): void {
    this.clearSettleTimer()
    if (!this.isComposing) this.composingAtHold = false
    this.isComposing = true
    this.activeComposer = owner ?? null
  }

  /**
   * Marks the composition ended. Ignored when `owner` is given and another pane owns the active
   * composition. When `settle` is true (normal `compositionend`), waits `COMPOSITION_SETTLE_MS`
   * for ProseMirror to commit the final text before notifying listeners; when false (editor
   * teardown), notifies synchronously.
   */
  compositionEnded(settle = true, owner?: symbol): void {
    if (owner !== undefined && this.activeComposer !== null && this.activeComposer !== owner) {
      return
    }
    const wasComposing = this.composing
    this.isComposing = false
    this.clearSettleTimer()
    if (!wasComposing) {
      if (owner === undefined || this.activeComposer === owner) this.activeComposer = null
      return
    }
    if (settle) {
      this.settleTimer = setTimeout(() => {
        this.settleTimer = null
        this.notifyCompositionSettled()
      }, COMPOSITION_SETTLE_MS)
      return
    }
    this.notifyCompositionSettled()
  }

  /**
   * True once no composition runs and the last one's text is in; false if one still runs after
   * `ms`.
   */
  whenNotComposing(ms: number): Promise<boolean> {
    if (!this.composing) return Promise.resolve(true)
    return new Promise((resolve) => {
      const done = (ended: boolean): void => {
        clearTimeout(deadline)
        stop()
        resolve(ended)
      }
      const stop = this.onCompositionSettled(() => done(true))
      const deadline = setTimeout(() => done(false), ms)
    })
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
  }

  private clearSettleTimer(): void {
    if (this.settleTimer !== null) clearTimeout(this.settleTimer)
    this.settleTimer = null
  }
}

const holds = new WeakMap<Y.Doc, TypingHold>()

/** The typing hold of `doc` in this window, shared by its provider and every editor bound to it. */
export function typingHoldOf(doc: Y.Doc): TypingHold {
  let hold = holds.get(doc)
  if (!hold) {
    hold = new TypingHold()
    holds.set(doc, hold)
  }
  return hold
}
