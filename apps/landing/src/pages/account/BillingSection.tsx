import { useEffect, useState } from 'react'
import { useAuth } from '@/contexts/use-auth'

interface BillingStatus {
  plan: string
  status: string
  canManageBilling: boolean
}

interface InvoiceRow {
  id: string
  status: string
  billedAt: string | null
  amount: string
  currency: string
}

function CardIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect x="3" y="6" width="18" height="13" rx="2.5" />
      <path d="M3 10.5h18" />
    </svg>
  )
}

function DownloadPdfIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
    </svg>
  )
}

function formatStatusLabel(status: string) {
  return status.replace(/[_-]+/g, ' ')
}

export function BillingSection() {
  const { api } = useAuth()
  const [billing, setBilling] = useState<BillingStatus | null>(null)
  const [invoices, setInvoices] = useState<InvoiceRow[]>([])
  const [billingError, setBillingError] = useState<string | null>(null)
  const [portalError, setPortalError] = useState<string | null>(null)
  const [invoicesError, setInvoicesError] = useState<string | null>(null)

  useEffect(() => {
    api
      .authedJson<BillingStatus>('/auth/billing')
      .then(setBilling)
      .catch(() => setBillingError('Could not load billing info.'))
    api
      .authedJson<{ invoices: InvoiceRow[] }>('/auth/billing/invoices')
      .then((r) => setInvoices(r.invoices))
      .catch(() => setInvoicesError('Could not load invoices. Try again later.'))
  }, [api])

  async function openPortal() {
    setPortalError(null)
    try {
      const { portalUrl } = await api.authedJson<{ portalUrl: string }>(
        '/auth/billing/portal-session',
        { method: 'POST' }
      )
      window.open(portalUrl, '_blank', 'noopener')
    } catch {
      setPortalError('Could not open billing portal. Try again.')
    }
  }

  async function openInvoice(id: string) {
    setInvoicesError(null)
    try {
      const { url } = await api.authedJson<{ url: string }>(`/auth/billing/invoices/${id}/pdf`)
      window.open(url, '_blank', 'noopener')
    } catch {
      setInvoicesError('Could not open invoice PDF. Try again.')
    }
  }

  const isActivePlan = billing?.status.toLowerCase() === 'active'

  return (
    <div className="flex flex-col gap-4">
      <div className="pb-2">
        <h1 className="text-[34px] font-semibold leading-[1.1] tracking-[-0.04em] text-[var(--v2-ink)] sm:text-[40px]">
          Billing
        </h1>
      </div>

      <section className="flex flex-col gap-4 rounded-[22px] bg-[var(--v2-tile)] px-5 py-5.5 sm:flex-row sm:items-center sm:justify-between sm:px-7 sm:py-6.5">
        <div className="flex flex-col gap-2">
          <h2 className="text-[15px] font-semibold leading-[1.25] text-[var(--v2-ink)]">
            Subscription
          </h2>

          {billingError ? (
            <p role="alert" className="text-[14.5px] leading-[1.4] text-[var(--v2-word-red)]">
              {billingError}
            </p>
          ) : billing ? (
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-[26px] font-semibold leading-[1.15] tracking-[-0.03em] text-[var(--v2-ink)] capitalize sm:text-[28px]">
                {billing.plan}
              </span>
              <span aria-hidden="true" className="text-[16px] text-[var(--v2-ink-faint)]">
                ·
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className={`size-2 shrink-0 rounded-full ${
                    isActivePlan ? 'bg-[var(--v2-word-green)]' : 'bg-[var(--v2-ink-faint)]'
                  }`}
                />
                <span
                  className={`text-[15.5px] font-medium leading-5 capitalize sm:text-[16px] ${
                    isActivePlan ? 'text-[var(--v2-badge-sage-fg)]' : 'text-[var(--v2-ink-soft)]'
                  }`}
                >
                  {formatStatusLabel(billing.status)}
                </span>
              </span>
            </div>
          ) : (
            <p className="text-[15px] leading-5 text-[var(--v2-ink-soft)]">Loading…</p>
          )}

          {portalError ? (
            <p role="alert" className="text-[14px] leading-[1.4] text-[var(--v2-word-red)]">
              {portalError}
            </p>
          ) : null}
        </div>

        <button
          type="button"
          onClick={() => void openPortal()}
          className="inline-flex h-11 w-full shrink-0 cursor-pointer items-center justify-center gap-2 rounded-[11px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] px-4.5 text-[15px] font-medium text-[var(--v2-ink)] transition-colors hover:bg-[var(--v2-surface-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2 sm:w-auto"
        >
          <CardIcon />
          <span>Manage payment method</span>
        </button>
      </section>

      <section className="flex flex-col gap-3 rounded-[22px] bg-[var(--v2-tile)] px-3.5 pb-3.5 pt-5.5 sm:px-7 sm:pb-6 sm:pt-6.5">
        <h2 className="px-1.5 text-[15px] font-semibold leading-[1.25] text-[var(--v2-ink)] sm:px-0">
          Invoices
        </h2>

        <div className="rounded-[14px] bg-[var(--v2-sheet)] px-4 sm:px-4.5">
          {invoicesError ? (
            <p role="alert" className="py-4 text-[14.5px] leading-[1.45] text-[var(--v2-word-red)]">
              {invoicesError}
            </p>
          ) : invoices.length === 0 ? (
            <p className="py-4 text-[14.5px] leading-[1.45] text-[var(--v2-ink-soft)]">
              No invoices yet.
            </p>
          ) : (
            <ul className="divide-y divide-[var(--v2-rule)]">
              {invoices.map((inv) => {
                const isCompleted =
                  inv.status.toLowerCase() === 'completed' || inv.status.toLowerCase() === 'paid'
                const formattedAmount = `${(Number(inv.amount) / 100).toFixed(2)} ${inv.currency}`

                return (
                  <li
                    key={inv.id}
                    className="flex items-center justify-between gap-4 py-3.5 sm:h-[52px] sm:gap-6 sm:py-0"
                  >
                    <div className="flex min-w-0 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-6">
                      <span className="shrink-0 text-[14.5px] leading-[1.25] tabular-nums text-[var(--v2-ink)] sm:w-[140px] sm:text-[15px]">
                        {inv.billedAt?.slice(0, 10) ?? '—'}
                      </span>
                      <span className="shrink-0 text-[13px] leading-4 tabular-nums text-[var(--v2-ink-soft)] sm:w-[130px] sm:text-[15px] sm:text-[var(--v2-ink)]">
                        {formattedAmount}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-3.5 sm:flex-1 sm:justify-between">
                      <span
                        className={`inline-flex h-5.5 items-center rounded-[6px] px-2 text-[12px] font-medium leading-4 capitalize sm:text-[12.5px] ${
                          isCompleted
                            ? 'bg-[var(--v2-badge-sage-bg)] text-[var(--v2-badge-sage-fg)]'
                            : 'bg-[var(--v2-badge-stone-bg)] text-[var(--v2-badge-stone-fg)]'
                        }`}
                      >
                        {formatStatusLabel(inv.status)}
                      </span>

                      <button
                        type="button"
                        onClick={() => void openInvoice(inv.id)}
                        className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 text-[14px] font-medium text-[var(--v2-badge-warm-accent)] transition-opacity hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] sm:text-[14.5px]"
                      >
                        <DownloadPdfIcon />
                        <span>PDF</span>
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </section>
    </div>
  )
}
