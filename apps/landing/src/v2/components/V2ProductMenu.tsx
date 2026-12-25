import { useState } from 'react'
import { Link } from 'react-router'
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  CalendarDays,
  ChevronRight,
  FileText,
  Inbox,
  ListChecks,
  Puzzle,
  Scissors,
  Smartphone,
  Sparkles,
  Tablet,
  Terminal
} from 'lucide-react'
import {
  PRODUCT_APPS,
  PRODUCT_FEATURES,
  PRODUCT_SHORTCUTS,
  type ProductItem
} from '../data/product-menu'
import { usePanelHover } from '../lib/nav-hover'
import type { V2Theme } from '../types'
import { V2ProductArtwork } from './V2ProductArtwork'

const ICONS = {
  notes: FileText,
  inbox: Inbox,
  tasks: ListChecks,
  journal: BookOpen,
  calendar: CalendarDays,
  agent: Sparkles,
  mobile: Smartphone,
  tablet: Tablet,
  integrations: Puzzle
}

type MenuProps = {
  theme: V2Theme
  mobile?: boolean
  onNavigate: () => void
}

export function V2ProductMenu({ theme, mobile, onNavigate }: MenuProps) {
  const [active, setActive] = useState<ProductItem | null>(mobile ? null : PRODUCT_FEATURES[0])
  const { panel, activate, cancel } = usePanelHover()

  const renderItem = (item: ProductItem) => {
    const Icon = ICONS[item.id]
    const selected = active === item
    const label = (
      <>
        <Icon
          size={17}
          strokeWidth={1.75}
          aria-hidden="true"
          className="text-[var(--v2-ink-soft)]"
        />
        {item.label}
        {'device' in item ? (
          <span className="ms-auto text-xs font-normal text-[var(--v2-ink-soft)]">
            {item.device} · Beta
          </span>
        ) : (
          <ChevronRight
            size={14}
            aria-hidden="true"
            className="invisible ms-auto rtl:-scale-x-100"
          />
        )}
      </>
    )
    const rowClass = `flex h-11 flex-1 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-start font-medium transition-none lg:h-[34px] [&>svg]:transition-none ${mobile ? '' : 'v2-product-row'} ${selected ? 'v2-product-selected' : ''}`
    const related = 'related' in item && (
      <Link
        to={item.related.to}
        onClick={onNavigate}
        className="inline-flex items-center gap-1.5 rounded-md py-2 font-medium hover:text-[var(--v2-badge-warm-accent)]"
      >
        {item.id === 'inbox' ? (
          <Scissors size={15} aria-hidden="true" />
        ) : (
          <Terminal size={15} aria-hidden="true" />
        )}
        {item.related.label}
        <ArrowUpRight size={14} aria-hidden="true" className="rtl:-scale-x-100" />
      </Link>
    )

    return (
      <div key={item.id}>
        <div
          className="flex items-center gap-2"
          onPointerMove={(event) => {
            if (mobile || selected || event.pointerType !== 'mouse') return
            activate(event, () => setActive(item))
          }}
          onPointerLeave={cancel}
          onFocus={() => {
            cancel()
            if (!mobile) setActive(item)
          }}
        >
          {item.to ? (
            <Link to={item.to} className={rowClass} onClick={onNavigate}>
              {label}
            </Link>
          ) : (
            <button
              type="button"
              aria-expanded={selected}
              className={rowClass}
              onClick={() => setActive(mobile && selected ? null : item)}
            >
              {label}
            </button>
          )}
          {mobile && related}
        </div>
        {selected && (
          <div
            ref={panel}
            className="bg-[color-mix(in_srgb,var(--v2-surface-subtle)_18%,transparent)] p-3 lg:absolute lg:inset-y-0 lg:end-0 lg:w-[396px] lg:border-s lg:border-[var(--v2-rule)] lg:p-6 lg:ps-[23px]"
          >
            <V2ProductArtwork id={item.id} theme={theme} />
            <p className="mt-5 text-[21px] leading-[27px] font-semibold tracking-[-0.035em]">
              {item.title}
            </p>
            <p className="mt-1.5 text-sm leading-5 font-normal text-[var(--v2-ink-soft)]">
              {item.description}
            </p>
            {!mobile && (
              <div className="mt-4 flex items-center justify-between">
                {item.to && (
                  <Link
                    to={item.to}
                    tabIndex={-1}
                    onClick={onNavigate}
                    className="inline-flex items-center gap-1.5 rounded-md py-2 font-semibold text-[var(--v2-badge-warm-accent)] hover:underline"
                  >
                    {item.id === 'mobile' ? 'Join the iOS beta' : `Explore ${item.label}`}
                    <ArrowRight size={16} aria-hidden="true" className="rtl:-scale-x-100" />
                  </Link>
                )}
                {related}
              </div>
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <>
      <div className="v2-product-list relative px-2.5 pt-3 pb-2.5 lg:pe-[406px]">
        <div className="flex h-8 items-center justify-between px-2.5 pb-1 text-[13px] font-medium text-[var(--v2-ink-soft)]">
          Features
          <Link
            to="/features"
            onClick={onNavigate}
            className="flex items-center gap-1 rounded text-[var(--v2-badge-warm-accent)] hover:underline"
          >
            All features <ArrowRight size={15} aria-hidden="true" className="rtl:-scale-x-100" />
          </Link>
        </div>
        {PRODUCT_FEATURES.map(renderItem)}
        <div className="mx-2.5 mt-[9px] flex h-[35px] items-end border-t border-[var(--v2-rule)] pb-1 text-[13px] font-medium text-[var(--v2-ink-soft)]">
          Apps &amp; integrations
        </div>
        {PRODUCT_APPS.map(renderItem)}
      </div>
      <div className="flex flex-col border-t border-[var(--v2-rule)] px-4 py-2 lg:h-14 lg:flex-row lg:items-center lg:justify-between lg:px-6">
        {PRODUCT_SHORTCUTS.map(({ label, links }) => (
          <div
            key={label}
            className="flex flex-wrap items-center gap-x-4 font-medium lg:gap-x-5 lg:last:border-s lg:last:border-[var(--v2-rule-strong)] lg:last:ps-20"
          >
            <span className="text-[13px] font-normal text-[var(--v2-ink-soft)]">{label}</span>
            {links.map((link) => (
              <Link
                key={link.label}
                to={link.to}
                onClick={onNavigate}
                className="rounded py-2 hover:text-[var(--v2-badge-warm-accent)]"
              >
                {link.label}
              </Link>
            ))}
          </div>
        ))}
      </div>
    </>
  )
}
