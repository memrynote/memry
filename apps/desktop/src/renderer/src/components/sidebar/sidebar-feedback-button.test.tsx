import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
  mocks.invoke.mockReset().mockImplementation(async (command, args) => {
    if (command === 'feedback_submit' && typeof args === 'object' && args && 'mode' in args) {
      return { success: true, error: null, mode: args.mode }
    }
    if (command === 'shell_open_link') return null
    throw new Error(`Unexpected command: ${command}`)
  })
})

describe('SidebarFeedbackButton', () => {
  it('retains new public notes offline without replacing them with a malformed refresh', async () => {
    const tag = 'v2098-03-04'
    const row = {
      tag,
      version: tag,
      appVersion: '2098.304.1',
      date: '2098-03-04',
      displayDate: 'Mar 4, 2098',
      githubUrl: 'https://github.com/memrynote/memry/releases/tag/' + tag,
      title: 'Offline calendar search',
      platforms: [
        {
          platform: 'desktop',
          groups: [{ category: 'new', items: [{ text: 'Search events offline.' }] }]
        }
      ]
    }
    const fetchNotes = vi
      .fn()
      .mockResolvedValueOnce(Response.json([row]))
      .mockResolvedValueOnce(
        Response.json([{ ...row, title: 'Bad data', githubUrl: 'https://example.org' }])
      )
      .mockRejectedValue(new Error('offline'))
    vi.stubGlobal('fetch', fetchNotes)
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const view = render(<SidebarFeedbackButton />)
        fireEvent.click(screen.getByRole('button', { name: 'whatsNew' }))
        expect(await screen.findByText('Search events offline.')).toBeTruthy()
        expect(screen.queryByText('Bad data')).toBeNull()
        view.unmount()
      }
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('reads release history offline and opens GitHub only on an explicit action', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
    try {
      render(<SidebarFeedbackButton />)
      expect(screen.getByTestId('dock-badge')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'whatsNew' }))
      const dialog = within(await screen.findByRole('dialog'))
      expect(screen.queryByTestId('dock-badge')).toBeNull()
      fireEvent.click(dialog.getByRole('button', { name: /v2026-12-17/ }))
      expect(dialog.getByText('Recurring events.')).toBeTruthy()
      fireEvent.click(dialog.getByRole('button', { name: /v2026-12-11\.2/ }))
      expect(dialog.queryByText('Recurring events.')).toBeNull()
      expect(mocks.invoke).not.toHaveBeenCalled()
      fireEvent.click(dialog.getByRole('button', { name: /detailsAction/ }))
      fireEvent.click(dialog.getByRole('button', { name: 'starOnGithub' }))
      expect(mocks.invoke.mock.calls.map(([, args]) => args)).toEqual([
        { url: 'https://github.com/memrynote/memry/releases/tag/v2026-12-11.2' },
        { url: 'https://github.com/memrynote/memry' }
      ])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('opens the GitHub and community links from the help menu', () => {
    render(<SidebarFeedbackButton />)

    fireEvent.click(screen.getByRole('menuitem', { name: /reportBug/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /requestFeature/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /joinDiscord/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /followOnX/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /redditCommunity/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /starOnGithub/ }))

    expect(mocks.invoke).toHaveBeenCalledWith('telemetry_track', {
      event: expect.objectContaining({
        name: 'github_star',
        action: 'clicked',
        source: 'desktop_help'
      })
    })
    expect(mocks.invoke.mock.calls.filter(([command]) => command === 'shell_open_link')).toEqual(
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
      }),
      mode: 'signedOut'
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
      input: expect.objectContaining({ message: 'anonymous report', email: undefined }),
      mode: 'signedOut'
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
      input: expect.objectContaining({ email: 'not-an-email' }),
      mode: 'signedOut'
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

  it.each(['idle', 'checking', 'authenticating', 'error'])(
    'keeps the saved address and Send unavailable while auth is %s',
    (status) => {
      localStorage.setItem(replyEmailKey, 'saved@example.com')
      mocks.auth.status = status
      const view = render(<SidebarFeedbackButton />)
      openFeedback()
      expect(screen.queryByRole('textbox', { name: /feedbackEmail/ })).not.toBeInTheDocument()
      enterMessage('draft')
      expect(screen.getByRole('button', { name: 'feedbackSend' })).toBeDisabled()
      sendFeedback()
      expect(mocks.invoke).not.toHaveBeenCalled()
      mocks.auth.status = 'unauthenticated'
      view.rerender(<SidebarFeedbackButton />)
      expect(emailField()).toHaveValue('saved@example.com')
      expect(screen.getByRole('button', { name: 'feedbackSend' })).toBeEnabled()
    }
  )

  it('does not save a reply address without native confirmation of signed-out delivery', async () => {
    mocks.invoke.mockResolvedValueOnce({ success: true, error: null, mode: 'signedIn' })
    render(<SidebarFeedbackButton />)
    openFeedback()
    enterMessage('report')
    fireEvent.change(emailField(), { target: { value: 'guest@example.com' } })
    sendFeedback()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(localStorage.getItem(replyEmailKey)).toBeNull()
  })

  it('locks draft editing and keyboard dismissal until the submitted draft settles', async () => {
    const delivery = Promise.withResolvers<unknown>()
    mocks.invoke.mockReturnValueOnce(delivery.promise)
    render(<SidebarFeedbackButton />)
    openFeedback()
    enterMessage('pending report')
    sendFeedback()

    expect(screen.getByPlaceholderText('feedbackPlaceholder')).toBeDisabled()
    expect(emailField()).toBeDisabled()
    expect(screen.getByRole('button', { name: 'feedbackSending' })).toBeDisabled()
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'close' }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(mocks.invoke).toHaveBeenCalledTimes(1)

    await act(async () => delivery.resolve({ success: false, error: 'UNAVAILABLE', mode: null }))
    expect(screen.getByPlaceholderText('feedbackPlaceholder')).toHaveValue('pending report')
    expect(emailField()).toBeEnabled()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('reads the latest saved address across mounted workspaces without replacing an unsent edit', async () => {
    localStorage.setItem(replyEmailKey, 'saved@example.com')
    const first = render(<SidebarFeedbackButton />)
    const second = render(<SidebarFeedbackButton />)
    const openWorkspace = (container: HTMLElement) =>
      fireEvent.click(within(container).getByRole('menuitem', { name: 'feedbackButton' }))
    const close = () => fireEvent.click(screen.getByRole('button', { name: 'close' }))

    openWorkspace(first.container)
    fireEvent.change(emailField(), { target: { value: '' } })
    enterMessage('clear saved address')
    sendFeedback()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    openWorkspace(second.container)
    expect(emailField()).toHaveValue('')
    fireEvent.change(emailField(), { target: { value: 'unsent@example.com' } })
    close()
    openWorkspace(first.container)
    fireEvent.change(emailField(), { target: { value: 'new@example.com' } })
    enterMessage('new saved address')
    sendFeedback()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    openWorkspace(second.container)
    expect(emailField()).toHaveValue('unsent@example.com')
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
      input: expect.objectContaining({ message: 'account report', email: undefined }),
      mode: 'signedIn'
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    mocks.auth = { status: 'unauthenticated', email: 'account@example.com' }
    mounted.rerender(<SidebarFeedbackButton />)
    openFeedback()
    expect(emailField()).toHaveValue('saved@example.com')
  })
})
