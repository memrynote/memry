import { useCallback, useRef, useState, type RefObject, type SyntheticEvent } from 'react'
import { AGENT_THREADS } from '../data/landing-v2-data'
import type { AgentThreadId, AgentThreadSpec, DemoSceneId } from '../types'
import { BentoTile, ChapterHeading, DemoJumpButton, RailChapter } from './V2Primitives'

type ApprovalDecision = 'pending' | 'allowed' | 'rejected'

const RUNTIME_ENTRIES: readonly {
  id: string
  name: string
  subtitle: string
  logoSrc: string
  badgeClass: string
  detected: boolean
}[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    subtitle: 'CLI · your subscription',
    logoSrc: '/agent-logos/claude.svg',
    badgeClass: 'bg-[#F5E6DF] p-[5px]',
    detected: true
  },
  {
    id: 'codex',
    name: 'Codex',
    subtitle: 'CLI · your ChatGPT login',
    logoSrc: '/agent-logos/codex.svg',
    badgeClass: 'overflow-hidden bg-white',
    detected: true
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    subtitle: 'CLI',
    logoSrc: '/agent-logos/antigravity.svg',
    badgeClass: 'border border-black/5 bg-white p-[4px]',
    detected: true
  },
  {
    id: 'ollama',
    name: 'Ollama',
    subtitle: 'Runs on this machine',
    logoSrc: '/agent-logos/ollama.svg',
    badgeClass: 'border border-black/5 bg-white p-[4px]',
    detected: false
  },
  {
    id: 'lm-studio',
    name: 'LM Studio',
    subtitle: 'Runs on this machine',
    logoSrc: '/agent-logos/lmstudio.svg',
    badgeClass: 'border border-black/5 bg-[#F3EEFC] p-[5px]',
    detected: false
  }
]

function clearScheduledTimers(timersRef: RefObject<number[]>) {
  for (const id of timersRef.current) {
    window.clearTimeout(id)
  }
  timersRef.current = []
}

function scheduleThreadStream(
  totalSteps: number,
  timersRef: RefObject<number[]>,
  setStreamStep: (step: number) => void
) {
  clearScheduledTimers(timersRef)

  const prefersReduced =
    globalThis.window?.matchMedia('(prefers-reduced-motion: reduce)').matches ?? false

  if (prefersReduced) {
    setStreamStep(totalSteps)
    return
  }

  setStreamStep(0)
  for (let step = 1; step <= totalSteps; step += 1) {
    const delay = step === 1 ? 220 : 220 + (step - 1) * 440
    const id = window.setTimeout(() => setStreamStep(step), delay)
    timersRef.current.push(id)
  }
}

function ClaudeLogoMark({ size }: { size: number }) {
  return (
    <img
      src="/agent-logos/claude.svg"
      loading="lazy"
      alt=""
      width={size}
      height={size}
      className="shrink-0 object-contain"
    />
  )
}

export function V2AgentSection({ onJumpToDemo }: { onJumpToDemo: (scene: DemoSceneId) => void }) {
  const timersRef = useRef<number[]>([])
  const hasStartedRef = useRef(false)

  const [activeThreadId, setActiveThreadId] = useState<AgentThreadId>('lisbon')
  const [streamStep, setStreamStep] = useState(0)
  const [decision, setDecision] = useState<ApprovalDecision>('pending')
  const [promptDraft, setPromptDraft] = useState('')

  const activeThread: AgentThreadSpec =
    AGENT_THREADS.find((thread) => thread.id === activeThreadId) ?? AGENT_THREADS[0]
  const totalSteps = activeThread.tools.length + 1

  const windowRef = useCallback((node: HTMLDivElement | null) => {
    if (!node) return undefined
    const initialSteps = AGENT_THREADS[0].tools.length + 1

    if (typeof IntersectionObserver === 'undefined') {
      const timer = window.setTimeout(() => {
        if (!hasStartedRef.current) {
          hasStartedRef.current = true
          scheduleThreadStream(initialSteps, timersRef, setStreamStep)
        }
      }, 0)
      return () => {
        window.clearTimeout(timer)
        clearScheduledTimers(timersRef)
      }
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && !hasStartedRef.current) {
            hasStartedRef.current = true
            scheduleThreadStream(initialSteps, timersRef, setStreamStep)
            observer.disconnect()
            break
          }
        }
      },
      { threshold: 0.2 }
    )

    observer.observe(node)
    return () => {
      observer.disconnect()
      clearScheduledTimers(timersRef)
    }
  }, [])

  const handleSelectThread = (thread: AgentThreadSpec) => {
    hasStartedRef.current = true
    setActiveThreadId(thread.id)
    setDecision('pending')
    scheduleThreadStream(thread.tools.length + 1, timersRef, setStreamStep)
  }

  const handleReplay = () => {
    hasStartedRef.current = true
    setDecision('pending')
    scheduleThreadStream(totalSteps, timersRef, setStreamStep)
  }

  const handlePromptSubmit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!promptDraft.trim()) return
    setPromptDraft('')
    handleReplay()
  }

  const showProposalCard = streamStep >= totalSteps
  const agentStatusLabel =
    decision === 'allowed'
      ? 'applied'
      : decision === 'rejected'
        ? 'rejected'
        : showProposalCard
          ? 'waiting for approval'
          : 'working'

  return (
    <RailChapter id="v2-agent">
      <ChapterHeading line1="Put your AI to work." line2="(you already pay for it)" />

      <div className="grid w-full max-w-[1080px] grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="flex min-w-0 rounded-[28px] bg-[var(--v2-tile)] p-2.5 sm:p-3.5 lg:col-span-2">
          <div
            ref={windowRef}
            className="v2-obj flex min-h-[540px] min-w-0 flex-1 flex-col overflow-hidden !rounded-[20px] lg:h-[540px]"
          >
            {/* Titlebar matching slideshow.sh */}
            <div className="relative flex h-10 shrink-0 items-center justify-center border-b border-[var(--v2-rule)] px-4 text-[13px] text-[var(--v2-ink-soft)]">
              <span className="absolute start-3.5 flex gap-1.5" aria-hidden="true">
                <span className="size-[10px] rounded-full bg-[color-mix(in_oklab,var(--v2-ink)_15%,transparent)]" />
                <span className="size-[10px] rounded-full bg-[color-mix(in_oklab,var(--v2-ink)_15%,transparent)]" />
                <span className="size-[10px] rounded-full bg-[color-mix(in_oklab,var(--v2-ink)_15%,transparent)]" />
              </span>
              <span className="font-medium text-[var(--v2-ink)]">Agent</span>
              <span
                data-tone="green"
                className="v2-pill absolute end-2.5 hidden !h-6 sm:inline-flex"
              >
                <span className="size-1.5 rounded-full bg-[var(--v2-green)]" />
                <span>memrynote · Vault MCP</span>
              </span>
            </div>

            <div className="flex min-h-0 flex-1">
              {/* Thread sidebar */}
              <aside className="hidden w-[176px] shrink-0 border-e border-[var(--v2-rule)] bg-[color-mix(in_oklab,var(--v2-ink)_2.5%,transparent)] p-2.5 text-start text-[13px] md:block">
                <p className="flex items-center gap-2 px-2 py-1.5 font-medium text-[var(--v2-ink)]">
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                    className="size-3.5 shrink-0 text-[var(--v2-ink-faint)]"
                  >
                    <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
                  </svg>
                  <span>my-vault</span>
                </p>
                <ul className="mt-0.5 flex flex-col gap-0.5">
                  {AGENT_THREADS.map((thread) => {
                    const isActive = thread.id === activeThread.id
                    return (
                      <li key={thread.id}>
                        <button
                          type="button"
                          aria-current={isActive ? 'true' : undefined}
                          onClick={() => handleSelectThread(thread)}
                          className={`flex w-full cursor-pointer items-center gap-2 rounded-[8px] px-2 py-1.5 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                            isActive
                              ? 'bg-[color-mix(in_oklab,var(--v2-ink)_6%,transparent)] text-[var(--v2-ink)]'
                              : 'text-[var(--v2-ink-soft)] hover:bg-[color-mix(in_oklab,var(--v2-ink)_5%,transparent)] hover:text-[var(--v2-ink)]'
                          }`}
                        >
                          <span
                            className={`size-1.5 shrink-0 rounded-full ${
                              isActive
                                ? 'bg-[var(--v2-word-orange)]'
                                : 'bg-[color-mix(in_oklab,var(--v2-ink)_20%,transparent)]'
                            }`}
                          />
                          <span className="truncate">{thread.title}</span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </aside>

              {/* Conversation pane */}
              <div className="flex min-w-0 flex-1 flex-col p-3.5 sm:p-5">
                <div className="flex flex-1 flex-col gap-3.5 overflow-y-auto text-start">
                  <div className="flex justify-end">
                    <div className="max-w-[380px] rounded-[14px] bg-[color-mix(in_oklab,var(--v2-ink)_6%,transparent)] px-3.5 py-2.5 text-[13.5px] leading-[20px] text-[var(--v2-ink)]">
                      {activeThread.prompt}
                    </div>
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center gap-2 pb-0.5">
                      <ClaudeLogoMark size={14} />
                      <span className="text-[13px] font-medium text-[var(--v2-ink)]">Claude</span>
                      <span
                        className={`text-[12.5px] ${
                          decision === 'allowed'
                            ? 'text-[var(--v2-word-green)]'
                            : 'text-[var(--v2-ink-soft)]'
                        }`}
                      >
                        {agentStatusLabel}
                      </span>
                    </div>

                    <div className="flex flex-col gap-2 border-s border-[var(--v2-rule-strong)] ps-3 sm:gap-1.5">
                      {activeThread.tools.map((step, index) => (
                        <div
                          key={`${activeThread.id}-${step.tool}`}
                          className={`flex min-h-[26px] flex-wrap items-center gap-x-2 gap-y-1 transition-[opacity,transform] duration-300 ease-out motion-reduce:translate-y-0 motion-reduce:opacity-100 motion-reduce:transition-none sm:flex-nowrap ${
                            index < streamStep
                              ? 'translate-y-0 opacity-100'
                              : 'translate-y-1 opacity-0'
                          }`}
                        >
                          <span className="v2-font-mono inline-flex h-[22px] max-w-full shrink-0 items-center truncate rounded-full bg-[color-mix(in_oklab,var(--v2-word-blue)_15%,transparent)] px-2.5 text-[11px] font-medium leading-[14px] text-[var(--v2-word-blue)]">
                            {step.tool}
                          </span>
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span className="min-w-0 truncate text-[12px] text-[var(--v2-ink-soft)]">
                              {step.arg}
                            </span>
                            <svg
                              width="12"
                              height="12"
                              viewBox="0 0 24 24"
                              aria-hidden="true"
                              className="shrink-0 text-[var(--v2-word-green)]"
                            >
                              <path
                                d="m5 12 5 5 9-10"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2.5"
                                strokeLinecap="round"
                              />
                            </svg>
                            <span className="shrink-0 text-[12px] whitespace-nowrap text-[var(--v2-ink)]">
                              {step.result}
                            </span>
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div
                    className={`transition-[opacity,transform] duration-300 ease-out motion-reduce:pointer-events-auto motion-reduce:translate-y-0 motion-reduce:opacity-100 motion-reduce:transition-none ${
                      showProposalCard
                        ? 'pointer-events-auto translate-y-0 opacity-100'
                        : 'pointer-events-none translate-y-1.5 opacity-0'
                    }`}
                  >
                    {decision === 'pending' && (
                      <div className="flex flex-col gap-2.5 rounded-[12px] border border-[color-mix(in_oklab,var(--v2-word-orange)_35%,transparent)] bg-[color-mix(in_oklab,var(--v2-word-orange)_10%,transparent)] p-3.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <svg
                            width="14"
                            height="14"
                            viewBox="0 0 24 24"
                            aria-hidden="true"
                            className="shrink-0 text-[var(--v2-word-orange)]"
                          >
                            <path
                              d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                            />
                          </svg>
                          <span className="text-[13px] font-semibold leading-4 text-[var(--v2-ink)]">
                            {activeThread.proposalTitle}
                          </span>
                          <span className="v2-font-mono text-[11px] leading-[14px] text-[var(--v2-word-green)]">
                            +{activeThread.additions}
                          </span>
                          <span className="v2-font-mono text-[11px] leading-[14px] text-[var(--v2-word-red)]">
                            −{activeThread.deletions}
                          </span>
                        </div>
                        <p className="text-[12.5px] leading-[18px] text-[var(--v2-ink-soft)]">
                          {activeThread.proposalSummary}
                        </p>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setDecision('allowed')}
                            className="inline-flex h-[30px] cursor-pointer items-center rounded-[8px] bg-[var(--v2-ink)] px-3.5 text-[12px] font-medium leading-4 text-[var(--v2-paper)] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                          >
                            Allow once
                          </button>
                          <button
                            type="button"
                            onClick={() => setDecision('rejected')}
                            className="inline-flex h-[30px] cursor-pointer items-center rounded-[8px] border border-[var(--v2-rule-strong)] bg-[var(--v2-obj)] px-3.5 text-[12px] leading-4 text-[var(--v2-ink)] transition-colors hover:border-[var(--v2-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                          >
                            Reject
                          </button>
                        </div>
                      </div>
                    )}

                    {decision === 'allowed' && (
                      <div className="flex flex-col gap-2.5 rounded-[12px] border border-[color-mix(in_oklab,var(--v2-word-green)_35%,transparent)] bg-[color-mix(in_oklab,var(--v2-word-green)_10%,transparent)] p-3.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-[var(--v2-green)]">
                            <svg width="10" height="10" viewBox="0 0 24 24" aria-hidden="true">
                              <path
                                d="m5 12 5 5 9-10"
                                fill="none"
                                stroke="#FFFFFF"
                                strokeWidth="3.2"
                                strokeLinecap="round"
                              />
                            </svg>
                          </span>
                          <span className="text-[13px] font-semibold leading-4 text-[var(--v2-ink)]">
                            Edit applied
                          </span>
                          <span className="v2-font-mono text-[11px] leading-[14px] text-[var(--v2-word-green)]">
                            +{activeThread.additions}
                          </span>
                          <span className="v2-font-mono text-[11px] leading-[14px] text-[var(--v2-word-red)]">
                            −{activeThread.deletions}
                          </span>
                        </div>
                        <p className="text-[12.5px] leading-[18px] text-[var(--v2-word-green)]">
                          {activeThread.appliedSummary}
                        </p>
                        <div>
                          <button
                            type="button"
                            onClick={handleReplay}
                            className="inline-flex h-7 cursor-pointer items-center rounded-[8px] border border-[var(--v2-rule-strong)] bg-[var(--v2-obj)] px-3 text-[12px] font-medium leading-4 text-[var(--v2-ink)] transition-colors hover:border-[var(--v2-green)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                          >
                            Replay
                          </button>
                        </div>
                      </div>
                    )}

                    {decision === 'rejected' && (
                      <div className="flex flex-col gap-2.5 rounded-[12px] border border-[var(--v2-rule-strong)] bg-[color-mix(in_oklab,var(--v2-ink)_4%,transparent)] p-3.5">
                        <span className="text-[13px] font-semibold leading-4 text-[var(--v2-ink)]">
                          Edit rejected — vault untouched
                        </span>
                        <p className="text-[12.5px] leading-[18px] text-[var(--v2-ink-soft)]">
                          No files were changed. Replay the run or pick another thread to try again.
                        </p>
                        <div>
                          <button
                            type="button"
                            onClick={handleReplay}
                            className="inline-flex h-7 cursor-pointer items-center rounded-[8px] border border-[var(--v2-rule-strong)] bg-[var(--v2-obj)] px-3 text-[12px] font-medium leading-4 text-[var(--v2-ink)] transition-colors hover:border-[var(--v2-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                          >
                            Replay
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Mobile thread pills */}
                <div className="mb-2.5 flex flex-wrap gap-1.5 pt-3 md:hidden">
                  {AGENT_THREADS.map((thread) => (
                    <button
                      key={thread.id}
                      type="button"
                      onClick={() => handleSelectThread(thread)}
                      className={`cursor-pointer rounded-[9px] px-2.5 py-1 text-[12px] shadow-[inset_0_0_0_1px_var(--v2-rule-strong)] transition-colors ${
                        thread.id === activeThread.id
                          ? 'bg-[color-mix(in_oklab,var(--v2-ink)_8%,transparent)] text-[var(--v2-ink)]'
                          : 'text-[var(--v2-ink-soft)]'
                      }`}
                    >
                      {thread.title}
                    </button>
                  ))}
                </div>

                {/* Prompt input composer matching slideshow.sh */}
                <form
                  onSubmit={handlePromptSubmit}
                  className="mt-3 rounded-[14px] bg-[color-mix(in_oklab,var(--v2-ink)_4%,transparent)] p-2 shadow-[inset_0_0_0_1px_var(--v2-rule)] transition-shadow focus-within:shadow-[inset_0_0_0_1px_var(--v2-rule-strong)]"
                >
                  <input
                    type="text"
                    value={promptDraft}
                    onChange={(event) => setPromptDraft(event.target.value)}
                    placeholder="Ask your agent to do something"
                    aria-label="Message the agent"
                    className="h-9 w-full min-w-0 bg-transparent px-2 text-[14.5px] text-[var(--v2-ink)] outline-none placeholder:text-[var(--v2-ink-faint)]"
                  />
                  <div className="mt-1 flex items-center gap-1 sm:gap-1.5">
                    <span className="v2-pill !bg-transparent !px-1.5 !text-[var(--v2-ink-soft)] sm:!px-2.5">
                      <ClaudeLogoMark size={14} />
                      <span>Claude</span>
                    </span>
                    <span className="v2-pill !bg-transparent !px-1.5 !text-[var(--v2-ink-soft)] sm:!px-2.5">
                      <span className="size-1.5 rounded-full bg-[var(--v2-green)]" />
                      <span>memrynote MCP</span>
                    </span>
                    <button
                      type="submit"
                      aria-label="Send"
                      disabled={promptDraft.trim().length === 0}
                      className="ms-auto flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--v2-ink)] text-[var(--v2-paper)] transition-[opacity,transform] duration-150 active:scale-[0.94] disabled:pointer-events-none disabled:opacity-30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                    >
                      <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
                        <path
                          d="M12 19V5M5 12l7-7 7 7"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </button>
                  </div>
                </form>
              </div>
            </div>
          </div>
        </div>

        <BentoTile
          title="Use the login you have."
          description="It finds the agent CLIs on your machine, or a local model. No API key to paste."
          titleMaxWidthClass="max-w-[292px]"
          className="gap-6"
        >
          <div className="flex flex-col gap-[7px]">
            {RUNTIME_ENTRIES.map((runtime) => (
              <div
                key={runtime.id}
                className="v2-obj flex h-[48px] shrink-0 items-center gap-[10px] !rounded-[12px] px-3"
              >
                <span
                  className={`flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-[7px] ${runtime.badgeClass}`}
                >
                  <img
                    src={runtime.logoSrc}
                    loading="lazy"
                    alt=""
                    width={20}
                    height={20}
                    className="h-full w-full object-contain"
                  />
                </span>
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="v2-font-ui text-[13px] font-semibold leading-[16px] text-[var(--v2-ink)]">
                    {runtime.name}
                  </span>
                  <span className="v2-font-ui truncate text-[11px] leading-[14px] text-[var(--v2-ink-soft)]">
                    {runtime.subtitle}
                  </span>
                </div>
                {runtime.detected ? (
                  <span className="v2-font-ui inline-flex h-[20px] shrink-0 items-center rounded-full bg-[color-mix(in_oklab,var(--v2-word-green)_16%,transparent)] px-[7px] text-[10px] font-semibold leading-[12px] text-[var(--v2-word-green)]">
                    Detected
                  </span>
                ) : (
                  <span className="v2-font-ui shrink-0 text-[11px] leading-[14px] text-[var(--v2-ink-faint)]">
                    Local
                  </span>
                )}
              </div>
            ))}

            <div className="flex items-start gap-2 px-1 pt-[10px]">
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                aria-hidden="true"
                className="mt-[2px] shrink-0 text-[var(--v2-word-green)]"
              >
                <path
                  d="M9 3v5M15 3v5M7 8h10v3a5 5 0 0 1-10 0zM12 16v5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
              </svg>
              <p className="v2-font-ui text-[12px] leading-[17px] text-[var(--v2-ink-soft)]">
                Cursor, Claude Desktop and Zed can read your vault over MCP. Writes stay inside
                memrynote.
              </p>
            </div>
          </div>
        </BentoTile>
      </div>

      <DemoJumpButton label="Ask the agent in the demo" scene="agent" onJump={onJumpToDemo} />
    </RailChapter>
  )
}
