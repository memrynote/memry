import { useState } from 'react'
import { BentoTile, ChapterHeading, RailChapter } from '../../components/V2Primitives'
import {
  AGENT_RUNTIMES,
  LOCAL_MODEL_PRESETS,
  MCP_TOOL_ROWS,
  type LocalPresetId
} from './ai-agent-data'

function BackendsChapter() {
  const [presetId, setPresetId] = useState<LocalPresetId>('ollama')
  const [allowRemote, setAllowRemote] = useState(false)
  const preset = LOCAL_MODEL_PRESETS.find((item) => item.id === presetId) ?? LOCAL_MODEL_PRESETS[0]

  return (
    <RailChapter id="backends">
      <ChapterHeading line1="Bring the AI you already pay for." line2="Or run one locally." />

      <div className="grid w-full grid-cols-1 gap-3 lg:grid-cols-[1fr_1.6fr]">
        {/* Use the login you have */}
        <BentoTile
          title="Use the login you have."
          description="It finds the agent CLIs on your machine, or a local model. No API key to paste."
        >
          <div className="flex flex-col gap-2 text-start">
            {AGENT_RUNTIMES.map((runtime) => (
              <div
                key={runtime.id}
                className="flex h-11.5 items-center gap-2.5 rounded-[12px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-3"
              >
                <span
                  className={`flex size-6.5 shrink-0 items-center justify-center rounded-[7px] ${runtime.badgeClass}`}
                >
                  <img
                    src={runtime.logoSrc}
                    alt={`${runtime.name} logo`}
                    width={16}
                    height={16}
                    className="size-full object-contain"
                  />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="v2-font-ui truncate text-[13px] font-semibold leading-4 text-[var(--v2-ink)]">
                    {runtime.name}
                  </p>
                  <p className="v2-font-ui truncate text-[11px] leading-3.5 text-[var(--v2-ink-soft)]">
                    {runtime.subtitle}
                  </p>
                </div>
                {runtime.status === 'Detected' ? (
                  <span
                    className="v2-feature-badge h-5 rounded-full px-2 text-[10px]"
                    data-badge-tone="sage"
                  >
                    Detected
                  </span>
                ) : (
                  <span className="v2-font-ui text-[11px] text-[var(--v2-ink-faint)]">Local</span>
                )}
              </div>
            ))}

            <div className="flex items-start gap-2 px-1 pt-2">
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="var(--v2-green)"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden="true"
                className="mt-0.5 shrink-0"
              >
                <path d="M9 3v5M15 3v5M7 8h10v3a5 5 0 0 1-10 0zM12 16v5" />
              </svg>
              <p className="v2-font-ui text-[12px] leading-4.5 text-[var(--v2-ink-soft)]">
                Cursor, Claude Desktop and Zed can read your vault over MCP. Writes stay inside
                memrynote.
              </p>
            </div>
          </div>
        </BentoTile>

        {/* Local model tile */}
        <BentoTile
          title="Or keep it on your machine."
          description="Pick Ollama, LM Studio or llama.cpp and the agent talks only to your own computer. A remote endpoint needs your explicit OK."
          titleMaxWidthClass="max-w-[36rem]"
        >
          <div className="v2-obj flex flex-col gap-4 rounded-[16px] p-5 text-start">
            <div className="flex items-center justify-between">
              <span className="v2-font-ui text-[11px] font-semibold tracking-[0.08em] text-[var(--v2-ink-faint)]">
                LOCAL MODEL
              </span>
              <span className="v2-font-ui inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--v2-green)]">
                <span className="size-[7px] rounded-full bg-[var(--v2-green)]" />
                Connected
              </span>
            </div>

            <div
              role="tablist"
              aria-label="Local model backend"
              className="grid grid-cols-2 gap-1 rounded-[9px] bg-[var(--v2-surface-muted)] p-1 sm:grid-cols-4"
            >
              {LOCAL_MODEL_PRESETS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={presetId === item.id}
                  onClick={() => {
                    setPresetId(item.id)
                    setAllowRemote(item.nonLoopbackDefault)
                  }}
                  className={`v2-font-ui flex h-7.5 cursor-pointer items-center justify-center rounded-[7px] text-[12.5px] transition-colors ${
                    presetId === item.id
                      ? 'bg-[var(--v2-sheet)] font-semibold text-[var(--v2-ink)] shadow-xs'
                      : 'text-[var(--v2-ink-soft)] hover:text-[var(--v2-ink)]'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1.3fr_1fr]">
              <div className="flex flex-col gap-1.5">
                <span className="v2-font-ui text-[12px] font-medium text-[var(--v2-ink)]">
                  Base URL
                </span>
                <div className="v2-font-mono flex h-9 items-center overflow-x-auto rounded-[8px] border border-[var(--v2-rule-strong)] bg-[var(--v2-surface-subtle)] px-2.5 text-[12px] text-[var(--v2-ink)]">
                  {preset.baseUrl}
                </div>
                <span className="v2-font-ui text-[11.5px] text-[var(--v2-ink-faint)]">
                  OpenAI-compatible /v1 endpoint.
                </span>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="v2-font-ui text-[12px] font-medium text-[var(--v2-ink)]">
                  Model
                </span>
                <div className="v2-font-mono flex h-9 items-center overflow-x-auto rounded-[8px] border border-[var(--v2-rule-strong)] bg-[var(--v2-surface-subtle)] px-2.5 text-[12px] text-[var(--v2-ink)]">
                  {preset.model}
                </div>
                <span className="v2-font-ui text-[11.5px] text-[var(--v2-ink-faint)]">
                  Pick a returned model or enter one.
                </span>
              </div>
            </div>

            <div className="flex items-center justify-between gap-4 border-t border-[var(--v2-rule)] pt-3.5">
              <div className="flex flex-col gap-0.5">
                <span className="v2-font-ui text-[12.5px] font-medium text-[var(--v2-ink)]">
                  Allow non-loopback endpoint
                </span>
                <span className="v2-font-ui text-[11.5px] text-[var(--v2-ink-soft)]">
                  {allowRemote
                    ? 'Enabled · requests can leave localhost to your configured endpoint.'
                    : 'Off · traffic stays strictly on localhost / 127.0.0.1.'}
                </span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={allowRemote}
                aria-label="Allow non-loopback endpoint"
                onClick={() => setAllowRemote((v) => !v)}
                className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full p-0.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2 ${
                  allowRemote ? 'bg-[var(--v2-ink)]' : 'bg-[var(--v2-rule-strong)]'
                }`}
              >
                <span
                  className={`size-4 rounded-full bg-[var(--v2-sheet)] transition-transform ${
                    allowRemote ? 'translate-x-4 rtl:-translate-x-4' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
          </div>
        </BentoTile>
      </div>
    </RailChapter>
  )
}

function ApprovalChapter() {
  const [diffDecision, setDiffDecision] = useState<'pending' | 'accepted' | 'rejected'>('pending')
  const [toolDecision, setToolDecision] = useState<string | null>(null)

  return (
    <RailChapter id="approval">
      <ChapterHeading line1="It asks before it writes." line2="Deletes always ask." />

      <div className="grid w-full grid-cols-1 gap-3 lg:grid-cols-2">
        {/* In-page review tile */}
        <BentoTile
          title="See the change in the page."
          description="Note and journal edits arrive as a suggestion inside the note. Accept it, edit it or reject it. Nothing is saved until you do."
          className="pb-0 sm:pb-0"
        >
          <div className="v2-obj flex flex-col gap-3 rounded-t-[16px] rounded-b-none px-5 pt-5 pb-6 text-start">
            <p className="v2-font-heading text-[22px] font-medium leading-7 text-[var(--v2-ink)]">
              Lisbon Notes
            </p>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[var(--v2-badge-warm-border)] bg-[var(--v2-badge-warm-bg)] px-3 py-2">
              <span className="v2-font-ui inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--v2-ink)]">
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="var(--v2-badge-warm-accent)"
                  strokeWidth="2"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />
                </svg>
                {diffDecision === 'pending'
                  ? 'Agent suggested 1 change'
                  : diffDecision === 'accepted'
                    ? 'Change applied to note'
                    : 'Suggestion discarded'}
              </span>

              {diffDecision === 'pending' ? (
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => setDiffDecision('rejected')}
                    className="v2-font-ui flex h-7 cursor-pointer items-center rounded-[7px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] px-2.5 text-[12px] font-medium text-[var(--v2-ink)]"
                  >
                    Reject
                  </button>
                  <button
                    type="button"
                    onClick={() => setDiffDecision('accepted')}
                    className="v2-font-ui flex h-7 cursor-pointer items-center rounded-[7px] bg-[var(--v2-ink)] px-2.5 text-[12px] font-medium text-[var(--v2-paper)]"
                  >
                    Accept
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setDiffDecision('pending')}
                  className="v2-font-ui cursor-pointer text-[11.5px] font-medium text-[var(--v2-accent)] underline underline-offset-2"
                >
                  Reset preview
                </button>
              )}
            </div>

            <div className="flex flex-col gap-0.5">
              <p className="v2-font-heading pb-1.5 text-[15px] font-semibold text-[var(--v2-ink)]">
                Friday
              </p>

              {diffDecision !== 'accepted' && (
                <div
                  className={`flex items-center gap-2.5 border-s-[3px] px-3 py-1.5 text-[13px] ${
                    diffDecision === 'rejected'
                      ? 'border-transparent text-[var(--v2-ink)]'
                      : 'border-[#C2504A] bg-[var(--v2-badge-rose-bg)] text-[var(--v2-badge-rose-fg)] line-through'
                  }`}
                >
                  {diffDecision === 'pending' && (
                    <span className="v2-font-mono text-[12px]">−</span>
                  )}
                  <span className="v2-font-ui">Dinner somewhere near the tram stop</span>
                </div>
              )}

              {diffDecision !== 'rejected' && (
                <>
                  <div
                    className={`flex items-center gap-2.5 border-s-[3px] px-3 py-1.5 text-[13px] ${
                      diffDecision === 'accepted'
                        ? 'border-transparent text-[var(--v2-ink)]'
                        : 'border-[#4C9A64] bg-[var(--v2-badge-sage-bg)] text-[var(--v2-ink)]'
                    }`}
                  >
                    {diffDecision === 'pending' && (
                      <span className="v2-font-mono text-[12px] text-[var(--v2-badge-sage-fg)]">
                        +
                      </span>
                    )}
                    <span className="v2-font-ui">
                      Dinner at the sardine place in Alfama, 8:00 PM
                    </span>
                  </div>
                  <div
                    className={`flex items-center gap-2.5 border-s-[3px] px-3 py-1.5 text-[13px] ${
                      diffDecision === 'accepted'
                        ? 'border-transparent text-[var(--v2-ink)]'
                        : 'border-[#4C9A64] bg-[var(--v2-badge-sage-bg)] text-[var(--v2-ink)]'
                    }`}
                  >
                    {diffDecision === 'pending' && (
                      <span className="v2-font-mono text-[12px] text-[var(--v2-badge-sage-fg)]">
                        +
                      </span>
                    )}
                    <span className="v2-font-ui">Ask for the table by the blue tiles</span>
                  </div>
                </>
              )}
            </div>
          </div>
        </BentoTile>

        {/* Approval scope tile */}
        <BentoTile
          title="Allow once, or for a while."
          description="Approve one call, this chat or this vault. Revoke a standing approval any time in Settings."
        >
          <div className="v2-obj flex flex-col gap-3 rounded-[16px] p-4.5 text-start">
            <div className="flex items-center gap-2">
              <span className="v2-feature-badge v2-font-mono text-[11px]" data-badge-tone="sky">
                vault_create_task
              </span>
              <span className="v2-font-ui text-[12px] text-[var(--v2-ink-soft)]">Task · new</span>
            </div>

            <div className="flex flex-col">
              {[
                { label: 'Title', value: 'Book the sardine place in Alfama' },
                { label: 'Due', value: 'Friday' },
                { label: 'Project', value: 'Lisbon' }
              ].map((row) => (
                <div
                  key={row.label}
                  className="flex h-7.5 items-center gap-3 border-t border-[var(--v2-rule)]"
                >
                  <span className="v2-font-ui w-16 shrink-0 text-[12px] text-[var(--v2-ink-faint)]">
                    {row.label}
                  </span>
                  <span className="v2-font-ui truncate text-[13px] text-[var(--v2-ink)]">
                    {row.value}
                  </span>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setToolDecision('Allowed once')}
                className="v2-font-ui flex h-7.5 cursor-pointer items-center rounded-[7px] bg-[var(--v2-ink)] px-3 text-[12.5px] font-medium text-[var(--v2-paper)]"
              >
                Allow once
              </button>
              <button
                type="button"
                onClick={() => setToolDecision('Always allowed in this chat')}
                className="v2-font-ui inline-flex h-7.5 cursor-pointer items-center gap-1.5 rounded-[7px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] px-3 text-[12.5px] font-medium text-[var(--v2-ink)]"
              >
                <span>Always allow</span>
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
              </button>
              <button
                type="button"
                onClick={() => setToolDecision('Rejected · nothing written')}
                className="v2-font-ui flex h-7.5 cursor-pointer items-center rounded-[7px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] px-3 text-[12.5px] font-medium text-[var(--v2-ink)]"
              >
                Reject
              </button>
            </div>

            {toolDecision ? (
              <div className="flex items-center justify-between rounded-[9px] border border-[var(--v2-rule)] bg-[var(--v2-surface-subtle)] px-3 py-2">
                <span className="v2-font-ui text-[12px] font-medium text-[var(--v2-ink)]">
                  {toolDecision}
                </span>
                <button
                  type="button"
                  onClick={() => setToolDecision(null)}
                  className="v2-font-ui cursor-pointer text-[11.5px] text-[var(--v2-accent)] underline underline-offset-2"
                >
                  Reset
                </button>
              </div>
            ) : (
              <div className="ms-auto flex w-full max-w-[290px] flex-col rounded-[9px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] p-1 shadow-[var(--v2-obj-shadow)]">
                <button
                  type="button"
                  onClick={() => setToolDecision('Always allowed in this chat')}
                  className="flex cursor-pointer flex-col gap-0.5 rounded-[6px] px-2.5 py-1.5 text-start transition-colors hover:bg-[var(--v2-surface-muted)]"
                >
                  <span className="v2-font-ui text-[12.5px] font-medium text-[var(--v2-ink)]">
                    Always allow in this chat
                  </span>
                  <span className="v2-font-ui text-[11.5px] text-[var(--v2-ink-soft)]">
                    Ends when the conversation ends
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setToolDecision('Always allowed in this vault')}
                  className="flex cursor-pointer flex-col gap-0.5 rounded-[6px] px-2.5 py-1.5 text-start transition-colors hover:bg-[var(--v2-surface-muted)]"
                >
                  <span className="v2-font-ui text-[12.5px] font-medium text-[var(--v2-ink)]">
                    Always allow in this vault
                  </span>
                  <span className="v2-font-ui text-[11.5px] text-[var(--v2-ink-soft)]">
                    Revocable in Settings › Agent
                  </span>
                </button>
                <div className="v2-font-ui border-t border-[var(--v2-rule)] px-2.5 pt-1.5 pb-1 text-[11.5px] text-[var(--v2-ink-faint)]">
                  Deletes always ask
                </div>
              </div>
            )}
          </div>
        </BentoTile>
      </div>
    </RailChapter>
  )
}

function McpChapter() {
  const [copiedNotice, setCopiedNotice] = useState<string | null>(null)

  const handleCopyDemo = (label: string, text: string) => {
    void globalThis.navigator?.clipboard?.writeText(text).catch((err: unknown) => {
      console.warn('[ai-agent] clipboard copy unavailable', err)
    })
    setCopiedNotice(label)
    window.setTimeout(() => {
      setCopiedNotice((prev) => (prev === label ? null : prev))
    }, 1800)
  }

  return (
    <RailChapter id="mcp">
      <ChapterHeading line1="Other apps can read." line2="Only memrynote writes." />

      <div className="grid w-full grid-cols-1 gap-3 lg:grid-cols-[1.6fr_1fr]">
        {/* MCP server tile */}
        <BentoTile
          title="One local server, many clients."
          description="memrynote runs an MCP server on your computer with 73 vault tools. Cursor, Claude Desktop and Zed can connect and read your vault."
          titleMaxWidthClass="max-w-[36rem]"
        >
          <div className="v2-obj flex flex-col rounded-[16px] p-5 text-start">
            <div className="flex items-center justify-between gap-3 pb-3">
              <div className="flex flex-col gap-0.5">
                <span className="v2-font-ui text-[13.5px] font-semibold text-[var(--v2-ink)]">
                  Agent MCP
                </span>
                <span className="v2-font-ui text-[12px] text-[var(--v2-ink-soft)]">
                  Local server for Cursor, Claude Desktop, Zed
                </span>
              </div>
              <span
                className="v2-feature-badge inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-[11.5px]"
                data-badge-tone="sage"
              >
                <span className="size-1.5 rounded-full bg-[var(--v2-green)]" />
                Running
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-3 border-t border-[var(--v2-rule)] py-2.5">
              <span className="v2-font-ui w-24 shrink-0 text-[12px] text-[var(--v2-ink-soft)]">
                URL
              </span>
              <code className="v2-font-mono min-w-0 flex-1 truncate text-[12px] text-[var(--v2-ink)]">
                http://127.0.0.1:52814/mcp
              </code>
              <button
                type="button"
                onClick={() => handleCopyDemo('url', 'http://127.0.0.1:52814/mcp')}
                className="v2-font-ui flex h-7.5 cursor-pointer items-center rounded-[7px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] px-3 text-[12px] font-medium text-[var(--v2-ink)]"
              >
                {copiedNotice === 'url' ? 'Copied' : 'Copy'}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-3 border-t border-[var(--v2-rule)] py-2.5">
              <span className="v2-font-ui w-24 shrink-0 text-[12px] text-[var(--v2-ink-soft)]">
                Bearer token
              </span>
              <span className="v2-font-mono flex-1 text-[12px] text-[var(--v2-ink)]">
                ••••••••••••••••
              </span>
              <span className="v2-font-ui text-[11.5px] text-[var(--v2-ink-faint)]">
                This launch only
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2 border-t border-[var(--v2-rule)] pt-3">
              <span className="v2-font-ui inline-flex h-7.5 items-center rounded-[7px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] px-3 text-[12px] font-medium text-[var(--v2-ink)]">
                Copy Claude Desktop config
              </span>
              <span className="v2-font-ui inline-flex h-7.5 items-center rounded-[7px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] px-3 text-[12px] font-medium text-[var(--v2-ink)]">
                Copy Claude Code config
              </span>
            </div>

            <div className="mt-3.5 flex items-start gap-2 rounded-[8px] bg-[var(--v2-surface-subtle)] px-3 py-2.5 ring-1 ring-[var(--v2-rule)]">
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden="true"
                className="mt-0.5 shrink-0 text-[var(--v2-ink-faint)]"
              >
                <circle cx="12" cy="12" r="9" />
                <path d="M12 11v5M12 8h.01" />
              </svg>
              <p className="v2-font-ui text-[12px] leading-4.5 text-[var(--v2-ink-soft)]">
                External clients can only read. Write tools return{' '}
                <code className="v2-font-mono text-[11px] text-[var(--v2-ink)]">
                  PERMISSION_DENIED
                </code>
                , so write through Agent Chat or the memrynote command line.
              </p>
            </div>
          </div>
        </BentoTile>

        {/* Read tools tile */}
        <BentoTile
          title="Reads out, writes in."
          description="Outside apps get the read tools. Writes run only in a memrynote chat, where you approve them."
        >
          <div className="v2-obj flex flex-col rounded-[16px] pt-2.5 pb-1 text-start">
            <span className="v2-font-ui px-3.5 pt-1 pb-2.5 text-[11px] font-semibold tracking-[0.08em] text-[var(--v2-ink-faint)]">
              FROM CURSOR
            </span>

            {MCP_TOOL_ROWS.map((row) => (
              <div
                key={row.name}
                className="flex h-9 items-center justify-between gap-2 border-t border-[var(--v2-rule)] px-3.5"
              >
                <code
                  className={`v2-font-mono truncate text-[12px] ${
                    row.access === 'read'
                      ? 'text-[var(--v2-word-blue)]'
                      : 'text-[var(--v2-ink-faint)]'
                  }`}
                >
                  {row.name}
                </code>
                {row.access === 'read' ? (
                  <span className="v2-font-ui shrink-0 text-[11.5px] font-medium text-[var(--v2-green)]">
                    read
                  </span>
                ) : (
                  <span className="v2-font-mono shrink-0 text-[10.5px] text-[var(--v2-word-red)]">
                    PERMISSION_DENIED
                  </span>
                )}
              </div>
            ))}
          </div>
        </BentoTile>
      </div>
    </RailChapter>
  )
}

export function AIAgentBentoSections() {
  return (
    <>
      <BackendsChapter />
      <ApprovalChapter />
      <McpChapter />
    </>
  )
}
