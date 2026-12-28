package com.memrynote.app.features.sync

import android.os.Handler
import android.os.Looper
import com.memrynote.core.RealtimeListener
import com.memrynote.core.SyncProgress
import com.memrynote.core.SyncProgressListener

class SyncProgressRelay(
    private val receive: (SyncProgress) -> Unit,
    private val dispatch: (() -> Unit) -> Unit = defaultMainDispatch()
) : SyncProgressListener {
    override fun progress(progress: SyncProgress) {
        dispatch { receive(progress) }
    }

    companion object {
        internal fun defaultMainDispatch(): (() -> Unit) -> Unit {
            val handler = Handler(Looper.getMainLooper())
            return { block -> handler.post(block) }
        }
    }
}

class RealtimeRelay(
    private val receive: () -> Unit,
    private val dispatch: (() -> Unit) -> Unit = { block -> block() }
) : RealtimeListener {
    override fun changesAvailable() {
        dispatch(receive)
    }
}
