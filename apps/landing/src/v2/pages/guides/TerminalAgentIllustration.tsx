import './terminal-agent-illustration.css'

type IllustrationProps = { scene: 'settings' | 'read' } | { scene: 'edit'; followUp: string }

const sceneDetails = {
  settings: 'AI Assistant settings · Connect',
  read: 'Terminal agent · example reply, no model run',
  edit: 'Desktop note · example edit, no command run'
}

export function TerminalAgentIllustration(props: IllustrationProps) {
  return (
    <figure className="terminal-agent-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{sceneDetails[props.scene]}</span>
      </figcaption>
      {props.scene === 'settings' && (
        <div className="terminal-agent-window">
          <div className="terminal-agent-heading">
            <strong>Agent MCP</strong>
            <span>Running</span>
          </div>
          <dl className="terminal-agent-settings">
            <div>
              <dt>URL</dt>
              <dd>
                Local endpoint ending in <code>/mcp</code>
              </dd>
            </div>
            <div>
              <dt>Bearer token</dt>
              <dd>Not shown</dd>
            </div>
            <div>
              <dt>Client config</dt>
              <dd>
                <span className="terminal-agent-client">Claude Code</span>
              </dd>
            </div>
          </dl>
        </div>
      )}
      {props.scene === 'read' && (
        <div className="terminal-agent-window terminal-agent-transcript">
          <dl>
            <dt>Prompt</dt>
            <dd>
              In Tide Books, read Bookshop brief. What size should I print the proof, and should I
              scale it?
            </dd>
            <dt>Example reply</dt>
            <dd>
              <samp>Print at 2 × 6 inches, no scaling.</samp>
            </dd>
          </dl>
        </div>
      )}
      {props.scene === 'edit' && (
        <div className="terminal-agent-window terminal-agent-note">
          <div className="terminal-agent-note-path">Tide Books / Bookshop brief</div>
          <strong>Bookshop brief</strong>
          <p>
            Print at <b>2 × 6 inches</b>, no scaling.
          </p>
          <p className="terminal-agent-append">{props.followUp}</p>
        </div>
      )}
    </figure>
  )
}
