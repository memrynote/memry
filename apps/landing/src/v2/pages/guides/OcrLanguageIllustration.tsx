import { Check, ChevronDown, ChevronRight } from 'lucide-react'
import './ocr-language-illustration.css'

const frames = {
  picker: {
    caption: 'Choose the language of the scan',
    alt: 'The Text recognition picker shows English checked and Deutsch unchecked. A sample floor plan labels a side entrance Seiteneingang.'
  },
  retry: {
    caption: 'Example connection error. Deutsch hasn’t downloaded.',
    alt: 'Text recognition shows English and Deutsch selected. An error says Memry’s server could not be reached, with Retry beside it.'
  }
}

export function OcrLanguageIllustration({ frame }: { frame: keyof typeof frames }) {
  const picking = frame === 'picker'
  const { caption, alt } = frames[frame]

  return (
    <figure className="ocr-language-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{caption}</span>
        <span className="sr-only">{alt}</span>
      </figcaption>
      <div className="ocr-language-window" aria-hidden="true">
        <div className="ocr-language-toolbar">
          Settings <ChevronRight /> General
        </div>
        <div className="ocr-language-content">
          <div className="ocr-language-settings">
            <strong>Language &amp; region</strong>
            <div className="ocr-language-row">
              <span>Language</span>
              <span className="ocr-language-control">
                English <ChevronDown />
              </span>
            </div>
            <div className="ocr-language-row">
              <strong>Text recognition</strong>
              <span className="ocr-language-control">
                {picking ? 'English' : 'English, Deutsch'} <ChevronDown />
              </span>
            </div>
            <p className="ocr-language-helper">
              Languages read in scanned PDFs and images, so search finds their words. English is
              built in. Others download from Memry&apos;s server.
            </p>
            {picking ? (
              <div className="ocr-language-menu">
                <div>
                  <Check /> English
                </div>
                <div lang="de">Deutsch</div>
              </div>
            ) : (
              <div className="ocr-language-error">
                <span>
                  Deutsch: Memry&apos;s server could not be reached. The languages already here keep
                  working, and Memry tries again at the next start.
                </span>
                <span className="ocr-language-control">Retry</span>
              </div>
            )}
          </div>
          {picking && (
            <div className="ocr-language-plan">
              <span>East Quay access plan</span>
              <svg viewBox="0 0 155 84" fill="none">
                <path
                  d="M12 12h83v18h39v37H83V54H12z M45 12v42m0-21h27v21m23 0V30m19 0v37 M18 20h20m-20 5h20m-20 5h17"
                  stroke="currentColor"
                  strokeWidth="1.4"
                />
                <path
                  d="M112 67h13m-6 10V67m-3 4 3-4 3 4"
                  stroke="var(--ocr-accent)"
                  strokeWidth="2"
                />
              </svg>
              <strong lang="de">Seiteneingang</strong>
            </div>
          )}
        </div>
      </div>
    </figure>
  )
}
