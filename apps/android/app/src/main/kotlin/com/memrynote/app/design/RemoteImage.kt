package com.memrynote.app.design

import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.util.LruCache
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import com.memrynote.app.seams.WebFetching
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

val LocalWebFetch = staticCompositionLocalOf<WebFetching?> { null }

private const val IMAGE_CACHE_BYTES = 16 * 1024 * 1024
private const val DEFAULT_MAX_PIXELS = 1440

object BitmapMemoryCache {
    private val cache =
        object : LruCache<String, Bitmap>(IMAGE_CACHE_BYTES) {
            override fun sizeOf(key: String, value: Bitmap): Int = value.allocationByteCount.coerceAtLeast(1)
        }

    fun get(key: String): Bitmap? = cache.get(key)

    fun put(key: String, bitmap: Bitmap) {
        cache.put(key, bitmap)
    }

    fun evict(key: String) {
        cache.remove(key)
    }

    fun clear() {
        cache.evictAll()
    }
}

object BitmapDecoding {
    suspend fun decodeBytes(
        bytes: ByteArray,
        maxWidthPx: Int,
        maxHeightPx: Int,
        dispatcher: CoroutineDispatcher = Dispatchers.Default
    ): Bitmap? = withContext(dispatcher) {
        decodeSource(
            source = ImageDecoder.createSource(ByteBuffer.wrap(bytes)),
            maxWidthPx = maxWidthPx,
            maxHeightPx = maxHeightPx
        )
    }

    suspend fun decodeFile(
        file: File,
        maxWidthPx: Int,
        maxHeightPx: Int,
        dispatcher: CoroutineDispatcher = Dispatchers.IO
    ): Bitmap? = withContext(dispatcher) {
        if (!file.isFile) return@withContext null
        decodeSource(
            source = ImageDecoder.createSource(file),
            maxWidthPx = maxWidthPx,
            maxHeightPx = maxHeightPx
        )
    }

    private fun decodeSource(source: ImageDecoder.Source, maxWidthPx: Int, maxHeightPx: Int): Bitmap? = try {
        val targetW = maxWidthPx.coerceAtLeast(1)
        val targetH = maxHeightPx.coerceAtLeast(1)
        ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            val srcW = info.size.width.coerceAtLeast(1)
            val srcH = info.size.height.coerceAtLeast(1)
            if (srcW > targetW || srcH > targetH) {
                val scale = minOf(targetW.toFloat() / srcW, targetH.toFloat() / srcH)
                val outW = (srcW * scale).toInt().coerceAtLeast(1)
                val outH = (srcH * scale).toInt().coerceAtLeast(1)
                decoder.setTargetSize(outW, outH)
            }
        }
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: IOException) {
        null
    } catch (_: IllegalArgumentException) {
        null
    } catch (_: IllegalStateException) {
        null
    } catch (_: RuntimeException) {
        null
    }
}

private sealed interface RemoteImageState {
    data object Loading : RemoteImageState

    data class Loaded(val bitmap: Bitmap) : RemoteImageState

    data object Failed : RemoteImageState
}

@Suppress("LongParameterList")
@Composable
fun RemoteImage(
    url: String,
    contentDescription: String?,
    modifier: Modifier = Modifier,
    contentScale: ContentScale = ContentScale.Crop,
    alignment: Alignment = Alignment.Center,
    fetcher: WebFetching? = LocalWebFetch.current,
    onBitmapLoaded: ((Bitmap) -> Unit)? = null,
    placeholder: @Composable () -> Unit = {},
    error: @Composable () -> Unit = placeholder
) {
    BoxWithConstraints(modifier = modifier) {
        val density = LocalDensity.current
        val maxW =
            if (constraints.hasBoundedWidth && constraints.maxWidth > 0) {
                constraints.maxWidth
            } else {
                with(density) { Tokens.Size.reading.roundToPx() }.coerceAtMost(DEFAULT_MAX_PIXELS)
            }
        val maxH =
            if (constraints.hasBoundedHeight && constraints.maxHeight > 0) {
                constraints.maxHeight
            } else {
                DEFAULT_MAX_PIXELS
            }
        val cacheKey = remember(url, maxW, maxH) { "remote:$url@${maxW}x$maxH" }
        var state by remember(cacheKey) {
            val cached = BitmapMemoryCache.get(cacheKey)
            mutableStateOf<RemoteImageState>(
                if (cached != null) RemoteImageState.Loaded(cached) else RemoteImageState.Loading
            )
        }

        LaunchedEffect(cacheKey, fetcher) {
            val current = state
            if (current is RemoteImageState.Loaded) {
                onBitmapLoaded?.invoke(current.bitmap)
                return@LaunchedEffect
            }
            if (fetcher == null) {
                state = RemoteImageState.Failed
                return@LaunchedEffect
            }
            val bytes = fetcher.image(url)
            val decoded = bytes?.let { BitmapDecoding.decodeBytes(it, maxW, maxH) }
            if (decoded != null) {
                BitmapMemoryCache.put(cacheKey, decoded)
                state = RemoteImageState.Loaded(decoded)
                onBitmapLoaded?.invoke(decoded)
            } else {
                state = RemoteImageState.Failed
            }
        }

        when (val current = state) {
            is RemoteImageState.Loaded -> {
                Image(
                    bitmap = current.bitmap.asImageBitmap(),
                    contentDescription = contentDescription,
                    contentScale = contentScale,
                    alignment = alignment,
                    modifier = Modifier.fillMaxSize()
                )
            }

            RemoteImageState.Loading -> Box(modifier = Modifier.fillMaxSize()) { placeholder() }

            RemoteImageState.Failed -> Box(modifier = Modifier.fillMaxSize()) { error() }
        }
    }
}
