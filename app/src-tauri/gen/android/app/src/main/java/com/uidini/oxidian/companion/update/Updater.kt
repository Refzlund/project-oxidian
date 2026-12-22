package com.uidini.oxidian.companion.update

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import androidx.core.content.FileProvider
import com.uidini.oxidian.companion.BuildConfig
import com.uidini.oxidian.companion.core.CompanionException
import com.uidini.oxidian.companion.core.Refusal
import com.uidini.oxidian.companion.core.Release
import com.uidini.oxidian.companion.core.Store
import com.uidini.oxidian.companion.core.Updates
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean

/*
	──────────────────────────────
	   Updating the free APK
	──────────────────────────────
	The free APK checks the public releases repository (BuildConfig.UPDATE_REPO) for a newer release,
	downloads its APK, checks it, and hands it to Android's installer, where the person taps Update.
	The Google Play build has none of this: Play updates it, and Play's rules forbid an app updating
	itself (that build doesn't even declare the permission, so nothing here may ask Android about it).

	→ KEY: before the installer sees a download, it must match the release's SHA256SUMS, be this app,
	  and be signed with this app's certificate (`Updates.refusal`). Android would refuse another key
	  too, but only after the person tapped Update, with "App not installed" and no reason.
	→ The check runs at most once a day unless asked for (the GitHub API allows 60 calls an hour per
	  address without a key; none is used); a failed one is tried again after an hour. The last answer
	  is kept in `update.json`.
	→ A checked download is kept, named by its SHA-256 (`verified-<sha>.apk`), so when Android doesn't
	  open the installer (the app went to the background meanwhile) the next tap opens it without
	  downloading again, and a release published again with other bytes is never mistaken for it. Once
	  nothing newer is offered, the folder is emptied.
	→ GOTCHA: installing needs "Install unknown apps" allowed for this app, once. Without it,
	  `install` opens that settings page and the person taps Install again when back.
*/

object Updater {
    private const val TAG = "OxidianCompanion"
    /** `owner/name` of the public releases repository. */
    private val repo get() = BuildConfig.UPDATE_REPO
    private const val HOUR = 60 * 60 * 1000L
    /** How long a check's answer stands before the next automatic check. */
    private const val DAY = 24 * HOUR
    /**
     * No APK of this app is near this (a release is about 20 MB); anything bigger is not one, and is not
     * downloaded. A test build's APK carries debug symbols (about 270 MB), so it allows more.
     */
    private val MAX_APK = if (BuildConfig.DEBUG) 1024L * 1024 * 1024 else 200L * 1024 * 1024

    /** A download bigger than it can be: refused, not taken for a broken connection. */
    private class TooLarge(message: String) : IOException(message)
    private const val STATE = "update"

    /** One download at a time: a second tap (or a reloaded screen) must not write over the first's file. */
    private val downloading = AtomicBoolean(false)

    /** @description Whether this build updates itself: the free APK, with a releases repository set. */
    val enabled: Boolean get() = BuildConfig.FLAVOR_NAME == "direct" && repo.isNotBlank()

    /**
     * @description What the updater knows (contract `UpdateInfo`), checking GitHub first when `force`, when the
     * last check is a day old, or an hour after a failed one. A failed check is reported in `error`, and the
     * last release found stays.
     */
    fun check(context: Context, force: Boolean): JSONObject {
        if (!enabled) return info(context, JSONObject())
        val store = Store(context.filesDir)
        val state = store.readJson(STATE) ?: JSONObject()
        val age = System.currentTimeMillis() - state.optLong("checkedAt", 0L)
        val standsFor = if (state.has("error")) HOUR else DAY
        // (A clock set back makes the age negative: that counts as stale, not as fresh for ever.)
        if (!force && age in 0 until standsFor) return info(context, state)

        val next = JSONObject().put("checkedAt", System.currentTimeMillis())
        try {
            val answer = fetchText("${BuildConfig.UPDATE_API.trimEnd('/')}/repos/$repo/releases/latest", api = true)
            if (answer != null) {
                val release = Updates.parseRelease(JSONObject(answer), repo, BuildConfig.UPDATE_DOWNLOADS)
                // A release this app can't use (no APK, no checksum, assets elsewhere) is said, not taken for "up to date".
                if (release != null) next.put("release", release.toJson()) else next.put("error", "bad-release")
            }
        } catch (e: IOException) {
            // RECOVER: offline, rate-limited or GitHub unreachable; say so, keep what the last check found.
            Log.w(TAG, "[oxidian-companion] update check failed", e)
            next.put("error", "offline")
            state.optJSONObject("release")?.let { next.put("release", it) }
        }
        store.writeJson(STATE, next)
        val offered = info(context, next)
        // Nothing newer (the update was installed, or withdrawn): a kept download is only taking room.
        if (offered.isNull("latest")) File(context.cacheDir, "updates").deleteRecursively()
        return offered
    }

    /** The contract's `UpdateInfo` from the stored state. */
    private fun info(context: Context, state: JSONObject): JSONObject {
        val current = BuildConfig.VERSION_NAME
        val release = Release.fromJson(state.optJSONObject("release"))?.takeIf { Updates.isNewer(it.version, current) }
        return JSONObject()
            .put("enabled", enabled)
            .put("source", "github")
            .put("current", current)
            .put("latest", release?.let { JSONObject().put("version", it.version).put("notes", it.notes).put("page", it.page).put("size", it.apkSize) } ?: JSONObject.NULL)
            .put("checkedAt", state.optLong("checkedAt", 0L).takeIf { it > 0 } ?: JSONObject.NULL)
            .put("error", state.optString("error").ifEmpty { null } ?: JSONObject.NULL)
            // Only asked of Android in the free APK: without the permission declared (the Play build) it throws.
            .put("canInstall", enabled && canInstall(context))
            // Play's background download only (StoreUpdates.kt): the free APK downloads when Install is tapped.
            .put("downloading", false)
            .put("ready", false)
    }

    /** @description Whether Android lets this app hand an APK to its installer ("Install unknown apps"). */
    fun canInstall(context: Context): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.O || context.packageManager.canRequestPackageInstalls()

    /** @description Android's "Install unknown apps" page for this app. */
    fun allowInstallsIntent(context: Context): Intent =
        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))

    /**
     * @description The newer release the last check found, downloaded and checked; a download already
     * checked for it is used again.
     * @param progress - called with bytes received and the total (0 when unknown) as it downloads
     * @returns the checked APK, in the app's cache
     * @throws CompanionException `busy` (a download is under way), `no-update` (nothing newer was found),
     *   `offline`, or a `Refusal`'s code
     */
    fun download(context: Context, progress: (Long, Long) -> Unit): File {
        if (!downloading.compareAndSet(false, true)) throw CompanionException("busy", "The update is already downloading.")
        try {
            val state = Store(context.filesDir).readJson(STATE)
            val release = Release.fromJson(state?.optJSONObject("release"))?.takeIf { enabled && Updates.isNewer(it.version, BuildConfig.VERSION_NAME) }
                ?: throw CompanionException("no-update", "There is no newer version to install.")
            // Checked again here: the stored release is a file, and only the repository's own downloads are fetched.
            Updates.addressRefusal(release, repo, BuildConfig.UPDATE_DOWNLOADS)?.let { throw CompanionException(it.code, it.message) }

            // Always fetched (it is a line of text): it names the download this release stands for now.
            val expected = try {
                fetchText(release.sumsUrl, api = false)?.let { Updates.checksumFor(it, release.apkName) }
            } catch (e: IOException) {
                throw CompanionException("offline", "The update couldn't be downloaded. Check the connection and try again.", e)
            }
            // Not listed: refused before downloading anything.
            if (expected == null) throw CompanionException(Refusal.NO_CHECKSUM.code, Refusal.NO_CHECKSUM.message)
            val dir = File(context.cacheDir, "updates").apply { mkdirs() }
            // (A checksum is 64 hex digits; anything else never names a kept file.)
            val verified = expected?.takeIf { Regex("^[0-9a-f]{64}$").matches(it) }?.let { File(dir, "verified-$it.apk") }
            dir.listFiles()?.filter { it != verified }?.forEach { it.delete() }
            if (verified != null && verified.isFile) return verified
            // Its own name, so nothing else ever writes to the file the checks read.
            val part = File(dir, "download-${System.nanoTime()}.part")
            try {
                val actual = try {
                    downloadTo(release.apkUrl, part, MAX_APK, progress)
                } catch (e: TooLarge) {
                    throw CompanionException("update-corrupt", "The download is bigger than any version of this app, so it isn't installed.", e)
                } catch (e: IOException) {
                    throw CompanionException("offline", "The update couldn't be downloaded. Check the connection and try again.", e)
                }
                Updates.refusal(expected, actual, packageOf(context, part), context.packageName, sameSigner(context, part))
                    ?.let { throw CompanionException(it.code, it.message) }
                // (Checked: `expected` matched, so `verified` is named.)
                val kept = verified ?: throw IllegalStateException("A checked download has no checksum to be kept under.")
                if (!part.renameTo(kept)) throw IOException("Couldn't keep the checked update at ${kept.path}.")
                return kept
            } finally {
                part.delete()
            }
        } finally {
            downloading.set(false)
        }
    }

    /** @description Android's installer, opened on a checked APK. */
    fun installIntent(context: Context, apk: File): Intent {
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", apk)
        return Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    /** The package name inside an APK, or null when Android can't read it as one. */
    private fun packageOf(context: Context, apk: File): String? =
        context.packageManager.getPackageArchiveInfo(apk.path, 0)?.packageName

    /**
     * Whether an APK is signed as Android requires of an update: with one signer, this app's certificate
     * is the APK's or in its lineage (a key rotation); with several, the very same set.
     * → GOTCHA: an ARCHIVE's certificates are read on Android 9–12 only when GET_SIGNATURES is asked for
     *   too; with GET_SIGNING_CERTIFICATES alone `signingInfo` can come back null, which would refuse
     *   every update there. Both flags are passed.
     */
    @Suppress("DEPRECATION")
    private fun sameSigner(context: Context, apk: File): Boolean {
        val pm = context.packageManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val flags = PackageManager.GET_SIGNING_CERTIFICATES or PackageManager.GET_SIGNATURES
            val mine = pm.getPackageInfo(context.packageName, PackageManager.GET_SIGNING_CERTIFICATES).signingInfo ?: return false
            val info = pm.getPackageArchiveInfo(apk.path, flags)?.signingInfo ?: return false
            val ours = mine.apkContentsSigners.orEmpty()
            if (ours.isEmpty()) return false
            if (mine.hasMultipleSigners() || info.hasMultipleSigners()) return ours.toSet() == info.apkContentsSigners.orEmpty().toSet()
            return info.signingCertificateHistory.orEmpty().any { it == ours[0] }
        }
        val ours = pm.getPackageInfo(context.packageName, PackageManager.GET_SIGNATURES).signatures.orEmpty().toSet()
        val theirs = pm.getPackageArchiveInfo(apk.path, PackageManager.GET_SIGNATURES)?.signatures.orEmpty().toSet()
        return ours.isNotEmpty() && ours == theirs
    }

    /**
     * @description A small text download (the API's answer, SHA256SUMS); null on 404 (no release yet). Also how
     * Oxidian's own releases are read (vault/guard/OxidianGuard.kt), as is `downloadTo`.
     * @throws IOException when it can't be fetched
     */
    internal fun fetchText(url: String, api: Boolean): String? {
        val connection = open(url, api)
        try {
            if (connection.responseCode == HttpURLConnection.HTTP_NOT_FOUND) return null
            if (connection.responseCode !in 200..299) throw IOException("HTTP ${connection.responseCode} from $url")
            return connection.inputStream.use { String(it.readBytes(), Charsets.UTF_8) }
        } finally {
            connection.disconnect()
        }
    }

    /**
     * @description Streams a download to a file.
     * @param max - the most bytes it may be; more is refused
     * @param progress - called with bytes received and the total (0 when unknown)
     * @returns its SHA-256, lower-case hex
     * @throws IOException when it can't be fetched, or is bigger than `max`
     */
    internal fun downloadTo(url: String, file: File, max: Long, progress: (Long, Long) -> Unit): String {
        val connection = open(url, api = false)
        try {
            if (connection.responseCode !in 200..299) throw IOException("HTTP ${connection.responseCode} from $url")
            val total = connection.contentLengthLong.coerceAtLeast(0)
            if (total > max) throw TooLarge("The download is $total bytes, more than the $max it may be.")
            val digest = MessageDigest.getInstance("SHA-256")
            var received = 0L
            var reported = 0L
            connection.inputStream.use { input ->
                file.outputStream().use { output ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buffer)
                        if (n < 0) break
                        received += n
                        if (received > max) throw TooLarge("The download passed $max bytes.")
                        digest.update(buffer, 0, n)
                        output.write(buffer, 0, n)
                        // About every 256 KB, so the bar moves without flooding the webview.
                        if (received - reported >= 256 * 1024) {
                            reported = received
                            progress(received, total)
                        }
                    }
                }
            }
            progress(received, total)
            return digest.digest().joinToString("") { "%02x".format(it) }
        } finally {
            connection.disconnect()
        }
    }

    /** A GET with timeouts. GitHub's downloads redirect to its file store over https, which is followed. */
    private fun open(url: String, api: Boolean): HttpURLConnection =
        (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = 15_000
            readTimeout = 30_000
            instanceFollowRedirects = true
            // A generic name: GitHub asks API clients for one.
            setRequestProperty("User-Agent", "Oxidian-Companion/${BuildConfig.VERSION_NAME}")
            if (api) setRequestProperty("Accept", "application/vnd.github+json")
        }
}
