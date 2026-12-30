import { ChevronLeft, Pencil, Search, Undo, X } from 'lucide-react'

const frames = {
  recording: {
    caption: 'Record a new combination',
    description: 'The Toggle Sidebar row says Press shortcut… and shows a Cancel icon.'
  },
  saved: {
    caption: 'Check the new keys',
    description: 'Toggle Sidebar shows Shift, Command, and Y, with a Reset to default icon.'
  }
}

export function KeyboardShortcutsIllustration({ frame }: { frame: keyof typeof frames }) {
  const recording = frame === 'recording'
  const { caption, description } = frames[frame]

  return (
    <figure className="shortcut-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{caption}</span>
        <span className="sr-only">{description}</span>
      </figcaption>
      <div className="shortcut-window" aria-hidden="true">
        <div className="shortcut-workspace">
          <div className="shortcut-rail">
            <strong className="shortcut-rail-title">
              <ChevronLeft /> Settings
            </strong>
            <strong>Workspace</strong>
            <span>General</span>
            <span>Appearance</span>
            <span>Editor</span>
            <strong>Shortcuts</strong>
          </div>
          <div className="shortcut-content">
            <strong className="shortcut-title">Keyboard Shortcuts</strong>
            <div className="shortcut-muted">Click any shortcut to rebind it</div>
            <div className="shortcut-filters">
              <span className="shortcut-search">
                <Search /> Toggle Sidebar
              </span>
              <div className="shortcut-categories">
                <span>All</span>
                <span>Navigation</span>
                <span>Tabs</span>
                <span>Editor</span>
                <strong>View</strong>
              </div>
            </div>
            <div className="shortcut-group">View</div>
            <div className="shortcut-row" data-recording={recording || undefined}>
              <div>
                <strong>Toggle Sidebar</strong>
                <div className="shortcut-muted">
                  {recording ? 'Press keys… esc to cancel' : 'Show or hide the sidebar'}
                </div>
              </div>
              <div className="shortcut-binding">
                {recording ? (
                  <>
                    <span>Press shortcut…</span>
                    <X />
                  </>
                ) : (
                  <>
                    <kbd>⇧⌘Y</kbd>
                    <Pencil />
                  </>
                )}
              </div>
              {!recording && <Undo />}
            </div>
            {!recording && <div className="shortcut-reset">Reset all to defaults</div>}
          </div>
        </div>
      </div>
    </figure>
  )
}
