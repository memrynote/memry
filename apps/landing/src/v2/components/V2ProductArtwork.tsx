import { CalendarDays, Compass, Mic } from 'lucide-react'
import type { ProductItem } from '../data/product-menu'
import type { V2Theme } from '../types'
import { MemryMark } from './V2Primitives'

const WAVE = [
  5, 9, 6, 11, 18, 15, 12, 23, 33, 24, 11, 15, 24, 27, 19, 9, 4, 8, 13, 6, 9, 15, 28, 32, 19, 10,
  25, 37, 24, 26, 10, 7, 5, 9, 13, 15, 25, 20, 31, 10, 21, 17, 9, 6, 13, 24, 29, 19, 14, 10, 13, 8,
  5, 8, 5
].map((height, x) => `M${x * 4 + 1} ${21 - height / 2}v${height}`)

const SCENE_CROPS = {
  tasks: '-224px -66px / 1230px',
  journal: '-246px -293px / 840px',
  calendar: '-267px -171px / 1000px',
  agent: '-1502px -212px / 1850px'
}

function IntegrationMap() {
  return (
    <div className="relative flex h-full flex-col justify-evenly bg-[radial-gradient(circle_at_81%_50%,#ff671a24,transparent_40%)] ps-[5%]">
      <svg
        viewBox="0 0 348 204"
        className="absolute inset-0 size-full rtl:-scale-x-100"
        fill="none"
      >
        <path
          d="M165 46h23c31 0 11 56 51 56h39M165 158h23c31 0 11-56 51-56M165 102h74"
          stroke="var(--v2-ink-faint)"
          strokeWidth="1.4"
          strokeDasharray="3 4"
          strokeLinecap="round"
        />
        <g fill="var(--v2-accent)">
          <circle cx="207" cy="64" r="3" />
          <circle cx="226" cy="102" r="3" />
          <circle cx="189" cy="158" r="3" />
        </g>
      </svg>
      {['Google Calendar', 'CalDAV', 'Readwise'].map((name) => (
        <div
          className="relative flex h-[20%] w-[48%] items-center gap-2 rounded-lg bg-[var(--v2-obj)] px-2 text-[clamp(10px,3.7cqw,13px)] font-medium shadow-[var(--v2-obj-shadow)]"
          key={name}
        >
          {name === 'CalDAV' ? (
            <CalendarDays className="size-5 rounded bg-blue-100 p-0.5 text-blue-700" />
          ) : (
            <span
              className={`grid size-5 place-content-center rounded font-bold ${name === 'Readwise' ? 'bg-yellow-300 text-stone-900' : 'bg-blue-500 text-white'}`}
            >
              {name === 'Readwise' ? 'R' : '31'}
            </span>
          )}
          {name}
        </div>
      ))}
      <div className="absolute end-[10%] top-1/2 grid -translate-y-1/2 aspect-square w-[19%] place-items-center rounded-2xl bg-[var(--v2-obj)] shadow-[var(--v2-obj-shadow)]">
        <MemryMark width={34} height={28} />
      </div>
    </div>
  )
}

function Artwork({ id, theme }: { id: ProductItem['id']; theme: V2Theme }) {
  switch (id) {
    case 'notes':
      return (
        <>
          <div
            className="h-[87px]"
            style={{
              background: "url('/hero-v2/light/notes.webp') -493px -46px / 935px no-repeat"
            }}
          />
          <div className="flex items-center gap-2.5 px-[18px] pt-4 text-[21px] font-semibold tracking-[-0.035em]">
            <Compass className="size-[26px] rounded-lg bg-[var(--v2-badge-warm-bg)] p-1 text-[var(--v2-badge-warm-accent)]" />
            Lisbon Notes
          </div>
          <p className="px-[18px] pt-2.5 leading-[21px]">
            Tram 28 before 8. Coffee in Alfama.
            <br />
            Check the <strong>Food Map</strong> and <strong>Packing List</strong>.
          </p>
        </>
      )
    case 'inbox':
      return (
        <div className="px-[18px] py-4">
          <div className="flex items-center gap-2 text-base font-medium">
            <Mic className="size-[26px] rounded-lg bg-[var(--v2-badge-warm-bg)] p-1 text-[var(--v2-badge-warm-accent)]" />
            Lisbon weekend{' '}
            <span className="ms-auto text-xs text-[var(--v2-ink-soft)]">8:14 AM</span>
          </div>
          <div className="flex h-[68px] items-center justify-between border-b border-[var(--v2-rule)]">
            <span className="grid size-[30px] place-items-center rounded-full bg-[var(--v2-accent)]">
              <span className="h-3 w-2 border-x-[3px] border-white" />
            </span>
            <svg
              width="220"
              height="42"
              viewBox="0 0 220 42"
              strokeWidth="2.5"
              strokeLinecap="round"
            >
              <path d={WAVE.slice(0, 20).join(' ')} stroke="var(--v2-accent)" />
              <path d={WAVE.slice(20).join(' ')} stroke="var(--v2-ink-faint)" />
            </svg>
            <span className="text-xs text-[var(--v2-ink-soft)]">0:42</span>
          </div>
          <p className="mt-3 mb-1 text-xs font-medium text-[var(--v2-ink-soft)]">Transcript</p>
          Take the early tram to Alfama. Save that little café by the cathedral for breakfast.
        </div>
      )
    case 'mobile':
    case 'tablet': {
      const phone = id === 'mobile'
      return (
        <div
          className={`flex h-full justify-center bg-linear-to-br pt-[22px] ${theme === 'dark' ? 'from-[#32343b] to-[#604638]' : 'from-[#f7e2c9] to-[#f3bb94]'}`}
        >
          <div className="absolute inset-0 bg-[repeating-radial-gradient(circle_at_50%_76%,transparent_0_16px,#ffffff55_17px,transparent_18px)]" />
          <div
            className={`relative h-fit overflow-hidden border-[#101010] shadow-xl ring-2 ring-stone-400 ${phone ? 'w-[62%] rounded-[32px] border-[5px]' : 'w-[89%] rounded-[17px] border-8'}`}
          >
            <img
              alt=""
              src={
                phone ? `/hero-v2/iphone/${theme}/inbox.webp` : `/hero-v2/ipad/${theme}/notes.webp`
              }
              className="block w-full"
            />
            {phone && (
              <div className="absolute inset-x-[34%] top-[1.7%] h-[3.6%] rounded-full bg-black" />
            )}
          </div>
        </div>
      )
    }
    case 'integrations':
      return <IntegrationMap />
    default:
      return (
        <div
          className="size-full"
          style={{ background: `url('/hero-v2/${theme}/${id}.webp') ${SCENE_CROPS[id]} no-repeat` }}
        />
      )
  }
}

export function V2ProductArtwork({ id, theme }: { id: ProductItem['id']; theme: V2Theme }) {
  return (
    <div
      aria-hidden="true"
      className="relative mx-auto aspect-[348/204] max-w-[348px] overflow-hidden rounded-[10px] bg-[var(--v2-obj)] shadow-[var(--v2-obj-shadow)] [container-type:inline-size] [&_strong]:font-medium [&_strong]:text-[var(--v2-badge-warm-accent)]"
    >
      <Artwork id={id} theme={theme} />
    </div>
  )
}
