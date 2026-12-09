import { describe, expect, it, vi } from 'vitest'
import type * as Bindings from '../../../generated/bindings'
import { installNotPortedShim } from './not-ported'
import { installPortedApi, type PortedApiHost } from './ported-api'
import { importService } from '../services/import-service'
import { readwiseService } from '../services/readwise-service'
import { settingsService } from '../services/settings-service'

const { syncGetStatus, syncGetStorageBreakdown } = vi.hoisted(() => ({
  syncGetStatus: vi.fn(),
  syncGetStorageBreakdown: vi.fn()
}))

vi.mock('../../../generated/bindings', async (importOriginal) => {
  const real = await importOriginal<typeof Bindings>()
  return { ...real, commands: { ...real.commands, syncGetStatus, syncGetStorageBreakdown } }
})

describe('installPortedApi', () => {
  it('serves the ported domains and falls through to the layer below for the rest', () => {
    const host: PortedApiHost = { api: { notes: { get: 'shim' }, settings: 'shim' } }

    installPortedApi(host)

    const api = host.api as Record<string, unknown>
    expect(api.notes).toEqual({ get: 'shim' })
    expect(api.settings).not.toBe('shim')
    expect(typeof api.onSettingsChanged).toBe('function')
  })

  it('answers a settings name the port lacks from the shim, as a rejection and never a throw', async () => {
    const host: PortedApiHost = {}
    installNotPortedShim(host)
    installPortedApi(host)
    const api = host.api as { settings: Record<string, () => Promise<unknown>> }

    // A name no step ports: a real Electron name stops being one the port lacks once its step
    // lands (registerStickyShortcut in #4999, getVoiceModelStatus in #4880).
    const unported = 'notPortedByAnyStep'
    expect(unported in settingsService).toBe(false)
    expect(typeof api.settings.getGeneralSettings).toBe('function')
    let pending: Promise<unknown> | undefined
    expect(() => {
      pending = api.settings[unported]()
    }).not.toThrow()
    await expect(pending).rejects.toMatchObject({
      name: 'NotPortedError'
    })
  })

  it('defines window.api when nothing was installed before', () => {
    const host: PortedApiHost = {}
    installPortedApi(host)
    expect(typeof (host.api as Record<string, unknown>).locale).toBe('object')
  })

  it('serves the Readwise page from Rust and leaves its unported names to the shim', async () => {
    const host: PortedApiHost = {}
    installNotPortedShim(host)
    installPortedApi(host)
    const api = host.api as {
      import: { readwise: Record<string, () => Promise<unknown>> } & Record<string, unknown>
      onReadwiseStatusChanged: unknown
    }

    expect(typeof api.onReadwiseStatusChanged).toBe('function')
    expect(api.import.readwise.status).toBe(readwiseService.status)
    expect(api.import.readwise.takeOver).toBe(readwiseService.takeOver)
    expect(api.import.readwise.reimportBook).toBe(readwiseService.reimportBook)
    expect(api.import.readwise.restoreBook).toBe(readwiseService.restoreBook)
    // A name no step ports: every Electron Readwise name is ported now.
    const unported = 'notPortedByAnyStep'
    expect(unported in readwiseService).toBe(false)
    let pending: Promise<unknown> | undefined
    expect(() => {
      pending = api.import.readwise[unported]()
    }).not.toThrow()
    await expect(pending).rejects.toMatchObject({ name: 'NotPortedError' })
    expect(typeof api.import.preview).toBe('function')
    // The pickers import `importService`; `window.api` no longer carries `pickFiles`.
    expect(api.import.pickFiles).not.toBe(importService.pickFiles)
  })

  it('sends ported sync names to the Rust commands and rejects the unported ones', async () => {
    syncGetStatus.mockResolvedValue({ status: 'idle', pendingCount: 0 })
    const host: PortedApiHost = {}
    installNotPortedShim(host)
    installPortedApi(host)
    const syncOps = (host.api as { syncOps: Record<string, () => Promise<unknown>> }).syncOps

    await expect(syncOps.getStatus()).resolves.toMatchObject({ status: 'idle', pendingCount: 0 })
    expect(syncGetStatus).toHaveBeenCalledOnce()
    syncGetStorageBreakdown.mockResolvedValue(null)
    await expect(syncOps.getStorageBreakdown()).resolves.toBeNull()
    expect(syncGetStorageBreakdown).toHaveBeenCalledOnce()
    for (const name of ['repairDeviceKeys', 'getQuarantinedItems']) {
      await expect(syncOps[name]()).rejects.toMatchObject({ name: 'NotPortedError' })
    }
  })
})
