package com.memrynote.app.features.notes.render

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.view.View
import android.webkit.ConsoleMessage
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import androidx.compose.ui.graphics.asImageBitmap
import androidx.core.graphics.createBitmap
import androidx.webkit.WebResourceErrorCompat
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewClientCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.ByteArrayInputStream
import kotlin.math.ceil
import kotlin.math.sqrt
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

private const val ORIGIN = "https://appassets.androidplatform.net"
private const val PAGE = "$ORIGIN/blockrender/render.html"
private const val TIMEOUT_MS = 10_000L
private const val MAX_PIXELS = 8_000_000f
private const val MAX_SIDE = 4096f
private const val FORBIDDEN = 403
private const val DEFAULT_TEXT_ZOOM = 100

internal fun bitmapScale(width: Float, height: Float, density: Float): Float =
    minOf(density, MAX_SIDE / width, MAX_SIDE / height, sqrt(MAX_PIXELS / (width * height)))

// BlockWebRenderer.availablePage checks WEB_MESSAGE_LISTENER before constructing the view.
@SuppressLint("RequiresFeature")
internal class BlockRenderWebView(context: Context, private val host: BlockRenderHost, private val onGone: () -> Unit) {
    private val ready = CompletableDeferred<Boolean>()
    private var reply: CompletableDeferred<String?>? = null
    private var sequence = 0L
    private val web = WebView(context)

    init {
        val assets = WebViewAssetLoader.AssetsPathHandler(context)
        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/blockrender/") { suffix ->
                if (suffix == "render.html" || (suffix.startsWith("vendor/") && ".." !in suffix)) {
                    assets.handle("blockrender/$suffix")
                } else {
                    null
                }
            }.build()
        web.configure()
        web.webViewClient = Client(loader)
        WebViewCompat.addWebMessageListener(web, "memryBlockHost", setOf(ORIGIN)) { _, message, _, main, _ ->
            if (main) reply?.complete(message.data)
        }
        host.view = web
        web.loadUrl(PAGE)
    }

    private inner class Client(private val loader: WebViewAssetLoader) : WebViewClientCompat() {
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse =
            loader.shouldInterceptRequest(request.url)
                ?: WebResourceResponse(
                    "text/plain",
                    "UTF-8",
                    FORBIDDEN,
                    "Forbidden",
                    emptyMap(),
                    ByteArrayInputStream(byteArrayOf())
                )

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true

        override fun onPageFinished(view: WebView, url: String) {
            ready.complete(url == PAGE)
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceErrorCompat) {
            if (request.isForMainFrame) ready.complete(false)
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            if (host.view === view) onGone()
            return true
        }
    }

    fun destroy() {
        host.view = null
        web.destroy()
    }

    suspend fun draw(batch: List<RenderRequest>): List<RenderOutput?>? {
        if (withTimeoutOrNull(TIMEOUT_MS) { ready.await() } != true) return null
        return withTimeoutOrNull(TIMEOUT_MS) {
            val id = ++sequence
            val response = CompletableDeferred<String?>()
            reply = response
            val function = batch.first().kind.function
            val items = JSONArray(batch.map { it.json() })
            web.evaluateJavascript(
                """
                (async () => {
                  try {
                    const boxes = await $function($items);
                    // Mermaid leaves its error SVG outside the stage when a diagram fails.
                    document.querySelectorAll('body > :not(#stage):not(script)').forEach(node => node.remove());
                    memryBlockHost.postMessage(JSON.stringify({id:$id,boxes}));
                  } catch {
                    memryBlockHost.postMessage(JSON.stringify({id:$id,failed:true}));
                  }
                })()
                """.trimIndent(),
                null
            )
            val message = response.await()
            reply = null
            val boxes = parse(message, id, batch.size) ?: return@withTimeoutOrNull null
            awaitPaint(id)
            boxes.map { snapshot(it) }
        }
    }

    private suspend fun awaitPaint(id: Long) {
        val painted = CompletableDeferred<Unit>()
        web.postVisualStateCallback(
            id,
            object : WebView.VisualStateCallback() {
                override fun onComplete(requestId: Long) {
                    painted.complete(Unit)
                }
            }
        )
        painted.await()
    }

    private fun parse(message: String?, id: Long, count: Int): List<JSONObject>? = try {
        val result = JSONObject(message.orEmpty())
        val boxes = result.getJSONArray("boxes")
        if (result.has("failed") || result.getLong("id") != id || boxes.length() != count) {
            null
        } else {
            List(count) { boxes.getJSONObject(it) }
        }
    } catch (_: JSONException) {
        null
    }

    private fun snapshot(box: JSONObject): RenderOutput? {
        if (box.has("error")) return RenderOutput.Invalid(box.optString("error"))
        val x = box.optDouble("x").toFloat()
        val y = box.optDouble("y").toFloat()
        val width = box.optDouble("width").toFloat()
        val height = box.optDouble("height").toFloat()
        val fitsWidth = width > 0 && x >= 0 && x + width <= STAGE_WIDTH
        val fitsHeight = height > 0 && y >= 0 && y + height <= STAGE_HEIGHT
        return if (fitsWidth && fitsHeight) drawBox(x, y, width, height) else null
    }

    private fun drawBox(x: Float, y: Float, width: Float, height: Float): RenderOutput {
        val density = web.resources.displayMetrics.density
        val scale = bitmapScale(width, height, density)
        val bitmap = createBitmap(ceil(width * scale).toInt(), ceil(height * scale).toInt())
        val canvas = Canvas(bitmap)
        canvas.scale(scale / density, scale / density)
        canvas.translate(-x * density, -y * density)
        web.draw(canvas)
        return if (bitmap.hasInk()) {
            RenderOutput.Image(bitmap.asImageBitmap(), width, height)
        } else {
            RenderOutput.Unavailable
        }
    }
}

private fun Bitmap.hasInk(): Boolean {
    val row = IntArray(width)
    for (y in 0 until height) {
        getPixels(row, 0, width, 0, y, width, 1)
        if (row.any { Color.alpha(it) != 0 }) return true
    }
    return false
}

private fun RenderRequest.json(): JSONObject = JSONObject().apply {
    put("source", source)
    when (val item = this@json) {
        is RenderRequest.Math -> {
            put("ink", item.ink)
            put("size", item.size)
        }

        is RenderRequest.Diagram -> {
            put("ink", "")
            put("size", 0)
            put("dark", item.dark)
        }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Suppress("DEPRECATION")
private fun WebView.configure() {
    settings.apply {
        javaScriptEnabled = true
        allowFileAccess = false
        allowContentAccess = false
        allowFileAccessFromFileURLs = false
        allowUniversalAccessFromFileURLs = false
        blockNetworkLoads = true
        domStorageEnabled = false
        databaseEnabled = false
        cacheMode = WebSettings.LOAD_NO_CACHE
        setSupportZoom(false)
        setGeolocationEnabled(false)
        mediaPlaybackRequiresUserGesture = true
        javaScriptCanOpenWindowsAutomatically = false
        setSupportMultipleWindows(false)
        textZoom = DEFAULT_TEXT_ZOOM
        if (WebViewFeature.isFeatureSupported(WebViewFeature.SAFE_BROWSING_ENABLE)) {
            WebSettingsCompat.setSafeBrowsingEnabled(this, false)
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
            WebSettingsCompat.setAlgorithmicDarkeningAllowed(this, false)
        }
    }
    CookieManager.getInstance().setAcceptThirdPartyCookies(this, false)
    webChromeClient = object : WebChromeClient() {
        override fun onConsoleMessage(consoleMessage: ConsoleMessage) = true
    }
    setBackgroundColor(Color.TRANSPARENT)
    isFocusable = false
    isClickable = false
    isSaveEnabled = false
    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
    importantForContentCapture = View.IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS
    isHorizontalScrollBarEnabled = false
    isVerticalScrollBarEnabled = false
    overScrollMode = View.OVER_SCROLL_NEVER
    setOnLongClickListener { true }
}
