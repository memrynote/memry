package com.memrynote.app.design

open class TaskTokens internal constructor() {
    val priorityUrgent = AdaptiveColor(light = 0xE7_14_14L, dark = 0xEF_44_44L)
    val priorityHigh = AdaptiveColor(light = 0xC3_53_05L, dark = 0xFB_92_3CL)
    val priorityMedium = AdaptiveColor(light = 0x73_73_7EL, dark = 0xA0_A0_A8L)
    val priorityLow = AdaptiveColor(light = 0x50_50_5AL, dark = 0x8A_8A_94L)
    val dueOverdue = AdaptiveColor(light = 0xDC_26_26L, dark = 0xF8_71_71L)
    val dueToday = AdaptiveColor(light = 0xB4_5F_06L, dark = 0xFB_BF_24L)
    val dueTomorrow = AdaptiveColor(light = 0x25_63_EBL, dark = 0x60_A5_FAL)
    val dueUpcoming = AdaptiveColor(light = 0x4F_46_E5L, dark = 0x81_8C_F8L)
    val complete = AdaptiveColor(light = 0x15_80_3DL, dark = 0x4A_DE_80L)
    val progress = AdaptiveColor(light = 0x19_6C_F4L, dark = 0x60_A5_FAL)
    val repeatMark = AdaptiveColor(light = 0x25_63_EBL, dark = 0x60_A5_FAL)
    val star = AdaptiveColor(light = 0xB4_5F_06L, dark = 0xFB_BF_24L)
    val tokenDate = AdaptiveColor(light = 0xB4_5F_06L, dark = 0xFB_BF_24L)
    val tokenProject = AdaptiveColor(light = 0x25_63_EBL, dark = 0x93_C5_FDL)
    val tokenTag = AdaptiveColor(light = 0x7C_3A_EDL, dark = 0xA7_8B_FAL)
    val tokenNote = AdaptiveColor(light = 0x0B_81_77L, dark = 0x2D_D4_BFL)

    fun priority(value: Int): AdaptiveColor = when (value) {
        PRIORITY_URGENT -> priorityUrgent
        PRIORITY_HIGH -> priorityHigh
        PRIORITY_MEDIUM -> priorityMedium
        else -> priorityLow
    }

    fun priority(value: Long): AdaptiveColor = priority(value.toInt())

    private companion object {
        const val PRIORITY_URGENT = 4
        const val PRIORITY_HIGH = 3
        const val PRIORITY_MEDIUM = 2
    }
}

open class InboxTokens internal constructor() {
    val link: AdaptiveColor get() = Tokens.Task.dueUpcoming
    val voice: AdaptiveColor get() = Tokens.Task.dueToday
    val image: AdaptiveColor get() = Tokens.Task.complete
    val note = AdaptiveColor(light = 0x6F_6C_66L, dark = 0x96_93_8DL)
    val pdf: AdaptiveColor get() = Tokens.Task.dueOverdue
    val social = AdaptiveColor(light = 0x03_69_A1L, dark = 0x7D_D3_FCL)
    val video = AdaptiveColor(light = 0x02_84_C7L, dark = 0x38_BD_F8L)
    val clip = AdaptiveColor(light = 0x7C_5C_C4L, dark = 0xD8_B4_FEL)
    val reminder: AdaptiveColor get() = Tokens.Task.dueToday
    val stale: AdaptiveColor get() = Tokens.Task.dueToday
    val onImage = AdaptiveColor(light = 0xFF_FF_FFL, dark = 0xFF_FF_FFL)

    fun type(name: String): AdaptiveColor = when (name) {
        "link" -> link
        "voice" -> voice
        "image" -> image
        "pdf" -> pdf
        "social" -> social
        "video" -> video
        "clip" -> clip
        "reminder" -> reminder
        else -> note
    }
}
