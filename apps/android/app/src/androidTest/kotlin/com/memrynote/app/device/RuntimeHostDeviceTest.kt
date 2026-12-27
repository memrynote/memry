package com.memrynote.app.device

import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.core.CoreExecutor
import com.memrynote.core.AppPhase
import com.memrynote.core.RuntimeHost
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class RuntimeHostDeviceTest {
    @Test
    fun runtimeHostStartsOnExecutorAndTracksLifecyclePhases() = runBlocking {
        val executor = CoreExecutor(threadName = "device-test-runtime-host")
        val host = executor.run { RuntimeHost() }

        assertEquals(AppPhase.FOREGROUND, executor.run { host.phase() })

        executor.run { host.onBackground() }
        assertEquals(AppPhase.BACKGROUND, executor.run { host.phase() })

        executor.run { host.onExpiring() }
        assertEquals(AppPhase.EXPIRING, executor.run { host.phase() })

        executor.run { host.onForeground() }
        assertEquals(AppPhase.FOREGROUND, executor.run { host.phase() })
    }
}
