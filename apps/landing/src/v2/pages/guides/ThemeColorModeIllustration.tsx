import { Check, ChevronDown, ChevronRight, Folder, Printer } from 'lucide-react'

const frames = {
  picker: {
    caption: 'The Theme picker in Appearance',
    alt: 'Appearance is in Dark mode. The Theme menu has Memrynote checked and Warm below the Memrynote themes submenu.'
  },
  note: {
    caption: 'The same note with Warm and Light selected',
    alt: 'Winter issue is on a paper-toned canvas. The proof says to keep the red layout and extend it 3 mm on every side.'
  }
}

export function ThemeColorModeIllustration({ frame }: { frame: keyof typeof frames }) {
  const picker = frame === 'picker'
  const { caption, alt } = frames[frame]

  return (
    <figure className="theme-mode-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{caption}</span>
        <span className="sr-only">{alt}</span>
      </figcaption>
      <div
        className={`theme-mode-window ${picker ? 'theme-mode-window-dark' : 'theme-mode-window-warm'}`}
        aria-hidden="true"
      >
        <div className="theme-mode-toolbar">
          {picker ? 'Settings' : 'Studio North'}
          <ChevronRight />
          {picker ? 'Appearance' : 'Winter issue'}
        </div>
        <div className="theme-mode-layout">
          {picker ? (
            <>
              <div className="theme-mode-sidebar">
                <p className="theme-mode-muted">Workspace</p>
                <p className="theme-mode-secondary">General</p>
                <p className="theme-mode-current">Appearance</p>
                <p className="theme-mode-secondary">Editor</p>
              </div>
              <div className="theme-mode-pane">
                <p className="theme-mode-ui-title">Appearance</p>
                <p className="theme-mode-group">Theme</p>
                <div className="theme-mode-row">
                  <span>Color mode</span>
                  <div className="theme-mode-previews">
                    <span className="theme-mode-system" />
                    <span className="theme-mode-light" />
                    <span className="theme-mode-dark" />
                  </div>
                </div>
                <div className="theme-mode-row">
                  <span>Theme</span>
                  <span className="theme-mode-trigger">
                    <span className="theme-mode-swatch">Aa</span>
                    Memrynote <ChevronDown />
                  </span>
                </div>
                <div className="theme-mode-menu">
                  <div>
                    <span className="theme-mode-swatch">Aa</span>
                    Memrynote <Check />
                  </div>
                  <div>
                    <span className="theme-mode-swatch">Aa</span>
                    Memrynote themes <ChevronRight />
                  </div>
                  <div className="theme-mode-target">
                    <span className="theme-mode-swatch">Aa</span>
                    Warm
                  </div>
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="theme-mode-sidebar">
                <p className="theme-mode-muted">Collections</p>
                <p className="theme-mode-secondary">
                  <Folder /> Studio North
                </p>
                <p className="theme-mode-current">
                  <Printer /> Winter issue
                </p>
                <p className="theme-mode-secondary">East Quay Library</p>
              </div>
              <div className="theme-mode-pane theme-mode-note">
                <p className="theme-mode-ui-title">Winter issue</p>
                <div className="theme-mode-tags">
                  <span>print</span>
                  <span>half-page</span>
                </div>
                <p>
                  <strong>A half page opposite the contents</strong>
                </p>
                <p>
                  Lea put her pencil on the red one before I’d laid out the second proof.{' '}
                  <strong>Keep the red.</strong>
                </p>
                <p>Trim 180 × 118 mm. Extend the red 3 mm on every side.</p>
              </div>
            </>
          )}
        </div>
      </div>
    </figure>
  )
}
