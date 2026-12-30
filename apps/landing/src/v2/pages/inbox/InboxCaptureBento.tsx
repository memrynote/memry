import { useState } from 'react'
import { BentoTile, ChapterHeading, RailChapter } from '@/v2/components/V2Primitives'
import { VOICE_WAVEFORM_HEIGHTS } from './inbox-data'

function QuickCaptureTile() {
  const [captured, setCaptured] = useState(false)

  return (
    <BentoTile
      title="⌘⇧Space from any app."
      description="A small window opens on top of what you are doing. Type, paste, drop a PDF or record."
    >
      <div className="v2-font-ui flex flex-col gap-3">
        <div className="flex justify-center gap-1.5">
          {['⌘', '⇧', 'Space'].map((keycap) => (
            <kbd
              key={keycap}
              className="flex h-[34px] min-w-[34px] items-center justify-center rounded-[8px] border border-b-[3px] border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] px-2.5 text-[13px] font-medium text-[var(--v2-ink)] shadow-xs"
            >
              {keycap}
            </kbd>
          ))}
        </div>

        <div className="v2-obj flex flex-col overflow-hidden">
          <div className="flex items-start gap-2.5 px-4 pb-4.5 pt-4">
            <p className="flex-1 text-[14px] leading-[21px] text-[var(--v2-ink)]">
              {captured ? (
                <span className="text-[var(--v2-green)]">Saved to Inbox · ready to file</span>
              ) : (
                'Ask Mina if Sunday works for the beach'
              )}
            </p>
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              aria-hidden="true"
              className="mt-0.5 shrink-0 text-[var(--v2-ink-faint)]"
            >
              <path
                d="m21 11-9 9a5 5 0 0 1-7-7l9-9a3.5 3.5 0 0 1 5 5l-9 9a2 2 0 0 1-3-3l8-8"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
            </svg>
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              aria-hidden="true"
              className="mt-0.5 shrink-0 text-[var(--v2-ink-faint)]"
            >
              <path
                d="M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zM5 11a7 7 0 0 0 14 0M12 18v3"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
            </svg>
          </div>

          <div className="flex items-center justify-between border-t border-[var(--v2-rule)] px-3.5 py-2">
            <button
              type="button"
              onClick={() => setCaptured(false)}
              className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--v2-ink-faint)] hover:text-[var(--v2-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
            >
              <kbd className="v2-font-mono flex h-[18px] items-center rounded-[4px] border border-[var(--v2-rule)] bg-[var(--v2-surface-muted)] px-1.5 text-[10px] font-medium text-[var(--v2-ink-soft)]">
                Esc
              </kbd>
              <span>{captured ? 'Reset' : 'Close'}</span>
            </button>

            <button
              type="button"
              onClick={() => setCaptured((prev) => !prev)}
              className="flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-[var(--v2-word-orange)] hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
            >
              <kbd className="v2-font-mono flex h-[18px] items-center rounded-[4px] border border-[var(--v2-badge-warm-border)] bg-[var(--v2-badge-warm-bg)] px-1.5 text-[10px] font-medium text-[var(--v2-badge-warm-fg)]">
                ⌘ ↵
              </kbd>
              <span>{captured ? 'Captured' : 'Capture'}</span>
            </button>
          </div>
        </div>
      </div>
    </BentoTile>
  )
}

function VoiceMemosTile() {
  const [playing, setPlaying] = useState(false)

  return (
    <BentoTile
      title="Voice memos, written down."
      description="Whisper turns speech into text you can edit. By default it runs on your device."
    >
      <div className="v2-obj v2-font-ui flex flex-col gap-3 p-4">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            aria-label={playing ? 'Pause voice memo preview' : 'Play voice memo preview'}
            aria-pressed={playing}
            onClick={() => setPlaying((prev) => !prev)}
            className="flex size-[30px] shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--v2-ink)] text-[var(--v2-ground)] transition-transform active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
          >
            {playing ? (
              <svg width="10" height="10" viewBox="0 0 24 24" aria-hidden="true">
                <rect x="6" y="4" width="4" height="16" rx="1" fill="currentColor" />
                <rect x="14" y="4" width="4" height="16" rx="1" fill="currentColor" />
              </svg>
            ) : (
              <svg width="11" height="11" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M7 4v16l13-8z" fill="currentColor" />
              </svg>
            )}
          </button>

          <div className="flex h-[30px] flex-1 items-center gap-[3px]" aria-hidden="true">
            {VOICE_WAVEFORM_HEIGHTS.map((heightPx, idx) => {
              const barKey = `bar-${idx}-${heightPx}`
              const lit = !playing || idx < 14
              return (
                <span
                  key={barKey}
                  style={{ height: `${heightPx}px` }}
                  className={`flex-1 rounded-[2px] transition-colors duration-200 ${
                    lit
                      ? 'bg-[var(--v2-word-orange)]'
                      : 'bg-[color-mix(in_oklab,var(--v2-word-orange)_32%,transparent)]'
                  }`}
                />
              )
            })}
          </div>

          <span className="v2-font-mono shrink-0 text-[11px] leading-3.5 text-[var(--v2-ink-soft)] tabular-nums">
            {playing ? '0:24' : '0:42'}
          </span>
        </div>

        <div className="flex flex-col gap-1.5 rounded-[10px] bg-[var(--v2-surface-subtle)] p-3">
          <span className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--v2-ink-faint)]">
            TRANSCRIPT
          </span>
          <p className="text-[12.5px] leading-[19px] text-[var(--v2-ink)]">
            Book the ferry before ten, ask Mina about Sunday, and try the custard place near the
            tram stop.
          </p>
        </div>

        <div className="flex items-center gap-1.5 text-[var(--v2-ink-soft)]">
          <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
            <rect
              x="5"
              y="11"
              width="14"
              height="10"
              rx="2"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            />
            <path d="M8 11V8a4 4 0 0 1 8 0v3" fill="none" stroke="currentColor" strokeWidth="2" />
          </svg>
          <span className="text-[11px] leading-3.5">Whisper · on this device</span>
        </div>
      </div>
    </BentoTile>
  )
}

function LinksArriveWholeTile() {
  return (
    <BentoTile
      title="Links arrive whole."
      description="Paste a link and its title, description, image and site icon come along."
    >
      <div className="v2-obj v2-font-ui flex flex-col overflow-hidden">
        <div
          aria-hidden="true"
          className="h-[110px] w-full shrink-0"
          style={{
            backgroundImage: 'linear-gradient(135deg, #F6C9A8 0%, #E9A07A 45%, #8FB3C9 100%)'
          }}
        />
        <div className="flex flex-col gap-1.5 px-4 pb-4 pt-3.5">
          <div className="flex items-center gap-1.5">
            <span className="flex size-4 shrink-0 items-center justify-center rounded-[4px] bg-[var(--v2-ink)] text-[9px] font-bold text-[var(--v2-ground)]">
              A
            </span>
            <span className="text-[11px] leading-3.5 text-[var(--v2-ink-soft)]">
              alfama-tasca.pt
            </span>
          </div>
          <p className="text-[14px] font-semibold leading-[19px] text-[var(--v2-ink)]">
            Tasca do Alfama — menu
          </p>
          <p className="text-[12px] leading-[18px] text-[var(--v2-ink-soft)]">
            Grilled sardines, caldo verde, bread with olive oil. Closed Mondays.
          </p>
        </div>
      </div>
    </BentoTile>
  )
}

export function InboxCaptureBento() {
  return (
    <RailChapter id="inbox-capture">
      <ChapterHeading line1="Catch it from anywhere." line2="Sort it when you’re ready." />
      <div className="grid w-full max-w-[1080px] grid-cols-1 gap-3 lg:grid-cols-3">
        <QuickCaptureTile />
        <VoiceMemosTile />
        <LinksArriveWholeTile />
      </div>
    </RailChapter>
  )
}
