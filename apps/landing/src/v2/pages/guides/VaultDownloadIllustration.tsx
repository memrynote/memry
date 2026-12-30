import { Check, ChevronDown, Cloud, FolderOpen } from 'lucide-react'

const rows = [
  { label: 'Vault — 24 items · 10/2/2026', hint: '' },
  { label: 'Vault — 78 items · 10/8/2026', hint: 'Opens now' },
  { label: 'Vault — 12 items · 11/4/2026', hint: 'Added, opens when you switch to it' }
]

const captions = {
  choice: {
    title: 'The first checked row opens first',
    alt: 'Choose what to pull shows Choose folder above three vaults identified by item counts and dates. The 24-item vault is unchecked, the 78-item vault says Opens now, and the 12-item vault says Added, opens when you switch to it. Pull selected is disabled until a folder is chosen.'
  },
  switcher: {
    title: 'Other vaults stay in the account',
    alt: 'Studio North is open on Website Redesign Brief. The vault switcher shows Harbor and Lisbon under In your account, ready to download on demand.'
  }
}

export function VaultDownloadIllustration({ frame }: { frame: keyof typeof captions }) {
  const { title, alt } = captions[frame]

  return (
    <figure className="vault-download-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{title}</span>
        <span className="sr-only">{alt}</span>
      </figcaption>
      <div className="vault-download-window" aria-hidden="true">
        {frame === 'choice' ? (
          <div className="vault-download-picker">
            <div className="vault-download-title">Choose what to pull</div>
            <div className="vault-download-folder">
              <div>Store vaults in folder</div>
              <span className="vault-download-control">
                <FolderOpen /> Choose folder
              </span>
            </div>
            <ul className="vault-download-rows">
              {rows.map(({ label, hint }) => (
                <li key={label} data-chosen={hint ? '' : undefined}>
                  <span className="vault-download-check">{hint && <Check />}</span>
                  <span>
                    <strong>{label}</strong>
                    {hint && <small>{hint}</small>}
                  </span>
                </li>
              ))}
            </ul>
            <span className="vault-download-control vault-download-disabled">Pull selected</span>
          </div>
        ) : (
          <div className="vault-download-workspace">
            <div className="vault-download-sidebar">
              <div className="vault-download-trigger">
                <FolderOpen /> Studio North <ChevronDown />
              </div>
              <div className="vault-download-menu">
                <strong>In your account</strong>
                <div>
                  <Cloud /> Harbor
                </div>
                <div>
                  <Cloud /> Lisbon
                </div>
              </div>
            </div>
            <div className="vault-download-note">
              <div>Studio North / Client work</div>
              <div className="vault-download-title">Website Redesign Brief</div>
              <strong>Scope</strong>
              <p>One clear homepage hero and a case study template.</p>
            </div>
          </div>
        )}
      </div>
    </figure>
  )
}
