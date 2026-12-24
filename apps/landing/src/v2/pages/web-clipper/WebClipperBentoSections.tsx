import { useState } from 'react'
import { BentoTile, ChapterHeading, MemryMark, RailChapter } from '../../components/V2Primitives'
import { CLIPPER_PERMISSIONS, FOLDER_PICKER_OPTIONS, INBOX_PREVIEW_ITEMS } from './web-clipper-data'

function InboxRowIcon({ kind }: { kind: (typeof INBOX_PREVIEW_ITEMS)[number]['kind'] }) {
  if (kind === 'clip') {
    return (
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="#8B5CC9"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className="shrink-0"
      >
        <circle cx="6" cy="6" r="3" />
        <circle cx="6" cy="18" r="3" />
        <path d="M20 4 8.12 15.88M14.47 14.48 20 20M8.12 8.12 12 12" />
      </svg>
    )
  }
  if (kind === 'link') {
    return (
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="#8B5CC9"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className="shrink-0"
      >
        <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" />
        <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
      </svg>
    )
  }
  if (kind === 'voice') {
    return (
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="#D9A21B"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className="shrink-0"
      >
        <rect x="9" y="3" width="6" height="11" rx="3" />
        <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
      </svg>
    )
  }
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="#3F9A63"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="9" cy="9" r="2" />
      <path d="m21 15-5-5L5 21" />
    </svg>
  )
}

function ReadableChapter() {
  const [shortcutPlatform, setShortcutPlatform] = useState<'mac' | 'win'>('mac')
  const keys = shortcutPlatform === 'mac' ? ['⌘', '⇧', 'S'] : ['Ctrl', 'Shift', 'S']

  return (
    <RailChapter id="readable">
      <ChapterHeading line1="A clean copy," line2="not another bookmark." />

      <div className="grid w-full grid-cols-1 gap-3 lg:grid-cols-[1.6fr_1fr]">
        <BentoTile
          title="Readable, not raw."
          description="It keeps the article and its link and leaves the page clutter behind. What lands in your vault is a note you can reread, edit and link."
          titleMaxWidthClass="max-w-[35rem]"
          className="pb-0 sm:pb-0"
        >
          <div className="v2-obj flex flex-col rounded-t-[16px] rounded-b-none px-6 pt-6 pb-7 text-start sm:px-7">
            <p className="v2-font-heading text-[24px] font-medium leading-8 tracking-[-0.015em] text-[var(--v2-ink)] sm:text-[28px] sm:leading-9">
              A local’s guide to Lisbon
            </p>
            <div className="flex flex-wrap gap-1.5 pt-3">
              <span className="v2-feature-badge rounded-full" data-badge-tone="rose">
                travel
              </span>
              <span className="v2-feature-badge rounded-full" data-badge-tone="rose">
                lisbon
              </span>
            </div>
            <div className="v2-font-ui flex items-center gap-1.5 pt-3.5 text-[12px] text-[var(--v2-ink-soft)]">
              <svg
                width="10"
                height="10"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="rtl:rotate-180"
              >
                <path d="m9 6 6 6-6 6" />
              </svg>
              <span>Properties · source, author, published, created</span>
            </div>
            <p className="v2-font-ui pt-4.5 text-[14px] text-[var(--v2-accent)] underline decoration-[var(--v2-accent)]/50 underline-offset-4">
              slowlisbon.blog · A local’s guide to Lisbon
            </p>
            <p className="v2-font-ui pt-3 text-[14px] leading-6 text-[var(--v2-ink-soft)]">
              The best trips leave room for wandering. Start in Alfama before the cafés open, and
              keep one afternoon free for the ferry to Cacilhas.
            </p>
            <p className="v2-font-ui pt-2.5 text-[14px] leading-6 text-[var(--v2-ink-soft)]">
              Take Tram 28 up to Graça early, before the queue. Walk down through the lanes instead
              of riding back.
            </p>
          </div>
        </BentoTile>

        <BentoTile
          title="One shortcut."
          description="Press ⌘⇧S to clip the page without opening the popup. On Windows and Linux it is Ctrl+Shift+S."
        >
          <div className="v2-obj flex flex-col items-center gap-5 rounded-[16px] px-5 pt-6 pb-5 text-start">
            <div className="inline-flex rounded-[8px] bg-[var(--v2-surface-muted)] p-0.5">
              <button
                type="button"
                onClick={() => setShortcutPlatform('mac')}
                className={`v2-font-ui cursor-pointer rounded-[6px] px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  shortcutPlatform === 'mac'
                    ? 'bg-[var(--v2-sheet)] text-[var(--v2-ink)] shadow-xs'
                    : 'text-[var(--v2-ink-soft)] hover:text-[var(--v2-ink)]'
                }`}
              >
                macOS
              </button>
              <button
                type="button"
                onClick={() => setShortcutPlatform('win')}
                className={`v2-font-ui cursor-pointer rounded-[6px] px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  shortcutPlatform === 'win'
                    ? 'bg-[var(--v2-sheet)] text-[var(--v2-ink)] shadow-xs'
                    : 'text-[var(--v2-ink-soft)] hover:text-[var(--v2-ink)]'
                }`}
              >
                Windows &amp; Linux
              </button>
            </div>

            <div className="flex items-center gap-2.5">
              {keys.map((key) => (
                <kbd
                  key={key}
                  className="v2-font-ui flex h-15 min-w-15 items-center justify-center rounded-[12px] border border-b-[3px] border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] px-3 text-[20px] font-medium text-[var(--v2-ink)] shadow-xs"
                >
                  {key}
                </kbd>
              ))}
            </div>

            <div className="flex w-full items-center justify-between border-t border-[var(--v2-rule)] pt-3.5">
              <span className="v2-font-ui text-[12px] text-[var(--v2-ink-soft)]">
                Capture this page to memrynote
              </span>
              <span className="v2-font-mono text-[11px] text-[var(--v2-ink-faint)]">
                {shortcutPlatform === 'mac' ? '⌘⇧S' : 'Ctrl+Shift+S'}
              </span>
            </div>
          </div>
        </BentoTile>
      </div>
    </RailChapter>
  )
}

function InboxChapter() {
  const [selectedFolder, setSelectedFolder] =
    useState<(typeof FOLDER_PICKER_OPTIONS)[number]>('Travel')
  const [pdfSent, setPdfSent] = useState(false)

  return (
    <RailChapter id="inbox-flow">
      <ChapterHeading line1="Inbox first." line2="Then where it belongs." />

      <div className="grid w-full grid-cols-1 gap-3 lg:grid-cols-3">
        {/* Lands in Inbox */}
        <BentoTile
          title="Lands in your Inbox."
          description="Every clip arrives there first, safe while you decide what it is."
        >
          <div className="v2-obj flex flex-col gap-0.5 rounded-[16px] px-2 pt-3.5 pb-2.5 text-start">
            <div className="flex items-center justify-between px-2.5 pb-2">
              <span className="v2-font-ui inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.08em] text-[var(--v2-ink-soft)]">
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="var(--v2-accent)"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M22 12h-6l-2 3h-4l-2-3H2" />
                  <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
                </svg>
                INBOX
              </span>
              <span className="v2-font-ui text-[11px] text-[var(--v2-ink-faint)]">4</span>
            </div>

            {INBOX_PREVIEW_ITEMS.map((item) => (
              <div
                key={item.id}
                className={`flex h-9.5 items-center gap-2.5 rounded-[8px] px-2.5 ${
                  item.highlighted ? 'bg-[var(--v2-badge-warm-bg)]' : ''
                }`}
              >
                <InboxRowIcon kind={item.kind} />
                <span
                  className={`v2-font-ui min-w-0 flex-1 truncate text-[13px] ${
                    item.highlighted ? 'font-medium text-[var(--v2-ink)]' : 'text-[var(--v2-ink)]'
                  }`}
                >
                  {item.title}
                </span>
                <span
                  className={`v2-font-ui shrink-0 text-[11px] ${
                    item.highlighted
                      ? 'font-medium text-[var(--v2-badge-warm-accent)]'
                      : 'text-[var(--v2-ink-faint)]'
                  }`}
                >
                  {item.time}
                </span>
              </div>
            ))}
          </div>
        </BentoTile>

        {/* File on the way */}
        <BentoTile
          title="Or file it on the way."
          description="Pick a folder in the popup and the clip goes straight there. Your tags come up as you type."
        >
          <div className="v2-obj flex flex-col gap-2.5 rounded-[16px] p-4 text-start">
            <div className="flex items-center gap-1.5">
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="text-[var(--v2-ink-faint)]"
              >
                <path d="M3 7a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7Z" />
              </svg>
              <span className="v2-font-ui text-[12px] text-[var(--v2-ink-faint)]">Personal /</span>
              <span className="v2-font-ui inline-flex h-6 items-center gap-1 rounded-[6px] border border-[var(--v2-rule-strong)] px-2 text-[12.5px] font-medium text-[var(--v2-ink)]">
                <span>{selectedFolder}</span>
                <svg
                  width="10"
                  height="10"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </span>
            </div>

            <div className="flex flex-col gap-px rounded-[10px] border border-[var(--v2-rule)] bg-[var(--v2-surface-subtle)] p-1.5">
              {FOLDER_PICKER_OPTIONS.map((folder) => {
                const isSelected = folder === selectedFolder
                return (
                  <button
                    key={folder}
                    type="button"
                    onClick={() => setSelectedFolder(folder)}
                    className={`v2-font-ui flex h-8 cursor-pointer items-center justify-between rounded-[6px] px-2.5 text-start text-[13px] transition-colors ${
                      isSelected
                        ? 'bg-[var(--v2-surface-muted)] font-medium text-[var(--v2-ink)]'
                        : 'text-[var(--v2-ink-soft)] hover:bg-[var(--v2-surface-muted)]/60 hover:text-[var(--v2-ink)]'
                    }`}
                  >
                    <span>{folder}</span>
                    {isSelected && (
                      <svg
                        width="13"
                        height="13"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M5 12l5 5L20 7" />
                      </svg>
                    )}
                  </button>
                )
              })}
            </div>
          </div>
        </BentoTile>

        {/* PDFs too */}
        <BentoTile
          title="PDFs too."
          description="Open a PDF in a tab and send it. The file is saved in your vault with its link."
        >
          <div className="v2-obj flex flex-col gap-3 rounded-[16px] p-4 text-start">
            <div className="flex items-center gap-2">
              <span className="v2-font-ui flex size-4 items-center justify-center rounded-[4px] bg-[var(--v2-surface-muted)] text-[9px] font-bold text-[var(--v2-ink-soft)]">
                S
              </span>
              <span className="v2-font-ui text-[12px] text-[var(--v2-ink-soft)]">
                slowlisbon.blog
              </span>
              <span className="v2-feature-badge h-4.5 px-1.5 text-[10px]" data-badge-tone="stone">
                PDF
              </span>
            </div>

            <p className="v2-font-ui text-[15px] font-semibold leading-5 text-[var(--v2-ink)]">
              Ferry to Cacilhas — summer timetable
            </p>

            <div className="flex items-center gap-2.5 rounded-[9px] border border-[var(--v2-rule)] p-2.5">
              <span className="v2-font-ui flex h-8.5 w-7 shrink-0 items-end justify-center rounded-[4px] bg-[var(--v2-badge-rose-bg)] pb-1 text-[8px] font-bold text-[var(--v2-badge-rose-fg)]">
                PDF
              </span>
              <div className="min-w-0">
                <p className="v2-font-ui truncate text-[12.5px] font-medium text-[var(--v2-ink)]">
                  cacilhas-timetable.pdf
                </p>
                <p className="v2-font-ui text-[11px] text-[var(--v2-ink-faint)]">From this tab</p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setPdfSent((v) => !v)}
              className={`v2-font-ui flex h-9.5 w-full cursor-pointer items-center justify-center rounded-[8px] text-[13px] font-medium transition-colors ${
                pdfSent
                  ? 'bg-[var(--v2-green)] text-white'
                  : 'bg-[var(--v2-ink)] text-[var(--v2-paper)] hover:opacity-90'
              }`}
            >
              {pdfSent ? 'Saved to vault' : 'Send to memrynote'}
            </button>
          </div>
        </BentoTile>
      </div>
    </RailChapter>
  )
}

function PrivateChapter() {
  return (
    <RailChapter id="private">
      <ChapterHeading line1="It talks to your computer." line2="Nobody else." />

      <div className="grid w-full grid-cols-1 gap-3 lg:grid-cols-2">
        {/* Local loopback diagram */}
        <BentoTile
          title="Local, start to finish."
          description="It sends to the memrynote app on 127.0.0.1, never to our servers. With sync on, the clip is end-to-end encrypted like any note."
        >
          <div className="v2-obj flex flex-col gap-5 rounded-[16px] p-5 text-start">
            <div className="grid grid-cols-[1fr_auto_1fr_auto_1fr] items-start gap-1">
              <div className="flex flex-col items-center gap-1.5 text-center">
                <span className="flex size-12 items-center justify-center rounded-[12px] border border-[var(--v2-rule)] bg-[var(--v2-tile)] text-[var(--v2-ink-soft)]">
                  <svg
                    width="22"
                    height="22"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <circle cx="12" cy="12" r="9" />
                    <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
                  </svg>
                </span>
                <span className="v2-font-ui text-[12.5px] font-medium text-[var(--v2-ink)]">
                  Your browser
                </span>
                <span className="v2-font-mono text-[10.5px] text-[var(--v2-ink-soft)]">
                  Chrome, Firefox
                </span>
              </div>

              <div className="flex h-12 items-center justify-center text-[var(--v2-ink-faint)]">
                <svg
                  width="26"
                  height="10"
                  viewBox="0 0 26 10"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  className="rtl:rotate-180"
                >
                  <path d="M0 5h22M18 1l4 4-4 4" />
                </svg>
              </div>

              <div className="flex flex-col items-center gap-1.5 text-center">
                <span className="flex size-12 items-center justify-center rounded-[12px] border border-[var(--v2-rule)] bg-[var(--v2-tile)]">
                  <MemryMark width={24} height={20} />
                </span>
                <span className="v2-font-ui text-[12.5px] font-medium text-[var(--v2-ink)]">
                  memrynote
                </span>
                <span className="v2-font-mono text-[10.5px] text-[var(--v2-ink-soft)]">
                  127.0.0.1
                </span>
              </div>

              <div className="flex h-12 items-center justify-center text-[var(--v2-ink-faint)]">
                <svg
                  width="26"
                  height="10"
                  viewBox="0 0 26 10"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  className="rtl:rotate-180"
                >
                  <path d="M0 5h22M18 1l4 4-4 4" />
                </svg>
              </div>

              <div className="flex flex-col items-center gap-1.5 text-center">
                <span className="flex size-12 items-center justify-center rounded-[12px] border border-[var(--v2-rule)] bg-[var(--v2-tile)] text-[var(--v2-ink-soft)]">
                  <svg
                    width="22"
                    height="22"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M3 7a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7Z" />
                  </svg>
                </span>
                <span className="v2-font-ui text-[12.5px] font-medium text-[var(--v2-ink)]">
                  Your vault
                </span>
                <span className="v2-font-mono text-[10.5px] text-[var(--v2-ink-soft)]">
                  ~/Notes
                </span>
              </div>
            </div>

            <div className="flex flex-col">
              <span className="v2-font-ui pb-1.5 text-[11px] font-semibold tracking-[0.08em] text-[var(--v2-ink-faint)]">
                IT ASKS FOR
              </span>
              {CLIPPER_PERMISSIONS.map((row) => (
                <div
                  key={row.permission}
                  className="flex h-8 items-center justify-between border-t border-[var(--v2-rule)]"
                >
                  <span className="v2-font-mono text-[12px] text-[var(--v2-ink)]">
                    {row.permission}
                  </span>
                  <span className="v2-font-ui text-[12px] text-[var(--v2-ink-soft)]">
                    {row.reason}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </BentoTile>

        {/* Offline queue card */}
        <BentoTile
          title="App closed? Nothing lost."
          description="Sending from the popup opens memrynote and saves the clip. A clip from the shortcut waits in a queue and goes in when the app is back."
        >
          <div className="flex items-center justify-center pt-2">
            <div className="v2-obj w-full max-w-[304px] overflow-hidden rounded-[14px] border border-[var(--v2-rule-strong)] text-start">
              <div className="flex h-10.5 items-center gap-2 border-b border-[var(--v2-rule)] bg-[var(--v2-surface-subtle)] px-3.5">
                <MemryMark width={18} height={15} />
                <span className="v2-font-ui text-[13px] font-semibold text-[var(--v2-ink)]">
                  memrynote
                </span>
              </div>
              <div className="flex flex-col items-center gap-2.5 px-5 py-8 text-center">
                <span className="flex size-11 items-center justify-center rounded-full bg-[var(--v2-surface-muted)] text-[var(--v2-ink-soft)]">
                  <svg
                    width="20"
                    height="20"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M7 18a4 4 0 0 1 0-8 5 5 0 0 1 9.6-1.5A3.5 3.5 0 0 1 17 18H7Z" />
                  </svg>
                </span>
                <p className="v2-font-ui text-[14px] font-medium text-[var(--v2-ink)]">
                  Saved offline
                </p>
                <p className="v2-font-ui text-[12px] text-[var(--v2-ink-soft)]">
                  Syncs the next time memrynote opens.
                </p>
              </div>
            </div>
          </div>
        </BentoTile>
      </div>
    </RailChapter>
  )
}

export function WebClipperBentoSections() {
  return (
    <>
      <ReadableChapter />
      <InboxChapter />
      <PrivateChapter />
    </>
  )
}
