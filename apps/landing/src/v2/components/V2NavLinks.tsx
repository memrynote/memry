import { useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Link, useLocation } from 'react-router'
import { ChevronDown } from 'lucide-react'
import { isNavDestinationActive } from '../lib/nav-active'
import { usePanelHover } from '../lib/nav-hover'
import type { V2Theme } from '../types'
import { V2ProductMenu } from './V2ProductMenu'

const DIRECT_LINKS = [
  { label: 'Features', to: '/features' },
  { label: 'Pricing', to: '/pricing' },
  { label: 'Roadmap', to: '/roadmap' }
] as const
type NavProps = { theme: V2Theme; mobile?: boolean; onNavigate: () => void }

const triggerBaseClass =
  'flex h-10 w-full items-center gap-1.5 rounded-lg px-3 text-[15px] focus-visible:outline-2 focus-visible:outline-[var(--v2-green)] lg:h-[30px] lg:w-auto lg:px-2.5 lg:text-[13px]'

export function V2NavLinks({ theme, mobile, onNavigate }: NavProps) {
  const { pathname, hash } = useLocation()
  // How the product menu was opened. A click keeps one opened by hover, and closes its own.
  const [menu, setMenu] = useState<'hover' | 'click' | null>(null)
  const open = menu !== null
  const trigger = useRef<HTMLButtonElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const panelId = useId()
  const { panel, activate, cancel } = usePanelHover()

  const hover = (event: ReactPointerEvent, over: boolean) => {
    if (mobile || event.pointerType !== 'mouse' || open === over) return
    activate(event, () => setMenu(over ? 'hover' : null))
  }

  const navigate = () => {
    cancel()
    setMenu(null)
    onNavigate()
  }

  useEffect(() => {
    if (!open || mobile) return undefined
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
  }, [mobile, open, cancel])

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
      <div
        ref={root}
        className="lg:flex lg:h-12 lg:items-center"
        onPointerMove={(event) => hover(event, true)}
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
          ref={trigger}
          type="button"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={() => {
            cancel()
            setMenu(menu === 'click' ? null : 'click')
          }}
          className={`${triggerBaseClass} cursor-pointer justify-between font-normal text-[var(--v2-ink-soft)] aria-expanded:bg-[var(--v2-tile)]`}
        >
          Product
          <ChevronDown
            size={14}
            aria-hidden="true"
            className={`transition-transform duration-200 ease-out motion-reduce:transition-none ${open ? 'rotate-180 motion-safe:-translate-y-0.5' : ''}`}
          />
        </button>
        {open && (
          <div ref={panel} id={panelId} className="pt-2 lg:absolute lg:start-0 lg:top-full">
            <div
              className={`${mobile ? 'bg-[color-mix(in_srgb,var(--v2-sheet)_20%,transparent)]' : 'v2-nav-glass'} rounded-2xl text-sm tracking-[-0.015em] text-[var(--v2-ink)] shadow-[var(--v2-obj-shadow-lift)] [&_:focus-visible]:outline-2 [&_:focus-visible]:outline-[var(--v2-green)] lg:max-h-[calc(100dvh-4rem)] lg:w-[632px] lg:overflow-y-auto lg:overscroll-contain`}
            >
              <V2ProductMenu theme={theme} mobile={mobile} onNavigate={navigate} />
            </div>
          </div>
        )}
      </div>
      {DIRECT_LINKS.map(({ label, to }) => {
        const current = isNavDestinationActive(to, pathname, hash)
        return (
          <Link
            key={to}
            to={to}
            aria-current={current ? 'page' : undefined}
            className={`${triggerBaseClass} ${
              current
                ? 'font-medium text-[var(--v2-ink)]'
                : 'font-normal text-[var(--v2-ink-soft)] hover:text-[var(--v2-ink)]'
            }`}
            onPointerMove={(event) => hover(event, false)}
            onPointerLeave={cancel}
            onClick={navigate}
          >
            {label}
          </Link>
        )
      })}
    </div>
  )
}
