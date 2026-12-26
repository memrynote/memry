import { createInstance } from 'i18next'
import { initReactI18next } from 'react-i18next'
import { describe, expect, it } from 'vitest'
import { RESOURCES } from '@memry/i18n/locales'
import { createRendererI18n } from '@memry/i18n/renderer'

import { extractErrorMessage } from './ipc-error'

describe('extractErrorMessage', () => {
  it('reads the message of an Error, a string and a Tauri CommandError object', () => {
    expect(extractErrorMessage(new Error('from error'), 'fallback')).toBe('from error')
    expect(extractErrorMessage('from string', 'fallback')).toBe('from string')
    expect(
      extractErrorMessage({ kind: 'storage', code: 'disk_full', message: 'x' }, 'fallback')
    ).toBe('x')
  })

  it('falls back for a value that is none of those', () => {
    expect(extractErrorMessage(42, 'fallback')).toBe('fallback')
    expect(extractErrorMessage(null, 'fallback')).toBe('fallback')
    expect(extractErrorMessage({ kind: 'storage', message: 'no code' }, 'fallback')).toBe(
      'fallback'
    )
  })

  it('strips ipcMain handler prefixes from Error objects', () => {
    const error = new Error(
      "Error occurred in handler for 'sync:link-via-recovery': Error: Incorrect recovery phrase"
    )

    expect(extractErrorMessage(error, 'Recovery failed')).toBe('Incorrect recovery phrase')
  })

  it('strips invoke prefixes from string errors', () => {
    const error = "Error invoking remote method 'sync:auth-verify-otp': Error: Invalid OTP code"

    expect(extractErrorMessage(error, 'Verification failed')).toBe('Invalid OTP code')
  })

  it('strips nested Error prefixes repeatedly', () => {
    const error =
      "Error: Error occurred in handler for 'sync:link-via-recovery': Error: Incorrect recovery phrase"

    expect(extractErrorMessage(error, 'Recovery failed')).toBe('Incorrect recovery phrase')
  })

  it('falls back when message is empty', () => {
    expect(extractErrorMessage('', 'Custom fallback')).toBe('Custom fallback')
    expect(extractErrorMessage({ message: 'not-an-error' }, 'Custom fallback')).toBe(
      'Custom fallback'
    )
  })

  it('passes through plain error messages unchanged', () => {
    expect(extractErrorMessage(new Error('plain error'), 'fallback')).toBe('plain error')
  })

  it('resolves errors namespace i18n keys when translated', async () => {
    const i18n = createInstance()
    await i18n.use(initReactI18next).init({
      lng: 'en',
      fallbackLng: 'en',
      resources: {
        en: {
          errors: {
            sync: {
              'network-failed': 'Network failed'
            }
          }
        }
      }
    })

    expect(extractErrorMessage(new Error('errors:sync.network-failed'), 'fallback')).toBe(
      'Network failed'
    )
  })

  it('resolves real errors namespace keys from bundled resources', async () => {
    const i18n = createInstance()
    await i18n.use(initReactI18next).init({
      lng: 'en',
      fallbackLng: 'en',
      resources: RESOURCES
    })

    expect(extractErrorMessage(new Error('errors:sync.networkOffline'), 'fallback')).toBe(
      'You are offline. Changes will sync when you reconnect.'
    )
  })

  it('shows the text of a command failure the user acts on, by its code', async () => {
    const i18n = createInstance()
    await i18n.use(initReactI18next).init({
      lng: 'en',
      fallbackLng: 'en',
      resources: RESOURCES
    })

    const tooLarge = {
      kind: 'sync',
      code: 'note_too_large_to_sync',
      message: 'this note is too large to sync, so it stays on this device'
    }
    expect(extractErrorMessage(tooLarge, 'fallback')).toBe(
      'This note is too large to sync, so it stays on this device. Splitting it into smaller notes will fix this.'
    )
    expect(extractErrorMessage({ ...tooLarge, code: 'other' }, 'fallback')).toBe(tooLarge.message)
  })

  it('says which property edit refusals a retry fixes, and names the property', async () => {
    await createRendererI18n({ locale: 'en' })
    const refused = (code: string) => ({ kind: 'invalid', code, message: 'rust text' })

    expect(extractErrorMessage(refused('note_edit_kept'), 'fallback')).toBe(
      'This note changed while its properties were being saved. Try again.'
    )
    expect(extractErrorMessage(refused('frontmatter_failed'), 'fallback')).toBe(
      'This note has invalid metadata and cannot be read.'
    )
    expect(extractErrorMessage(refused('note_body_not_pulled'), 'fallback')).toBe(
      "This note's text hasn't finished syncing, so its properties can't be changed yet."
    )
    expect(extractErrorMessage(refused('note_not_representable'), 'fallback')).toBe(
      'Failed to set properties'
    )
    expect(extractErrorMessage(refused('property_exists'), 'fallback', { name: 'due' })).toBe(
      'Property "due" already exists'
    )
    expect(extractErrorMessage(refused('property_not_found'), 'fallback', { name: 'due' })).toBe(
      'Property "due" not found'
    )
  })

  // #6319: each refusal of a linking code names its next step.
  it('says why a linking code was refused', async () => {
    await createRendererI18n({ locale: 'en' })
    const refused = (code: string) => ({ kind: 'invalid', code, message: 'server returned 403' })

    expect(extractErrorMessage(refused('linking_account_mismatch'), 'fallback')).toMatch(
      /^This device is signed in to a different Memry account/
    )
    expect(extractErrorMessage(refused('linking_session_expired'), 'fallback')).toMatch(
      /^That linking code has expired\./
    )
    expect(extractErrorMessage(refused('linking_secret_invalid'), 'fallback')).toMatch(
      /^That code is not the one your other device is showing\./
    )
    expect(extractErrorMessage(refused('linking_code_taken'), 'fallback')).toMatch(
      /^Another device already used that linking code\./
    )
    expect(extractErrorMessage(refused('linking_code_inactive'), 'fallback')).toMatch(
      /^That linking code is no longer active\./
    )
  })

  it('says a refused canvas write in the words of the canvas actions', async () => {
    await createRendererI18n({ locale: 'en' })

    const refused = { kind: 'invalid', code: 'canvas_write_refused', message: 'rust text' }
    expect(extractErrorMessage(refused, 'fallback')).toBe(
      'That canvas action could not be completed'
    )
  })

  it('says a write to a note in an excluded folder was refused (#3530)', async () => {
    await createRendererI18n({ locale: 'en' })
    const refused = {
      kind: 'locked',
      code: 'note_excluded',
      message: 'This note is in an excluded folder.'
    }
    expect(extractErrorMessage(refused, 'fallback')).toBe(
      "This note is in an excluded folder, so it can't be changed."
    )
  })

  it('shows the fixed lock refusal in the user language (#2606)', async () => {
    const i18n = createInstance()
    await i18n.use(initReactI18next).init({
      lng: 'tr',
      fallbackLng: 'en',
      resources: {
        tr: {
          errors: {
            vaultLock: {
              noteReadOnly: 'Sahibi bu notu salt okunur yapti.',
              folderReadOnly: 'Sahibi bu klasoru salt okunur yapti.'
            }
          }
        }
      }
    })

    const error = new Error(
      "Error invoking remote method 'notes:update': Error: The owner made this note read-only."
    )
    expect(extractErrorMessage(error, 'fallback')).toBe('Sahibi bu notu salt okunur yapti.')
    const folderError = new Error(
      "Error invoking remote method 'notes:create': Error: The owner made this folder read-only."
    )
    expect(extractErrorMessage(folderError, 'fallback')).toBe(
      'Sahibi bu klasoru salt okunur yapti.'
    )
  })
})
