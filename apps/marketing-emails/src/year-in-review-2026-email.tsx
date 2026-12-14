// Covers v2026-06-30..v2026-12-11.2 and the iPhone and iPad TestFlight beta.
import type { CSSProperties, ReactElement } from 'react'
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

export const yearInReview2026Content = {
  subject: 'MemryNote in 2026: Our first six months',
  preview: 'Eight highlights from the beta, a thank-you, and what’s ahead in 2027.'
} as const

const campaign = WAITLIST_CAMPAIGNS.yearInReview2026
const proUrl = trackedMemryUrl('/pricing', campaign, 'pro')
const believerUrl = trackedMemryUrl('/pricing', campaign, 'believer')
const highlights = [
  {
    name: 'iPhone and iPad beta',
    path: 'settings#join-the-iphone-beta',
    id: 'ios_beta',
    description: 'Take your notes, tasks, and journal with you, even offline.'
  },
  {
    name: 'Lens',
    path: 'lens',
    id: 'lens',
    description: 'Turn paper documents into searchable notes.'
  },
  {
    name: 'Widgets',
    path: 'iphone-widgets',
    id: 'widgets',
    description: 'Check off tasks right from your Home Screen.'
  },
  {
    name: 'Semantic search',
    path: 'ai/embeddings-search',
    id: 'semantic_search',
    description: 'Find notes by meaning, not just keywords.'
  },
  {
    name: 'Graph editing',
    path: 'notes/wiki-links#editing-from-the-graph',
    id: 'graph_editing',
    description: 'Connect and organize notes directly from the graph.'
  },
  {
    name: 'Whiteboards',
    path: 'notes/editing#whiteboards',
    id: 'whiteboards',
    description: 'Sketch ideas directly inside your notes.'
  },
  {
    name: 'Inline tasks',
    path: 'tasks/capturing#editing-a-task-from-the-note',
    id: 'inline_tasks',
    description: 'Edit tasks without leaving your notes or journal.'
  },
  {
    name: 'CalDAV calendars',
    path: 'caldav/',
    id: 'caldav',
    description: 'Bring your calendars and tasks together.'
  }
]

export default function YearInReview2026Email({
  firstName = ''
}: { firstName?: string } = {}): ReactElement {
  return (
    <Html lang="en">
      <Head />
      <Preview>{yearInReview2026Content.preview}</Preview>
      <Body style={styles.body}>
        <Container style={styles.container}>
          <Img
            src="https://memrynote.com/email/2026-12/year-in-review.png"
            width="560"
            alt="MemryNote in 2026: Our first six months. Eight highlights from the beta."
            style={styles.mediaImage}
          />
          <Text style={styles.paragraph}>{firstName ? `Hi ${firstName},` : 'Hi there,'}</Text>
          <Text style={styles.paragraph}>
            It’s hard to believe we opened the MemryNote beta just six months ago. Back in June, you
            needed a computer to use it. Now you can pull out your phone, scan a page from your
            notebook, and find it on your laptop later.
          </Text>
          <Text style={styles.paragraph}>
            We’ve shipped quite a bit since June, so if you missed a release or two, here are a few
            highlights:
          </Text>
          <ul style={styles.list}>
            {highlights.map(({ name, path, id, description }) => (
              <li key={id} style={styles.listItem}>
                <p style={styles.listParagraph}>
                  <Link
                    style={styles.link}
                    href={trackedMemryUrl(
                      `https://docs.memrynote.com/user-guide/${path}`,
                      campaign,
                      id
                    )}
                  >
                    {name}
                  </Link>
                  : {description}
                </p>
              </li>
            ))}
          </ul>
          <Text style={styles.paragraph}>
            This is just a snapshot of what we shipped in 2026. You can explore everything we’ve
            built and what’s coming next on our{' '}
            <Link style={styles.link} href={trackedMemryUrl('/roadmap', campaign, 'roadmap')}>
              roadmap
            </Link>
            .
          </Text>
          <Heading as="h2" style={styles.heading}>
            What’s ahead in 2027?
          </Heading>
          <Text style={styles.paragraph}>
            We’re working on bringing MemryNote to Android, making the desktop app faster and
            lighter, and giving you more ways to write by hand and mark up PDFs on iPad.
          </Text>
          <Text style={styles.paragraph}>
            Thank you for helping us get this far in six months. Every time you’ve written to say
            “here’s how I use MemryNote” or “here’s where I got stuck,” you’ve helped me decide what
            to work on next.
          </Text>
          <Text style={styles.paragraph}>
            Have a question or an idea for 2027? Reply to this email or join us on{' '}
            <Link
              style={styles.link}
              href={trackedMemryUrl('https://discord.gg/ZrBv4kZeqk', campaign, 'discord')}
            >
              Discord
            </Link>
            . I’d love to hear from you.
          </Text>
          <Text style={styles.paragraph}>
            I wish you and your loved ones a happy, healthy new year. I hope 2027 brings you more
            time with the people you love and plenty of ordinary days that turn into good memories.
          </Text>
          <Text style={styles.paragraph}>
            Warmly,
            <br />
            Kaan
          </Text>
          <Hr style={styles.divider} />
          <Section style={styles.support}>
            <Text style={styles.paragraph}>
              If you like what we’re building at MemryNote and would like to support us, consider{' '}
              <Link href={believerUrl} style={styles.link}>
                becoming a Believer
              </Link>{' '}
              or signing up for{' '}
              <Link href={proUrl} style={styles.link}>
                MemryNote Pro
              </Link>
              .
            </Text>
            <Text style={styles.buttonRow}>
              <Button href={proUrl} style={{ ...styles.button, backgroundColor: '#2862d8' }}>
                Get MemryNote Pro
              </Button>
            </Text>
            <Text style={styles.buttonRow}>
              <Button href={believerUrl} style={{ ...styles.button, backgroundColor: '#c34609' }}>
                Become a Believer
              </Button>
            </Text>
          </Section>
          <Hr style={styles.divider} />
          <EmailFooter campaign={campaign} />
        </Container>
      </Body>
    </Html>
  )
}

const systemFont =
  "-apple-system, system-ui, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, 'Fira Sans', 'Droid Sans', 'Helvetica Neue', sans-serif"

const accent = '#b6420b'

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
    boxSizing: 'border-box',
    padding: '32px 20px',
    backgroundColor: '#ffffff'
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
  heading: {
    margin: 0,
    padding: '5px 0 0',
    color: '#222222',
    fontSize: '18px',
    fontWeight: 600,
    lineHeight: '24px'
  },
  link: {
    color: accent,
    fontWeight: 600,
    textDecoration: 'underline'
  },
  support: { padding: '0 0 22px' },
  buttonRow: { margin: '14px 0 0', textAlign: 'center' },
  button: {
    color: '#ffffff',
    fontSize: '14px',
    fontWeight: 600,
    padding: '12px 20px',
    borderRadius: '9px',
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
  list: {
    margin: 0,
    padding: '0 0 13px 15px'
  },
  listItem: {
    margin: '0 0 0 13px',
    padding: '4px 0'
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
