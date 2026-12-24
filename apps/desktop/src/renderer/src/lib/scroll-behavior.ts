/**
 * Whether JS-driven motion should be skipped: the OS `prefers-reduced-motion`
 * query or the app's Reduce motion setting, which `hooks/use-theme-sync.ts`
 * mirrors to `data-reduce-motion="on"` on the root element. The CSS rules in
 * `assets/base.css` cannot reach scroll options or Web Animations, so those
 * callers read this at call time and pick up a change at their next run.
 */
export function prefersReducedMotion(): boolean {
  return (
    document.documentElement.dataset.reduceMotion === 'on' ||
    (typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  )
}

/**
 * Behaviour for a programmatic scroll: `'auto'` (jump) under reduced motion,
 * `'smooth'` otherwise. A `behavior` in the scroll options overrides the CSS
 * `scroll-behavior` property.
 */
export function scrollBehavior(): ScrollBehavior {
  return prefersReducedMotion() ? 'auto' : 'smooth'
}
