import { useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Link } from 'react-router'
import { ArrowUpRight, ChevronDown } from 'lucide-react'
import { LEARN_LINKS, USE_CASE_LINKS } from '../data/nav-links'
import { usePanelHover } from '../lib/nav-hover'
import type { V2Theme } from '../types'
import { V2ProductMenu } from './V2ProductMenu'

const DROPDOWNS = ['Product', 'Use Cases', 'Learn'] as const
type Dropdown = (typeof DROPDOWNS)[number]
type OpenMenu = { label: Dropdown; source: 'hover' | 'click' }
type NavProps = { theme: V2Theme; mobile?: boolean; onNavigate: () => void }

const triggerClass =
  'flex h-10 w-full items-center gap-1.5 rounded-lg px-3 text-[15px] font-normal text-[var(--v2-ink-soft)] focus-visible:outline-2 focus-visible:outline-[var(--v2-green)] lg:h-[30px] lg:w-auto lg:px-2.5 lg:text-[13px]'

function LinkPanel({ menu, onNavigate }: { menu: 'Use Cases' | 'Learn'; onNavigate: () => void }) {
  const useCases = menu === 'Use Cases'
  const items = useCases ? USE_CASE_LINKS : LEARN_LINKS

  return (
    <div className={`grid p-2.5 ${useCases ? 'gap-x-2 gap-y-1 sm:grid-cols-2' : ''}`}>
      {items.map((item) => {
        const { label, icon: Icon, to } = item
        const external = to.startsWith('https://')
        const className =
          'v2-nav-item flex items-center gap-3 rounded-lg px-2.5 py-2.5 font-medium transition-none'
        const content = (
          <>
            <Icon
              size={17}
              strokeWidth={1.75}
              aria-hidden="true"
              className={`shrink-0 ${useCases ? 'mt-0.5 self-start' : 'text-[var(--v2-ink-soft)]'}`}
            />
            <span className="flex-1">
              <span className="flex items-center gap-1">
                {label}
                {external && (
                  <ArrowUpRight
                    size={14}
                    aria-hidden="true"
                    className={`text-[var(--v2-ink-soft)] rtl:-scale-x-100 ${useCases ? '' : 'ms-auto'}`}
                  />
                )}
              </span>
              {'description' in item && (
                <span className="mt-0.5 block text-[13px] leading-[18px] font-normal text-[var(--v2-ink-soft)]">
                  {item.description}
                </span>
              )}
            </span>
          </>
        )

        return external ? (
          <a
            key={label}
            href={to}
            className={className}
            target="_blank"
            rel="noopener noreferrer"
            onClick={onNavigate}
          >
            {content}
          </a>
        ) : (
          <Link key={label} to={to} className={className} onClick={onNavigate}>
            {content}
          </Link>
        )
      })}
    </div>
  )
}

export function V2NavLinks({ theme, mobile, onNavigate }: NavProps) {
  const [menu, setMenu] = useState<OpenMenu | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const panelId = useId()
  const { panel, activate, cancel } = usePanelHover()

  const hover = (event: ReactPointerEvent, label: Dropdown | null) => {
    if (mobile || event.pointerType !== 'mouse' || (menu?.label ?? null) === label) return
    activate(event, () => setMenu(label ? { label, source: 'hover' } : null))
  }

  const navigate = () => {
    cancel()
    setMenu(null)
    onNavigate()
  }

  useEffect(() => {
    if (!menu || mobile) return undefined
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setMenu(null)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (root.current?.contains(document.activeElement)) trigger.current?.focus()
      setMenu(null)
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)
    return () => {
      cancel()
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', escape)
    }
  }, [mobile, menu, cancel])

  return (
    <div
      className="lg:flex lg:items-center"
      onPointerLeave={(event) => {
        if (
          !mobile &&
          event.pointerType === 'mouse' &&
          !event.currentTarget.querySelector(':focus-visible')
        ) {
          setMenu(null)
        }
      }}
    >
      {DROPDOWNS.map((label) => {
        const open = menu?.label === label
        return (
          <div
            key={label}
            ref={open ? root : null}
            className={`lg:flex lg:h-12 lg:items-center ${label === 'Learn' ? 'relative' : ''}`}
            onPointerMove={(event) => hover(event, label)}
            onPointerLeave={cancel}
            onBlur={(event) => {
              if (
                open &&
                !mobile &&
                event.relatedTarget &&
                !event.currentTarget.contains(event.relatedTarget)
              ) {
                setMenu(null)
              }
            }}
          >
            <button
              ref={open ? trigger : null}
              type="button"
              aria-expanded={open}
              aria-controls={open ? panelId : undefined}
              onClick={() => {
                cancel()
                setMenu(open && menu.source === 'click' ? null : { label, source: 'click' })
              }}
              className={`${triggerClass} cursor-pointer justify-between aria-expanded:bg-[var(--v2-tile)]`}
            >
              {label}
              <ChevronDown
                size={14}
                aria-hidden="true"
                className={`transition-transform duration-200 ease-out motion-reduce:transition-none ${open ? 'rotate-180 motion-safe:-translate-y-0.5' : ''}`}
              />
            </button>
            {open && (
              <div ref={panel} id={panelId} className="pt-2 lg:absolute lg:start-0 lg:top-full">
                <div
                  className={`${mobile ? 'bg-[color-mix(in_srgb,var(--v2-sheet)_20%,transparent)]' : 'v2-nav-glass'} rounded-2xl text-sm tracking-[-0.015em] text-[var(--v2-ink)] shadow-[var(--v2-obj-shadow-lift)] [&_:focus-visible]:outline-2 [&_:focus-visible]:outline-[var(--v2-green)] lg:max-h-[calc(100dvh-4rem)] ${label === 'Learn' ? 'lg:w-[232px]' : 'lg:w-[632px]'} lg:overflow-y-auto lg:overscroll-contain`}
                >
                  {label === 'Product' ? (
                    <V2ProductMenu theme={theme} mobile={mobile} onNavigate={navigate} />
                  ) : (
                    <LinkPanel menu={label} onNavigate={navigate} />
                  )}
                </div>
              </div>
            )}
          </div>
        )
      })}
      <Link
        to="/roadmap"
        className={`${triggerClass} hover:text-[var(--v2-ink)]`}
        onPointerMove={(event) => hover(event, null)}
        onPointerLeave={cancel}
        onClick={navigate}
      >
        Roadmap
      </Link>
    </div>
  )
}
