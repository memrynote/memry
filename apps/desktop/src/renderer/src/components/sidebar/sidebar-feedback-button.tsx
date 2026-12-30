import { useCallback, useId, useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'

import { ArrowUpRight, Bug, Lightbulb, MessageCircle, MessageSquare, Star } from '@/lib/icons'
import { COMMUNITY_LINKS } from '@memry/contracts/community-links'
import { useT } from '@memry/i18n/renderer'
import { useAuth } from '@/contexts/auth-context'
import { useAppUpdaterSelector } from '@/hooks/use-app-updater'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { WhatsNew, useReleaseHistory } from './whats-new'
import { DockButton } from '@/components/sidebar/footer-dock'
import { AppleGlyph, IosBetaDialog } from '@/components/ios-beta/ios-beta-join'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { createLogger } from '@/lib/logger'
import { followStarLink } from '@/components/onboarding/star-campaign'
import { trackRendererError } from '@/lib/telemetry-diagnostics'
import { openLink } from '@/lib/external-link-guard'
import { commands } from '../../../../generated/bindings'

const log = createLogger('Component:SidebarFeedbackButton')

const REPO_URL = 'https://github.com/memrynote/memry'
const BUG_URL = `${REPO_URL}/issues/new?template=bug.yml`
const FEATURE_URL = `${REPO_URL}/issues/new?template=feature.yml`
const REPLY_EMAIL_KEY = 'memry:feedback-reply-email'
const replyEmailChanges = new EventTarget()

function subscribeToReplyEmail(onChange: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === REPLY_EMAIL_KEY || event.key === null) onChange()
  }
  replyEmailChanges.addEventListener('change', onChange)
  window.addEventListener('storage', onStorage)
  return () => {
    replyEmailChanges.removeEventListener('change', onChange)
    window.removeEventListener('storage', onStorage)
  }
}

// Official brand glyphs from simple-icons (CC0), 24x24 viewBox, same as the landing footer.
const COMMUNITY_ITEMS = [
  {
    key: 'joinDiscord',
    href: COMMUNITY_LINKS.discord,
    path: 'M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z'
  },
  {
    key: 'followOnX',
    href: COMMUNITY_LINKS.x,
    path: 'M14.234 10.162 22.977 0h-2.072l-7.591 8.824L7.251 0H.258l9.168 13.343L.258 24H2.33l8.016-9.318L16.749 24h6.993zm-2.837 3.299-.929-1.329L3.076 1.56h3.182l5.965 8.532.929 1.329 7.754 11.09h-3.182z'
  },
  {
    key: 'redditCommunity',
    href: COMMUNITY_LINKS.reddit,
    path: 'M12 0C5.373 0 0 5.373 0 12c0 3.314 1.343 6.314 3.515 8.485l-2.286 2.286C.775 23.225 1.097 24 1.738 24H12c6.627 0 12-5.373 12-12S18.627 0 12 0Zm4.388 3.199c1.104 0 1.999.895 1.999 1.999 0 1.105-.895 2-1.999 2-.946 0-1.739-.657-1.947-1.539v.002c-1.147.162-2.032 1.15-2.032 2.341v.007c1.776.067 3.4.567 4.686 1.363.473-.363 1.064-.58 1.707-.58 1.547 0 2.802 1.254 2.802 2.802 0 1.117-.655 2.081-1.601 2.531-.088 3.256-3.637 5.876-7.997 5.876-4.361 0-7.905-2.617-7.998-5.87-.954-.447-1.614-1.415-1.614-2.538 0-1.548 1.255-2.802 2.803-2.802.645 0 1.239.218 1.712.585 1.275-.79 2.881-1.291 4.64-1.365v-.01c0-1.663 1.263-3.034 2.88-3.207.188-.911.993-1.595 1.959-1.595Zm-8.085 8.376c-.784 0-1.459.78-1.506 1.797-.047 1.016.64 1.429 1.426 1.429.786 0 1.371-.369 1.418-1.385.047-1.017-.553-1.841-1.338-1.841Zm7.406 0c-.786 0-1.385.824-1.338 1.841.047 1.017.634 1.385 1.418 1.385.785 0 1.473-.413 1.426-1.429-.046-1.017-.721-1.797-1.506-1.797Zm-3.703 4.013c-.974 0-1.907.048-2.77.135-.147.015-.241.168-.183.305.483 1.154 1.622 1.964 2.953 1.964 1.33 0 2.47-.81 2.953-1.964.057-.137-.037-.29-.184-.305-.863-.087-1.795-.135-2.769-.135Z'
  }
] as const

/**
 * Help button in the sidebar footer dock. Opens a menu: in-app feedback, GitHub
 * bug / feature issue templates, community channels, and the repo star link. The open-source ask
 * lives here because the user opened the menu themselves.
 *
 * "Join TestFlight" opens the iPhone beta invite dialog (`components/ios-beta`).
 *
 * "Send feedback" opens a lightweight feedback dialog. Message is required; email is optional and
 * auto-filled (hidden) when the user is signed in. The feedback command sends the
 * reply address to the team alongside the report.
 */
export function SidebarFeedbackButton() {
  const { t } = useT('common')
  const { state: authState } = useAuth()
  // Only the version is needed here; reading the whole updater state re-rendered
  // this button (tooltip + dialog subtree) on every download-progress tick.
  const appVersion = useAppUpdaterSelector((state) => state.currentVersion)

  const [open, setOpen] = useState(false)
  const history = useReleaseHistory(appVersion)
  const [iosBetaOpen, setIosBetaOpen] = useState(false)
  const [message, setMessage] = useState('')
  const [replyEmailDraft, setReplyEmailDraft] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const replyExplanationId = useId()

  const signedIn = authState.status === 'authenticated'
  const signedOut = authState.status === 'unauthenticated'
  const signedInEmail = signedIn ? authState.email : null
  const savedReplyEmail = useSyncExternalStore(subscribeToReplyEmail, () => {
    if (!open || !signedOut || replyEmailDraft !== null) return ''
    try {
      return localStorage.getItem(REPLY_EMAIL_KEY) ?? ''
    } catch {
      log.warn('could not read the saved feedback reply address')
      return ''
    }
  })
  const replyEmail = replyEmailDraft ?? savedReplyEmail
  const label = t('phaseF.componentsAppSidebar.feedbackButton')
  const helpLabel = t('sidebarHelp.label')

  const handleSubmit = useCallback(async () => {
    const trimmed = message.trim()
    if (!trimmed || submitting || (!signedIn && !signedOut)) return

    setSubmitting(true)
    if (signedOut) setReplyEmailDraft(replyEmail)
    try {
      const email = signedOut ? replyEmail.trim() || undefined : undefined
      const result = await commands.feedbackSubmit(
        { message: trimmed, email, appVersion, platform: navigator.platform || undefined },
        signedOut ? 'signedOut' : 'signedIn'
      )

      if (result.success) {
        toast.success(t('phaseF.componentsAppSidebar.feedbackSuccess'))
        setMessage('')
        setOpen(false)
        if (signedOut && result.mode === 'signedOut') {
          try {
            if (email) localStorage.setItem(REPLY_EMAIL_KEY, email)
            else localStorage.removeItem(REPLY_EMAIL_KEY)
            replyEmailChanges.dispatchEvent(new Event('change'))
          } catch {
            log.warn('could not update the saved feedback reply address')
          }
          setReplyEmailDraft(null)
        }
      } else {
        trackRendererError('feedback_submit_failed', result.error)
        toast.error(t('phaseF.componentsAppSidebar.feedbackError'))
      }
    } catch (err) {
      trackRendererError('feedback_submit_failed', err)
      log.error('feedback submit failed', err)
      toast.error(t('phaseF.componentsAppSidebar.feedbackError'))
    } finally {
      setSubmitting(false)
    }
  }, [message, replyEmail, signedIn, signedOut, submitting, appVersion, t])

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <DockButton
            badge={history.unread ? 'tint' : null}
            data-tour="feedback"
            aria-label={helpLabel}
            title={helpLabel}
          >
            <MessageCircle aria-hidden="true" />
          </DockButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="end" sideOffset={8} className="w-56">
          <DropdownMenuItem onSelect={() => setOpen(true)}>
            <MessageSquare aria-hidden="true" />
            {label}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => openLink(BUG_URL)}>
            <Bug aria-hidden="true" />
            <span className="flex-1">{t('sidebarHelp.reportBug')}</span>
            <ArrowUpRight aria-hidden="true" className="text-text-tertiary" />
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => openLink(FEATURE_URL)}>
            <Lightbulb aria-hidden="true" />
            <span className="flex-1">{t('sidebarHelp.requestFeature')}</span>
            <ArrowUpRight aria-hidden="true" className="text-text-tertiary" />
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setIosBetaOpen(true)}>
            <AppleGlyph />
            {t('sidebarHelp.joinTestflight')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {COMMUNITY_ITEMS.map((item) => (
            <DropdownMenuItem key={item.key} onSelect={() => openLink(item.href)}>
              <svg viewBox="0 0 24 24" aria-hidden="true" className="fill-current">
                <path d={item.path} />
              </svg>
              <span className="flex-1">{t(`sidebarHelp.${item.key}`)}</span>
              <ArrowUpRight aria-hidden="true" className="text-text-tertiary" />
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => {
              followStarLink('help')
              openLink(REPO_URL)
            }}
          >
            <Star aria-hidden="true" className="text-[var(--tint)]" />
            <span className="flex-1">{t('sidebarHelp.starOnGithub')}</span>
            <ArrowUpRight aria-hidden="true" className="text-text-tertiary" />
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <div className="flex items-center justify-between px-2 py-1 font-mono text-[10.5px] text-text-tertiary">
            <span>{t('sidebarHelp.version', { version: appVersion })}</span>
            <button
              type="button"
              onClick={history.show}
              className="rounded hover:text-text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--tint-ring)]"
            >
              {t('sidebarHelp.whatsNew')}
            </button>
          </div>
        </DropdownMenuContent>
      </DropdownMenu>

      {history.open && <WhatsNew history={history} installed={appVersion} repo={REPO_URL} />}
      <IosBetaDialog open={iosBetaOpen} onOpenChange={setIosBetaOpen} source="help_menu" />

      <Dialog open={open} onOpenChange={(next) => !submitting && setOpen(next)}>
        <DialogContent
          className="sm:max-w-md"
          onEscapeKeyDown={(event) => {
            if (submitting) event.preventDefault()
          }}
          onInteractOutside={(event) => {
            if (submitting) event.preventDefault()
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('phaseF.componentsAppSidebar.feedbackTitle')}</DialogTitle>
            <DialogDescription>
              {t('phaseF.componentsAppSidebar.feedbackDescription')}
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-3">
            <Textarea
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- deliberate: focus moves here when this field/dialog appears (keyboard users land on the primary input)
              autoFocus
              disabled={submitting}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder={t('phaseF.componentsAppSidebar.feedbackPlaceholder')}
              maxLength={5000}
              className="min-h-[120px] resize-none"
            />

            {signedOut && (
              <div className="flex flex-col gap-1.5">
                <Input
                  type="email"
                  disabled={submitting}
                  value={replyEmail}
                  onChange={(e) => setReplyEmailDraft(e.target.value)}
                  aria-label={t('phaseF.componentsAppSidebar.feedbackEmailLabel')}
                  aria-describedby={replyExplanationId}
                  placeholder={t('phaseF.componentsAppSidebar.feedbackEmailLabel')}
                  className="h-9 text-sm"
                />
                <p id={replyExplanationId} className="text-xs text-muted-foreground">
                  {t('phaseF.componentsAppSidebar.feedbackReplyExplanation')}
                </p>
              </div>
            )}

            <div className="rounded-md border border-border/60 bg-muted/40 px-3 py-2.5 text-xs text-muted-foreground">
              <p className="font-medium text-foreground/80">
                {t('phaseF.componentsAppSidebar.feedbackPrivacyTitle')}
              </p>
              <ul className="mt-1.5 flex list-disc flex-col gap-0.5 ps-4">
                <li>{t('phaseF.componentsAppSidebar.feedbackPrivacyMessage')}</li>
                {signedInEmail && (
                  <li>
                    {t('phaseF.componentsAppSidebar.feedbackPrivacyEmailSignedIn', {
                      email: signedInEmail
                    })}
                  </li>
                )}
                {signedOut && (
                  <li>{t('phaseF.componentsAppSidebar.feedbackPrivacyEmailOptional')}</li>
                )}
                <li>{t('phaseF.componentsAppSidebar.feedbackPrivacyVersion')}</li>
                {signedIn && <li>{t('phaseF.componentsAppSidebar.feedbackPrivacyPlan')}</li>}
              </ul>
              <p className="mt-1.5">{t('phaseF.componentsAppSidebar.feedbackPrivacyNote')}</p>
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              onClick={() => void handleSubmit()}
              disabled={!message.trim() || submitting || (!signedIn && !signedOut)}
            >
              {submitting
                ? t('phaseF.componentsAppSidebar.feedbackSending')
                : t('phaseF.componentsAppSidebar.feedbackSend')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
