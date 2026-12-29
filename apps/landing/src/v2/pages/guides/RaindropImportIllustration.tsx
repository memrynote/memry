import { ChevronDown, Link2, Tag } from 'lucide-react'
import './raindrop-import-illustration.css'

const primaryTitle = 'Pickup label examples'
const secondaryTitle = 'Counter signage checklist'

const frames = {
  preview: {
    label: 'Raindrop CSV preview',
    description:
      'The file harbor-beta-bookmarks.csv contains two tagged bookmarks. Warnings shows that the third bookmark row has no URL and will be skipped.'
  },
  inbox: {
    label: 'Imported link in the Inbox',
    description:
      'Pickup label examples is selected beside Counter signage checklist. It retains the example.invalid URL, the CSV note and excerpt, and the Harbor Beta collection as an item tag.'
  }
}

export function RaindropImportIllustration({ frame }: { frame: keyof typeof frames }) {
  const { label, description } = frames[frame]

  return (
    <figure className="raindrop-import-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{label}</span>
        <span className="sr-only">{description}</span>
      </figcaption>
      <div className="raindrop-scene" aria-hidden="true">
        {frame === 'preview' ? (
          <>
            <div className="raindrop-scene-bar">Settings / Import</div>
            <div className="raindrop-scene-panel">
              <p className="raindrop-scene-title">Import from Raindrop</p>
              <div className="raindrop-scene-row">
                <span className="raindrop-scene-control">Choose file…</span>
                <span>1 file selected</span>
              </div>
              <div className="raindrop-scene-preview">
                <strong>harbor-beta-bookmarks.csv</strong>
                <p>2 bookmarks · 2 tagged · 1 skipped</p>
                <p>
                  {primaryTitle} · {secondaryTitle}
                </p>
                <div className="raindrop-scene-warning">
                  <p>
                    <ChevronDown /> Warnings (1)
                  </p>
                  <p>Row 3 skipped: no URL</p>
                </div>
              </div>
              <div className="raindrop-scene-action">
                <span className="raindrop-scene-control">Import</span>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="raindrop-scene-bar">Inbox</div>
            <div className="raindrop-scene-inbox">
              <ul className="raindrop-scene-links">
                <li>
                  <Link2 /> {primaryTitle}
                </li>
                <li>
                  <Link2 /> {secondaryTitle}
                </li>
              </ul>
              <div className="raindrop-scene-panel">
                <p className="raindrop-scene-title">{primaryTitle}</p>
                <p className="raindrop-scene-target">https://example.invalid/pickup-labels</p>
                <p>Show Jo the version with the pickup time above the order number.</p>
                <p>Counter labels that stay readable from across the room.</p>
              </div>
            </div>
            <div className="raindrop-scene-bar raindrop-scene-row">
              <span>Collection → item tag</span>
              <span className="raindrop-scene-control">
                <Tag /> Harbor Beta
              </span>
            </div>
          </>
        )}
      </div>
    </figure>
  )
}
