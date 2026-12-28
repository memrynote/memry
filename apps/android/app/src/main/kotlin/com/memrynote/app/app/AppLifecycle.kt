package com.memrynote.app.app

import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import com.memrynote.app.core.Log
import com.memrynote.core.AppPhase
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

class AppLifecycle(owner: LifecycleOwner = ProcessLifecycleOwner.get(), log: Log = Log.app) {
    private val currentPhase = MutableStateFlow(initialPhase(owner))
    val phase: StateFlow<AppPhase> = currentPhase.asStateFlow()

    private val foregroundListeners = CopyOnWriteArrayList<() -> Unit>()
    private val backgroundListeners = CopyOnWriteArrayList<() -> Unit>()

    private val observer =
        object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) {
                currentPhase.value = AppPhase.FOREGROUND
                log.debug("app entered the foreground")
                for (listener in foregroundListeners) {
                    listener()
                }
            }

            override fun onStop(owner: LifecycleOwner) {
                currentPhase.value = AppPhase.BACKGROUND
                log.debug("app left the foreground")
                for (listener in backgroundListeners) {
                    listener()
                }
            }
        }

    init {
        owner.lifecycle.addObserver(observer)
    }

    fun onForeground(action: () -> Unit) {
        foregroundListeners.add(action)
    }

    fun onBackground(action: () -> Unit) {
        backgroundListeners.add(action)
    }

    companion object {
        private fun initialPhase(owner: LifecycleOwner): AppPhase =
            if (owner.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) {
                AppPhase.FOREGROUND
            } else {
                AppPhase.BACKGROUND
            }
    }
}
