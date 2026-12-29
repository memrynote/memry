import './encryption-illustrations.css'
import { ArrowRight, FileText, Laptop, LockKeyhole, Monitor } from 'lucide-react'

const noteLine = 'Bring two paper bags and a phone on Monday.'

export function LocalNoteIllustration() {
  return (
    <figure className="encryption-figure">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>The same words in MemryNote and in the Markdown file.</span>
      </figcaption>
      <div className="encryption-scene encryption-local">
        <div className="encryption-panel">
          <div className="encryption-label">
            <Monitor aria-hidden="true" /> Maya’s studio desktop
          </div>
          <div className="encryption-panel-body">
            <span className="encryption-trail">Harbor Beta / Draft</span>
            <strong className="encryption-panel-title">Pilot letters</strong>
            <p>Can we borrow your counter before opening?</p>
            <p>Hi Jo,</p>
            <p className="encryption-note-line">{noteLine}</p>
            <span className="encryption-trail">Reveal in Finder</span>
          </div>
        </div>
        <div className="encryption-panel">
          <div className="encryption-label">
            <FileText aria-hidden="true" /> Local file · Markdown
          </div>
          <div className="encryption-panel-body">
            <strong>Pilot letters.md</strong>
            <pre>{`## Can we borrow your counter before opening?\n\nHi Jo,\n${noteLine}`}</pre>
          </div>
        </div>
      </div>
    </figure>
  )
}

export function SyncedNoteIllustration() {
  return (
    <figure className="encryption-figure">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>Concept diagram, not a product screen or a view of server records.</span>
      </figcaption>
      <ol className="encryption-scene encryption-flow">
        <li className="encryption-panel">
          <div className="encryption-label">
            <Monitor aria-hidden="true" /> Studio desktop
          </div>
          <div className="encryption-panel-body">
            <strong>Encrypts the note</strong>
            <p>Pilot letters is readable on this computer.</p>
          </div>
        </li>
        <li className="encryption-panel encryption-server">
          <ArrowRight className="encryption-arrow" aria-hidden="true" />
          <div className="encryption-label">
            <LockKeyhole aria-hidden="true" /> Sync server
          </div>
          <div className="encryption-panel-body">
            <strong>Stores encrypted content</strong>
            <p>Also keeps sync metadata, such as item type and update time.</p>
          </div>
        </li>
        <li className="encryption-panel">
          <ArrowRight className="encryption-arrow" aria-hidden="true" />
          <div className="encryption-label">
            <Laptop aria-hidden="true" /> Linked laptop
          </div>
          <div className="encryption-panel-body">
            <strong>Decrypts the note</strong>
            <p>Pilot letters is readable on this computer.</p>
          </div>
        </li>
      </ol>
    </figure>
  )
}
