import './split-panes-illustration.css'
import { Columns2, FileText, Folder, Lightbulb, MoveDiagonal } from 'lucide-react'

function DesignPrinciples() {
  return (
    <div className="split-panes-demo-pane">
      <div className="split-panes-demo-tab">
        <FileText /> Design Principles
      </div>
      <div className="split-panes-demo-note">
        <strong>Design Principles</strong>
        <p>Fewer pages, more clarity.</p>
        <p>Can Sam find the floor plan and get back to the other buildings with one thumb?</p>
      </div>
    </div>
  )
}

export function SplitPanesIllustration({ frame }: { frame: 'menu' | 'resized' }) {
  const menu = frame === 'menu'
  return (
    <figure className="split-panes-demo">
      <figcaption>
        <strong>{menu ? 'Choose Open to the Side' : 'Make the draft pane wider'}</strong>
        <span>Illustration · synthetic data</span>
      </figcaption>
      <p className="sr-only">
        {menu
          ? 'The Homepage Ideas context menu in Collections highlights Open to the Side while Design Principles is open.'
          : 'Design Principles stays open on the left while Homepage Ideas has more space in the wider pane on the right.'}
      </p>
      <div className={`split-panes-demo-workspace split-panes-demo-${frame}`} aria-hidden="true">
        {menu && (
          <div className="split-panes-demo-collections">
            <strong>Collections</strong>
            <div>
              <Folder /> Studio North
            </div>
            <div>
              <FileText /> Design Principles
            </div>
            <div>
              <Lightbulb /> Homepage Ideas
            </div>
            <div className="split-panes-demo-menu-card">
              <div>
                <MoveDiagonal /> Open in New Tab
              </div>
              <div>
                <Columns2 /> <strong>Open to the Side</strong>
              </div>
            </div>
          </div>
        )}
        <DesignPrinciples />
        {!menu && (
          <div className="split-panes-demo-pane">
            <div className="split-panes-demo-tab split-panes-demo-tab-current">
              <Lightbulb /> Homepage Ideas
            </div>
            <div className="split-panes-demo-note">
              <strong>Homepage Ideas</strong>
              <p>Public buildings for everyday life.</p>
              <p>The first tap goes to East Quay Library.</p>
            </div>
          </div>
        )}
      </div>
    </figure>
  )
}
