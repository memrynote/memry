package com.memrynote.app.features.notes.render

import android.content.ComponentCallbacks2
import android.content.Context
import androidx.annotation.MainThread
import androidx.collection.LruCache
import androidx.compose.ui.graphics.ImageBitmap
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

private const val MATH_VERSION = 86
private const val DIAGRAM_VERSION = 98

internal sealed class RenderRequest(val source: String, val kind: Kind) {
    enum class Kind(val function: String, val minVersion: Int) {
        MATH("renderMath", MATH_VERSION),
        DIAGRAM("renderDiagram", DIAGRAM_VERSION);

        fun supported(version: Int?, listener: Boolean) = listener && version != null && version >= minVersion
    }

    data class Math(val latex: String, val ink: String, val size: Float) : RenderRequest(latex, Kind.MATH)

    data class Diagram(val mermaid: String, val dark: Boolean) : RenderRequest(mermaid, Kind.DIAGRAM)
}

internal sealed interface RenderOutput {
    data class Image(val bitmap: ImageBitmap, val widthDp: Float, val heightDp: Float) : RenderOutput
    data class Invalid(val message: String) : RenderOutput
    data object Unavailable : RenderOutput
}

private const val CACHE_BYTES = 24 * 1024 * 1024
private const val INVALID_BYTES = 1024
private const val PIXEL_BYTES = 4
private const val BATCH_SIZE = 24

internal fun Collection<RenderRequest>.nextBatch(): List<RenderRequest> {
    val kind = first().kind
    return asSequence().filter { it.kind == kind }.take(BATCH_SIZE).toList()
}

internal class BlockWebRenderer(private val context: Context, private val scope: CoroutineScope) {
    val host = BlockRenderHost()
    private val cache = object : LruCache<RenderRequest, RenderOutput>(CACHE_BYTES) {
        override fun sizeOf(key: RenderRequest, value: RenderOutput): Int = when (value) {
            is RenderOutput.Image -> value.bitmap.width * value.bitmap.height * PIXEL_BYTES
            is RenderOutput.Invalid -> INVALID_BYTES
            RenderOutput.Unavailable -> 0
        }
    }
    private val pending = linkedMapOf<RenderRequest, CompletableDeferred<RenderOutput>>()
    private var worker: Job? = null
    private var page: BlockRenderWebView? = null
    private var loggedVersion = false

    @MainThread
    fun cached(request: RenderRequest): RenderOutput? = cache[request]

    @MainThread
    suspend fun render(request: RenderRequest): RenderOutput {
        cached(request)?.let { return it }
        val result = pending.getOrPut(request) { CompletableDeferred() }
        if (worker == null) {
            // Dispatch one turn later so rows composed together share a page call.
            worker = scope.launch(Dispatchers.Main) { drain() }
        }
        return result.await()
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun drain() {
        try {
            while (pending.isNotEmpty()) {
                val batch = pending.keys.nextBatch()
                val web = if (host.attached) availablePage(batch.first().kind) else null
                val results = web?.draw(batch)
                if (results == null) {
                    if (web != null) dropPage()
                    batch.forEach { finish(it, RenderOutput.Unavailable) }
                    continue
                }
                for ((request, output) in batch.zip(results)) {
                    val retry = output == null && batch.size > 1
                    val single = if (retry) web.draw(listOf(request))?.single() else output
                    finish(request, single ?: RenderOutput.Unavailable)
                }
            }
            worker = null
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: RuntimeException) {
            // The system WebView provider can disappear between the version check and creation.
            Log.app.notice("block renderer unavailable")
            failed()
        }
    }

    private fun finish(request: RenderRequest, result: RenderOutput) {
        if (result != RenderOutput.Unavailable) cache.put(request, result)
        pending.remove(request)?.complete(result)
    }

    private fun availablePage(kind: RenderRequest.Kind): BlockRenderWebView? {
        val version = WebViewCompat.getCurrentWebViewPackage(context)?.versionName?.substringBefore('.')?.toIntOrNull()
        if (!loggedVersion && version != null) {
            Log.app.info("block renderer WebView version", LogDetail.Count(version))
            loggedVersion = true
        }
        if (version == null ||
            !kind.supported(version, WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER))
        ) {
            return null
        }
        return page ?: BlockRenderWebView(context, host, ::failed).also { page = it }
    }

    private fun dropPage() {
        page?.destroy()
        page = null
    }

    private fun failed() {
        worker?.cancel()
        worker = null
        dropPage()
        val waiting = pending.values.toList()
        pending.clear()
        waiting.forEach { it.complete(RenderOutput.Unavailable) }
    }

    @MainThread
    fun clear() {
        cache.evictAll()
        failed()
    }

    @MainThread
    fun onTrimMemory(level: Int) {
        if (level >= ComponentCallbacks2.TRIM_MEMORY_BACKGROUND) {
            cache.evictAll()
            if (worker == null) dropPage()
        }
    }
}
