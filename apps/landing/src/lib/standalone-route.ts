/**
 * Routes that own their full page shell (V2 nav/footer or minimal auth/checkout chrome)
 * rather than wrapping in the legacy v1 SiteShell.
 *
 * Shared by App.tsx (browser) and entry-server.tsx (prerender) so SSR and hydration
 * always agree on the shell for every route.
 */
export function isStandaloneRoute(pathname: string): boolean {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  return normalized !== '/'
}
