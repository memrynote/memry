package com.memrynote.app.app

import android.content.Context
import android.content.MutableContextWrapper
import androidx.activity.ComponentActivity

fun interface ActivityContextProvider {
    fun context(): Context?
}

class ActivityHost(private val fallbackContext: Context? = null) : ActivityContextProvider {
    private val lock = Any()
    private var attached: ComponentActivity? = null
    private var wrapper: MutableContextWrapper? = null

    fun attach(activity: ComponentActivity) {
        synchronized(lock) {
            attached = activity
            val existing = wrapper
            if (existing == null) {
                wrapper = MutableContextWrapper(activity)
            } else {
                existing.baseContext = activity
            }
        }
    }

    fun detach(activity: ComponentActivity) {
        synchronized(lock) {
            if (attached !== activity) return
            attached = null
            val base = fallbackContext ?: activity.applicationContext
            wrapper?.baseContext = base
        }
    }

    override fun context(): Context? = synchronized(lock) {
        if (attached == null) null else wrapper
    }
}
