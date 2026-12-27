package com.memrynote.app.device

import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.core.CoreEventEmitter
import com.memrynote.app.seams.OkHttpTransport
import com.memrynote.core.HttpRequest
import java.util.Locale
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class StagingTransportDeviceTest {
    @Test
    fun stagingSyncStatusWithoutTokenReturns4xxResponseWithLowercaseHeaders() = runBlocking {
        val transport = OkHttpTransport(CoreEventEmitter { })
        val response =
            transport.send(
                HttpRequest(
                    method = "GET",
                    url = "https://sync-staging.memrynote.com/sync/status",
                    headers = emptyMap(),
                    body = null,
                    timeoutMs = 15_000UL
                )
            )
        assertTrue("expected 4xx status, got ${response.status}", response.status in 400.toUShort()..499.toUShort())
        assertTrue("expected response headers", response.headers.isNotEmpty())
        assertTrue(
            "expected all lowercase header names, got ${response.headers.keys}",
            response.headers.keys.all { it == it.lowercase(Locale.ROOT) }
        )
    }
}
