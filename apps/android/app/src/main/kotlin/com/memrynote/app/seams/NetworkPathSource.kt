package com.memrynote.app.seams

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Handler
import android.os.HandlerThread

data class ObservedPath(val hasInternet: Boolean, val isMetered: Boolean, val hasUnmeteredTransport: Boolean)

interface NetworkPathSource {
    fun current(): ObservedPath?

    fun start(sink: (ObservedPath?) -> Unit)

    fun cancel()
}

class DefaultNetworkSource(context: Context) : NetworkPathSource {
    private val connectivityManager: ConnectivityManager? =
        context.getSystemService(ConnectivityManager::class.java)

    private val lock = Any()
    private var handlerThread: HandlerThread? = null
    private var callback: ConnectivityManager.NetworkCallback? = null

    override fun current(): ObservedPath? = connectivityManager?.let { manager ->
        manager.activeNetwork?.let { active -> fromCapabilities(manager.getNetworkCapabilities(active)) }
    }

    override fun start(sink: (ObservedPath?) -> Unit) {
        val manager = connectivityManager ?: return
        synchronized(lock) {
            if (callback != null) return
            val thread = HandlerThread(THREAD_NAME).apply { start() }
            var registered = false
            try {
                val handler = Handler(thread.looper)
                val networkCallback =
                    object : ConnectivityManager.NetworkCallback() {
                        override fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) {
                            sink(fromCapabilities(networkCapabilities))
                        }

                        override fun onLost(network: Network) {
                            sink(null)
                        }
                    }
                manager.registerDefaultNetworkCallback(networkCallback, handler)
                handlerThread = thread
                callback = networkCallback
                registered = true
            } finally {
                if (!registered) {
                    thread.quitSafely()
                }
            }
        }
    }

    override fun cancel() {
        val activeCallback: ConnectivityManager.NetworkCallback?
        val activeThread: HandlerThread?
        synchronized(lock) {
            activeCallback = callback
            activeThread = handlerThread
            callback = null
            handlerThread = null
        }
        if (activeCallback != null) {
            try {
                connectivityManager?.unregisterNetworkCallback(activeCallback)
            } catch (_: IllegalArgumentException) {
                // Already unregistered.
            }
        }
        activeThread?.quitSafely()
    }

    companion object {
        private const val THREAD_NAME = "memry-reachability"

        internal fun fromCapabilities(capabilities: NetworkCapabilities?): ObservedPath? {
            if (capabilities == null) return null
            val hasInternet = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            val notMetered =
                capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) ||
                    capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_TEMPORARILY_NOT_METERED)
            val hasUnmeteredTransport =
                capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
                    capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
            return ObservedPath(
                hasInternet = hasInternet,
                isMetered = !notMetered,
                hasUnmeteredTransport = hasUnmeteredTransport
            )
        }
    }
}
