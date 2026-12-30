import { Cloud, Laptop, Lock } from 'lucide-react'

const CIPHER_LINES = [
  'x9fK2·a71Qe0·Zt4mR8·vB3n·L0wq7Y·e2Hs9c',
  'Gk1pD·8uTz·Wm5r0·N7qa·Qe3v·pL8s·Ym2Rt',
  'c4Nw·Hb7x·K0d2·Uf9e·sT6m·Jq1z·Pa8Lv',
  'Xr5g·o2Wd·Fy7k·bN4e·Lm0q·Vt3s·Ie9Hc',
  'Zp6u·Ca1r·Gw8j·nE5d·Qh2o·Ty7b·Ks0f',
  'Ud4m·Rx9a·Bl3p·wQ6e·Hn1c…'
] as const

export function SameNoteVisual() {
  return (
    <div className="mx-auto w-full max-w-[1080px] rounded-[28px] bg-[var(--v2-tile)] p-5 text-start sm:p-8 lg:p-10">
      <div className="grid grid-cols-1 items-center gap-6 lg:grid-cols-[minmax(0,1fr)_160px_minmax(0,1fr)] lg:gap-0">
        {/* Plaintext on Mac */}
        <div className="flex flex-col overflow-hidden rounded-[16px] bg-[var(--v2-sheet)] shadow-[var(--v2-obj-shadow)]">
          <div className="flex items-center justify-between border-b border-[var(--v2-rule)] bg-[var(--v2-surface-subtle)] px-4.5 py-3">
            <div className="flex items-center gap-2">
              <Laptop
                className="size-3.5 shrink-0 text-[var(--v2-badge-warm-accent)]"
                aria-hidden="true"
              />
              <span className="v2-font-ui text-[12px] font-semibold text-[var(--v2-ink)]">
                On your Mac
              </span>
            </div>
            <span className="v2-font-ui text-[11px] text-[var(--v2-ink-faint)]">
              Lisbon Notes.md
            </span>
          </div>
          <div className="flex flex-col gap-3 px-5.5 pt-5 pb-5.5">
            <h2 className="v2-font-heading text-[21px] font-semibold leading-7 text-[var(--v2-ink)]">
              Lisbon weekend
            </h2>
            <div className="flex flex-wrap gap-1.5">
              <span className="v2-feature-badge" data-badge-tone="sage">
                #travel
              </span>
              <span className="v2-feature-badge" data-badge-tone="sage">
                #lisbon
              </span>
            </div>
            <p className="v2-font-ui text-[13px] leading-[1.6] text-[var(--v2-ink-soft)]">
              Day 1: Tram 28 up to Graça, then walk down to the river.
            </p>
            <p className="v2-font-ui text-[13px] leading-[1.6] text-[var(--v2-ink-soft)]">
              Ask Mina about the sardine place she found near Cais do Sodré.
            </p>
            <p className="v2-font-ui text-[13px] leading-[1.6] text-[var(--v2-ink-soft)]">
              Day 2: ferry to Cacilhas before lunch.
            </p>
          </div>
        </div>

        {/* Center encryption bridge */}
        <div className="flex flex-row items-center justify-center gap-3 py-1 lg:flex-col lg:gap-2.5 lg:px-4">
          <div className="flex size-11 shrink-0 items-center justify-center rounded-full bg-[var(--v2-sheet)] text-[var(--v2-badge-warm-accent)] shadow-[var(--v2-obj-shadow)]">
            <Lock className="size-4.5" aria-hidden="true" />
          </div>
          <div className="flex flex-col items-start lg:items-center">
            <span className="v2-font-ui text-[12px] font-semibold leading-4 text-[var(--v2-ink)]">
              Encrypted here
            </span>
            <span className="v2-font-mono text-[10.5px] leading-4 text-[var(--v2-ink-soft)]">
              XChaCha20-Poly1305
            </span>
          </div>
          <span
            aria-hidden="true"
            className="hidden h-px w-28 border-t-[1.5px] border-dotted border-[var(--v2-rule-strong)] lg:block"
          />
        </div>

        {/* Ciphertext on server */}
        <div className="flex flex-col overflow-hidden rounded-[16px] bg-[var(--v2-sheet)] shadow-[var(--v2-obj-shadow)]">
          <div className="flex items-center justify-between border-b border-[var(--v2-rule)] bg-[var(--v2-surface-subtle)] px-4.5 py-3">
            <div className="flex items-center gap-2">
              <Cloud
                className="size-3.5 shrink-0 text-[var(--v2-badge-sky-fg)]"
                aria-hidden="true"
              />
              <span className="v2-font-ui text-[12px] font-semibold text-[var(--v2-ink)]">
                On our server
              </span>
            </div>
            <span className="v2-font-ui text-[11px] text-[var(--v2-ink-faint)]">sync_items</span>
          </div>
          <div className="flex flex-col gap-3.5 px-5.5 pt-5 pb-5.5">
            <div className="v2-font-mono flex flex-col gap-1 overflow-x-auto text-[11.5px] leading-5 text-[var(--v2-ink-soft)]">
              {CIPHER_LINES.map((line) => (
                <span key={line} className="whitespace-nowrap">
                  {line}
                </span>
              ))}
            </div>
            <div className="flex flex-wrap gap-1.5 pt-1">
              {['type: note', '4,312 bytes', '09:41'].map((chip) => (
                <span
                  key={chip}
                  className="v2-font-mono inline-flex h-5.5 items-center rounded-[6px] bg-[var(--v2-tile)] px-2 text-[10px] text-[var(--v2-ink-soft)]"
                >
                  {chip}
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
