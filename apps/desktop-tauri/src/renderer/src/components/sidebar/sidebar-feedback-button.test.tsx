import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'

import { SidebarFeedbackButton } from './sidebar-feedback-button'

const mocks = vi.hoisted(() => ({
  auth: { status: 'unauthenticated', email: 'unverified@example.com' },
  invoke: vi.fn<(command: string, args: unknown) => Promise<unknown>>(),
  toastSuccess: vi.fn(),
  toastError: vi.fn()
}))

vi.mock('../../../../generated/bindings', async (importActual) => await importActual())
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke, Channel: vi.fn() }))

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => ({ state: mocks.auth })
}))

vi.mock('@/hooks/use-app-updater', () => ({
  useAppUpdaterSelector: (selector: (state: { currentVersion: string }) => unknown) =>
    selector({ currentVersion: '1.2.3' })
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key.split('.').at(-1) ?? key })
}))

vi.mock('sonner', () => ({
  toast: {
    success: (...a: unknown[]) => mocks.toastSuccess(...a),
    error: (...a: unknown[]) => mocks.toastError(...a)
  }
}))

// Render the help menu inline; items fire onSelect on click.
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children }: { children: ReactNode }) => <div role="menu">{children}</div>,
  DropdownMenuItem: ({ children, onSelect }: { children: ReactNode; onSelect?: () => void }) => (
    <button type="button" role="menuitem" onClick={onSelect}>
      {children}
    </button>
  ),
  DropdownMenuSeparator: () => <hr />
}))

vi.mock('@/lib/telemetry-diagnostics', () => ({ trackRendererError: vi.fn() }))

const replyEmailKey = 'memry:feedback-reply-email'

function openFeedback() {
  fireEvent.click(screen.getByRole('menuitem', { name: 'feedbackButton' }))
}

function emailField() {
  return screen.getByRole('textbox', { name: /feedbackEmail(Label|Hint)/ })
}

function enterMessage(value: string) {
  fireEvent.change(screen.getByPlaceholderText('feedbackPlaceholder'), { target: { value } })
}

function sendFeedback() {
  fireEvent.click(screen.getByRole('button', { name: 'feedbackSend' }))
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  mocks.auth = { status: 'unauthenticated', email: 'unverified@example.com' }
  mocks.invoke.mockReset().mockImplementation(async (command: string) => {
    if (command === 'feedback_submit') return { success: true, error: null }
    if (command === 'shell_open_link') return null
    throw new Error(`Unexpected command: ${command}`)
  })
})

describe('SidebarFeedbackButton', () => {
  it('opens the GitHub and community links from the help menu', () => {
    render(<SidebarFeedbackButton />)

    fireEvent.click(screen.getByRole('menuitem', { name: /reportBug/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /requestFeature/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /joinDiscord/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /followOnX/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /redditCommunity/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /starOnGithub/ }))

    expect(mocks.invoke.mock.calls).toEqual(
      [
        'https://github.com/memrynote/memry/issues/new?template=bug.yml',
        'https://github.com/memrynote/memry/issues/new?template=feature.yml',
        'https://discord.gg/ZrBv4kZeqk',
        'https://x.com/memrynote',
        'https://www.reddit.com/r/MemryNote/',
        'https://github.com/memrynote/memry'
      ].map((url) => ['shell_open_link', { url }])
    )
  })

  it('remembers the reply address after an accepted send and forgets it after an anonymous send', async () => {
    mocks.auth.email = ''
    const first = render(<SidebarFeedbackButton />)
    openFeedback()
    expect(screen.getByRole('button', { name: 'feedbackSend' })).toBeDisabled()
    enterMessage('  great app  ')
    fireEvent.change(emailField(), { target: { value: ' me@example.com ' } })
    sendFeedback()

    expect(mocks.invoke).toHaveBeenCalledWith('feedback_submit', {
      input: expect.objectContaining({
        message: 'great app',
        email: 'me@example.com',
        appVersion: '1.2.3'
      })
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    first.unmount()

    const second = render(<SidebarFeedbackButton />)
    openFeedback()
    expect(emailField()).toHaveAccessibleDescription('feedbackReplyExplanation')
    expect(emailField()).toHaveValue('me@example.com')
    fireEvent.change(emailField(), { target: { value: '' } })
    enterMessage('anonymous report')
    sendFeedback()
    expect(mocks.invoke).toHaveBeenLastCalledWith('feedback_submit', {
      input: expect.objectContaining({ message: 'anonymous report', email: undefined })
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    second.unmount()

    render(<SidebarFeedbackButton />)
    openFeedback()
    expect(emailField()).toHaveValue('')
  })

  it('preserves the saved address on rejection and cancel, and keeps the draft on reopen', async () => {
    localStorage.setItem(replyEmailKey, 'saved@example.com')
    mocks.invoke.mockResolvedValueOnce({ success: false, error: 'INVALID_FEEDBACK' })
    const mounted = render(<SidebarFeedbackButton />)
    openFeedback()
    expect(emailField()).toHaveValue('saved@example.com')
    fireEvent.change(emailField(), { target: { value: 'not-an-email' } })
    enterMessage('report to retry')
    sendFeedback()

    expect(mocks.invoke).toHaveBeenCalledWith('feedback_submit', {
      input: expect.objectContaining({ email: 'not-an-email' })
    })
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalled())
    expect(screen.getByPlaceholderText('feedbackPlaceholder')).toHaveValue('report to retry')
    expect(emailField()).toHaveValue('not-an-email')
    expect(localStorage.getItem(replyEmailKey)).toBe('saved@example.com')

    fireEvent.change(emailField(), { target: { value: 'unsent@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'close' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    openFeedback()
    expect(emailField()).toHaveValue('unsent@example.com')
    expect(mocks.invoke).toHaveBeenCalledTimes(1)
    mounted.unmount()

    render(<SidebarFeedbackButton />)
    openFeedback()
    expect(emailField()).toHaveValue('saved@example.com')
  })

  it('never exposes or overwrites the saved address in a signed-in submission', async () => {
    localStorage.setItem(replyEmailKey, 'saved@example.com')
    mocks.auth = { status: 'authenticated', email: 'account@example.com' }
    const mounted = render(<SidebarFeedbackButton />)
    openFeedback()
    expect(screen.queryByRole('textbox', { name: /feedbackEmail/ })).not.toBeInTheDocument()
    expect(screen.queryByText('feedbackReplyExplanation')).not.toBeInTheDocument()
    enterMessage('account report')
    sendFeedback()

    expect(mocks.invoke).toHaveBeenCalledWith('feedback_submit', {
      input: expect.objectContaining({ message: 'account report', email: 'account@example.com' })
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    mocks.auth = { status: 'unauthenticated', email: 'account@example.com' }
    mounted.rerender(<SidebarFeedbackButton />)
    openFeedback()
    expect(emailField()).toHaveValue('saved@example.com')
  })
})
