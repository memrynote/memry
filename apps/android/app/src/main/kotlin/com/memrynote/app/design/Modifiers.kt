package com.memrynote.app.design

import android.content.ContentResolver
import android.database.ContentObserver
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.Dp

val LocalReduceMotion = compositionLocalOf<Boolean?> { null }

@Composable
fun rememberReduceMotion(): Boolean = LocalReduceMotion.current ?: observeReduceMotion()

@Composable
internal fun observeReduceMotion(): Boolean {
    val resolver = LocalContext.current.contentResolver
    var reduced by remember(resolver) { mutableStateOf(isReduceMotionEnabled(resolver)) }
    DisposableEffect(resolver) {
        val observer =
            object : ContentObserver(Handler(Looper.getMainLooper())) {
                override fun onChange(selfChange: Boolean) {
                    reduced = isReduceMotionEnabled(resolver)
                }
            }
        val uri = Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE)
        if (uri != null) {
            resolver.registerContentObserver(uri, false, observer)
        }
        reduced = isReduceMotionEnabled(resolver)
        onDispose {
            resolver.unregisterContentObserver(observer)
        }
    }
    return reduced
}

@Composable
fun <T> calmSpec(motion: Tokens.Motion, curve: Tokens.Curve = Tokens.Curve.ENTERING): FiniteAnimationSpec<T> =
    Tokens.animationSpec(
        motion = motion,
        curve = curve,
        reduceMotion = rememberReduceMotion()
    )

@Composable
fun Modifier.blockSurface(radius: Dp = Tokens.Radius.card): Modifier = background(
    color = Tokens.Canvas.surface.color,
    shape = RoundedCornerShape(radius)
)

@Composable
fun Modifier.chromeSurface(shape: Shape, tint: Color? = null): Modifier {
    val fill = tint ?: Tokens.Canvas.background.color
    return background(color = fill, shape = shape)
        .border(
            width = Tokens.Size.hairline,
            color = Tokens.Line.border.color,
            shape = shape
        )
}

private fun isReduceMotionEnabled(resolver: ContentResolver): Boolean {
    val scale = Settings.Global.getFloat(resolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f)
    return scale == 0f
}
