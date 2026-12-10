'use client'

import { useState, useCallback, useEffect, useRef, type ReactElement } from 'react'
import { toast } from 'sonner'
import {
  Plus,
  Check,
  Loader2,
  X,
  Cloud,
  Trash2,
  Codesandbox,
  RotateCcw,
  FolderOpen
} from '@/lib/icons'

import { Picker, PICKER_ROW_SELECTOR } from '@/components/ui/picker'
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar
} from '@/components/ui/sidebar'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { CreateVaultForm } from '@/components/onboarding/create-vault-form'
import { cn } from '@/lib/utils'
import { useVault, useVaultList } from '@/hooks/use-vault'
import { useAccountVaults } from '@/hooks/use-account-vaults'
import { useAuth } from '@/contexts/auth-context'
import { DownloadVaultDialog } from '@/components/download-vault-dialog'
import { extractErrorMessage } from '@/lib/ipc-error'
import { vaultService } from '@/services/vault-service'
import { useVaultSwitcherOpenRequest } from '@/lib/vault-switcher-open'
import { getVaultSwitchState } from '@/lib/vault-switch-state'
import { shortVaultIds } from '@/lib/vault-short-ids'
import { resolveVaultAccent } from '@/components/sidebar/vault-title-row'
import { VaultGlyph } from '@/components/sidebar/vault-glyph'
import { SANDBOX_VAULT_ICON } from '@memry/contracts/vault-api'
import type { AccountVaultInfo, VaultInfo } from '../../../preload/index.d'
import { useT } from '@memry/i18n/renderer'

interface VaultSwitcherProps {
  /**
   * Replaces the default name button as the element that opens the vault list.
   * The sidebar panel passes its vault header.
   */
  renderTrigger?: (state: { isLoading: boolean; name: string }) => ReactElement
  /** Where the list opens relative to a custom trigger. Defaults to above it, centred. */
  placement?: { side: 'top' | 'bottom'; align: 'start' | 'center' | 'end' }
}

export function VaultSwitcher({ renderTrigger, placement }: VaultSwitcherProps = {}) {
  const { t: tPhaseF } = useT('common')
  const { isMobile, open: sidebarOpen, setOpen: setSidebarOpen, setOpenMobile } = useSidebar()
  const { status, isLoading, selectVault, switchVault, createVault } = useVault()
  const { vaults, sandbox, removeVault, refresh: refreshVaults } = useVaultList()
  const { state: authState } = useAuth()
  const { accountVaults, refresh: refreshAccountVaults } = useAccountVaults()
  const [vaultToRemove, setVaultToRemove] = useState<VaultInfo | null>(null)
  const [vaultToDownload, setVaultToDownload] = useState<AccountVaultInfo | null>(null)
  const [open, setOpen] = useState(false)
  const [vaultToDelete, setVaultToDelete] = useState<{ uuid: string; name: string } | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [sandboxBusy, setSandboxBusy] = useState(false)
  const [creatingVault, setCreatingVault] = useState(false)

  /** Element focused when ⌘⇧O opened the switcher, so Escape can hand it back. */
  const restoreFocusRef = useRef<HTMLElement | null>(null)
  /** The shortcut may expand a collapsed sidebar; put it back when we are done. */
  const collapseSidebarOnCloseRef = useRef(false)

  const isAuthenticated = authState.status === 'authenticated'
  const remoteOnlyVaults = accountVaults.filter((vault) => !vault.localPath)
  // Two account vaults can share a name ("iPhone" from two phones); those rows add the short id
  // the linking picker shows, so the user can tell them apart (#7418).
  const remoteNames = remoteOnlyVaults.map((vault) => vault.name)
  const sharedName = (vault: AccountVaultInfo): boolean =>
    remoteNames.indexOf(vault.name) !== remoteNames.lastIndexOf(vault.name)
  const remoteIds = shortVaultIds(remoteOnlyVaults.map((vault) => vault.vaultUuid))

  // The known-vaults list changes outside this component: a delete from the
  // account in Settings prunes it, and folders can vanish from disk. Reload on
  // every open so the switcher never offers a stale entry.
  const refreshLists = useCallback(() => {
    void refreshVaults()
    if (isAuthenticated) void refreshAccountVaults()
  }, [isAuthenticated, refreshVaults, refreshAccountVaults])

  const currentVaultName = status?.path
    ? status.path.split(/[\\/]/).pop() || 'Vault'
    : 'No Vault Selected'

  // ⌘⇧O (`nav.switchVault`, see `use-vault-pager-commands.ts`) opens this same picker rather
  // than a second vault list, so switching from the shortcut and from the
  // sidebar go through one code path.
  useVaultSwitcherOpenRequest(
    useCallback(() => {
      if (open || getVaultSwitchState().pending) return
      const active = document.activeElement
      restoreFocusRef.current = active instanceof HTMLElement ? active : null

      if (isMobile) {
        setOpenMobile(true)
      } else if (!sidebarOpen) {
        // The sidebar is `collapsible="offcanvas"`: while closed the trigger is
        // parked off-screen and the popover would anchor to nothing.
        collapseSidebarOnCloseRef.current = true
        setSidebarOpen(true)
      }

      setOpen(true)
      refreshLists()
    }, [open, isMobile, sidebarOpen, setOpenMobile, setSidebarOpen, refreshLists])
  )

  // Runs for every close — Escape, an outside click, or picking a vault — because
  // the picker's own state can close it without going through `onOpenChange`.
  useEffect(() => {
    // oxlint-disable-next-line react-you-might-not-need-an-effect/no-event-handler -- see above
    if (open) return

    if (collapseSidebarOnCloseRef.current) {
      collapseSidebarOnCloseRef.current = false
      setSidebarOpen(false)
    }

    const previous = restoreFocusRef.current
    restoreFocusRef.current = null
    if (previous?.isConnected) previous.focus()
  }, [open, setSidebarOpen])

  // The popover renders in a portal outside the inert workspace, so it stays
  // clickable while a switch runs. Only one switch may be in flight.
  const handleSelectNewVault = useCallback(
    async (path?: string) => {
      if (getVaultSwitchState().pending) return
      await selectVault(path)
    },
    [selectVault]
  )

  const handleSwitchVault = useCallback(
    async (vault: VaultInfo) => {
      if (getVaultSwitchState().pending) return
      setOpen(false)
      await switchVault(vault.path, {
        name: vault.name,
        accentColor: vault.accentColor,
        icon: vault.icon,
        source: 'menu'
      })
    },
    [switchVault]
  )

  // Generating takes a few seconds on first use, so the row shows progress and
  // the picker stays open until the switch starts. A reset only regenerates.
  const handleSandbox = useCallback(
    async (reset: boolean) => {
      if (sandboxBusy || getVaultSwitchState().pending) return
      setSandboxBusy(true)
      try {
        const { path } = await vaultService.prepareSandbox(reset)
        if (reset) {
          await refreshVaults()
          return
        }
        setOpen(false)
        await switchVault(path, { name: 'Sandbox', icon: SANDBOX_VAULT_ICON, source: 'menu' })
      } catch (err) {
        toast.error(
          extractErrorMessage(err, tPhaseF('phaseF.componentsVaultSwitcher.sandboxFailed'))
        )
      } finally {
        setSandboxBusy(false)
      }
    },
    [sandboxBusy, switchVault, refreshVaults, tPhaseF]
  )

  // Radix's own auto-focus takes the first row. Open on the active vault
  // instead, so ⌘⇧O lands where the user already is and Up/Down (handled in
  // `ui/picker/picker-content.tsx`) walks out from there.
  const handleOpenAutoFocus = useCallback((event: Event) => {
    const content = event.currentTarget
    if (!(content instanceof HTMLElement)) return

    const target =
      content.querySelector<HTMLElement>('[data-active-vault="true"]') ??
      content.querySelector<HTMLElement>(PICKER_ROW_SELECTOR)
    if (!target) return

    event.preventDefault()
    target.focus()
  }, [])

  const handleRemoveClick = (e: React.SyntheticEvent, vault: VaultInfo): void => {
    e.stopPropagation()
    setVaultToRemove(vault)
  }

  const handleConfirmRemove = (): void => {
    if (vaultToRemove) {
      void removeVault(vaultToRemove.path).then(() => setVaultToRemove(null))
    }
  }

  const handleDeleteClick = (e: React.SyntheticEvent, uuid: string, name: string): void => {
    e.stopPropagation()
    setDeleteError(null)
    setVaultToDelete({ uuid, name })
  }

  const handleConfirmDelete = async (): Promise<void> => {
    if (!vaultToDelete) return
    setDeleting(true)
    try {
      await vaultService.deleteFromAccount(vaultToDelete.uuid)
      setVaultToDelete(null)
      await Promise.all([refreshAccountVaults(), refreshVaults()])
    } catch (err) {
      setDeleteError(
        extractErrorMessage(err, tPhaseF('phaseF.componentsVaultSwitcher.deleteVaultFailed'))
      )
    } finally {
      setDeleting(false)
    }
  }

  return (
    <SidebarMenu className={renderTrigger ? 'w-auto max-w-full' : undefined}>
      <SidebarMenuItem>
        <Picker
          value={null}
          onValueChange={(action) => {
            if (action === 'create-vault') setCreatingVault(true)
            if (action === 'open-vault') void handleSelectNewVault()
          }}
          open={open}
          onOpenChange={(nextOpen) => {
            setOpen(nextOpen)
            if (nextOpen) refreshLists()
          }}
        >
          <Picker.Trigger asChild>
            {renderTrigger ? (
              renderTrigger({ isLoading, name: currentVaultName })
            ) : (
              <SidebarMenuButton
                size="default"
                className="rounded-[5px] gap-2 h-6 px-2 hover:bg-sidebar-accent/50 data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground group-data-[collapsible=icon]:justify-center"
              >
                <div className="flex aspect-square size-[16px] shrink-0 items-center justify-center rounded-[4px] bg-sidebar-terracotta text-white">
                  {isLoading ? (
                    <Loader2 className="size-3 animate-spin" />
                  ) : (
                    <span className="text-white font-bold text-[8px] leading-none">
                      {currentVaultName.charAt(0).toUpperCase()}
                    </span>
                  )}
                </div>
                <span className="truncate text-[12px] font-semibold text-sidebar-primary tracking-[-0.01em] leading-none group-data-[collapsible=icon]:hidden">
                  {currentVaultName}
                </span>
              </SidebarMenuButton>
            )}
          </Picker.Trigger>
          <Picker.Content
            width="auto"
            onOpenAutoFocus={handleOpenAutoFocus}
            onCloseAutoFocus={(e) => e.preventDefault()}
            className="min-w-56"
            align={renderTrigger ? (placement?.align ?? 'center') : 'start'}
            side={isMobile ? 'bottom' : renderTrigger ? (placement?.side ?? 'top') : 'right'}
            sideOffset={8}
          >
            <Picker.List>
              {vaults.length > 0 ? (
                vaults.map((vault) => {
                  const isActive = status?.path === vault.path
                  const isMissing = !isActive && vault.isMissing === true
                  return (
                    <button
                      key={vault.path}
                      type="button"
                      onClick={() => !isActive && !isMissing && void handleSwitchVault(vault)}
                      data-active-vault={isActive ? 'true' : undefined}
                      aria-disabled={isMissing || undefined}
                      className={cn(
                        'group/vault flex w-full items-center gap-2.5 rounded-[5px] px-2 py-1.5 transition-colors',
                        // Arrow keys walk these rows (see `picker-content.tsx`).
                        // The tinted row IS the cursor — hover and keyboard
                        // focus share it, and the active vault is marked by its
                        // check and weight instead, so exactly one row ever
                        // reads as highlighted. A ring here would collide with
                        // the popover edge and the row below it.
                        'focus:outline-none focus-visible:bg-accent',
                        isActive || isMissing ? 'cursor-default' : 'hover:bg-accent cursor-pointer'
                      )}
                    >
                      <Check
                        className={cn(
                          'size-3.5 shrink-0',
                          isActive ? 'text-sidebar-terracotta opacity-100' : 'opacity-0'
                        )}
                      />
                      <VaultGlyph
                        icon={vault.icon}
                        color={resolveVaultAccent(vault.accentColor)}
                        className={cn(isMissing && 'opacity-60')}
                      />
                      <span
                        className={cn(
                          'flex-1 truncate text-start',
                          isActive ? 'font-medium' : 'text-muted-foreground',
                          isMissing && 'opacity-60'
                        )}
                      >
                        {vault.name}
                      </span>
                      {isMissing && (
                        <span className="shrink-0 text-[10px] text-muted-foreground/60">
                          {tPhaseF('phaseF.componentsVaultSwitcher.missing')}
                        </span>
                      )}
                      {!isActive && (
                        <span
                          className={cn(
                            'flex items-center gap-0.5 transition-all',
                            isMissing
                              ? 'opacity-100'
                              : 'opacity-0 group-hover/vault:opacity-100 focus-within:opacity-100'
                          )}
                        >
                          <span
                            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- semantic tag would change default styles/behavior; ARIA role kept to preserve visuals and semantics
                            role="button"
                            tabIndex={0}
                            onClick={(e) => handleRemoveClick(e, vault)}
                            onKeyDown={(e) => e.key === 'Enter' && handleRemoveClick(e, vault)}
                            className="size-5 flex items-center justify-center rounded hover:bg-accent"
                            aria-label={`Remove ${vault.name} from list`}
                          >
                            <X className="size-3 text-muted-foreground" />
                          </span>
                          {vault.vaultUuid && isAuthenticated && (
                            <span
                              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- semantic tag would change default styles/behavior; ARIA role kept to preserve visuals and semantics
                              role="button"
                              tabIndex={0}
                              onClick={(e) => handleDeleteClick(e, vault.vaultUuid!, vault.name)}
                              onKeyDown={(e) =>
                                e.key === 'Enter' &&
                                handleDeleteClick(e, vault.vaultUuid!, vault.name)
                              }
                              className="size-5 flex items-center justify-center rounded hover:bg-destructive/10"
                              aria-label={`Delete ${vault.name} from account`}
                            >
                              <Trash2 className="size-3 text-muted-foreground" />
                            </span>
                          )}
                        </span>
                      )}
                    </button>
                  )
                })
              ) : (
                <Picker.Empty message={tPhaseF('phaseF.componentsVaultSwitcher.noVaultsYet')} />
              )}

              {isAuthenticated && remoteOnlyVaults.length > 0 && (
                <>
                  <Picker.Separator />
                  <div className="px-2 py-1 text-[10px] uppercase tracking-wide text-muted-foreground/60">
                    {tPhaseF('phaseF.componentsVaultSwitcher.inYourAccount')}
                  </div>
                  {remoteOnlyVaults.map((vault) => (
                    <button
                      key={vault.vaultUuid}
                      type="button"
                      onClick={() => {
                        setOpen(false)
                        setVaultToDownload(vault)
                      }}
                      className="flex w-full items-center gap-2.5 rounded-[5px] px-2 py-1.5 hover:bg-accent transition-colors cursor-pointer focus:outline-none focus-visible:bg-accent"
                    >
                      <Cloud className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="flex-1 truncate text-start text-muted-foreground">
                        {vault.name ?? tPhaseF('phaseF.componentsVaultSwitcher.untitledVault')}
                      </span>
                      {sharedName(vault) && (
                        <span className="shrink-0 font-mono text-[10px] text-muted-foreground/60">
                          {remoteIds.get(vault.vaultUuid)}
                        </span>
                      )}
                      <span className="text-[10px] text-muted-foreground/60">
                        {tPhaseF('phaseF.componentsVaultSwitcher.itemsCount', {
                          count: vault.itemCount
                        })}
                      </span>
                      <span
                        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- semantic tag would change default styles/behavior; ARIA role kept to preserve visuals and semantics
                        role="button"
                        tabIndex={0}
                        onClick={(e) =>
                          handleDeleteClick(
                            e,
                            vault.vaultUuid,
                            vault.name ?? tPhaseF('phaseF.componentsVaultSwitcher.untitledVault')
                          )
                        }
                        onKeyDown={(e) =>
                          e.key === 'Enter' &&
                          handleDeleteClick(
                            e,
                            vault.vaultUuid,
                            vault.name ?? tPhaseF('phaseF.componentsVaultSwitcher.untitledVault')
                          )
                        }
                        className="size-5 flex items-center justify-center rounded hover:bg-destructive/10"
                        aria-label={`Delete ${vault.name ?? 'vault'} from account`}
                      >
                        <Trash2 className="size-3 text-muted-foreground" />
                      </span>
                    </button>
                  ))}
                </>
              )}

              {sandbox && (
                <>
                  <Picker.Separator />
                  <button
                    type="button"
                    data-sandbox-vault=""
                    data-active-vault={status?.path === sandbox.path ? 'true' : undefined}
                    disabled={sandboxBusy}
                    onClick={() => status?.path !== sandbox.path && void handleSandbox(false)}
                    className={cn(
                      'group/vault flex w-full items-center gap-2.5 rounded-[5px] px-2 py-1.5 transition-colors',
                      'focus:outline-none focus-visible:bg-accent',
                      status?.path === sandbox.path
                        ? 'cursor-default'
                        : 'hover:bg-accent cursor-pointer'
                    )}
                  >
                    <Check
                      className={cn(
                        'size-3.5 shrink-0',
                        status?.path === sandbox.path
                          ? 'text-sidebar-terracotta opacity-100'
                          : 'opacity-0'
                      )}
                    />
                    {sandboxBusy ? (
                      <Loader2 className="size-3.5 shrink-0 animate-spin" />
                    ) : (
                      <Codesandbox className="size-3.5 shrink-0 text-muted-foreground" />
                    )}
                    <span
                      className={cn(
                        'flex-1 truncate text-start',
                        status?.path === sandbox.path ? 'font-medium' : 'text-muted-foreground'
                      )}
                    >
                      {sandboxBusy
                        ? tPhaseF('phaseF.componentsVaultSwitcher.sandboxPreparing')
                        : sandbox.exists
                          ? tPhaseF('phaseF.componentsVaultSwitcher.sandboxVault')
                          : tPhaseF('phaseF.componentsVaultSwitcher.trySandbox')}
                    </span>
                    {sandbox.exists && status?.path !== sandbox.path && !sandboxBusy && (
                      <span
                        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- semantic tag would change default styles/behavior; ARIA role kept to preserve visuals and semantics
                        role="button"
                        tabIndex={0}
                        onClick={(e) => {
                          e.stopPropagation()
                          void handleSandbox(true)
                        }}
                        onKeyDown={(e) => {
                          if (e.key !== 'Enter') return
                          e.stopPropagation()
                          void handleSandbox(true)
                        }}
                        className="size-5 flex items-center justify-center rounded opacity-0 transition-opacity hover:bg-accent group-hover/vault:opacity-100 focus-visible:opacity-100"
                        aria-label={tPhaseF('phaseF.componentsVaultSwitcher.resetSandbox')}
                      >
                        <RotateCcw className="size-3 text-muted-foreground" />
                      </span>
                    )}
                  </button>
                </>
              )}

              <Picker.Separator />

              <Picker.Item
                value="create-vault"
                label={tPhaseF('phaseF.componentsVaultSwitcher.createVault')}
                icon={<Plus className="size-3.5" />}
              />
              <Picker.Item
                value="open-vault"
                label={tPhaseF('phaseF.componentsVaultSwitcher.openFolderAsVault')}
                icon={<FolderOpen className="size-3.5" />}
              />
            </Picker.List>
          </Picker.Content>
        </Picker>
      </SidebarMenuItem>

      <DownloadVaultDialog vault={vaultToDownload} onClose={() => setVaultToDownload(null)} />

      <Dialog open={creatingVault} onOpenChange={setCreatingVault}>
        <DialogContent
          aria-describedby={undefined}
          className="flex h-[min(480px,85vh)] max-w-[440px] flex-col gap-0 p-0"
        >
          <DialogTitle className="sr-only">
            {tPhaseF('phaseF.componentsVaultSwitcher.createVault')}
          </DialogTitle>
          <CreateVaultForm
            create={createVault}
            onCancel={() => setCreatingVault(false)}
            onCreated={() => setCreatingVault(false)}
            onOpenExisting={(path) => {
              setCreatingVault(false)
              void handleSelectNewVault(path)
            }}
          />
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!vaultToRemove} onOpenChange={(o) => !o && setVaultToRemove(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {tPhaseF('phaseF.componentsVaultSwitcher.removeVaultTitle', {
                name: vaultToRemove?.name ?? ''
              })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {tPhaseF(
                'phaseF.componentsVaultSwitcher.thisVaultWillBeRemovedFromTheAppButYourFilesWillRemainOn'
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setVaultToRemove(null)
              }}
            >
              {tPhaseF('phaseF.componentsVaultSwitcher.cancel')}
            </Button>
            <Button variant="destructive" onClick={handleConfirmRemove}>
              {tPhaseF('phaseF.componentsVaultSwitcher.remove2')}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={!!vaultToDelete}
        onOpenChange={(o) => {
          if (!o) {
            setVaultToDelete(null)
            setDeleteError(null)
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {tPhaseF('phaseF.componentsVaultSwitcher.deleteVaultTitle', {
                name: vaultToDelete?.name ?? ''
              })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {tPhaseF('phaseF.componentsVaultSwitcher.deleteVaultBody')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError && <p className="text-xs/4 text-destructive px-1">{deleteError}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>
              {tPhaseF('phaseF.componentsVaultSwitcher.cancel')}
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault()
                void handleConfirmDelete()
              }}
              disabled={deleting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {tPhaseF('phaseF.componentsVaultSwitcher.deleteVaultConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SidebarMenu>
  )
}
