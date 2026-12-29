import { ArrowDownRight, CornerDownLeft, Image, Search } from 'lucide-react'

const frames = {
  result: {
    caption: 'Find a file by a word in the image',
    alt: 'A search for marigold selects Signage mockup from the Studio North folder under Notes. The action bar says Open file.'
  },
  viewer: {
    caption: 'Open the match and read the artwork',
    alt: 'The Signage mockup image is open in the file viewer. The artwork reads Marigold wayfinding, Children’s entrance.'
  }
}

export function FileSearchIllustration({ frame }: { frame: keyof typeof frames }) {
  const { caption, alt } = frames[frame]

  return (
    <figure className="file-search-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{caption}</span>
        <span className="sr-only">{alt}</span>
      </figcaption>
      <div className="file-search-window" aria-hidden="true">
        {frame === 'result' ? (
          <>
            <div className="file-search-toolbar">
              <Search /> marigold
            </div>
            <div className="file-search-results">
              <div>
                <div className="file-search-group">Notes</div>
                <div className="file-search-result">
                  <Image />
                  <strong>Signage mockup</strong>
                  <span>Studio North</span>
                </div>
              </div>
              <div className="file-search-preview">
                <strong>Signage mockup</strong>
                <span>IMAGE</span>
              </div>
            </div>
            <div className="file-search-toolbar file-search-action">
              <CornerDownLeft /> Open file
            </div>
          </>
        ) : (
          <>
            <div className="file-search-toolbar">
              <Image /> Signage mockup
            </div>
            <div className="file-search-viewer">
              <div className="file-search-artwork">
                <div className="file-search-sign-edge">
                  <span>Studio North</span>
                  <span>East Quay Library</span>
                </div>
                <div className="file-search-sign-title">Marigold wayfinding</div>
                <div className="file-search-sign-edge">
                  <span>Children’s entrance</span>
                  <ArrowDownRight />
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </figure>
  )
}
