import { ArrowRight, FileText, Laptop, Monitor } from 'lucide-react'
import './sync-vault-illustration.css'

const captions = {
  approval: {
    title: 'Compare before you approve',
    alt: 'Maya’s studio desktop shows New device wants to link, with Reject and Approve. The travel laptop shows Waiting for approval. Both screens show Verification code, but the values are omitted.'
  },
  delivery: {
    title: 'Expected result: the edit on the laptop',
    alt: 'On the travel laptop, Winter issue is open in Maya’s vault and shows the new line: Move the credit 6 mm away from the gutter.'
  }
}

export function SyncVaultIllustration({ frame }: { frame: keyof typeof captions }) {
  const { title, alt } = captions[frame]

  return (
    <figure className="sync-vault-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{title}</span>
        <span className="sr-only">{alt}</span>
      </figcaption>
      <div className="sync-vault-scene" aria-hidden="true">
        {frame === 'approval' ? (
          <>
            <div className="sync-vault-window">
              <div className="sync-vault-chrome">
                <Monitor /> Maya’s studio desktop
              </div>
              <div className="sync-vault-panel">
                <span className="sync-vault-context">Settings → Account → Devices</span>
                <strong>New device wants to link</strong>
                <div className="sync-vault-detail">
                  <strong>Verification code</strong>
                  <span>Code omitted</span>
                </div>
                <div className="sync-vault-actions">
                  <span>Reject</span>
                  <strong>Approve</strong>
                </div>
              </div>
            </div>
            <div className="sync-vault-window">
              <div className="sync-vault-chrome">
                <Laptop /> Maya’s travel laptop
              </div>
              <div className="sync-vault-panel">
                <strong>Waiting for approval</strong>
                <div className="sync-vault-detail">
                  <strong>Verification code</strong>
                  <span>Code omitted</span>
                </div>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="sync-vault-window">
              <div className="sync-vault-chrome">
                <Monitor /> Maya’s studio desktop
              </div>
              <div className="sync-vault-panel">
                <span className="sync-vault-context">Winter issue · Print proof</span>
                <strong>One new instruction for Lea</strong>
                <span>
                  Maya adds the credit’s gutter measurement before the folded proof review.
                </span>
              </div>
            </div>
            <ArrowRight className="sync-vault-arrow" />
            <div className="sync-vault-window">
              <div className="sync-vault-chrome">
                <Laptop /> Maya’s travel laptop
              </div>
              <div className="sync-vault-panel">
                <span className="sync-vault-context">Maya → Studio North</span>
                <strong className="sync-vault-note">
                  <FileText /> Winter issue
                </strong>
                <span>Trim 180 × 118 mm. Extend the red 3 mm on every side.</span>
                <div className="sync-vault-detail">
                  <strong>Move the credit 6 mm away from the gutter.</strong>
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </figure>
  )
}
