import { ChevronDown, Circle, FileSpreadsheet, Folder, TriangleAlert } from 'lucide-react'
import './todoist-import-illustration.css'

const frames = {
  preview: {
    caption: 'Check the preview and warnings for each CSV',
    alt: 'Two CSV previews. Lisbon route proof has three tasks including one subtask, two dated tasks, one comment, and one skipped row. Its warnings show a flattened section, a skipped orphan comment, and an unparsed recurring date. Lisbon follow-up has one task.'
  },
  result: {
    caption: 'Find both projects and open the route proof list',
    alt: 'Lisbon route proof and Lisbon follow-up appear separately under Projects. In the route proof list, Check the Graça stop is nested under Proof the 28E route @lisbon. Check map credits is a top-level task.'
  }
}

export function TodoistImportIllustration({ frame }: { frame: keyof typeof frames }) {
  const { caption, alt } = frames[frame]

  return (
    <figure className="todoist-import-figure">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{caption}</span>
        <span className="sr-only">{alt}</span>
      </figcaption>
      <div className="todoist-import-window" aria-hidden="true">
        {frame === 'preview' ? (
          <>
            <div className="todoist-import-bar">Settings / Import</div>
            <div className="todoist-import-pane">
              <div className="todoist-import-title">Import from Todoist</div>
              <div className="todoist-import-quiet">Import a project CSV export (.csv)</div>
              <div className="todoist-import-controls">
                <span className="todoist-import-control">Choose file…</span>
                <span className="todoist-import-quiet">2 files selected</span>
              </div>
              <div className="todoist-import-group">
                <strong>
                  <FileSpreadsheet /> Lisbon route proof
                </strong>
                <div className="todoist-import-quiet">
                  3 tasks · 1 sub-task · 2 dated · 1 comment · 1 skipped
                </div>
                <div className="todoist-import-quiet">
                  Proof the 28E route @lisbon · Check the Graça stop · Check map credits
                </div>
                <div className="todoist-import-warning">
                  <strong>
                    <TriangleAlert /> Warnings (3)
                  </strong>
                  <div>Section “Map handoff” flattened</div>
                  <div>Comment with no preceding task skipped</div>
                  <div>Could not parse date “every day”</div>
                </div>
              </div>
              <div className="todoist-import-group">
                <strong>
                  <FileSpreadsheet /> Lisbon follow-up
                </strong>
                <div className="todoist-import-quiet">
                  1 task · 0 sub-tasks · 0 dated · 0 comments · 0 skipped
                </div>
                <div className="todoist-import-quiet">Send the route to the group</div>
              </div>
              <div className="todoist-import-actions">
                <span className="todoist-import-control">Import</span>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="todoist-import-bar">Lisbon route proof / Tasks</div>
            <div className="todoist-import-project">
              <div className="todoist-import-rail">
                <strong>Projects</strong>
                <span>
                  <Folder /> Lisbon route proof
                </span>
                <span>
                  <Folder /> Lisbon follow-up
                </span>
              </div>
              <div className="todoist-import-pane">
                <div className="todoist-import-title">Lisbon route proof</div>
                <div className="todoist-import-row">
                  <ChevronDown />
                  <Circle /> Proof the 28E route @lisbon
                </div>
                <div className="todoist-import-row todoist-import-child">
                  <Circle /> Check the Graça stop
                </div>
                <div className="todoist-import-row">
                  <Circle /> Check map credits
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </figure>
  )
}
