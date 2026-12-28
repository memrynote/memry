package com.memrynote.app.core.text

import android.icu.text.Collator
import android.icu.text.RuleBasedCollator
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap

object NameOrder {
    internal class LocaleComparatorCache(private val builder: (Locale) -> Comparator<String>) {
        private val byLocale = ConcurrentHashMap<Locale, Comparator<String>>()

        fun forLocale(locale: Locale): Comparator<String> = byLocale.computeIfAbsent(locale, builder)
    }

    private val finderCache = LocaleComparatorCache(::buildFinderComparator)

    val finder: Comparator<String> =
        Comparator { a, b -> finderFor(Locale.getDefault()).compare(a, b) }

    /**
     * Pure-JVM natural/case-insensitive comparator used as fallback on JVM unit tests
     * where `android.icu.text.Collator` is a stub, matching Finder numeric + case-insensitive order.
     */
    val naturalJvm: Comparator<String> =
        Comparator { left, right -> compareNatural(left, right) }

    internal fun finderFor(locale: Locale = Locale.getDefault()): Comparator<String> = finderCache.forLocale(locale)

    internal fun resolve(comparator: Comparator<String>, locale: Locale = Locale.getDefault()): Comparator<String> =
        if (comparator === finder) finderFor(locale) else comparator

    private fun buildFinderComparator(locale: Locale): Comparator<String> {
        val icu =
            try {
                val base = Collator.getInstance(locale) as? RuleBasedCollator
                base?.cloneAsThawed()?.apply {
                    strength = Collator.SECONDARY
                    setNumericCollation(true)
                    freeze()
                }
            } catch (_: LinkageError) {
                null
            } catch (_: RuntimeException) {
                null
            }
        return if (icu != null) {
            Comparator { a, b ->
                val primary = icu.compare(a, b)
                if (primary != 0) primary else a.compareTo(b)
            }
        } else {
            naturalJvm
        }
    }

    private fun compareNatural(left: String, right: String): Int {
        var i = 0
        var j = 0
        var diff = 0
        while (diff == 0 && i < left.length && j < right.length) {
            val lc = left[i]
            val rc = right[j]
            if (lc.isDigit() && rc.isDigit()) {
                val leftNum = readDigits(left, i)
                val rightNum = readDigits(right, j)
                diff = compareNumericTokens(leftNum.token, rightNum.token)
                i = leftNum.nextIndex
                j = rightNum.nextIndex
            } else {
                diff = lc.lowercaseChar().compareTo(rc.lowercaseChar())
                i += 1
                j += 1
            }
        }
        if (diff != 0) return diff
        val lenCmp = (left.length - i).compareTo(right.length - j)
        return if (lenCmp != 0) lenCmp else left.compareTo(right)
    }

    private data class DigitSpan(val token: String, val nextIndex: Int)

    private fun readDigits(text: String, start: Int): DigitSpan {
        var end = start
        while (end < text.length && text[end].isDigit()) {
            end += 1
        }
        return DigitSpan(text.substring(start, end), end)
    }

    private fun compareNumericTokens(a: String, b: String): Int {
        val trimA = a.trimStart('0')
        val trimB = b.trimStart('0')
        if (trimA.length != trimB.length) return trimA.length.compareTo(trimB.length)
        val valCmp = trimA.compareTo(trimB)
        return if (valCmp != 0) valCmp else a.length.compareTo(b.length)
    }
}
