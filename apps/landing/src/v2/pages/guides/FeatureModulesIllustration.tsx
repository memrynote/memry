import './feature-modules-illustration.css'
import {
  BookOpen,
  CalendarDays,
  Circle,
  House,
  Inbox,
  Network,
  Settings,
  SquareCheck,
  SquareChevronDown
} from 'lucide-react'

const modules = [
  ['Journal', 'Daily notes'],
  ['Tasks', 'To-dos and due dates'],
  ['Calendar', 'Events and schedule'],
  ['Graph', 'Note connections']
] as const

export function FeatureModulesIllustration({ frame }: { frame: 'hidden' | 'restored' }) {
  const hidden = frame === 'hidden'

  return (
    <figure className="feature-modules-illustration">
      <div className="feature-modules-chrome">
        <span>{hidden ? 'Desktop settings' : 'Desktop workspace'}</span>
        <span>Illustration · synthetic data</span>
      </div>
      <div className="feature-modules-window" aria-hidden="true">
        <div className="feature-modules-rail">
          <House />
          <Inbox />
          <BookOpen />
          <CalendarDays />
          {!hidden && <SquareCheck className="feature-modules-rail-active" />}
          <Network />
          <Settings className="feature-modules-dock" />
        </div>
        <div className="feature-modules-body">
          <div className="feature-modules-sidebar">
            <span>{hidden ? 'Features' : 'Projects'}</span>
            <strong>{hidden ? 'Modules' : 'Winter Issue'}</strong>
          </div>
          <div className="feature-modules-pane">
            <p className="feature-modules-title">{hidden ? 'Features' : 'Winter Issue'}</p>
            {hidden ? (
              <div>
                {modules.map(([label, description]) => (
                  <div
                    className="feature-modules-row"
                    key={label}
                    data-highlight={label === 'Tasks'}
                  >
                    <span>
                      {label}
                      <small>{description}</small>
                    </span>
                    <span className="feature-modules-state">
                      {label === 'Tasks' ? 'Off' : 'On'}
                      <span className="feature-modules-switch" data-on={label !== 'Tasks'} />
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div>
                <div className="feature-modules-row">
                  <SquareChevronDown /> Design the print ad
                </div>
                <div className="feature-modules-row feature-modules-subtask">
                  <SquareCheck /> Confirm ad size
                </div>
                <div className="feature-modules-row feature-modules-subtask" data-highlight="true">
                  <Circle /> Review proof with Lea
                </div>
                <div className="feature-modules-row feature-modules-subtask">
                  <Circle /> Send PDF to printer
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      <figcaption>
        {hidden
          ? 'With the Tasks switch off in Modules, the app rail skips from Calendar to Graph.'
          : 'The Tasks icon is back. In Winter Issue, expand Design the print ad to find Review proof with Lea.'}
      </figcaption>
    </figure>
  )
}
