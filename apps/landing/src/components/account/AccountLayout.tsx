import { Link, NavLink, Outlet, useNavigate } from 'react-router'
import { Helmet } from 'react-helmet-async'
import { useAuth } from '@/contexts/use-auth'
import { trackLandingEvent } from '@/lib/analytics'
import { V2PageShell } from '@/v2/components/V2PageShell'

const TABS = [
  { to: '/account/profile', label: 'Profile' },
  { to: '/account/billing', label: 'Billing' },
  { to: '/account/sync', label: 'Sync' }
] as const

const desktopLinkClass = ({ isActive }: { isActive: boolean }) =>
  `flex h-10 items-center rounded-[10px] px-3.5 text-[15px] leading-[1.2] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2 ${
    isActive
      ? 'bg-[var(--v2-tile)] font-semibold text-[var(--v2-ink)]'
      : 'font-normal text-[var(--v2-ink-soft)] hover:bg-[var(--v2-tile)]/60 hover:text-[var(--v2-ink)]'
  }`

const mobileTabClass = ({ isActive }: { isActive: boolean }) =>
  `flex h-9 flex-1 items-center justify-center rounded-[9px] text-[14px] font-medium leading-[1.25] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
    isActive
      ? 'bg-[var(--v2-sheet)] text-[var(--v2-ink)] shadow-[0_1px_2px_rgb(20_18_16/0.08)]'
      : 'text-[var(--v2-ink-soft)] hover:text-[var(--v2-ink)]'
  }`

export function AccountLayout() {
  const { api, signOutLocal } = useAuth()
  const navigate = useNavigate()

  async function logout() {
    try {
      await api.authedFetch('/auth/logout', { method: 'POST' })
    } catch {
      // best-effort; clear local session regardless
    }
    signOutLocal()
    trackLandingEvent('landing_account_signout', 'account:logout')
    void navigate('/')
  }

  return (
    <V2PageShell contentId="account-content">
      <Helmet>
        <title>Account — memrynote</title>
        <meta name="robots" content="noindex" />
      </Helmet>

      <div className="flex w-full flex-1 flex-col px-5 pb-14 pt-7 sm:px-8 md:flex-row md:gap-12 md:px-12 md:pb-24 md:pt-16 lg:gap-14">
        {/* Mobile segmented tabs */}
        <nav
          aria-label="Account sections"
          className="mb-6 flex rounded-[12px] bg-[var(--v2-tile)] p-1 md:hidden"
        >
          {TABS.map((t) => (
            <NavLink key={t.to} to={t.to} className={mobileTabClass}>
              {t.label}
            </NavLink>
          ))}
        </nav>

        {/* Desktop sidebar */}
        <aside
          aria-label="Account navigation"
          className="hidden w-[220px] shrink-0 flex-col gap-0.5 md:flex"
        >
          <p className="px-3.5 pb-2.5 text-[12.5px] font-semibold uppercase tracking-[0.08em] text-[var(--v2-ink-faint)]">
            Account
          </p>
          {TABS.map((t) => (
            <NavLink key={t.to} to={t.to} className={desktopLinkClass}>
              {t.label}
            </NavLink>
          ))}
          <div className="mt-5 flex flex-col gap-0.5 border-t border-[var(--v2-rule)] pt-3.5">
            <button
              type="button"
              onClick={() => void logout()}
              className="flex h-10 w-full cursor-pointer items-center rounded-[10px] px-3.5 text-start text-[15px] leading-[1.2] text-[var(--v2-ink-soft)] transition-colors hover:bg-[var(--v2-tile)]/60 hover:text-[var(--v2-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
            >
              Log out
            </button>
            <Link
              to="/"
              className="flex h-10 items-center rounded-[10px] px-3.5 text-[15px] leading-[1.2] text-[var(--v2-ink-soft)] transition-colors hover:bg-[var(--v2-tile)]/60 hover:text-[var(--v2-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
            >
              Back to homepage
            </Link>
          </div>
        </aside>

        {/* Active account section */}
        <section className="min-w-0 flex-1 md:max-w-[754px]">
          <Outlet />
        </section>

        {/* Mobile bottom links */}
        <div className="flex items-center justify-center gap-5 pt-8 md:hidden">
          <button
            type="button"
            onClick={() => void logout()}
            className="cursor-pointer text-[14.5px] text-[var(--v2-ink-soft)] transition-colors hover:text-[var(--v2-ink)] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
          >
            Log out
          </button>
          <span aria-hidden="true" className="h-3.5 w-px shrink-0 bg-[var(--v2-rule-strong)]" />
          <Link
            to="/"
            className="text-[14.5px] text-[var(--v2-ink-soft)] transition-colors hover:text-[var(--v2-ink)] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
          >
            Back to homepage
          </Link>
        </div>
      </div>
    </V2PageShell>
  )
}
