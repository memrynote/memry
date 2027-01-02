package com.memrynote.app.features.vaults

import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.DevicePrefs
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryEventName
import com.memrynote.app.core.telemetry.TelemetryResult
import com.memrynote.app.core.telemetry.TelemetrySurface
import com.memrynote.core.SecureStore
import com.memrynote.core.VaultSummary
import com.memrynote.core.ensureDeviceIdentity
import java.util.Locale
import java.util.UUID
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

class LocalVaultStore(private val prefs: DevicePrefs, private val telemetry: Telemetry, isTablet: Boolean = false) {
    private val defaultDeviceName: String = if (isTablet) TABLET_DEFAULT_NAME else PHONE_DEFAULT_NAME

    private val _idFlow = MutableStateFlow(unattachedId)
    val idFlow: StateFlow<String?> = _idFlow.asStateFlow()

    val id: String?
        get() = prefs.get(DevicePrefs.Keys.localVaultId)

    val name: String
        get() = prefs.get(DevicePrefs.Keys.localVaultName) ?: PHONE_DEFAULT_NAME

    var membership: String?
        get() = prefs.get(DevicePrefs.Keys.vaultMembership)
        set(value) = prefs.set(DevicePrefs.Keys.vaultMembership, value)

    val isAttached: Boolean
        get() = prefs.get(DevicePrefs.Keys.localVaultAttached) == true

    val isRefusedByLimit: Boolean
        get() = prefs.get(DevicePrefs.Keys.localVaultRefusedByLimit) == true

    val isKeptLocal: Boolean
        get() = prefs.get(DevicePrefs.Keys.localVaultKeptLocal) == true

    val summary: VaultSummary?
        get() = id?.let { VaultSummary(id = it, name = name, encryptedName = null, nameNonce = null) }

    private val unattachedId: String?
        get() = if (isAttached) null else id

    fun reload() {
        _idFlow.value = unattachedId
    }

    fun isUnattached(vaultId: String): Boolean = vaultId == id && !isAttached

    fun isOfflineCopy(vaultId: String): Boolean = vaultId in prefs.get(DevicePrefs.Keys.offlineCopies).orEmpty()

    fun create(): String {
        // An attachment belongs to the account directory. Retire only the device slot,
        // not the folder or the membership history used to recover offline copies.
        if (isAttached) forget()
        val existing = id
        if (existing != null) {
            _idFlow.value = existing
            return existing
        }
        val minted = UUID.randomUUID().toString().lowercase(Locale.ROOT)
        // Store the name before the id so observers reacting to the id read the right name.
        prefs.set(DevicePrefs.Keys.localVaultName, defaultDeviceName)
        prefs.set(DevicePrefs.Keys.localVaultId, minted)
        prefs.set(DevicePrefs.Keys.localVaultAttached, false)
        prefs.set(DevicePrefs.Keys.localVaultRefusedByLimit, null)
        prefs.set(DevicePrefs.Keys.localVaultKeptLocal, null)
        _idFlow.value = minted
        telemetry.track(
            name = TelemetryEventName.VAULT_CREATED,
            surface = TelemetrySurface.VAULT,
            action = "created",
            source = "create",
            result = TelemetryResult.SUCCESS
        )
        return minted
    }

    fun markAttached() {
        prefs.set(DevicePrefs.Keys.localVaultAttached, true)
        _idFlow.value = null
        prefs.set(DevicePrefs.Keys.localVaultRefusedByLimit, null)
    }

    fun markRefusedByLimit() {
        prefs.set(DevicePrefs.Keys.localVaultRefusedByLimit, true)
    }

    fun setKeptLocal(kept: Boolean) {
        prefs.set(DevicePrefs.Keys.localVaultKeptLocal, kept)
    }

    fun forget() {
        prefs.set(DevicePrefs.Keys.localVaultId, null)
        prefs.set(DevicePrefs.Keys.localVaultAttached, null)
        prefs.set(DevicePrefs.Keys.localVaultName, null)
        prefs.set(DevicePrefs.Keys.localVaultRefusedByLimit, null)
        prefs.set(DevicePrefs.Keys.localVaultKeptLocal, null)
        prefs.set(DevicePrefs.Keys.localVaultSeeded, null)
        _idFlow.value = null
    }

    companion object {
        const val PHONE_DEFAULT_NAME = "Android phone"
        const val TABLET_DEFAULT_NAME = "Android tablet"
    }
}

class LocalVaultRegistry(private val store: LocalVaultStore) : VaultRegistry {
    override suspend fun vaults(): List<VaultSummary> =
        if (store.isAttached) emptyList() else listOfNotNull(store.summary)

    override suspend fun named(row: VaultSummary): VaultSummary {
        val local = store.summary
        return if (local != null && local.id == row.id) local else row
    }
}

class EnsuringLocalVaultRegistry(private val store: LocalVaultStore) : VaultRegistry {
    override suspend fun vaults(): List<VaultSummary> {
        store.create()
        return listOfNotNull(store.summary)
    }

    override suspend fun named(row: VaultSummary): VaultSummary {
        val local = store.summary
        return if (local != null && local.id == row.id) local else row
    }
}

class IdentityEnsuringOpener(
    private val inner: VaultOpening,
    private val secureStore: SecureStore,
    private val executor: CoreExecutor,
    private val ensureIdentity: (SecureStore) -> Unit = ::ensureDeviceIdentity
) : VaultOpening {
    override suspend fun open(vaultId: String): OpenedVault {
        executor.run { ensureIdentity(secureStore) }
        return inner.open(vaultId)
    }

    override fun hasLocalData(vaultId: String): Boolean = inner.hasLocalData(vaultId)
}
