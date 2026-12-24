import { useState } from 'react'
import { BentoTile, ChapterHeading, RailChapter } from '../../components/V2Primitives'
import { CLI_COMMANDS, JSON_PIPE_LINES, type CliCommandEntry } from './cli-data'

function SetupChapter() {
  return (
    <RailChapter id="setup">
      <ChapterHeading line1="Turn it on once." line2="No brew, no npm." />

      <div className="grid w-full grid-cols-1 gap-3 lg:grid-cols-3">
        {/* Step 1 */}
        <BentoTile
          title="Get the desktop app."
          description="The command ships inside it, on macOS, Windows and Linux."
        >
          <div className="v2-obj flex flex-col rounded-[16px] px-4 pt-3.5 pb-1 text-start">
            <div className="flex items-center gap-2 pb-2.5">
              <span className="v2-font-mono flex size-6.5 shrink-0 items-center justify-center rounded-full bg-[var(--v2-ink)] text-[12px] text-[var(--v2-paper)]">
                1
              </span>
              <span className="v2-font-ui text-[12px] font-medium text-[var(--v2-ink-soft)]">
                Download memrynote
              </span>
            </div>

            {[
              { os: 'macOS', pkg: '.dmg · Homebrew' },
              { os: 'Windows', pkg: '.exe' },
              { os: 'Linux', pkg: '.AppImage · .deb' }
            ].map((row) => (
              <div
                key={row.os}
                className="flex h-10 items-center justify-between border-t border-[var(--v2-rule)]"
              >
                <span className="v2-font-ui text-[13px] font-medium text-[var(--v2-ink)]">
                  {row.os}
                </span>
                <span className="v2-font-mono text-[11.5px] text-[var(--v2-ink-soft)]">
                  {row.pkg}
                </span>
              </div>
            ))}
          </div>
        </BentoTile>

        {/* Step 2 */}
        <BentoTile
          title="Turn it on in Settings."
          description="One switch installs the memrynote command. Pick the vault it uses by default."
        >
          <div className="v2-obj flex flex-col gap-3 rounded-[16px] p-4 text-start">
            <div className="flex items-center gap-2">
              <span className="v2-font-mono flex size-6.5 shrink-0 items-center justify-center rounded-full bg-[var(--v2-ink)] text-[12px] text-[var(--v2-paper)]">
                2
              </span>
              <div className="min-w-0">
                <p className="v2-font-ui text-[13px] font-semibold leading-4 text-[var(--v2-ink)]">
                  Command Line
                </p>
                <p className="v2-font-ui truncate text-[11px] text-[var(--v2-ink-soft)]">
                  Set up the memrynote command for your terminal
                </p>
              </div>
            </div>

            <div className="flex flex-col gap-1 border-t border-[var(--v2-rule)] pt-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="v2-font-ui text-[12.5px] font-medium text-[var(--v2-ink)]">
                  Install memrynote command
                </span>
                <span
                  aria-hidden="true"
                  className="inline-flex h-4.5 w-8 shrink-0 items-center justify-end rounded-full bg-[var(--v2-ink)] pe-0.5"
                >
                  <span className="size-3.5 rounded-full bg-[var(--v2-paper)]" />
                </span>
              </div>
              <span className="v2-font-mono text-[11px] text-[var(--v2-ink-soft)]">
                Installed at /usr/local/bin/memrynote
              </span>
            </div>

            <div className="flex flex-col gap-1.5 border-t border-[var(--v2-rule)] pt-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="v2-font-ui text-[12.5px] font-medium text-[var(--v2-ink)]">
                  Default vault
                </span>
                <span className="v2-font-ui inline-flex h-6.5 items-center gap-1.5 rounded-[7px] border border-[var(--v2-rule-strong)] px-2 text-[12px] text-[var(--v2-ink)]">
                  <span>Personal</span>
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
              <span className="v2-font-ui text-[11px] text-[var(--v2-ink-soft)]">
                Commands use ~/Notes when --vault is omitted.
              </span>
            </div>
          </div>
        </BentoTile>

        {/* Step 3 */}
        <BentoTile
          title="Run it anywhere."
          description="Any terminal, any folder. Point it at another vault with --vault."
        >
          <div className="flex flex-col gap-3 overflow-hidden rounded-[16px] border border-[#2A2622] bg-[#161412] p-4 text-start shadow-[0_8px_24px_-12px_rgb(20_18_16/0.45)]">
            <div className="flex items-center gap-2">
              <span className="v2-font-mono flex size-6.5 shrink-0 items-center justify-center rounded-full bg-[#F5F4F1] text-[12px] font-medium text-[#161412]">
                3
              </span>
              <span className="v2-font-ui text-[12px] font-medium text-[#C9C3BB]">
                Any terminal
              </span>
            </div>

            <pre className="v2-font-mono overflow-x-auto text-[12px] leading-[1.6] text-[#A39D95]">
              <code>
                <span className="text-[#FF8A4C]">~ $</span>{' '}
                <span className="text-[#F3EFE9]">memrynote tasks overdue</span>
                {'\n'}[]{'\n'}
                <span className="text-[#FF8A4C]">~ $</span>{' '}
                <span className="text-[#F3EFE9]">memrynote --vault ~/Work \</span>
                {'\n'}
                <span className="text-[#F3EFE9]">{'    '}tasks overdue</span>
                {'\n'}[{'\n'}
                {'  '}&#123;{'\n'}
                {'    '}&quot;id&quot;: &quot;task_Vt8pQ2mZ0aRt&quot;,{'\n'}
                {'    '}&quot;projectId&quot;: &quot;project_Lq8sW2...&quot;,{'\n'}
                {'    '}&quot;statusId&quot;: null{'\n'}
                {'  '}&#125;{'\n'}]
              </code>
            </pre>
          </div>
        </BentoTile>
      </div>
    </RailChapter>
  )
}

function JsonChapter() {
  return (
    <RailChapter id="json">
      <ChapterHeading line1="It speaks JSON." line2="Your scripts already do." />

      <div className="grid w-full grid-cols-1 gap-3 lg:grid-cols-[1.6fr_1fr]">
        <BentoTile
          title="Pipe it into anything."
          description="Add --json to any command for one-line output you can pipe into jq. Errors go to stderr with exit code 1."
          titleMaxWidthClass="max-w-[36rem]"
        >
          <div className="overflow-x-auto rounded-[16px] border border-[#2A2622] bg-[#161412] p-5 text-start shadow-[0_8px_24px_-12px_rgb(20_18_16/0.45)]">
            <pre className="v2-font-mono text-[13px] leading-[1.65]">
              {JSON_PIPE_LINES.map((line, idx) => (
                // oxlint-disable-next-line react/no-array-index-key -- ordered terminal output transcript
                <div key={`${line.kind}-${idx}`} className="whitespace-pre">
                  {line.kind === 'prompt' ? (
                    <>
                      <span className="text-[#FF8A4C]">~ $ </span>
                      <span className="text-[#F3EFE9]">{line.text}</span>
                    </>
                  ) : line.kind === 'err' ? (
                    <span className="text-[#F0A49B]">{line.text}</span>
                  ) : (
                    <span className="text-[#A39D95]">{line.text}</span>
                  )}
                </div>
              ))}
            </pre>
          </div>
        </BentoTile>

        <BentoTile
          title="No window needed."
          description="It opens your vault’s files and database directly, so it works offline and with the app closed."
        >
          <div className="v2-obj flex flex-col rounded-[16px] px-4 pt-2 pb-2 text-start">
            <span className="v2-font-ui pt-2 pb-2 text-[11px] font-semibold tracking-[0.08em] text-[var(--v2-ink-faint)]">
              WORKS WITH THE APP CLOSED
            </span>

            {[
              'Notes, tasks, journal, inbox',
              'Search, tags, templates',
              'Sync status and queue'
            ].map((item) => (
              <div
                key={item}
                className="flex h-8.5 items-center gap-2.5 border-t border-[var(--v2-rule)]"
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="var(--v2-green)"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  aria-hidden="true"
                  className="shrink-0"
                >
                  <path d="m5 12 5 5 9-10" />
                </svg>
                <span className="v2-font-ui text-[13px] text-[var(--v2-ink)]">{item}</span>
              </div>
            ))}

            <span className="v2-font-ui pt-3.5 pb-2 text-[11px] font-semibold tracking-[0.08em] text-[var(--v2-ink-faint)]">
              NEEDS THE APP OPEN
            </span>

            {['Sync now, rename or remove a device', 'Calendar sign-in'].map((item) => (
              <div
                key={item}
                className="flex h-8.5 items-center gap-2.5 border-t border-[var(--v2-rule)]"
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  aria-hidden="true"
                  className="shrink-0 text-[var(--v2-ink-faint)]"
                >
                  <rect x="3" y="4" width="18" height="12" rx="2" />
                  <path d="M8 20h8M12 16v4" />
                </svg>
                <span className="v2-font-ui text-[13px] text-[var(--v2-ink)]">{item}</span>
              </div>
            ))}
          </div>
        </BentoTile>
      </div>
    </RailChapter>
  )
}

function CommandsChapter() {
  const [selected, setSelected] = useState<CliCommandEntry>(CLI_COMMANDS[5])
  const [copied, setCopied] = useState(false)

  const handleCopy = () => {
    void globalThis.navigator?.clipboard?.writeText(selected.example).catch((err: unknown) => {
      console.warn('[cli] clipboard copy unavailable', err)
    })
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1600)
  }

  return (
    <RailChapter id="commands">
      <ChapterHeading line1="26 commands." line2="One vault." />

      <div className="flex w-full flex-col gap-8 rounded-[28px] bg-[var(--v2-tile)] p-6 text-start sm:p-10">
        <h3 className="max-w-[40rem] text-[19px] font-medium leading-[1.3] tracking-[-0.02em] text-[var(--v2-ink)] sm:text-[21px]">
          The whole vault, by name.{' '}
          <span className="text-[var(--v2-ink-soft)]">
            Each command has its own subcommands, like{' '}
            <code className="v2-font-mono text-[16px]">tasks today</code>,{' '}
            <code className="v2-font-mono text-[16px]">notes create</code> or{' '}
            <code className="v2-font-mono text-[16px]">journal append</code>.
          </span>
        </h3>

        <div className="flex flex-wrap gap-2">
          {CLI_COMMANDS.map((cmd) => {
            const isSelected = cmd.name === selected.name
            const isHighlighted = isSelected || cmd.primary
            return (
              <button
                key={cmd.name}
                type="button"
                aria-pressed={isSelected}
                onClick={() => {
                  setSelected(cmd)
                  setCopied(false)
                }}
                className={`v2-font-mono flex h-9.5 cursor-pointer items-center rounded-[10px] px-3.5 text-[13.5px] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2 ${
                  isSelected
                    ? 'bg-[var(--v2-accent)] text-white shadow-sm'
                    : isHighlighted
                      ? 'bg-[var(--v2-ink)] text-[var(--v2-paper)] hover:opacity-90'
                      : 'bg-[var(--v2-sheet)] text-[var(--v2-ink)] shadow-[0_1px_2px_rgb(20_18_16/0.06)] ring-1 ring-[var(--v2-rule)] hover:ring-[var(--v2-rule-strong)]'
                }`}
              >
                {cmd.name}
              </button>
            )
          })}
        </div>

        {/* Interactive command preview bar */}
        <div className="flex flex-col gap-3 rounded-[16px] border border-[#2A2622] bg-[#161412] p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 flex-1">
            <p className="v2-font-mono truncate text-[13px] text-[#F3EFE9]">
              <span className="text-[#FF8A4C]">~ $ </span>
              {selected.example}
            </p>
            <p className="v2-font-ui mt-1 text-[12px] text-[#A39D95]">{selected.summary}</p>
          </div>
          <button
            type="button"
            onClick={handleCopy}
            className="v2-font-ui inline-flex h-8 shrink-0 cursor-pointer items-center justify-center rounded-[8px] border border-white/15 bg-white/5 px-3 text-[12px] font-medium text-[#F3EFE9] transition-colors hover:bg-white/10"
          >
            {copied ? 'Copied' : 'Copy command'}
          </button>
        </div>
      </div>
    </RailChapter>
  )
}

export function CliBentoSections() {
  return (
    <>
      <SetupChapter />
      <JsonChapter />
      <CommandsChapter />
    </>
  )
}
