import { GITHUB_URL } from '@/lib/constants'
import { BentoTile, ChapterHeading, RailChapter } from '@/v2/components/V2Primitives'
import { SECURITY_PROTOCOL_CHAPTERS, SECURITY_REPO_FOLDERS } from './security-data'

function QrPatternSvg() {
  const dots: readonly [number, number][] = [
    [36, 0],
    [40, 4],
    [44, 4],
    [36, 8],
    [40, 8],
    [36, 12],
    [44, 12],
    [40, 16],
    [44, 16],
    [36, 20],
    [48, 20],
    [32, 24],
    [44, 24],
    [36, 28],
    [48, 28],
    [12, 32],
    [20, 32],
    [32, 32],
    [40, 32],
    [44, 32],
    [72, 32],
    [76, 32],
    [80, 32],
    [16, 36],
    [36, 36],
    [48, 36],
    [52, 36],
    [60, 36],
    [68, 36],
    [76, 36],
    [16, 40],
    [28, 40],
    [40, 40],
    [52, 40],
    [64, 40],
    [80, 40],
    [12, 44],
    [20, 44],
    [32, 44],
    [52, 44],
    [60, 44],
    [16, 48],
    [32, 48],
    [60, 48],
    [76, 48],
    [32, 52],
    [48, 52],
    [72, 52],
    [32, 56],
    [40, 56],
    [56, 56],
    [68, 56],
    [80, 56],
    [40, 60],
    [48, 60],
    [60, 60],
    [76, 60],
    [32, 64],
    [44, 64],
    [56, 64],
    [76, 64],
    [36, 68],
    [48, 68],
    [60, 68],
    [80, 68],
    [36, 72],
    [48, 72],
    [56, 72],
    [72, 72],
    [64, 76],
    [76, 76],
    [52, 80],
    [64, 80],
    [80, 80]
  ]

  return (
    <svg width="78" height="78" viewBox="0 0 84 84" aria-hidden="true" className="shrink-0">
      <rect x="0" y="0" width="28" height="28" fill="currentColor" />
      <rect x="4" y="4" width="20" height="20" fill="var(--v2-sheet)" />
      <rect x="8" y="8" width="12" height="12" fill="currentColor" />
      <rect x="56" y="0" width="28" height="28" fill="currentColor" />
      <rect x="60" y="4" width="20" height="20" fill="var(--v2-sheet)" />
      <rect x="64" y="8" width="12" height="12" fill="currentColor" />
      <rect x="0" y="56" width="28" height="28" fill="currentColor" />
      <rect x="4" y="60" width="20" height="20" fill="var(--v2-sheet)" />
      <rect x="8" y="64" width="12" height="12" fill="currentColor" />
      {dots.map(([x, y]) => (
        <rect key={`${x}-${y}`} x={x} y={y} width="4" height="4" fill="currentColor" />
      ))}
    </svg>
  )
}

export function SecurityDevicesChapter() {
  return (
    <RailChapter id="devices" bodyClassName="px-5 sm:px-8 lg:px-12 py-20 sm:py-28 lg:py-36">
      <ChapterHeading
        line1="Add a device in person."
        line2="Revoke one when it’s gone."
        className="pb-12 sm:pb-16 lg:pb-18"
      />

      <div className="flex w-full max-w-[1080px] flex-col gap-4.5">
        {/* Row 1: QR code + Revoke */}
        <div className="grid grid-cols-1 gap-4.5 lg:grid-cols-2">
          <BentoTile
            title="Linked by QR code."
            description="Scan from a device you trust and check that both screens show the same six-digit code. Your vault key is sealed to that device’s X25519 public key."
          >
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-3 rounded-[16px] bg-[var(--v2-sheet)] p-3.5 shadow-[var(--v2-obj-shadow)]">
                <span className="v2-font-ui text-[11px] font-semibold text-[var(--v2-ink-soft)]">
                  MacBook Air · Link new device
                </span>
                <div className="flex items-center gap-3">
                  <div className="rounded-[8px] border border-[var(--v2-rule)] p-1.5 text-[var(--v2-ink)]">
                    <QrPatternSvg />
                  </div>
                  <div className="flex flex-col gap-1">
                    <span className="v2-font-ui text-[12px] font-semibold leading-4 text-[var(--v2-ink)]">
                      Scan with your phone
                    </span>
                    <span className="v2-font-mono text-[11px] text-[var(--v2-ink-faint)]">
                      expires 4:52
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex flex-col gap-3 rounded-[16px] bg-[var(--v2-sheet)] p-3.5 shadow-[var(--v2-obj-shadow)]">
                <span className="v2-font-ui text-[11px] font-semibold text-[var(--v2-ink-soft)]">
                  iPhone · Verification code
                </span>
                <div className="flex flex-col gap-2.5">
                  <div className="flex gap-1">
                    {[
                      { pos: 1, digit: '4' },
                      { pos: 2, digit: '1' },
                      { pos: 3, digit: '8' },
                      { pos: 4, digit: '2' },
                      { pos: 5, digit: '0' },
                      { pos: 6, digit: '7' }
                    ].map((item) => (
                      <span
                        key={item.pos}
                        className="v2-font-mono flex h-8.5 w-6.5 items-center justify-center rounded-[7px] bg-[var(--v2-tile)] text-[15px] font-semibold text-[var(--v2-ink)]"
                      >
                        {item.digit}
                      </span>
                    ))}
                  </div>
                  <span className="v2-font-ui text-[11px] leading-3.75 text-[var(--v2-ink-soft)]">
                    Confirm this matches the code on your other device
                  </span>
                </div>
              </div>
            </div>
          </BentoTile>

          <BentoTile
            title="Revoke a lost device."
            description="It loses access to your synced data at once. Files already on that device stay there, so keep its disk encrypted."
          >
            <div className="v2-font-ui flex flex-col overflow-hidden rounded-[16px] bg-[var(--v2-sheet)] shadow-[var(--v2-obj-shadow)]">
              <div className="flex items-center justify-between border-b border-[var(--v2-rule)] px-4 py-3">
                <div className="flex flex-col gap-0.5">
                  <span className="text-[13px] font-semibold text-[var(--v2-ink)]">
                    MacBook Air
                  </span>
                  <span className="text-[11px] text-[var(--v2-ink-soft)]">macOS · active now</span>
                </div>
                <span className="rounded-[6px] bg-[var(--v2-tile)] px-2 py-1 text-[11px] text-[var(--v2-ink-soft)]">
                  This device
                </span>
              </div>
              <div className="flex items-center justify-between border-b border-[var(--v2-rule)] px-4 py-3">
                <div className="flex flex-col gap-0.5">
                  <span className="text-[13px] font-semibold text-[var(--v2-ink)]">iPhone</span>
                  <span className="text-[11px] text-[var(--v2-ink-soft)]">
                    iOS · last seen 2 hours ago
                  </span>
                </div>
                <span className="rounded-[8px] border border-[var(--v2-badge-rose-bg)] bg-[var(--v2-badge-rose-bg)]/40 px-3 py-1 text-[12px] font-medium text-[var(--v2-badge-rose-fg)]">
                  Revoke
                </span>
              </div>
              <div className="flex items-center justify-between px-4 py-3">
                <div className="flex flex-col gap-0.5">
                  <span className="text-[13px] font-semibold text-[var(--v2-ink)]">Work PC</span>
                  <span className="text-[11px] text-[var(--v2-ink-soft)]">
                    Windows · last seen 12 days ago
                  </span>
                </div>
                <span className="rounded-[8px] border border-[var(--v2-badge-rose-bg)] bg-[var(--v2-badge-rose-bg)]/40 px-3 py-1 text-[12px] font-medium text-[var(--v2-badge-rose-fg)]">
                  Revoke
                </span>
              </div>
            </div>
          </BentoTile>
        </div>

        {/* Row 2: Recovery phrase 3-card strip */}
        <BentoTile
          title="We cannot reset your recovery phrase."
          description="We never had it, so there is nothing for us to reset. Write it down and keep it somewhere safe."
          titleMaxWidthClass="max-w-[40rem]"
        >
          <div className="v2-font-ui grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className="flex flex-col gap-3 rounded-[16px] bg-[var(--v2-sheet)] p-4.5 shadow-[var(--v2-obj-shadow)]">
              <div className="flex items-center gap-2">
                <span className="size-2 shrink-0 rounded-[4px] bg-[var(--v2-green)]" />
                <span className="text-[11px] font-semibold uppercase tracking-[0.03em] text-[var(--v2-ink-soft)]">
                  Lost the phrase, one device signed in
                </span>
              </div>
              <p className="text-[14px] font-medium leading-5 text-[var(--v2-ink)]">
                Keep working. On a sync plan, link new devices from the one you still have.
              </p>
            </div>
            <div className="flex flex-col gap-3 rounded-[16px] bg-[var(--v2-sheet)] p-4.5 shadow-[var(--v2-obj-shadow)]">
              <div className="flex items-center gap-2">
                <span className="size-2 shrink-0 rounded-[4px] bg-[var(--v2-word-red)]" />
                <span className="text-[11px] font-semibold uppercase tracking-[0.03em] text-[var(--v2-ink-soft)]">
                  Lost the phrase and every device
                </span>
              </div>
              <p className="text-[14px] font-medium leading-5 text-[var(--v2-ink)]">
                Your synced notes cannot be decrypted again. Not by you, and not by us.
              </p>
            </div>
            <div className="flex flex-col gap-3 rounded-[16px] bg-[var(--v2-sheet)] p-4.5 shadow-[var(--v2-obj-shadow)]">
              <div className="flex items-center gap-2">
                <span className="size-2 shrink-0 rounded-[4px] bg-[var(--v2-word-blue)]" />
                <span className="text-[11px] font-semibold uppercase tracking-[0.03em] text-[var(--v2-ink-soft)]">
                  Files on your computer
                </span>
              </div>
              <p className="text-[14px] font-medium leading-5 text-[var(--v2-ink)]">
                Still plain Markdown in your folder. Any editor can open them.
              </p>
            </div>
          </div>
        </BentoTile>
      </div>
    </RailChapter>
  )
}

export function SecurityWhatElseLeavesChapter() {
  return (
    <RailChapter
      id="what-else-leaves"
      bodyClassName="px-5 sm:px-8 lg:px-12 py-20 sm:py-28 lg:py-36"
    >
      <ChapterHeading
        line1="What else leaves,"
        line2="and how to stop it."
        className="pb-12 sm:pb-16 lg:pb-18"
      />

      <div className="grid w-full max-w-[1080px] grid-cols-1 gap-4.5 lg:grid-cols-2">
        <BentoTile
          title="Usage metrics, never notes."
          description="On by default so we can fix what breaks. A fixed list of events and redacted crash logs, sent to PostHog. One switch turns it off."
        >
          <div className="v2-font-ui flex flex-col overflow-hidden rounded-[16px] bg-[var(--v2-sheet)] shadow-[var(--v2-obj-shadow)]">
            <div className="px-4.5 pt-3.5 pb-1">
              <span className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--v2-ink-faint)]">
                Settings · Privacy
              </span>
            </div>
            <div className="flex items-center justify-between gap-4 border-b border-[var(--v2-rule)] px-4.5 py-3.5">
              <div className="flex flex-col gap-0.75">
                <span className="text-[13px] font-medium text-[var(--v2-ink)]">
                  Share anonymous usage metrics
                </span>
                <span className="text-[11px] leading-3.75 text-[var(--v2-ink-soft)]">
                  Never note content, titles or names. Includes redacted diagnostic logs.
                </span>
              </div>
              <div
                aria-hidden="true"
                className="relative h-5 w-8.5 shrink-0 rounded-full bg-[var(--v2-accent)]"
              >
                <span className="absolute top-0.5 end-0.5 size-4 rounded-full bg-white" />
              </div>
            </div>
            <div className="flex items-center justify-between gap-4 px-4.5 py-3.5">
              <div className="flex flex-col gap-0.75">
                <span className="text-[13px] font-medium text-[var(--v2-ink)]">
                  Send error reports automatically
                </span>
                <span className="text-[11px] leading-3.75 text-[var(--v2-ink-soft)]">
                  Redacted logs when an error screen appears. Off asks each time.
                </span>
              </div>
              <div
                aria-hidden="true"
                className="relative h-5 w-8.5 shrink-0 rounded-full bg-[var(--v2-accent)]"
              >
                <span className="absolute top-0.5 end-0.5 size-4 rounded-full bg-white" />
              </div>
            </div>
          </div>
        </BentoTile>

        <BentoTile
          title="AI is off until you turn it on."
          description="Related notes and voice transcription run on your device. The agent uses your own Claude Code, Codex or local model, and asks before every write."
        >
          <div className="v2-font-ui flex flex-col gap-2.5">
            <div className="flex flex-wrap gap-1.5">
              <span className="inline-flex h-6 items-center gap-1.5 rounded-[7px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-2.25 text-[11px] text-[var(--v2-ink)]">
                <span className="size-1.5 rounded-full bg-[var(--v2-green)]" />
                Ollama · on this Mac
              </span>
              <span className="inline-flex h-6 items-center rounded-[7px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-2.25 text-[11px] text-[var(--v2-ink-soft)]">
                Related notes: on device
              </span>
            </div>
            <div className="flex flex-col gap-3 rounded-[16px] bg-[var(--v2-sheet)] px-4.5 py-4 shadow-[var(--v2-obj-shadow)]">
              <span className="text-[13px] font-semibold text-[var(--v2-ink)]">
                Agent wants to edit Lisbon Notes.md
              </span>
              <div className="v2-font-mono flex flex-col gap-0.75 rounded-[10px] bg-[var(--v2-surface-subtle)] px-3 py-2.5 text-[11px] leading-4 text-[var(--v2-green)]">
                <span>+ ## Day 3: ferry to Cacilhas, 10:20</span>
                <span>+ - [ ] Ask Mina about the sardine place</span>
              </div>
              <div className="flex justify-end gap-2">
                <span className="inline-flex h-7.5 items-center rounded-[8px] border border-[var(--v2-rule-strong)] px-3.5 text-[12px] font-medium text-[var(--v2-ink)]">
                  Reject
                </span>
                <span className="inline-flex h-7.5 items-center rounded-[8px] bg-[var(--v2-ink)] px-3.5 text-[12px] font-medium text-[var(--v2-ground)]">
                  Allow once
                </span>
              </div>
            </div>
          </div>
        </BentoTile>
      </div>
    </RailChapter>
  )
}

export function SecurityOpenSourceChapter() {
  return (
    <RailChapter id="open-source" bodyClassName="px-5 sm:px-8 lg:px-12 py-20 sm:py-28 lg:py-36">
      <ChapterHeading
        line1="Read the code."
        line2="Report what you find."
        className="pb-12 sm:pb-16 lg:pb-18"
      />

      <div className="flex w-full max-w-[1080px] flex-col gap-4.5">
        <div className="grid grid-cols-1 gap-4.5 lg:grid-cols-2">
          <BentoTile
            title="Open source, server included."
            description="The app and the sync server are public under AGPL-3.0. Check how encryption works instead of taking our word for it."
          >
            <div className="flex flex-col overflow-hidden rounded-[16px] bg-[var(--v2-sheet)] shadow-[var(--v2-obj-shadow)]">
              <div className="flex items-center justify-between border-b border-[var(--v2-rule)] bg-[var(--v2-surface-subtle)] px-4.5 py-3">
                <a
                  href={GITHUB_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="v2-font-ui text-[12px] font-semibold text-[var(--v2-ink)] hover:underline"
                >
                  github.com/memrynote/memry
                </a>
                <span className="v2-feature-badge" data-badge-tone="sage">
                  AGPL-3.0
                </span>
              </div>
              {SECURITY_REPO_FOLDERS.map((folder, idx) => (
                <div
                  key={folder.path}
                  className={`flex flex-col gap-0.5 px-4.5 py-2.5 sm:flex-row sm:items-center sm:gap-2.5 ${
                    idx < SECURITY_REPO_FOLDERS.length - 1 ? 'border-b border-[var(--v2-rule)]' : ''
                  }`}
                >
                  <div className="flex items-center gap-2.5 sm:w-44 sm:shrink-0">
                    <svg
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      aria-hidden="true"
                      className="shrink-0"
                    >
                      <path
                        d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"
                        fill="#5B9BD5"
                      />
                    </svg>
                    <span className="v2-font-mono text-[12px] text-[var(--v2-ink)]">
                      {folder.path}
                    </span>
                  </div>
                  <span className="v2-font-ui text-[12px] text-[var(--v2-ink-soft)]">
                    {folder.desc}
                  </span>
                </div>
              ))}
            </div>
          </BentoTile>

          <BentoTile
            title="A written sync protocol."
            description="Every key, envelope and signature is specified, with test vectors the desktop app and the iPhone core both have to pass."
          >
            <div className="flex flex-col overflow-hidden rounded-[16px] bg-[var(--v2-sheet)] shadow-[var(--v2-obj-shadow)]">
              <div className="border-b border-[var(--v2-rule)] bg-[var(--v2-surface-subtle)] px-4.5 py-3">
                <span className="v2-font-ui text-[12px] font-semibold text-[var(--v2-ink)]">
                  docs/protocol
                </span>
              </div>
              {SECURITY_PROTOCOL_CHAPTERS.map((ch, idx) => (
                <div
                  key={ch.num}
                  className={`flex items-center gap-3 px-4.5 py-2.5 ${
                    idx < SECURITY_PROTOCOL_CHAPTERS.length - 1
                      ? 'border-b border-[var(--v2-rule)]'
                      : ''
                  }`}
                >
                  <span className="v2-font-mono w-5 shrink-0 text-[11px] text-[var(--v2-ink-faint)]">
                    {ch.num}
                  </span>
                  <span className="v2-font-ui text-[13px] text-[var(--v2-ink)]">{ch.title}</span>
                </div>
              ))}
            </div>
          </BentoTile>
        </div>

        {/* Vulnerability disclosure strip */}
        <div className="flex flex-col items-start justify-between gap-5 rounded-[24px] bg-[var(--v2-tile)] px-6 py-7 sm:flex-row sm:items-center sm:px-8">
          <div className="flex flex-col gap-1">
            <h3 className="text-[20px] font-semibold leading-7 tracking-[-0.02em] text-[var(--v2-ink)] sm:text-[22px]">
              Found a vulnerability?
            </h3>
            <p className="text-[15px] leading-5.5 text-[var(--v2-ink-soft)]">
              Report it privately. We acknowledge every report within 24 hours.
            </p>
          </div>
          <div className="flex flex-wrap gap-2.5">
            <a
              href={`${GITHUB_URL}/security/advisories/new`}
              target="_blank"
              rel="noopener noreferrer"
              className="v2-btn v2-btn-ghost h-11 rounded-[11px] px-4.5 text-[15px]"
            >
              Report on GitHub
            </a>
            <a
              href="mailto:security@memrynote.com"
              className="v2-btn v2-btn-primary h-11 rounded-[11px] px-4.5 text-[15px]"
            >
              security@memrynote.com
            </a>
          </div>
        </div>
      </div>
    </RailChapter>
  )
}
