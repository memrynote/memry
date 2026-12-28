package com.memrynote.app.seams

import com.memrynote.app.core.ErrorCode
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.CookieJar
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request

data class PageHeadResult(val html: String, val finalUrl: String)

interface WebFetching {
    suspend fun pageHead(url: String, limit: Int = DEFAULT_PAGE_LIMIT): PageHeadResult?

    suspend fun image(url: String, maxBytes: Int = DEFAULT_IMAGE_LIMIT): ByteArray?

    companion object {
        const val DEFAULT_PAGE_LIMIT: Int = 512 * 1024
        const val DEFAULT_IMAGE_LIMIT: Int = 8 * 1024 * 1024
    }
}

class OkHttpWebFetch(
    private val client: OkHttpClient = defaultClient(),
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val log: Log = Log.transport
) : WebFetching {
    override suspend fun pageHead(url: String, limit: Int): PageHeadResult? {
        val parsed = parseHttpUrl(url) ?: return null
        val request =
            Request.Builder()
                .url(parsed)
                .header("Accept", "text/html")
                .get()
                .build()
        return withContext(ioDispatcher) {
            execute(request, errorCode = ErrorCode("webFetch.pageHead")) { response ->
                val bytes = readPrefix(response.body.byteStream(), limit)
                PageHeadResult(
                    html = bytes.toString(Charsets.UTF_8),
                    finalUrl = response.request.url.toString()
                )
            }
        }
    }

    override suspend fun image(url: String, maxBytes: Int): ByteArray? {
        val parsed = parseHttpUrl(url) ?: return null
        val request = Request.Builder().url(parsed).get().build()
        return withContext(ioDispatcher) {
            execute(request, errorCode = ErrorCode("webFetch.image")) { response ->
                val body = response.body
                val contentLength = body.contentLength()
                if (contentLength > maxBytes.toLong()) return@execute null
                readBounded(body.byteStream(), maxBytes)
            }
        }
    }

    private fun parseHttpUrl(raw: String) =
        raw.trim().toHttpUrlOrNull()?.takeIf { it.scheme == "http" || it.scheme == "https" }

    private inline fun <T> execute(request: Request, errorCode: ErrorCode, parse: (okhttp3.Response) -> T?): T? = try {
        client.newCall(request).execute().use { response ->
            if (response.code !in HTTP_OK_START until HTTP_OK_END) {
                null
            } else {
                parse(response)
            }
        }
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: IOException) {
        log.debug("web fetch failed", LogDetail.Code(errorCode))
        null
    }

    private fun readPrefix(stream: java.io.InputStream, limit: Int): ByteArray {
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(BUFFER_SIZE)
        var remaining = limit.coerceAtLeast(0)
        while (remaining > 0) {
            val read = stream.read(buffer, 0, minOf(buffer.size, remaining))
            if (read <= 0) break
            out.write(buffer, 0, read)
            remaining -= read
        }
        return out.toByteArray()
    }

    private fun readBounded(stream: java.io.InputStream, maxBytes: Int): ByteArray? {
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(BUFFER_SIZE)
        var total = 0
        while (true) {
            val read = stream.read(buffer)
            if (read <= 0) break
            total += read
            if (total > maxBytes) return null
            out.write(buffer, 0, read)
        }
        return out.toByteArray()
    }

    companion object {
        private const val TIMEOUT_SECONDS = 10L
        private const val BUFFER_SIZE = 8192
        private const val HTTP_OK_START = 200
        private const val HTTP_OK_END = 300

        fun defaultClient(): OkHttpClient = OkHttpClient.Builder()
            .cookieJar(CookieJar.NO_COOKIES)
            .followRedirects(true)
            .followSslRedirects(true)
            .connectTimeout(TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .readTimeout(TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .writeTimeout(TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .build()
    }
}
