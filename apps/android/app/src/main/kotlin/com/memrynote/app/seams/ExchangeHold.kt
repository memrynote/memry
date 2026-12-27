package com.memrynote.app.seams

import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import com.memrynote.app.core.Log
import java.util.concurrent.atomic.AtomicBoolean

fun interface ExchangeHold {
    fun begin(): () -> Unit

    object None : ExchangeHold {
        override fun begin(): () -> Unit = {}
    }
}

fun interface Cancellable {
    fun cancel()
}

class ProcessExchangeHold internal constructor(
    private val startService: () -> Unit,
    private val stopService: () -> Unit,
    private val isForeground: () -> Boolean,
    private val scheduler: (delayMs: Long, block: () -> Unit) -> Cancellable,
    private val capMs: Long = DEFAULT_CAP_MS,
    private val log: Log = Log.transport
) : ExchangeHold,
    DefaultLifecycleObserver {
    constructor(
        context: Context,
        isForeground: () -> Boolean,
        scheduler: (delayMs: Long, block: () -> Unit) -> Cancellable = defaultScheduler()
    ) : this(
        startService = {
            context.startService(Intent(context, ExchangeHoldService::class.java))
        },
        stopService = {
            context.stopService(Intent(context, ExchangeHoldService::class.java))
        },
        isForeground = isForeground,
        scheduler = scheduler
    )

    private val lock = Any()
    private var inFlight = 0
    private var serviceRunning = false
    private var holdGeneration = 0L
    private var capHandle: Cancellable? = null

    override fun begin(): () -> Unit {
        val released = AtomicBoolean(false)
        synchronized(lock) {
            inFlight += 1
        }
        startHoldIfNeeded(assumeBackground = false)
        return {
            if (released.compareAndSet(false, true)) {
                var shouldStop = false
                synchronized(lock) {
                    if (inFlight > 0) {
                        inFlight -= 1
                    }
                    if (inFlight == 0 && serviceRunning) {
                        serviceRunning = false
                        holdGeneration += 1
                        capHandle?.cancel()
                        capHandle = null
                        shouldStop = true
                    }
                }
                if (shouldStop) {
                    stopService()
                }
            }
        }
    }

    override fun onStop(owner: LifecycleOwner) {
        startHoldIfNeeded(assumeBackground = true)
    }

    override fun onStart(owner: LifecycleOwner) {
        stopHoldIfRunning()
    }

    private fun startHoldIfNeeded(assumeBackground: Boolean) {
        if (!reserveHoldStart(assumeBackground)) return
        val started =
            try {
                startService()
                true
            } catch (_: IllegalStateException) {
                log.notice("exchange hold unavailable")
                false
            }
        if (!started) {
            synchronized(lock) { serviceRunning = false }
            return
        }
        scheduleHoldCap()
    }

    private fun reserveHoldStart(assumeBackground: Boolean): Boolean = synchronized(lock) {
        val unavailable = inFlight <= 0 || serviceRunning
        val foregroundBlocked = !assumeBackground && isForeground()
        if (unavailable || foregroundBlocked) {
            false
        } else {
            serviceRunning = true
            true
        }
    }

    private fun scheduleHoldCap() {
        val generation =
            synchronized(lock) {
                if (!serviceRunning) {
                    null
                } else {
                    holdGeneration += 1
                    holdGeneration
                }
            }
        if (generation == null) {
            stopService()
            return
        }
        val handle = scheduler(capMs) { onCapExpired(generation) }
        val stale =
            synchronized(lock) {
                if (!serviceRunning || holdGeneration != generation) {
                    true
                } else {
                    capHandle?.cancel()
                    capHandle = handle
                    false
                }
            }
        if (stale) {
            handle.cancel()
        }
    }

    private fun stopHoldIfRunning() {
        val shouldStop =
            synchronized(lock) {
                if (!serviceRunning) {
                    false
                } else {
                    serviceRunning = false
                    holdGeneration += 1
                    capHandle?.cancel()
                    capHandle = null
                    true
                }
            }
        if (shouldStop) {
            stopService()
        }
    }

    private fun onCapExpired(generation: Long) {
        val shouldStop =
            synchronized(lock) {
                if (!serviceRunning || holdGeneration != generation) {
                    false
                } else {
                    serviceRunning = false
                    capHandle = null
                    true
                }
            }
        if (shouldStop) {
            stopService()
        }
    }

    companion object {
        const val DEFAULT_CAP_MS = 30_000L

        fun defaultScheduler(): (delayMs: Long, block: () -> Unit) -> Cancellable {
            val handler = Handler(Looper.getMainLooper())
            return { delayMs, block ->
                val runnable = Runnable { block() }
                handler.postDelayed(runnable, delayMs)
                Cancellable { handler.removeCallbacks(runnable) }
            }
        }
    }
}
