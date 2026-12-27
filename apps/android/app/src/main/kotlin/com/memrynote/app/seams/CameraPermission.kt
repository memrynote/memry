package com.memrynote.app.seams

import android.Manifest
import android.app.admin.DevicePolicyManager
import android.content.Context
import android.content.pm.PackageManager
import androidx.core.content.ContextCompat
import com.memrynote.app.app.PermissionHost
import com.memrynote.app.core.CoreEvent
import com.memrynote.app.core.CoreEventEmitter
import com.memrynote.app.core.CoreEventTopic
import com.memrynote.app.core.DevicePrefs
import com.memrynote.core.CapturePermission

interface CameraPermissionChecking {
    fun status(): CapturePermission

    suspend fun request(): CapturePermission
}

class CameraPermission internal constructor(
    private val isDisabledByPolicy: () -> Boolean,
    private val isGranted: () -> Boolean,
    private val wasAsked: () -> Boolean,
    private val markAsked: () -> Unit,
    private val host: PermissionHost,
    private val emitter: CoreEventEmitter
) : CameraPermissionChecking {
    constructor(
        context: Context,
        prefs: DevicePrefs,
        host: PermissionHost,
        emitter: CoreEventEmitter
    ) : this(
        isDisabledByPolicy = {
            context.getSystemService(DevicePolicyManager::class.java)?.getCameraDisabled(null) == true
        },
        isGranted = {
            ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
                PackageManager.PERMISSION_GRANTED
        },
        wasAsked = { prefs.get(DevicePrefs.Keys.captureCameraAsked) == true },
        markAsked = { prefs.set(DevicePrefs.Keys.captureCameraAsked, true) },
        host = host,
        emitter = emitter
    )

    override fun status(): CapturePermission = when {
        isDisabledByPolicy() -> CapturePermission.RESTRICTED
        isGranted() -> CapturePermission.GRANTED
        !wasAsked() -> CapturePermission.NOT_ASKED
        else -> CapturePermission.DENIED
    }

    override suspend fun request(): CapturePermission {
        val before = status()
        val canAsk =
            when (before) {
                CapturePermission.NOT_ASKED -> true

                CapturePermission.DENIED -> host.shouldShowRationale(Manifest.permission.CAMERA)

                CapturePermission.GRANTED,
                CapturePermission.RESTRICTED -> false
            }
        if (!canAsk) return before

        markAsked()
        host.requestPermission(Manifest.permission.CAMERA)
        val after = status()
        if (after != before) {
            emitter.emit(CoreEvent(CoreEventTopic.CAPTURE_PERMISSION))
        }
        return after
    }
}
