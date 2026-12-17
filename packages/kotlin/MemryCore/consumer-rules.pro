# UniFFI uses JNA direct mapping and name-based callbacks/fields.
-dontwarn java.awt.*
-keep class com.sun.jna.* { *; }
-keep class * extends com.sun.jna.* { *; }
-keepclassmembers class * extends com.sun.jna.* { public *; }
-keep class com.memrynote.core.** { *; }
