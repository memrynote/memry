# JNA on Android (JNA FAQ) plus generated UniFFI bindings accessed by reflection.
-dontwarn java.awt.*
-keep class com.sun.jna.* { *; }
-keep class * extends com.sun.jna.* { *; }
-keepclassmembers class * extends com.sun.jna.* { public *; }
-keep class com.memrynote.core.** { *; }
