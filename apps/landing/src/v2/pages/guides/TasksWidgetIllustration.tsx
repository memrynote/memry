import { Camera, CalendarDays, Circle, Clock, Plus, SquareCheck } from 'lucide-react'
import './tasks-widget-illustration.css'

const scenes = {
  gallery: {
    caption: 'Choose the medium Tasks preview in the gallery.',
    description: 'The MemryNote gallery shows Tasks with a sample Today list above Add Widget.',
    tasks: ['Plan the week', 'Call the bank', 'Review the draft', 'Water the plants'],
    open: 5,
    done: 2,
    total: 7
  },
  home: {
    caption: 'After tapping Done, look for your Today list on the Home Screen.',
    description:
      'The placed widget is labeled MemryNote and shows Today, including Review proof with Lea and Clear the bench photograph for print.',
    tasks: ['Review proof with Lea', 'Clear the bench photograph for print'],
    open: 2,
    done: 1,
    total: 3
  }
}

export function TasksWidgetIllustration({ scene }: { scene: keyof typeof scenes }) {
  const { caption, description, tasks, open, done, total } = scenes[scene]
  const gallery = scene === 'gallery'

  return (
    <figure className="tasks-widget-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{caption}</span>
        <span className="sr-only">{description}</span>
      </figcaption>
      <div className="tasks-widget-stage" data-scene={scene} aria-hidden="true">
        <div className="tasks-widget-panel">
          {gallery && (
            <div className="tasks-widget-gallery-heading">
              <span>MemryNote</span>
              <strong>Tasks</strong>
            </div>
          )}
          <div className="tasks-widget-tile">
            <div className="tasks-widget-header">
              <SquareCheck /> <strong>Today</strong> <span>{open}</span> <Plus />
            </div>
            <div className="tasks-widget-rows">
              {tasks.map((task) => (
                <div key={task}>
                  <Circle /> <span>{task}</span>
                </div>
              ))}
            </div>
            <div className="tasks-widget-progress">
              <div>
                <span style={{ inlineSize: `${(done / total) * 100}%` }} />
              </div>
              <span>
                {done} of {total} done today
              </span>
            </div>
          </div>
          {gallery ? (
            <div className="tasks-widget-add">Add Widget</div>
          ) : (
            <>
              <div className="tasks-widget-home-label">MemryNote</div>
              <div className="tasks-widget-home-icons">
                <span>
                  <CalendarDays />
                </span>
                <span>
                  <Clock />
                </span>
                <span>
                  <Camera />
                </span>
              </div>
            </>
          )}
        </div>
      </div>
    </figure>
  )
}
