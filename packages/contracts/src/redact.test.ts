import { describe, expect, it } from 'vitest'
import { redactLogLine, redactText, type RedactOptions } from './redact'

const hash = (v: string): string =>
  // deterministic non-crypto stand-in for tests; real desktop uses salted sha256
  'h' +
  Array.from(v)
    .reduce((a, c) => (a * 33 + c.charCodeAt(0)) >>> 0, 5381)
    .toString(16)
    .slice(0, 7)
const withHash: RedactOptions = { hash }

describe('redactText — secrets are dropped, never hashed', () => {
  it('drops a JWT', () => {
    const out = redactText(
      'token=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456',
      withHash
    )
    expect(out).not.toContain('eyJhbGci')
    expect(out).toContain('<redacted>')
  })
  it('drops an Authorization bearer value', () => {
    expect(redactText('Authorization: Bearer sk-FAKEkey12345')).not.toContain('sk-FAKEkey')
  })
  it('drops a plain bearer token after an Authorization header', () => {
    expect(redactText('Authorization: Bearer randomToken123abc')).not.toContain('randomToken123abc')
  })
  it('drops an sk- API key', () => {
    expect(redactText('using key sk-live-fake9876')).not.toContain('fake9876')
  })
  it('drops a client_secret value rather than hashing it', () => {
    const out = redactText('client_secret=1f2e3d4c-5b6a-7980-1122-334455667788', withHash)
    expect(out).toContain('<redacted>')
    expect(out).not.toContain('1f2e3d4c')
  })
  it('does not over-redact a non-secret key ending', () => {
    expect(redactText('sortKey=name cacheKey=abc tokenCount=5')).toContain('sortKey=name')
  })
  it('strips a URL query string but keeps host+path', () => {
    const out = redactText('GET https://sync.memrynote.com/sync/changes?token=secretvalue&cursor=9')
    expect(out).toContain('https://sync.memrynote.com/sync/changes')
    expect(out).not.toContain('secretvalue')
  })
})

describe('redactText — paths collapse, content basenames hash', () => {
  it('collapses a macOS home path', () => {
    expect(redactText('/Users/kaan/Documents/x')).toContain('~/Documents/x')
    expect(redactText('/Users/kaan/Documents/x')).not.toContain('kaan')
  })
  it('collapses a linux home + /root', () => {
    expect(redactText('/home/fedorauser/Vault')).not.toContain('fedorauser')
    expect(redactText('/root/secret')).toContain('~')
  })
  it('collapses the vault root when provided', () => {
    const out = redactText('/home/u/MyVault/Attachments/report.pdf', {
      vaultRoot: '/home/u/MyVault',
      ...withHash
    })
    expect(out).toContain('<vault>/Attachments/')
    expect(out).not.toContain('report')
  })
  it('hashes a content-file basename but keeps the extension', () => {
    const out = redactText('opened Secret Meeting Notes.md', withHash)
    expect(out).not.toContain('Secret Meeting Notes')
    expect(out).toMatch(/\[name:h[0-9a-f]+\]\.md/)
  })
  it('masks a content basename without a hasher (server mask-mode)', () => {
    expect(redactText('opened Secret Meeting Notes.md')).toMatch(/\[name\]\.md/)
  })
  it('keeps code file names in stack frames (not content extensions)', () => {
    const frame = '    at foo (/app/src/main/index.ts:1036:7)'
    expect(redactText(frame)).toContain('index.ts:1036:7')
  })
})

describe('redactText — emails, ids, ips', () => {
  it('hashes an email with a hasher', () => {
    const out = redactText('from kaan94karaca@gmail.com', withHash)
    expect(out).not.toContain('kaan94karaca')
    expect(out).toMatch(/\[email:h[0-9a-f]+\]/)
  })
  it('masks an email without a hasher', () => {
    expect(redactText('from kaan94karaca@gmail.com')).toContain('<email>')
  })
  it('hashes a UUID-shaped id with a hasher', () => {
    const out = redactText('noteId=1f2e3d4c-5b6a-7980-1122-334455667788', withHash)
    expect(out).not.toContain('1f2e3d4c-5b6a')
  })
  it('masks a UUID without a hasher', () => {
    expect(redactText('noteId=1f2e3d4c-5b6a-7980-1122-334455667788')).toContain('<id>')
  })
  it('masks an IPv4', () => {
    expect(redactText('peer 203.0.113.42 connected')).toContain('<ip>')
  })
  it('does not leak an email local-part before a content extension', () => {
    expect(redactText('exported kaan94karaca@gmail.com.pdf')).not.toContain('kaan94karaca')
  })
  it('keeps a space-separated log timestamp', () => {
    expect(redactText('2026-07-18 14:23:07 INFO up')).toContain('14:23:07')
  })
  it('masks a compressed IPv6', () => {
    expect(redactText('peer fe80::1a2b:3c4d connected')).toContain('<ip>')
  })
})

describe('redactLogLine — allowlist + per-key strategy', () => {
  const opts = { hash }
  it('ships allowlisted keys verbatim', () => {
    const { fields } = redactLogLine(
      { message: 'x', fields: { scope: 'Sync', action: 'pull', level: 'warn' } },
      opts
    )
    expect(fields).toMatchObject({ scope: 'Sync', action: 'pull', level: 'warn' })
  })
  it('passes numeric metric keys through', () => {
    const { fields } = redactLogLine(
      { message: 'x', fields: { droppedCount: 12, durationMs: 40 } },
      opts
    )
    expect(fields).toMatchObject({ droppedCount: 12, durationMs: 40 })
  })
  it('passes launch timeline phase offsets through as numbers', () => {
    const { fields } = redactLogLine(
      {
        message: 'launch timeline',
        fields: {
          reason: 'fallback-timeout',
          appReadyMs: 300,
          windowCreatedMs: 420,
          vaultOpenStartMs: 430,
          vaultOpenReadyMs: 9800,
          rendererLoadedMs: 1100,
          readyToShowMs: 10_100,
          shownMs: 10_150,
          fallback: true,
          vaultOpenPending: false
        }
      },
      opts
    )
    expect(fields).toMatchObject({
      reason: 'fallback-timeout',
      appReadyMs: 300,
      windowCreatedMs: 420,
      vaultOpenStartMs: 430,
      vaultOpenReadyMs: 9800,
      rendererLoadedMs: 1100,
      readyToShowMs: 10_100,
      shownMs: 10_150,
      fallback: true,
      vaultOpenPending: false
    })
  })
  it('hashes id keys even when not uuid-shaped', () => {
    const { fields } = redactLogLine(
      {
        message: 'x',
        fields: {
          noteId: 'abc123',
          note_id: 'abc124',
          signerDeviceId: 'dev-xyz',
          userId: 'user-1',
          user_id: 'user-2',
          accountId: 'acct-1',
          account_id: 'acct-2',
          vault_id: 'v-9'
        }
      },
      opts
    )
    for (const key of [
      'noteId',
      'note_id',
      'signerDeviceId',
      'userId',
      'user_id',
      'accountId',
      'account_id',
      'vault_id'
    ]) {
      expect(String(fields[key])).toMatch(/^h[0-9a-f]+$/)
    }
    const masked = redactLogLine(
      { message: 'x', fields: { user_id: 'user-2', accountId: 'acct-1', vault_id: 'v-9' } },
      {}
    )
    expect(masked.fields).toEqual({ user_id: '<id>', accountId: '<id>', vault_id: '<id>' })
  })
  it('hashes a numeric id-key value', () => {
    const { fields } = redactLogLine({ message: 'x', fields: { taskId: 42 } }, { hash })
    expect(fields.taskId).not.toBe(42)
    expect(String(fields.taskId)).toMatch(/^h[0-9a-f]+$/)
  })
  it('passes a known metric number verbatim but not an unknown numeric key', () => {
    const { fields } = redactLogLine(
      { message: 'x', fields: { droppedCount: 5, latitude: 40.7 } },
      { hash }
    )
    expect(fields.droppedCount).toBe(5)
    expect(fields.latitude).not.toBe(40.7)
  })
  it('redacts a path-key value (basename hashed, dir kept)', () => {
    const { fields } = redactLogLine(
      { message: 'x', fields: { filePath: '/home/u/MyVault/Attachments/report.pdf' } },
      { vaultRoot: '/home/u/MyVault', ...opts }
    )
    expect(String(fields.filePath)).toContain('<vault>/Attachments/')
    expect(String(fields.filePath)).not.toContain('report')
  })
  it('redacts unknown-key string values via redactText', () => {
    const { fields } = redactLogLine(
      { message: 'x', fields: { note: 'see Budget 2026.xlsx' } },
      opts
    )
    expect(String(fields.note)).not.toContain('Budget 2026')
  })
  it('redacts the message', () => {
    const { message } = redactLogLine({ message: 'blocked /Users/kaan/v/Q3 Report.pdf' }, opts)
    expect(message).not.toContain('kaan')
    expect(message).not.toContain('Q3 Report')
  })
  it('caps message length', () => {
    const { message } = redactLogLine({ message: 'a'.repeat(5000) }, opts)
    expect(message.length).toBeLessThanOrEqual(2000)
  })
  it('redacts a secret smuggled under a verbatim key', () => {
    const { fields } = redactLogLine(
      {
        message: 'x',
        fields: { reason: '/Users/kaan/Vault/Secret Note.md', status: 'from a@b.com' }
      },
      { hash }
    )
    expect(String(fields.reason)).not.toContain('kaan')
    expect(String(fields.reason)).not.toContain('Secret Note')
    expect(String(fields.status)).not.toContain('a@b.com')
  })
  it('leaves real enum/version values under verbatim keys unchanged', () => {
    const { fields } = redactLogLine(
      {
        message: 'x',
        fields: {
          level: 'warn',
          scope: 'Sync',
          errorCode: 'NOTE_WRITE_FAILED:EBUSY',
          buildChannel: 'production'
        }
      },
      { hash }
    )
    expect(fields).toMatchObject({
      level: 'warn',
      scope: 'Sync',
      errorCode: 'NOTE_WRITE_FAILED:EBUSY',
      buildChannel: 'production'
    })
  })
})
