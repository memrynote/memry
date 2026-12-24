import { describe, expect, it } from 'vitest'
import { vaultFolderPath } from './vault-folder-path'

describe('vaultFolderPath', () => {
  it('joins a POSIX parent with a slash', () => {
    expect(vaultFolderPath('/Users/me/Documents', 'Notes')).toBe('/Users/me/Documents/Notes')
  })

  it('does not double the slash when a POSIX parent ends in one', () => {
    expect(vaultFolderPath('/Users/me/', 'Notes')).toBe('/Users/me/Notes')
    expect(vaultFolderPath('/', 'Notes')).toBe('/Notes')
  })

  it('joins a Windows parent with a backslash', () => {
    expect(vaultFolderPath('C:\\Users\\me', 'Notes')).toBe('C:\\Users\\me\\Notes')
  })

  it('does not double the backslash at a Windows drive root', () => {
    expect(vaultFolderPath('C:\\', 'Notes')).toBe('C:\\Notes')
  })

  it('falls back to a slash when the parent mixes separators', () => {
    expect(vaultFolderPath('C:\\Users/me', 'Notes')).toBe('C:\\Users/me/Notes')
    expect(vaultFolderPath('C:/Users\\me/', 'Notes')).toBe('C:/Users\\me/Notes')
  })
})
