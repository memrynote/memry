/**
 * Runs `callback` once the window is idle, and no later than `timeout` ms.
 * Returns a function that cancels it.
 *
 * WebView2 (Windows) has `requestIdleCallback`. WebKit (macOS WKWebView and
 * WebKitGTK on Linux) does not, and gives no idle signal at all, so there the
 * callback runs `timeout` ms after the first paint: deferred work then stays out
 * of the first mount and frame, and starts at the same ceiling the idle path has.
 */
export function whenIdle(callback: () => void, { timeout }: { timeout: number }): () => void {
  if (typeof window.requestIdleCallback === 'function') {
    const handle = window.requestIdleCallback(() => callback(), { timeout })
    return () => window.cancelIdleCallback(handle)
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  // A rAF callback runs just before the frame paints; a timer started there runs after it.
  const frame = requestAnimationFrame(() => {
    timer = setTimeout(callback, timeout)
  })
  return () => {
    cancelAnimationFrame(frame)
    clearTimeout(timer)
  }
}
