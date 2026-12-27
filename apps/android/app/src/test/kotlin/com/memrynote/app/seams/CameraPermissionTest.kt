package com.memrynote.app.seams

import android.Manifest
import com.memrynote.app.app.PermissionHost
import com.memrynote.app.core.CoreEvent
import com.memrynote.app.core.CoreEventEmitter
import com.memrynote.app.core.CoreEventTopic
import com.memrynote.core.CapturePermission
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CameraPermissionTest {
    private class FakePermissionHost(var rationale: Boolean = false, var onRequest: (String) -> Boolean? = { true }) :
        PermissionHost {
        val requests = mutableListOf<String>()

        override suspend fun requestPermission(permission: String): Boolean? {
            requests.add(permission)
            return onRequest(permission)
        }

        override fun shouldShowRationale(permission: String): Boolean = rationale

        override fun isInMultiWindowMode(): Boolean = false
    }

    @Test
    fun statusPrecedenceIsRestrictedThenGrantedThenNotAskedThenDenied() {
        var disabled = true
        var granted = true
        var asked = true
        val permission =
            CameraPermission(
                isDisabledByPolicy = { disabled },
                isGranted = { granted },
                wasAsked = { asked },
                markAsked = { asked = true },
                host = FakePermissionHost(),
                emitter = CoreEventEmitter {}
            )

        assertEquals(CapturePermission.RESTRICTED, permission.status())

        disabled = false
        assertEquals(CapturePermission.GRANTED, permission.status())

        granted = false
        asked = false
        assertEquals(CapturePermission.NOT_ASKED, permission.status())

        asked = true
        assertEquals(CapturePermission.DENIED, permission.status())
    }

    @Test
    fun requestAsksWhenNotAskedReadsActualStatusAndEmitsOnChange() = runTest {
        var disabled = false
        var granted = false
        var asked = false
        val events = mutableListOf<CoreEvent>()
        val host =
            FakePermissionHost(
                onRequest = {
                    // Simulate policy flipping to RESTRICTED even though prompt returned false.
                    disabled = true
                    false
                }
            )
        val permission =
            CameraPermission(
                isDisabledByPolicy = { disabled },
                isGranted = { granted },
                wasAsked = { asked },
                markAsked = { asked = true },
                host = host,
                emitter = CoreEventEmitter { events.add(it) }
            )

        val result = permission.request()

        assertEquals(CapturePermission.RESTRICTED, result)
        assertEquals(listOf(Manifest.permission.CAMERA), host.requests)
        assertTrue(asked)
        assertEquals(listOf(CoreEvent(CoreEventTopic.CAPTURE_PERMISSION)), events)
    }

    @Test
    fun requestAsksAgainOnlyWhenDeniedWithRationaleAndSkipsWhenPermanentOrRestricted() = runTest {
        var granted = false
        var asked = true
        val events = mutableListOf<CoreEvent>()
        val host = FakePermissionHost(rationale = false, onRequest = { true })
        val permission =
            CameraPermission(
                isDisabledByPolicy = { false },
                isGranted = { granted },
                wasAsked = { asked },
                markAsked = { asked = true },
                host = host,
                emitter = CoreEventEmitter { events.add(it) }
            )

        // Permanently denied (rationale = false): does not ask, emits nothing.
        assertEquals(CapturePermission.DENIED, permission.request())
        assertTrue(host.requests.isEmpty())
        assertTrue(events.isEmpty())

        // Rationale true: asks once, user grants, emits change.
        host.rationale = true
        host.onRequest = {
            granted = true
            true
        }
        assertEquals(CapturePermission.GRANTED, permission.request())
        assertEquals(1, host.requests.size)
        assertEquals(1, events.size)

        // Already granted: does not ask again.
        assertEquals(CapturePermission.GRANTED, permission.request())
        assertEquals(1, host.requests.size)
        assertFalse(events.size > 1)
    }
}
