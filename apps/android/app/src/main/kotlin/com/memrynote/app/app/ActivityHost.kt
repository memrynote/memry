package com.memrynote.app.app

import android.content.Context
import android.content.MutableContextWrapper
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.app.ActivityCompat
import kotlinx.coroutines.CancellableContinuation
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext

fun interface ActivityContextProvider {
    fun context(): Context?
}

interface PermissionHost {
    suspend fun requestPermission(permission: String): Boolean?

    fun shouldShowRationale(permission: String): Boolean

    fun isInMultiWindowMode(): Boolean
}

class ActivityHost(private val fallbackContext: Context? = null) :
    ActivityContextProvider,
    PermissionHost {
    private class PendingPermission(
        val key: String,
        val continuation: CancellableContinuation<Boolean?>,
        var launcher: ActivityResultLauncher<String>? = null
    )

    private val lock = Any()
    private var attached: ComponentActivity? = null
    private var wrapper: MutableContextWrapper? = null
    private val pendingPermissions = LinkedHashMap<String, PendingPermission>()

    fun attach(activity: ComponentActivity) {
        val toReattach: List<PendingPermission>
        synchronized(lock) {
            attached = activity
            val existing = wrapper
            if (existing == null) {
                wrapper = MutableContextWrapper(activity)
            } else {
                existing.baseContext = activity
            }
            toReattach = pendingPermissions.values.toList()
        }
        for (pending in toReattach) {
            registerPending(activity, pending)
        }
    }

    fun detach(activity: ComponentActivity) {
        val launchersToClear: List<ActivityResultLauncher<String>>
        synchronized(lock) {
            if (attached !== activity) return
            attached = null
            val base = fallbackContext ?: activity.applicationContext
            wrapper?.baseContext = base
            launchersToClear =
                pendingPermissions.values.mapNotNull { pending ->
                    val current = pending.launcher
                    pending.launcher = null
                    current
                }
        }
        for (launcher in launchersToClear) {
            launcher.unregister()
        }
    }

    override fun context(): Context? = synchronized(lock) {
        if (attached == null) null else wrapper
    }

    override fun shouldShowRationale(permission: String): Boolean {
        val activity = synchronized(lock) { attached } ?: return false
        return ActivityCompat.shouldShowRequestPermissionRationale(activity, permission)
    }

    override fun isInMultiWindowMode(): Boolean {
        val activity = synchronized(lock) { attached } ?: return false
        return activity.isInMultiWindowMode
    }

    override suspend fun requestPermission(permission: String): Boolean? = withContext(Dispatchers.Main.immediate) {
        val activity = synchronized(lock) { attached } ?: return@withContext null
        val key = "$PERMISSION_KEY_PREFIX$permission"
        suspendCancellableCoroutine { continuation ->
            val pending = PendingPermission(key = key, continuation = continuation)
            val replaced =
                synchronized(lock) {
                    val previous = pendingPermissions.put(key, pending)
                    previous
                }
            replaced?.launcher?.unregister()
            if (replaced != null && replaced.continuation.isActive) {
                replaced.continuation.resumeWith(Result.success(null))
            }
            val launcher = registerPending(activity, pending)
            continuation.invokeOnCancellation {
                val removed =
                    synchronized(lock) {
                        if (pendingPermissions[key] === pending) {
                            pendingPermissions.remove(key)
                        } else {
                            null
                        }
                    }
                removed?.launcher?.unregister()
                pending.launcher = null
            }
            launcher.launch(permission)
        }
    }

    private fun registerPending(
        activity: ComponentActivity,
        pending: PendingPermission
    ): ActivityResultLauncher<String> {
        val launcher =
            activity.activityResultRegistry.register(
                pending.key,
                ActivityResultContracts.RequestPermission()
            ) { granted ->
                completePermission(pending, granted)
            }
        synchronized(lock) {
            if (pendingPermissions[pending.key] === pending) {
                pending.launcher = launcher
            } else {
                launcher.unregister()
            }
        }
        return launcher
    }

    private fun completePermission(pending: PendingPermission, granted: Boolean) {
        val removed =
            synchronized(lock) {
                if (pendingPermissions[pending.key] === pending) {
                    pendingPermissions.remove(pending.key)
                } else {
                    null
                }
            } ?: return
        removed.launcher?.unregister()
        removed.launcher = null
        if (removed.continuation.isActive) {
            removed.continuation.resumeWith(Result.success(granted))
        }
    }

    companion object {
        private const val PERMISSION_KEY_PREFIX = "memry.permission."
    }
}
