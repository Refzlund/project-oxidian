# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile
# The widgets' tap handlers are created by Glance from their class names.
-keep class * implements androidx.glance.appwidget.action.ActionCallback { <init>(); }
# BouncyCastle (the device key's Ed25519) references JCA classes Android doesn't have; only its
# lightweight Ed25519 API is used.
-dontwarn org.bouncycastle.**

# Each home-screen widget stays its own class. R8 merged all four into one (app 0.1.2), and Glance finds a
# kind's placed widgets by class name (getGlanceIds), so every redraw drew the month into the list widget.
# The app now finds them by receiver (WidgetKinds), and this keeps the classes apart for Glance itself.
-keep class * extends androidx.glance.appwidget.GlanceAppWidget
