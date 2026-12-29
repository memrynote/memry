import { FileText } from 'lucide-react'
import './note-sync-illustration.css'

const frames = {
  waiting: {
    label: 'Waiting since 2 minutes ago',
    description: 'Maya’s pickup-sign edit is still waiting to be sent.'
  },
  confirmed: {
    label: 'On the server less than a minute ago',
    description: 'This desktop recorded the acknowledgement. No receiving device is shown.'
  }
}

export function NoteSyncIllustration({ state }: { state: keyof typeof frames }) {
  const { label, description } = frames[state]

  return (
    <figure className="note-sync-illustration" data-state={state}>
      <figcaption>
        <span>Illustration · synthetic data</span>
        <p>
          <strong>{label}.</strong> {description}
        </p>
      </figcaption>
      <div className="note-sync-window" aria-hidden="true">
        <div className="note-sync-tab">
          <FileText size={14} />
          Receipt copy
        </div>
        <div className="note-sync-crop">
          <div className="note-sync-note">
            <p>Harbor Beta</p>
            <div>Receipt copy</div>
            <p>
              <strong>After the bank confirms</strong>
            </p>
            <p>
              Oak Bakery has your order. <mark>Show this to Jo beside the blue pickup sign.</mark>
            </p>
          </div>
          <div className="note-sync-outline">
            <div className="note-sync-outline-title">Outline</div>
            <p>After the bank confirms</p>
            <dl>
              <div>
                <dt>Created</dt>
                <dd>Dec 14, 2026</dd>
              </div>
              <div>
                <dt>Modified</dt>
                <dd>Dec 18, 2026</dd>
              </div>
              <div className="note-sync-status">
                <dt>Sync</dt>
                <dd>{label}</dd>
              </div>
            </dl>
          </div>
        </div>
      </div>
    </figure>
  )
}
