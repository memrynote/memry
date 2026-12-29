const endpoint = 'http://127.0.0.1:<port>/mcp'

export function ExternalMcpIllustration({ frame }: { frame: 'settings' | 'mapping' }) {
  const settings = frame === 'settings'

  return (
    <figure className="external-mcp-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>
          {settings
            ? 'Agent MCP settings with a placeholder URL and no token.'
            : 'Setup diagram only. No client connection or tool response is shown.'}
        </span>
      </figcaption>
      <div className="external-mcp-window">
        <div className="external-mcp-toolbar">
          {settings ? 'Settings → AI Assistant' : 'Harbor Beta · Read-only note check'}
        </div>
        <div className="external-mcp-content">
          {settings ? (
            <>
              <div className="external-mcp-tabs">
                <span>Models</span>
                <span>Agents</span>
                <strong>Connect</strong>
              </div>
              <strong>Agent MCP</strong>
              <dl className="external-mcp-fields">
                <div>
                  <dt>URL</dt>
                  <dd>
                    <code>{endpoint}</code>
                    <span className="external-mcp-control">Copy</span>
                  </dd>
                </div>
                <div>
                  <dt>Bearer token</dt>
                  <dd>
                    Not shown <span className="external-mcp-control">Copy</span>
                  </dd>
                </div>
                <div>
                  <dt>Client config</dt>
                  <dd>
                    Claude Desktop <span className="external-mcp-control">Claude Code</span>
                  </dd>
                </div>
              </dl>
            </>
          ) : (
            <dl className="external-mcp-fields">
              <div>
                <dt>URL → HTTP MCP endpoint</dt>
                <dd>
                  <code>{endpoint}</code>
                </dd>
              </div>
              <div>
                <dt>Bearer token → client authorization</dt>
                <dd>Use the current token. No value shown.</dd>
              </div>
              <div>
                <dt>What to check after connecting</dt>
                <dd>Receipt copy · Look for “Collect at 10:30”.</dd>
              </div>
            </dl>
          )}
        </div>
      </div>
    </figure>
  )
}
