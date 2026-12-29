import { CheckSquare, FileText, Folder, Square } from 'lucide-react'
import './onenote-illustration.css'

export function OneNoteSectionSelection() {
  return (
    <figure className="onenote-scene">
      <div className="onenote-scene-label">Synthetic illustration · Section selection</div>
      <div className="onenote-scene-window">
        <div className="onenote-scene-bar">Settings / Import</div>
        <div className="onenote-scene-body">
          <p className="onenote-scene-title">Import from OneNote</p>
          <div className="onenote-scene-split">
            <span>Signed in with Microsoft · Identity hidden</span>
            <span className="onenote-scene-control">Switch account</span>
          </div>
          <div className="onenote-scene-split">
            <strong>1 section selected</strong>
            <span>Select all</span>
          </div>
          <div className="onenote-scene-tree">
            <strong>Studio North</strong>
            <ul>
              <li>
                Winter Issue
                <ul>
                  <li className="onenote-scene-selected">
                    <CheckSquare aria-hidden="true" /> <span className="sr-only">Selected:</span>{' '}
                    Press checks
                  </li>
                  <li>
                    <Square aria-hidden="true" /> <span className="sr-only">Not selected:</span>{' '}
                    Budget
                  </li>
                </ul>
              </li>
            </ul>
          </div>
          <ul className="onenote-scene-options">
            <li>
              <CheckSquare aria-hidden="true" /> <span className="sr-only">Checked:</span> Skip
              previously imported pages
            </li>
            <li>
              <Square aria-hidden="true" /> <span className="sr-only">Unchecked:</span> Import
              incompatible attachments
            </li>
          </ul>
          <div className="onenote-scene-actions">
            <span className="onenote-scene-control">Cancel</span>
            <span className="onenote-scene-control onenote-scene-selected">Start import</span>
          </div>
        </div>
      </div>
      <figcaption>Press checks is selected. Budget stays in OneNote.</figcaption>
    </figure>
  )
}

export function OneNoteImportedNote() {
  return (
    <figure className="onenote-scene">
      <div className="onenote-scene-label">Synthetic illustration · Imported note</div>
      <div className="onenote-scene-window">
        <div className="onenote-scene-bar">Collections</div>
        <div className="onenote-scene-result">
          <div className="onenote-scene-folder">
            <p className="onenote-scene-path">
              OneNote / Studio North / Winter Issue / Press checks
            </p>
            <p className="onenote-scene-row">
              <Folder aria-hidden="true" /> <strong>Press proof</strong>
            </p>
            <ul>
              <li>
                <FileText aria-hidden="true" /> Press proof
              </li>
              <li className="onenote-scene-selected">
                <FileText aria-hidden="true" /> <strong>Margin readings</strong>
              </li>
            </ul>
          </div>
          <div className="onenote-scene-body">
            <p className="onenote-scene-title">Margin readings</p>
            <p>Measure from the trim line on the folded proof.</p>
            <table aria-label="Press proof margin readings">
              <thead>
                <tr>
                  <th scope="col">Edge</th>
                  <th scope="col">Proof</th>
                  <th scope="col">Decision</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">Inside</th>
                  <td>12 mm</td>
                  <td>Keep</td>
                </tr>
                <tr>
                  <th scope="row">Outside</th>
                  <td>9 mm</td>
                  <td>Add 1 mm</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
      <figcaption>
        Press proof and its subpage Margin readings are separate notes in the same folder.
      </figcaption>
    </figure>
  )
}
