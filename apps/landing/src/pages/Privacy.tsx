import { PageHead } from '@/components/shared/PageHead'
import { V2LegalTemplate, type V2LegalSection } from '@/v2/components/V2LegalTemplate'

const PRIVACY_SECTIONS: readonly V2LegalSection[] = [
  {
    id: 'summary',
    title: 'Summary in 30 seconds',
    content: (
      <ul>
        <li>Your notes, tasks, and journal stay on your device. We never see their content.</li>
        <li>
          If you connect Google Calendar, its data also stays on your device — and is never shared
          with AI models or used to train them.
        </li>
        <li>
          Sync encrypts your notes, tasks, journal, and attachments on your device with
          XChaCha20-Poly1305 before upload. Tag names and folder paths are not encrypted, because
          sync uses them as item IDs.
        </li>
        <li>
          Your encryption keys come from a recovery phrase only you hold. We never receive it.
        </li>
        <li>
          Anonymous usage metrics are optional, on by default, and switchable from Settings →
          Privacy. They never include note content, search queries, file paths, emails, or raw IDs.
        </li>
        <li>We collect the minimum metadata needed to bill, deliver, and secure the service.</li>
        <li>We never sell your data. We have nothing to sell.</li>
      </ul>
    )
  },
  {
    id: 'what-this-policy-covers',
    number: '1',
    title: 'What this policy covers',
    content: (
      <p>
        This policy describes how memrynote handles personal data in the desktop app, the marketing
        website, and the optional Sync service. It applies to everyone who uses memrynote,
        regardless of country.
      </p>
    )
  },
  {
    id: 'local-app',
    number: '2',
    title: 'The local app keeps your content on your device',
    content: (
      <>
        <p>
          The memrynote desktop application runs entirely on your computer. Your notes, tasks,
          journal, and files are stored as plain Markdown files in a vault folder you choose. None
          of that content is sent to us, period.
        </p>
        <p>
          Optional update checks contact our update server, which sees only your IP address and app
          version.
        </p>
      </>
    )
  },
  {
    id: 'google-calendar',
    number: '3',
    title: 'Optional Google Calendar connection',
    content: (
      <>
        <p>
          If you connect Google Calendar, memrynote requests the Google Calendar scope to sync
          events both ways. Event data travels directly between Google and the app on your device
          and is stored locally in your vault; your OAuth tokens are kept in your operating
          system&apos;s keychain. Nothing from your Google Calendar is sold, used for advertising,
          or uploaded to our servers in plaintext. You can disconnect at any time in{' '}
          <strong>Settings → Calendar</strong>, or revoke memrynote&apos;s access at{' '}
          <a href="https://myaccount.google.com/permissions">myaccount.google.com/permissions</a>.
        </p>
        <p>
          memrynote&apos;s use and transfer to any other app of information received from Google
          APIs will adhere to the{' '}
          <a href="https://developers.google.com/terms/api-services-user-data-policy">
            Google API Services User Data Policy
          </a>
          , including the Limited Use requirements. The use of raw or derived user data received
          from Google Workspace APIs adheres to the Google User Data Policy, including the Limited
          Use requirements.
        </p>
        <p>
          <strong>AI features and Google user data.</strong> memrynote&apos;s AI features never
          receive Google Calendar data, and we never use Google user data to create, train, or
          improve AI or machine-learning models. AI in memrynote runs locally on your device by
          default — bundled on-device models power semantic search and voice transcription, and the
          optional assistant can run against a self-hosted model (such as Ollama) that you operate
          yourself. In that self-hosted or offline mode, data is processed locally and never
          transmitted to any model provider. If you choose to connect your own AI account or API key
          (Anthropic or OpenAI), events synced from Google Calendar are architecturally excluded
          from what those integrations can access.
        </p>
      </>
    )
  },
  {
    id: 'usage-metrics',
    number: '4',
    title: 'Optional anonymous usage metrics',
    content: (
      <>
        <p>
          memrynote includes an optional, anonymous telemetry stream so we can understand which
          features get used, where the app crashes, and where it slows down. You can turn it off at
          any time in <strong>Settings → Privacy → Share Anonymous Usage Metrics</strong>. It is on
          by default in production builds and off in development builds.
        </p>
        <p>
          Each event is one row from a fixed list — for example <em>app_started</em>,{' '}
          <em>note_created</em>, <em>search_performed</em>, <em>sync_run_completed</em>,{' '}
          <em>app_error_seen</em>. Event dimensions are not free-form: the schema rejects any
          dimension that looks like an email address, URL, file path, or raw identifier before the
          event ever leaves your device. Crash events (<em>app_error_seen</em>) may also carry a
          short error message and stack frames; both are redacted on your device — emails, tokens,
          UUIDs, and file paths replaced with placeholders — before upload, and the server re-checks
          that redaction before storing anything.
        </p>
        <p>Each event ships with:</p>
        <ul>
          <li>The event name and a short action label (both from a fixed enum).</li>
          <li>
            An anonymous install ID and session ID. The install ID is a random UUID generated on
            your device — it is not derived from your hardware, account, or any personal data.
          </li>
          <li>
            App version, release channel, OS platform, CPU architecture, locale, and your timezone
            offset.
          </li>
          <li>Whether you are signed in to Sync (yes/no/unknown) and whether Sync is enabled.</li>
          <li>
            Optional numeric metrics for the action — duration, item count, byte count, retry count.
          </li>
        </ul>
        <p>
          Events are batched in memory and uploaded to{' '}
          <code>sync.memrynote.com/telemetry/batch</code> at most every 30 seconds. We never log
          your IP address against your telemetry stream beyond the standard edge access logs that
          every web server keeps for a short window.
        </p>
        <p>
          Crash reporting is part of the same stream. We see that an error happened, on which
          surface, and an error code from a fixed list, plus the redacted stack frames and error
          message described above.
        </p>
      </>
    )
  },
  {
    id: 'what-sync-sends',
    number: '5',
    title: 'What Sync sends to our servers',
    content: (
      <>
        <p>If you opt into the paid Sync service, the following is uploaded:</p>
        <ul>
          <li>
            <strong>Encrypted blobs.</strong> Notes, tasks, journals, attachments, and metadata, all
            encrypted on your device before upload. We hold ciphertext only.
          </li>
          <li>
            <strong>Routing metadata.</strong> Vault IDs, item IDs and types, blob keys, content
            hashes, byte counts, and timestamps. These are needed to route updates to your other
            devices and to count usage against your plan. A tag&apos;s item ID is its name and a
            folder&apos;s item ID is its path, so we can read your tag names and folder paths.
          </li>
          <li>
            <strong>Account identifiers.</strong> Your email address, the one-time codes we email
            you to sign in, your Google account ID if you sign in with Google, and the devices you
            linked.
          </li>
        </ul>
        <p>
          We do not receive plaintext titles, bodies, properties, or any other contents of your
          notes. Apart from the tag names and folder paths above, the server&apos;s view of your
          notes is a stream of encrypted bytes.
        </p>
      </>
    )
  },
  {
    id: 'website-collection',
    number: '6',
    title: 'What the website collects',
    content: (
      <>
        <p>
          memrynote.com does not run third-party advertising trackers and does not sell visitor
          data. It does run product analytics and session replay, provided by PostHog, so we can see
          how the site is used and diagnose problems. Every form field value is masked in the replay
          by default, and pages that can show your email address (sign-in, account settings) mask
          that text specifically as well, so it is never captured. PostHog sets cookies to keep
          track of your session. PostHog uses the IP address your browser connects from to look up
          an approximate location (country and city), then discards the address. We do not store it.
        </p>
        <p>
          If you contact us or sign up for an account, we store the email address you submit so we
          can reply or send the messages you opted into. We may track delivery, opens, clicks, and
          unsubscribes for those emails so we can understand whether the campaign is working.
        </p>
        <p>
          <strong>Product updates and newsletter.</strong> When you create an account, from the
          website, the desktop app, or the iPhone app, we add your email address to our mailing list
          for product updates, beta news, and the newsletter. Every one of those emails has an
          unsubscribe link, and one click takes you off the list. You can also email{' '}
          <a href="mailto:support@memrynote.com">support@memrynote.com</a> to be removed.
          Unsubscribing does not affect your account or the transactional emails it needs.
        </p>
      </>
    )
  },
  {
    id: 'how-we-use-data',
    number: '7',
    title: 'How we use the data we have',
    content: (
      <>
        <p>We use the data described above only to:</p>
        <ul>
          <li>Operate, sync, and secure your account.</li>
          <li>Bill you, through Paddle, for the plan you chose.</li>
          <li>
            Send transactional email (sign-up confirmation, payment receipts, security notices).
          </li>
          <li>
            Send product update and newsletter emails, which you can unsubscribe from at any time.
          </li>
          <li>
            Understand which features get used and where the app crashes (if you have left anonymous
            usage metrics on).
          </li>
          <li>Investigate abuse and comply with legal obligations.</li>
        </ul>
        <p>
          We do not use your data to train models, build advertising profiles, or sell anything to
          anyone.
        </p>
      </>
    )
  },
  {
    id: 'encryption-details',
    number: '8',
    title: 'Encryption details',
    content: (
      <>
        <p>
          memrynote uses end-to-end encryption based on the libsodium primitives: XChaCha20-Poly1305
          for content, Ed25519 for signatures, and Argon2id for key derivation. Your master key is
          derived on your device from a 24-word recovery phrase and is never sent to us.
        </p>
        <p>
          Because we never hold your keys, we cannot decrypt your data. We cannot reset it for you,
          and we cannot disclose its contents in response to a subpoena — we have no way to read it
          ourselves.
        </p>
      </>
    )
  },
  {
    id: 'sub-processors',
    number: '9',
    title: 'Sub-processors',
    content: (
      <>
        <p>
          We use a small set of third-party services to operate memrynote. Each is contractually
          bound to handle your data only for the purpose listed:
        </p>
        <ul>
          <li>
            <strong>Cloudflare</strong> — hosts the Sync API, stores encrypted blobs in R2, and runs
            the marketing website&apos;s edge. Its Turnstile bot check on the iPhone beta form
            receives your IP address and browser signals to tell people from bots.
          </li>
          <li>
            <strong>PostHog</strong> — receives anonymous desktop product usage metrics and crash
            reports (if you leave usage metrics on), and provides product analytics and session
            replay for memrynote.com.
          </li>
          <li>
            <strong>Paddle</strong> — merchant of record for payments. Receives billing details
            (name, billing address, payment method).
          </li>
          <li>
            <strong>Resend or a similar email provider</strong> — delivers sign-up, billing, and
            security emails, and holds the mailing list for product update and newsletter emails.
          </li>
          <li>
            <strong>Apple</strong> — if you ask for an iPhone beta invite, receives the email
            address you give us so TestFlight can send the invite.
          </li>
        </ul>
        <p>
          We do not share data with advertising networks, data brokers, or social media platforms.
        </p>
      </>
    )
  },
  {
    id: 'international-transfers',
    number: '10',
    title: 'International transfers',
    content: (
      <p>
        memrynote is a small indie operation. Our infrastructure is global by default — encrypted
        blobs may be served from data centers near you for performance. Where personal data crosses
        borders, we rely on standard contractual clauses with our sub-processors.
      </p>
    )
  },
  {
    id: 'retention',
    number: '11',
    title: 'How long we keep things',
    content: (
      <ul>
        <li>
          <strong>Encrypted blobs:</strong> kept while your Sync account exists. Deleted-item
          history follows your plan window: 30 days on Plus, 365 days on Pro and Believer.
        </li>
        <li>
          <strong>Account record:</strong> kept while your account exists. If you delete your
          account, the record and any remaining blobs are removed within 30 days.
        </li>
        <li>
          <strong>Mailing list:</strong> your email address stays on it until you unsubscribe.
          Deleting your account does not unsubscribe you, so use the unsubscribe link or email
          support.
        </li>
        <li>
          <strong>Billing records:</strong> retained as required by tax law in your country
          (typically 7 years).
        </li>
        <li>
          <strong>Anonymous usage metrics:</strong> aggregated and retained for up to 24 months,
          then deleted. There is no way to tie an event back to a person.
        </li>
        <li>
          <strong>Server logs:</strong> retained for up to 30 days for security and debugging.
        </li>
      </ul>
    )
  },
  {
    id: 'your-rights',
    number: '12',
    title: 'Your rights',
    content: (
      <>
        <p>
          Depending on where you live (GDPR, UK GDPR, CCPA, and similar laws), you have the right
          to:
        </p>
        <ul>
          <li>Access the personal data we hold about you.</li>
          <li>Correct inaccurate data.</li>
          <li>Delete your account and associated data.</li>
          <li>Export the metadata we hold about your account.</li>
          <li>Object to processing or restrict it in specific cases.</li>
        </ul>
        <p>
          To exercise any of these rights, email{' '}
          <a href="mailto:support@memrynote.com">support@memrynote.com</a> from the address tied to
          your account. We respond within 30 days.
        </p>
        <p>
          You can also lodge a complaint with your local data protection authority. We would rather
          hear from you first, but you do not have to.
        </p>
      </>
    )
  },
  {
    id: 'children',
    number: '13',
    title: 'Children',
    content: (
      <p>
        memrynote is not designed for children under 13 (or under 16 in jurisdictions that require
        it). We do not knowingly collect data from children. If you believe a child has signed up,
        email <a href="mailto:support@memrynote.com">support@memrynote.com</a> and we will delete
        the account.
      </p>
    )
  },
  {
    id: 'security-incidents',
    number: '14',
    title: 'Security incidents',
    content: (
      <p>
        If we discover an incident that affects your data, we will notify you within 72 hours of
        confirming the impact. Because content is end-to-end encrypted, the most likely incident
        types are metadata exposure, billing data exposure, or account-takeover attempts — we will
        tell you exactly what was affected.
      </p>
    )
  },
  {
    id: 'changes',
    number: '15',
    title: 'Changes to this policy',
    content: (
      <p>
        We will update this page when our practices change. Material changes will be announced in
        the app and via email at least 14 days before they take effect.
      </p>
    )
  },
  {
    id: 'contact',
    number: '16',
    title: 'Contact',
    content: (
      <p>
        Privacy questions and anything else:{' '}
        <a href="mailto:support@memrynote.com">support@memrynote.com</a>.
      </p>
    )
  }
]

export function PrivacyPage() {
  return (
    <>
      <PageHead page="privacy" />
      <V2LegalTemplate
        policyId="privacy"
        badge="Legal · Privacy"
        title="Privacy Policy"
        lastUpdated="November 28, 2026"
        intro="memrynote is built on a simple promise: your notes belong to you, and we cannot read them."
        sections={PRIVACY_SECTIONS}
      />
    </>
  )
}
