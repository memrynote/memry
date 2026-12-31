package com.memrynote.app.ui

import android.content.ComponentCallbacks2
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.features.notes.render.BlockWebRenderer
import com.memrynote.app.features.notes.render.RenderOutput
import com.memrynote.app.features.notes.render.RenderRequest.Diagram
import com.memrynote.app.features.notes.render.RenderRequest.Math
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class BlockWebRendererTest {
    private val fraction = Math("\\frac{a}{b}", "rgb(20,20,20)", 17f)

    @Test
    fun rendersValidAndInvalidNeighborsAndDropsPicturesOnTrim() = withRenderer {
        coroutineScope {
            val valid = async { render(fraction) }
            val invalid = async { render(fraction.copy(latex = "\\frac{a")) }
            val image = valid.await() as RenderOutput.Image
            val bitmap = image.bitmap.asAndroidBitmap()
            assertTrue(
                (0 until bitmap.height).any { y ->
                    (0 until bitmap.width).any { x -> bitmap.getPixel(x, y) != 0 }
                }
            )
            assertTrue((invalid.await() as RenderOutput.Invalid).message.isNotBlank())
            assertSame(image, cached(fraction))

            val diagram = Diagram("graph TD; A-->B", false)
            val version = WebView.getCurrentWebViewPackage()!!.versionName!!.substringBefore('.').toInt()
            if (version < 98) {
                assertEquals(RenderOutput.Unavailable, render(diagram))
                assertNull(cached(diagram))
            } else {
                val graph = async { render(diagram) }
                val badGraph = async { render(Diagram("graph TD; A-->", false)) }
                val adjacent = (graph.await() as RenderOutput.Image).bitmap.asAndroidBitmap()
                assertTrue((badGraph.await() as RenderOutput.Invalid).message.isNotBlank())
                clear()
                val alone = (render(diagram) as RenderOutput.Image).bitmap.asAndroidBitmap()
                assertTrue("Invalid neighbor changed the diagram", adjacent.sameAs(alone))
                val edges = (0 until 60).joinToString(";") { "n$it-->n${it + 1}" }
                val tall = render(Diagram("graph TD; $edges", true)) as RenderOutput.Image
                assertTrue(tall.bitmap.width in 1..4096 && tall.bitmap.height in 1..4096)
            }

            onTrimMemory(ComponentCallbacks2.TRIM_MEMORY_BACKGROUND)
            assertNull(cached(fraction))
            assertNull(host.view)
            assertTrue(render(fraction) is RenderOutput.Image)
            clear()
            assertNull(cached(fraction))
        }
    }

    @Test
    fun bundledPageDeniesNetworkAndNavigationAndExposesOnlyTheMessagePort() = withRenderer {
        assertTrue(render(fraction) is RenderOutput.Image)
        val view = checkNotNull(host.view)
        assertEquals("\"function\"", view.js("typeof window.memryBlockHost.postMessage"))
        assertEquals(
            "\"memryBlockHost\"",
            view.js(
                "Object.keys(window).filter(k=>window[k] && window[k]!==window && " +
                    "typeof window[k].postMessage==='function').join()"
            )
        )
        view.js(
            """
            window.fetchResult = window.imageResult = 'waiting';
            fetch('https://example.com').then(()=>fetchResult='loaded',()=>fetchResult='denied');
            const img = new Image();
            img.onload = ()=>imageResult='loaded';
            img.onerror = ()=>imageResult='denied';
            img.src = 'https://example.com/x.png';
            """.trimIndent()
        )
        view.until("fetchResult !== 'waiting' && imageResult !== 'waiting'")
        assertEquals("\"denied,denied\"", view.js("[fetchResult,imageResult].join()"))
        view.js("location.href = 'https://example.com'")
        assertTrue(render(fraction.copy(latex = "z")) is RenderOutput.Image)
        assertEquals("\"https://appassets.androidplatform.net/blockrender/render.html\"", view.js("location.href"))
    }

    @Test
    fun oversizedBoxDoesNotHideItsNeighborOrLoop() = withRenderer {
        coroutineScope {
            val big = fraction.copy(latex = "x".repeat(1000))
            val huge = async { render(big) }
            val normal = async { render(fraction) }
            assertEquals(RenderOutput.Unavailable, huge.await())
            assertTrue(normal.await() is RenderOutput.Image)
            assertNull(cached(big))
        }
    }

    @Test
    fun deadRendererReleasesAllWaitersAndNextRequestRecreatesIt() = withRenderer {
        coroutineScope {
            assertTrue(render(fraction) is RenderOutput.Image)
            val view = checkNotNull(host.view)
            view.js("window.renderMath = () => new Promise(() => { window.waiting = true })")
            val request = fraction.copy(latex = "x")
            val first = async { render(request) }
            view.until("window.waiting === true")
            val second = async { render(fraction.copy(latex = "y")) }
            assertTrue(checkNotNull(view.webViewRenderProcess).terminate())
            assertEquals(RenderOutput.Unavailable, first.await())
            assertEquals(RenderOutput.Unavailable, second.await())
            assertNull(host.view)
            assertTrue(render(request) is RenderOutput.Image)
        }
    }

    private fun withRenderer(block: suspend BlockWebRenderer.() -> Unit) {
        ActivityScenario.launch(ComponentActivity::class.java).use { scenario ->
            lateinit var activity: ComponentActivity
            scenario.onActivity { activity = it }
            runBlocking(Dispatchers.Main) {
                val renderer = BlockWebRenderer(activity.applicationContext, this)
                renderer.host.attach(activity)
                try {
                    withTimeout(60_000) { renderer.block() }
                } finally {
                    renderer.clear()
                    renderer.host.detach(activity)
                }
            }
        }
    }

    private suspend fun WebView.js(script: String): String {
        val value = CompletableDeferred<String>()
        evaluateJavascript(script) { value.complete(it) }
        return value.await()
    }

    private suspend fun WebView.until(condition: String) {
        withTimeout(5_000) {
            while (js(condition) != "true") delay(20)
        }
    }
}
