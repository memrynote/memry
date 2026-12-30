import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { V2LegalTemplate, type V2LegalSection } from '@/v2/components/V2LegalTemplate'

const REFUND_SECTIONS: readonly V2LegalSection[] = [
  {
    id: 'short-version',
    title: 'The short version',
    content: (
      <ul>
        <li>
          <strong>14-day money-back guarantee</strong> on every paid Sync plan — Plus, Pro, and
          Believer — with no exceptions.
        </li>
        <li>
          Request a refund inside the app or email{' '}
          <a href="mailto:billing@memrynote.com">billing@memrynote.com</a> from the account address.
        </li>
        <li>Paddle, our merchant of record, returns the money to your original payment method.</li>
        <li>
          After day 14 we honour refunds case-by-case for genuine billing problems and duplicate
          charges.
        </li>
      </ul>
    )
  },
  {
    id: '14-day-guarantee',
    number: '1',
    title: 'The 14-day guarantee',
    content: (
      <>
        <p>
          Every paid plan comes with a 14-day money-back guarantee, counted from the date of the
          charge. If memrynote isn&apos;t for you in that window, ask for a refund and we will issue
          it without questions and without exceptions.
        </p>
        <p>
          The guarantee applies to every charge — your first checkout and each renewal alike. Ask
          within 14 days of any charge and you get that charge back in full.
        </p>
      </>
    )
  },
  {
    id: 'believer-refunds',
    number: '2',
    title: 'Believer (lifetime) refunds',
    content: (
      <>
        <p>
          The Believer tier — a one-time supporter package — is covered by the same 14-day guarantee
          as every other plan. If you change your mind in the first two weeks, ask for a refund and
          we will process it the same way as any other plan.
        </p>
        <p>
          After day 14, Believer is non-refundable except where the law where you live says
          otherwise. The whole point of the tier is a long-term bet in both directions: you commit
          to us, we commit to you, and the price funds the next chapter of the product.
        </p>
      </>
    )
  },
  {
    id: 'how-to-request',
    number: '3',
    title: 'How to request a refund',
    content: (
      <>
        <p>You have two equivalent paths:</p>
        <ul>
          <li>
            <strong>Inside the app:</strong> Settings → Billing → Request a refund. The button opens
            a Paddle-hosted form. We get a copy automatically.
          </li>
          <li>
            <strong>Email:</strong> send a message from the address on your account to{' '}
            <a href="mailto:billing@memrynote.com">billing@memrynote.com</a> with the subject
            &ldquo;Refund request.&rdquo; Mention which plan you bought and we will take it from
            there.
          </li>
        </ul>
        <p>
          You do not need to explain why. We may ask for short feedback so we can make the product
          better, but answering is always optional.
        </p>
      </>
    )
  },
  {
    id: 'how-long-it-takes',
    number: '4',
    title: 'How long it takes',
    content: (
      <ul>
        <li>
          <strong>We process the request</strong> within two business days of receiving it.
        </li>
        <li>
          <strong>Paddle issues the refund</strong> back to your original payment method within 5–10
          business days, depending on your bank or card network.
        </li>
        <li>
          <strong>Sync access ends</strong> as soon as the refund is processed. Your local app and
          vault remain yours; the lapse policy then applies as if the subscription had ended.
        </li>
      </ul>
    )
  },
  {
    id: 'renewals',
    number: '5',
    title: 'Renewals',
    content: (
      <>
        <p>
          Renewal charges carry the same 14-day guarantee: if a renewal slipped through, ask within
          14 days of the charge and we will refund it in full, no questions asked. You can also
          cancel at any time before the next renewal so it never happens in the first place.
        </p>
        <p>
          We send a reminder email seven days before each annual renewal so there are no surprise
          charges.
        </p>
      </>
    )
  },
  {
    id: 'plan-changes',
    number: '6',
    title: 'Plan changes',
    content: (
      <ul>
        <li>
          <strong>Upgrades</strong> are pro-rated immediately. You pay only the difference for the
          remainder of the current period.
        </li>
        <li>
          <strong>Downgrades</strong> take effect at the end of the current billing period. Existing
          data above the new tier&apos;s limits stays readable while you decide what to archive.
        </li>
      </ul>
    )
  },
  {
    id: 'exceptions',
    number: '7',
    title: 'Refunds we cannot give',
    content: (
      <>
        <p>We will decline a refund if:</p>
        <ul>
          <li>
            The 14-day window has closed and the charge in question is not a duplicate, fraudulent,
            or otherwise erroneous transaction.
          </li>
          <li>
            The account has been suspended for violating the{' '}
            <Link to="/terms">Terms of Service</Link>, especially around abuse or attempted fraud.
          </li>
          <li>
            The request comes from someone other than the account owner. Refunds go back to the card
            or wallet that paid.
          </li>
        </ul>
      </>
    )
  },
  {
    id: 'statutory-rights',
    number: '8',
    title: 'Statutory rights',
    content: (
      <p>
        Nothing in this policy reduces the legal rights you have where you live. If the law in your
        country gives you a longer cooling-off period or stronger consumer protections, those win —
        tell us in your refund request and we will follow them.
      </p>
    )
  },
  {
    id: 'chargebacks',
    number: '9',
    title: 'Chargebacks',
    content: (
      <p>
        Please reach out before filing a chargeback with your bank. We have never said no to a
        good-faith refund request, and a direct conversation is faster than a dispute. Accounts with
        active chargebacks are paused while Paddle investigates.
      </p>
    )
  },
  {
    id: 'contact',
    number: '10',
    title: 'Contact',
    content: (
      <p>
        Billing questions and anything else:{' '}
        <a href="mailto:billing@memrynote.com">billing@memrynote.com</a>.
      </p>
    )
  }
]

export function RefundPage() {
  return (
    <>
      <PageHead page="refund" />
      <V2LegalTemplate
        policyId="refund"
        badge="Legal · Refunds"
        title="Refund Policy"
        lastUpdated="July 10, 2026"
        intro="Fourteen days to change your mind on any paid plan, including Believer. No questions asked, no exceptions."
        sections={REFUND_SECTIONS}
        contactEmail="billing@memrynote.com"
      />
    </>
  )
}
