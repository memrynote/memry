import { Suspense, type ReactNode } from 'react'

/**
 * The frame every page renders inside. Pages bring their own nav and footer.
 *
 * It lives here because two entry points render it — App for the browser,
 * entry-server for the prerender — and the markup they produce has to be
 * identical, character for character, or hydration rejects the prerendered
 * document and rebuilds the page from scratch.
 */
export function SiteShell({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen flex flex-col">
      <main id="main" tabIndex={-1} className="relative isolate flex-1 focus:outline-none">
        {/* Pages below the entry chunk load on demand (see routes.tsx). Declared on
            both sides so the boundary markers React's SSR writes into the HTML line
            up with the boundary hydration walks into. The fallback is null rather
            than a spinner: it is only ever visible for the moment a chunk is in
            flight during a client-side navigation. */}
        <Suspense fallback={null}>{children}</Suspense>
      </main>
    </div>
  )
}
