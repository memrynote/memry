import './readwise-reader-illustration.css'
import { BookOpen, FolderOpen, Settings2 } from 'lucide-react'

export function ReadwiseReaderIllustration({ frame }: { frame: 'settings' | 'note' }) {
  return (
    <figure className="reader-guide-figure">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        {frame === 'settings'
          ? 'Both Reader switches are on. Frequency is set to Manual, and Sync now is the next action.'
          : 'One note in Readwise / Reader, with no highlights and the article body below End of Readwise section.'}
      </figcaption>
      <div className="reader-guide-window" aria-hidden="true">
        {frame === 'settings' ? (
          <>
            <div className="reader-guide-toolbar">
              <Settings2 />
              Settings / Import / Reading
            </div>
            <div className="reader-guide-pane">
              <p className="reader-guide-title">Import from Readwise</p>
              <p className="reader-guide-label">Readwise Reader</p>
              <div className="reader-guide-card">
                <div className="reader-guide-row">
                  <div>
                    <strong>Also import saved Reader documents</strong>
                    <p>Off by default. Can add thousands of notes.</p>
                  </div>
                  <span className="reader-guide-switch">On</span>
                </div>
                <div className="reader-guide-row">
                  <div>
                    <strong>Include full article text</strong>
                    <p>Written once, when the note is created</p>
                  </div>
                  <span className="reader-guide-switch">On</span>
                </div>
              </div>
              <p className="reader-guide-label">Sync</p>
              <div className="reader-guide-card">
                <div className="reader-guide-row">
                  <strong>Frequency</strong>
                  <span className="reader-guide-control">Manual</span>
                </div>
                <div className="reader-guide-row">
                  <strong>Sync now</strong>
                  <span className="reader-guide-control reader-guide-action">Sync now</span>
                </div>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="reader-guide-toolbar">
              <FolderOpen />
              Studio North / Readwise / Reader
            </div>
            <div className="reader-guide-pane">
              <p className="reader-guide-title">A Field Guide to Fold Tests</p>
              <dl className="reader-guide-properties">
                <dt>source_url</dt>
                <dd>Original article</dd>
                <dt>readwise_url</dt>
                <dd>Reader document</dd>
              </dl>
              <p className="reader-guide-band">
                <BookOpen /> Readwise · syncs automatically
              </p>
              <p className="reader-guide-highlights">Highlights</p>
              <p className="reader-guide-band">End of Readwise section</p>
              <div className="reader-guide-excerpt">
                <p>
                  <strong>Fold the proof before you trim it</strong>
                </p>
                <p>
                  Mark the fold on an untrimmed sheet. Close it once and check whether the caption
                  crosses the crease. Move the caption before cutting the next proof.
                </p>
              </div>
            </div>
          </>
        )}
      </div>
    </figure>
  )
}
