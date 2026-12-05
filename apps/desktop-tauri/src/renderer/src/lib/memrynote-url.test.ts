import { describe, expect, it } from 'vitest'
import { memrynoteUrl } from './memrynote-url'

// The UTM values are a shipped contract (marketing/utm.md): PostHog credits a
// memrynote.com visit to the desktop app only when all three match exactly.
describe('memrynoteUrl', () => {
  it('tags the shipped setup-wizard and update-failed links exactly', () => {
    expect(memrynoteUrl('/pricing', 'setup_wizard')).toBe(
      'https://memrynote.com/pricing?utm_source=app&utm_medium=desktop&utm_campaign=setup_wizard'
    )
    expect(memrynoteUrl('/download/desktop', 'update_failed')).toBe(
      'https://memrynote.com/download/desktop?utm_source=app&utm_medium=desktop&utm_campaign=update_failed'
    )
  })

  it('resolves a relative path on memrynote.com', () => {
    const url = new URL(memrynoteUrl('pricing', 'setup_wizard'))
    expect(url.origin).toBe('https://memrynote.com')
    expect(url.pathname).toBe('/pricing')
  })

  it('keeps query params the caller already set', () => {
    const url = new URL(memrynoteUrl('/pricing?plan=pro&interval=year', 'setup_wizard'))
    expect(url.searchParams.get('plan')).toBe('pro')
    expect(url.searchParams.get('interval')).toBe('year')
    expect(url.searchParams.get('utm_campaign')).toBe('setup_wizard')
  })

  it('overwrites caller-supplied utm values with one value each', () => {
    const url = new URL(
      memrynoteUrl(
        '/pricing?utm_source=web&utm_source=x&utm_medium=email&utm_campaign=launch',
        'update_failed'
      )
    )
    expect(url.searchParams.getAll('utm_source')).toEqual(['app'])
    expect(url.searchParams.getAll('utm_medium')).toEqual(['desktop'])
    expect(url.searchParams.getAll('utm_campaign')).toEqual(['update_failed'])
  })

  it('keeps the hash fragment after the query', () => {
    expect(memrynoteUrl('/pricing#plans', 'setup_wizard')).toBe(
      'https://memrynote.com/pricing?utm_source=app&utm_medium=desktop&utm_campaign=setup_wizard#plans'
    )
  })
})
