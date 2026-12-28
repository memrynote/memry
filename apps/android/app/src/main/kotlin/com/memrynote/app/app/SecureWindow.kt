package com.memrynote.app.app

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.view.Window
import android.view.WindowManager
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.platform.LocalContext
import java.util.WeakHashMap

private class WindowSecureState(var count: Int, val originallySecure: Boolean)

private object SecureWindowRegistry {
    private val lock = Any()
    private val windows = WeakHashMap<Window, WindowSecureState>()

    fun acquire(window: Window) {
        synchronized(lock) {
            val existing = windows[window]
            if (existing == null) {
                val originallySecure =
                    (window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0
                windows[window] = WindowSecureState(count = 1, originallySecure = originallySecure)
                if (!originallySecure) {
                    window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
                }
            } else {
                existing.count += 1
            }
        }
    }

    fun release(window: Window) {
        synchronized(lock) {
            val existing = windows[window] ?: return
            existing.count -= 1
            if (existing.count <= 0) {
                windows.remove(window)
                if (!existing.originallySecure) {
                    window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
                }
            }
        }
    }
}

/**
 * Adds [WindowManager.LayoutParams.FLAG_SECURE] to the host activity window
 * while composed in all builds (debug, staging, and release). Reference-counted
 * so nested or overlapping sensitive composables do not clear each other.
 */
@Composable
fun SecureWindow() {
    val window = LocalContext.current.findActivityWindow() ?: return
    DisposableEffect(window) {
        SecureWindowRegistry.acquire(window)
        onDispose {
            SecureWindowRegistry.release(window)
        }
    }
}

private tailrec fun Context.findActivityWindow(): Window? = when (this) {
    is Activity -> window
    is ContextWrapper -> baseContext.findActivityWindow()
    else -> null
}
