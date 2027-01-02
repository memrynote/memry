package com.memrynote.app.features.auth

import android.os.Build
import com.memrynote.app.app.AppGraph
import com.memrynote.app.core.ThisDevice
import com.memrynote.app.seams.ClientIdentity
import com.memrynote.core.AuthSession
import com.memrynote.core.DeviceDescriptor
import com.memrynote.core.DeviceFormFactor
import com.memrynote.core.DeviceLink
import com.memrynote.core.SecureStore
import com.memrynote.core.Transport

const val CLIENT_PLATFORM = ClientIdentity.CLIENT_PLATFORM

class AuthGraph(val session: AuthSession, val secureStore: SecureStore, val deviceLink: DeviceLink)

object AuthComposition {
    private const val DEFAULT_DEVICE_NAME = "Android"
    private const val MAX_DEVICE_NAME_LENGTH = 255

    fun makeGraph(env: SyncEnvironment, device: DeviceDescriptor, app: AppGraph): AuthGraph = makeGraph(
        env = env,
        device = device,
        transport = app.syncTransport(env.baseUrl),
        secureStore = app.secureStore,
        signOutMarker = app.vaultFiles.signOutMarker().path
    )

    fun makeGraph(
        env: SyncEnvironment,
        device: DeviceDescriptor,
        transport: Transport,
        secureStore: SecureStore,
        signOutMarker: String?
    ): AuthGraph {
        val session =
            AuthSession(
                transport = transport,
                secureStore = secureStore,
                baseUrl = env.baseUrl,
                clientPlatform = CLIENT_PLATFORM,
                device = device,
                signOutMarker = signOutMarker
            )
        val deviceLink =
            DeviceLink(
                transport = transport,
                secureStore = secureStore,
                baseUrl = env.baseUrl,
                clientPlatform = CLIENT_PLATFORM,
                appVersion = device.appVersion,
                deviceName = device.name,
                devicePlatform = device.platform,
                session = session
            )
        return AuthGraph(session = session, secureStore = secureStore, deviceLink = deviceLink)
    }

    fun device(
        versionName: String,
        thisDevice: ThisDevice,
        model: String = Build.MODEL.orEmpty(),
        release: String = Build.VERSION.RELEASE.orEmpty()
    ): DeviceDescriptor = DeviceDescriptor(
        name = model.trim().ifEmpty { DEFAULT_DEVICE_NAME }.take(MAX_DEVICE_NAME_LENGTH),
        platform = ClientIdentity.devicePlatform,
        formFactor = if (thisDevice.isTablet) DeviceFormFactor.TABLET else DeviceFormFactor.PHONE,
        osVersion = release,
        appVersion = ClientIdentity.appVersion(versionName),
        vaultId = null
    )
}
