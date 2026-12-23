// Covers v2026-10-15..v2026-12-02 on the desktop and the iPhone TestFlight builds after November 11.
import type { CSSProperties, ReactElement, ReactNode } from 'react'
import {
  Body,
  Button,
  Container,
  Head,
  Heading,
  Hr,
  Html,
  Img,
  Link,
  Preview,
  Section,
  Text
} from 'react-email'
import { EmailFooter } from './email-footer'
import { trackedMemryUrl, WAITLIST_CAMPAIGNS } from './tracking-links'

export const betaUpdateDecemberContent = {
  subject: '🗒️ Memrynote December Update: iPhone widgets, scanning, and the app on iPad',
  preview:
    'Your vault on the Home Screen, the Lock Screen and in Control Center. Scan paper into searchable notes. Memrynote on iPad, faster sync, and a month of desktop fixes.'
} as const

export type BetaUpdateDecemberEmailProps = {
  firstName?: string
  logoUrl?: string
  iconUrl?: string
  widgetsImageUrl?: string
  lockScreenImageUrl?: string
  quickActionsImageUrl?: string
  lensImageUrl?: string
  ipadImageUrl?: string
  unsubscribeUrl?: string
}

const campaign = WAITLIST_CAMPAIGNS.betaUpdateDecember

// Served from apps/landing/public/email/2026-12. They load only after a landing deploy, in the
// exported HTML and in Resend alike.
const assetsUrl = 'https://memrynote.com/email/2026-12'

const defaultProps = {
  firstName: '',
  logoUrl: 'https://memrynote.com/memrynote-logo.png',
  iconUrl: 'https://memrynote.com/memrynote-icon.png',
  widgetsImageUrl: `${assetsUrl}/widgets.gif`,
  lockScreenImageUrl: `${assetsUrl}/lock-screen.png`,
  quickActionsImageUrl: `${assetsUrl}/quick-actions.png`,
  lensImageUrl: `${assetsUrl}/lens.gif`,
  ipadImageUrl: `${assetsUrl}/ipad.gif`,
  unsubscribeUrl: '{{{RESEND_UNSUBSCRIBE_URL}}}'
} satisfies Required<BetaUpdateDecemberEmailProps>

const homeUrl = trackedMemryUrl('/', campaign, 'logo')
const iosBetaUrl = trackedMemryUrl('/ios-beta', campaign, 'ios_beta_cta')
const widgetsDocsUrl = trackedMemryUrl(
  'https://docs.memrynote.com/user-guide/iphone-widgets',
  campaign,
  'widgets_docs'
)
const lensDocsUrl = trackedMemryUrl(
  'https://docs.memrynote.com/user-guide/lens',
  campaign,
  'lens_docs'
)
const docsUrl = trackedMemryUrl('https://docs.memrynote.com/', campaign, 'docs')
// The landing /changelog page stops at the July launch, so point at the GitHub releases.
const releaseNotesUrl = trackedMemryUrl(
  'https://github.com/memrynote/memry/releases',
  campaign,
  'release_notes'
)
const twitterUrl = trackedMemryUrl('https://x.com/h4yfans', campaign, 'twitter')

type EmailComponent = {
  (props: BetaUpdateDecemberEmailProps): ReactElement
  PreviewProps?: BetaUpdateDecemberEmailProps
}

export const BetaUpdateDecemberEmail: EmailComponent = (props) => {
  const {
    firstName,
    logoUrl,
    iconUrl,
    widgetsImageUrl,
    lockScreenImageUrl,
    quickActionsImageUrl,
    lensImageUrl,
    ipadImageUrl,
    unsubscribeUrl
  } = {
    ...defaultProps,
    ...props
  }

  const greeting = firstName ? `Hi ${firstName} 👋` : 'Hi 👋'

  return (
    <Html lang="en">
      <Head />
      <Preview>{betaUpdateDecemberContent.preview}</Preview>
      <Body style={styles.body}>
        <Container style={styles.container}>
          <Link href={homeUrl} style={styles.logoLink}>
            <Img src={iconUrl} alt="Memrynote" width="45" height="36" style={styles.headerIcon} />
          </Link>

          <Hr style={styles.divider} />

          <Text style={styles.paragraph}>{greeting}</Text>

          <Text style={styles.paragraph}>
            It&apos;s{' '}
            <Link href={twitterUrl} style={styles.link}>
              Kaan
            </Link>{' '}
            again. Most of this month went into the iPhone app, and most of that came from you:
            thank you to everyone who sent feedback from TestFlight. Update the app in TestFlight to
            get everything below.
          </Text>

          <Spacer />

          <Heading as="h2" style={styles.h2}>
            Your Vault on the Home Screen
          </Heading>

          <Text style={styles.paragraph}>
            Memrynote now has widgets: Today, Tasks, Task Progress, Up Next, Month, Journal, Inbox,
            Notes and a single Note. Each one opens the app on what you tap. Tap the circle next to
            a task in the Tasks widget and it is done, even when the app is closed, and the change
            syncs to your other devices.
          </Text>

          <Spacer />

          <Media
            url={widgetsImageUrl}
            alt="An iPhone Home Screen full of Memrynote widgets: the Inbox, today's progress, a 14-day journal streak, a pinned recipe note and today's tasks. A task is checked off in the Tasks widget, then a tap on the pinned note opens it in the app."
            label="Widgets: checking off a task from the Home Screen"
            hint="widgetsImageUrl: GIF, Home Screen with widgets and a task checked off in one."
          />

          <Text style={styles.paragraph}>
            The widgets draw a short summary the app writes, because your encrypted vault stays
            inside the app. Turn off Show Content in Widgets in Settings and they show counts only.{' '}
            <Link href={widgetsDocsUrl} style={styles.link}>
              Every widget and its options
            </Link>
            .
          </Text>

          <Spacer />

          <Heading as="h2" style={styles.h2}>
            The Lock Screen, Control Center and the Action Button
          </Heading>

          <Text style={styles.paragraph}>
            Five controls open Memrynote straight on New Task, New Note, Quick Capture, Today&apos;s
            Journal or Search. Put them in Control Center, on the Lock Screen, or on the Action
            button. Turn on the Live Activity in the Calendar settings and your next event counts
            down on the Lock Screen and in the Dynamic Island.
          </Text>

          <Spacer />

          <Media
            url={lockScreenImageUrl}
            alt="Three iPhones: the Lock Screen with a Live Activity counting down to a 10:00 design review above Memrynote's Lock Screen widgets, the same event in the Dynamic Island, and Control Center with Memrynote's five controls"
            label="Lock Screen, Dynamic Island and Control Center"
            hint="lockScreenImageUrl: PNG, three phone screens side by side."
          />

          <Spacer />

          <Heading as="h2" style={styles.h2}>
            Shortcuts on the App Icon and in Spotlight
          </Heading>

          <Text style={styles.paragraph}>
            Touch and hold the Memrynote icon for Quick Capture, New Note, Today&apos;s Journal and
            New Task. Those four, plus Search and Inbox, also show up in Spotlight and work with
            Siri and the Shortcuts app, so &quot;New note in MemryNote&quot; starts one.
          </Text>

          <Spacer />

          <Media
            url={quickActionsImageUrl}
            alt="Two iPhones: the Memrynote icon held down with New Task, Today's Journal, New Note and Quick Capture, and Spotlight showing Memrynote's shortcuts"
            label="Quick actions on the app icon and in Spotlight"
            hint="quickActionsImageUrl: PNG, the icon's quick actions menu and the Spotlight results."
          />

          <Spacer />

          <Heading as="h2" style={styles.h2}>
            Scan Paper Into Your Vault
          </Heading>

          <Text style={styles.paragraph}>
            Lens scans receipts, handouts and paper notes with the camera and reads their text on
            your phone. Save a scan as a searchable PDF, as images or as plain text, into a new
            note, the note you are writing, today&apos;s journal or the Inbox. Search then finds the
            words on the page. Text in the photos and PDFs you already have becomes searchable too.
          </Text>

          <Spacer />

          <Media
            url={lensImageUrl}
            alt="Lens on iPhone: page 83 of a 1918 cookbook, typing /scan in a recipe note, picking the photo of the page, the review screen, the page saved into the note as a searchable PDF, and search finding crullers, a word printed on the page"
            label="Lens: scan, review, save, search"
            hint="lensImageUrl: GIF, a cookbook page scanned into a note and found by search."
          />

          <Text style={styles.paragraph}>
            Start a scan from Quick Capture, the Inbox, Notes, a journal day, or right in the note
            you are writing with <span style={styles.code}>/scan</span>.{' '}
            <Link href={lensDocsUrl} style={styles.link}>
              How Lens works
            </Link>
            .
          </Text>

          <Spacer />

          <Heading as="h2" style={styles.h2}>
            Memrynote on iPad
          </Heading>

          <Text style={styles.paragraph}>
            The TestFlight build now runs on iPad too. You get a sidebar, the note list beside the
            note, two notes side by side, the command palette on ⌘P, keyboard shortcuts, and drag
            and drop for notes, Inbox captures and task dates. With an Apple Pencil you can draw
            right in a note or a journal day.
          </Text>

          <Spacer />

          <Media
            url={ipadImageUrl}
            alt="Memrynote on iPad: a client note with a cover photo, properties, a callout and a coloured deliverables table next to the sidebar and the note list, then its moodboard photos, then two notes side by side"
            label="iPad: a rich note, its photos, and two notes side by side"
            hint="ipadImageUrl: GIF, three iPad screens."
          />

          <Spacer />

          <Heading as="h2" style={styles.h2}>
            Faster Sync
          </Heading>

          <Text style={styles.paragraph}>
            A new device used to download your vault one item at a time. Now it downloads it in a
            few large encrypted packs, so setting up a phone or a second computer is much faster,
            and the progress bar shows how far it really is. The server still cannot read any of it.
          </Text>

          <Spacer />

          <Heading as="h3" style={styles.h3}>
            Also New on iPhone
          </Heading>

          <ul style={styles.list}>
            <NewsItem>
              Handoff: pick up the note, journal day or task you have open on your iPhone on your
              iPad, and the other way round.
            </NewsItem>
            <NewsItem>
              Search finds notes by meaning as well as by exact words, after a one-time model
              download in Settings.
            </NewsItem>
            <NewsItem>
              Mark a checklist item as cancelled, and move blocks from a note to any journal day.
            </NewsItem>
            <NewsItem>
              Pasted markdown turns into real blocks, and a block type from the slash menu converts
              the line you are on.
            </NewsItem>
            <NewsItem>
              Send feedback from Settings → General, with diagnostic logs attached only if you
              choose to.
            </NewsItem>
          </ul>

          <Spacer />

          <Heading as="h2" style={styles.h2}>
            On the Desktop: Fixes While Tauri Is Underway
          </Heading>

          <Text style={styles.paragraph}>
            The move from Electron to Tauri is still going. Until it is done, the Electron app gets
            fixes rather than big features. I will write again when there is a Tauri build to try.
            Here is what got better:
          </Text>

          <ul style={styles.list}>
            <NewsItem>
              Windows no longer freezes or shows &quot;Not Responding&quot; the first time you open
              a note or type after launch.
            </NewsItem>
            <NewsItem>
              Google Calendar keeps syncing past a malformed event, and turning a calendar off and
              on again brings every event back.
            </NewsItem>
            <NewsItem>
              Renaming a folder by changing only its capitalization no longer creates duplicate
              notes, and affected vaults clean up after themselves.
            </NewsItem>
            <NewsItem>
              Sync no longer signs you out after the app has been busy, or because of a temporary
              problem at launch.
            </NewsItem>
            <NewsItem>
              Done tasks stay done, fired reminders stay fired, and a note pulled from another
              device keeps its text.
            </NewsItem>
            <NewsItem>
              Pasted markdown becomes proper blocks, quickly, even for long documents.
            </NewsItem>
            <NewsItem>
              Korean and other input-method typing no longer breaks, and each line of a mixed
              right-to-left and left-to-right note gets its own direction.
            </NewsItem>
          </ul>

          <Text style={styles.paragraph}>
            Some new things shipped too, in case you missed them: Readwise import, Portals that
            embed a live copy of another note, Sticky capture from any app with ⌘⇧M, the command
            palette on ⌘P, a day timeline you drag tasks onto, search by meaning, reusing a property
            your vault already has, and a 24-hour clock.
          </Text>

          <Spacer />

          <Text style={styles.paragraph}>
            <strong>Not on the iPhone beta yet?</strong> It is free to try, and if you have a paid
            plan it opens the same vault as your desktop.
          </Text>

          <Section style={styles.buttonRow}>
            <Button href={iosBetaUrl} style={styles.button}>
              Get the iPhone beta
            </Button>
          </Section>

          <Text style={styles.paragraph}>
            For everything else, see the{' '}
            <Link href={releaseNotesUrl} style={styles.link}>
              full release notes
            </Link>{' '}
            or the{' '}
            <Link href={docsUrl} style={styles.link}>
              docs
            </Link>
            .
          </Text>

          <Text style={styles.paragraph}>
            Thank you again for the feedback. Please keep it coming:{' '}
            <strong>reply to this email</strong>, take a screenshot in TestFlight, or use Send
            feedback in the app. Every message lands with me, and I answer all of them myself.
          </Text>

          <Text style={styles.paragraph}>See you next month!</Text>

          <Hr style={styles.divider} />

          <EmailFooter campaign={campaign} logoUrl={logoUrl} unsubscribeUrl={unsubscribeUrl} />
        </Container>
      </Body>
    </Html>
  )
}

function Spacer(): ReactNode {
  return (
    <Text style={styles.paragraph}>
      <br />
    </Text>
  )
}

function NewsItem({ children }: { children: ReactNode }): ReactNode {
  return (
    <li style={styles.listItem}>
      <p style={styles.listParagraph}>{children}</p>
    </li>
  )
}

function Media({
  url,
  alt,
  label,
  hint
}: {
  url: string
  alt: string
  label: string
  hint: string
}): ReactNode {
  if (url) {
    // Outlook on Windows ignores CSS widths and would draw these 2x images at full size;
    // the attribute pins them to the 560 px content column.
    return <Img src={url} alt={alt} width="560" style={styles.mediaImage} />
  }

  return (
    <Text style={styles.mediaNote}>
      <strong>↓ {label}</strong>
      <br />
      {hint}
    </Text>
  )
}

BetaUpdateDecemberEmail.PreviewProps = defaultProps

export default BetaUpdateDecemberEmail

const systemFont =
  "-apple-system, system-ui, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, 'Fira Sans', 'Droid Sans', 'Helvetica Neue', sans-serif"

const accent = '#ff671a'

const styles = {
  body: {
    margin: 0,
    backgroundColor: '#ffffff',
    fontFamily: systemFont,
    fontStyle: 'normal',
    fontWeight: 400,
    fontSize: '13px',
    lineHeight: '20px',
    color: '#222222'
  },
  container: {
    width: '100%',
    maxWidth: '600px',
    margin: '0 auto',
    padding: '32px 20px',
    backgroundColor: '#ffffff'
  },
  logoLink: {
    display: 'inline-block',
    textDecoration: 'none'
  },
  headerIcon: {
    display: 'block',
    outline: 'none',
    border: 'none',
    textDecoration: 'none',
    borderRadius: '8px'
  },
  divider: {
    width: '100%',
    margin: '0 0 13px',
    border: 'none',
    borderTop: '2px solid #eaeaea'
  },
  paragraph: {
    margin: 0,
    padding: '7px 0',
    color: '#222222',
    fontSize: '13px',
    fontWeight: 400,
    lineHeight: '20px'
  },
  h2: {
    margin: 0,
    padding: '5px 0 0',
    color: '#222222',
    fontSize: '23px',
    fontWeight: 600,
    lineHeight: '34px'
  },
  h3: {
    margin: 0,
    padding: '5px 0 0',
    color: '#222222',
    fontSize: '18px',
    fontWeight: 600,
    lineHeight: '24px'
  },
  link: {
    color: accent,
    fontWeight: 400,
    textDecoration: 'underline'
  },
  buttonRow: {
    margin: '16px 0'
  },
  button: {
    display: 'inline-block',
    padding: '11px 18px',
    borderRadius: '8px',
    backgroundColor: '#000000',
    color: '#faf9f7',
    fontSize: '15px',
    fontWeight: 600,
    lineHeight: '20px',
    textAlign: 'center',
    textDecoration: 'none'
  },
  mediaImage: {
    display: 'block',
    outline: 'none',
    border: 'none',
    textDecoration: 'none',
    width: '100%',
    maxWidth: '100%',
    height: 'auto',
    borderRadius: '8px'
  },
  mediaNote: {
    margin: 0,
    padding: '7px 0',
    color: '#888888',
    fontSize: '12px',
    fontWeight: 400,
    lineHeight: '18px'
  },
  list: {
    margin: 0,
    padding: '0 0 13px 15px'
  },
  listItem: {
    margin: '0 0 0 13px',
    padding: '4px 0'
  },
  code: {
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    fontWeight: 600,
    padding: '1px 6px',
    borderRadius: '4px',
    backgroundColor: '#f6f6f6',
    border: '1px solid #eaeaea'
  },
  listParagraph: {
    margin: 0,
    padding: 0,
    color: '#222222',
    fontSize: '13px',
    fontWeight: 400,
    lineHeight: '20px'
  }
} satisfies Record<string, CSSProperties>
