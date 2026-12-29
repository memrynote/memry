import './device-link-illustration.css'

const captions = {
  scan: {
    title: 'Show the code on the computer, scan it on the iPhone',
    alt: 'The desktop Link new device dialog shows a non-scannable QR illustration. The iPhone shows Unlock with a nearby device and Scan the code.'
  },
  approve: {
    title: 'Compare the digits before approving on the computer',
    alt: 'The desktop New device wants to link dialog and the iPhone Check these match screen show masked verification codes. Reject and Approve are on the computer.'
  }
}

export function DeviceLinkIllustration({ frame }: { frame: keyof typeof captions }) {
  const scanning = frame === 'scan'
  const { title, alt } = captions[frame]

  return (
    <figure className="device-link-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{title}</span>
        <span className="sr-only">{alt}</span>
      </figcaption>
      <div className="device-link-stage" aria-hidden="true">
        <div className="device-link-screen">
          <div className="device-link-chrome">Settings › Account › Devices</div>
          <div className="device-link-panel">
            <strong>{scanning ? 'Link new device' : 'New device wants to link'}</strong>
            {scanning ? (
              <>
                <div className="device-link-art">
                  <svg viewBox="0 0 96 96" focusable="false">
                    <path
                      fill="currentColor"
                      d="M10 12h28v6H16v21h-6zM23 24h13v12H23zM52 13h32v8H52zM65 28h19v17H65zM13 53h31v9H13zM13 71h14v13H13zM38 70h13v14H38zM62 62h23v22H62z"
                    />
                    <path d="m18 86 65-74" className="device-link-art-cut" />
                    <path d="m18 86 65-74" className="device-link-art-slash" />
                  </svg>
                  <span>Decorative QR · Not scannable</span>
                </div>
                <div className="device-link-muted">Linking code · hidden</div>
              </>
            ) : (
              <>
                <div>Maya’s iPhone</div>
                <div className="device-link-muted">Verification code</div>
                <span className="device-link-masked">••••••</span>
                <div className="device-link-actions">
                  <span>Reject</span>
                  <span className="device-link-primary">Approve</span>
                </div>
              </>
            )}
          </div>
        </div>
        <div className="device-link-screen device-link-phone">
          <div className="device-link-chrome">Maya’s iPhone</div>
          <div className="device-link-panel">
            <strong>{scanning ? 'Unlock with a nearby device' : 'Check these match'}</strong>
            {scanning ? (
              <div className="device-link-actions">
                <span className="device-link-primary">Scan the code</span>
              </div>
            ) : (
              <>
                <span className="device-link-masked">••••••</span>
                <div className="device-link-muted">Waiting for your other device</div>
              </>
            )}
          </div>
        </div>
      </div>
    </figure>
  )
}
