package com.uidini.oxidian.companion.core

import org.json.JSONObject

/*
	──────────────────────────────
	   Reading a release on GitHub
	──────────────────────────────
	What the free APK's updater decides, as plain functions: which release is the latest and what it
	offers, whether it is newer than this app, and the APK's checksum from the release's SHA256SUMS.
	`update/Updater.kt` does the network, the file and Android's installer.

	→ KEY: a release offers an update only when it has BOTH an `.apk` and a `SHA256SUMS` naming it. A
	  release without a checksum is never installed: a broken download must not reach the installer.
	→ KEY: an asset is used only when its address is one of the repository's own release downloads
	  (`trustedDownload`). The address comes from GitHub's answer, never from the webview.
	→ KEY: whether a download may reach Android's installer is decided in ONE place, `refusal`, so each
	  of its checks is tested on its own.
*/

/** Why a release or its download is not installed. */
enum class Refusal(
    /** The error code the webview gets. */
    val code: String,
    /** What the person reads. */
    val message: String
) {
    /** An asset's address isn't one of the repository's own release downloads. */
    UNTRUSTED_ADDRESS("update-corrupt", "The update's address isn't the app's releases, so it isn't installed."),
    /** The release's SHA256SUMS doesn't list its APK. */
    NO_CHECKSUM("update-corrupt", "The release has no checksum for its APK, so it isn't installed."),
    /** The download's SHA-256 isn't the one SHA256SUMS lists. */
    WRONG_CHECKSUM("update-corrupt", "The download doesn't match the release's checksum, so it isn't installed."),
    /** The APK is some other app (or Android can't read it). */
    OTHER_APP("update-corrupt", "The release's APK is not this app, so it isn't installed."),
    /** The APK is signed with another key than this app: Android would refuse it anyway. */
    OTHER_SIGNER("update-signer", "The release's APK is signed by someone else than this app, so it isn't installed.")
}

/** The latest release, as far as the updater needs it. */
data class Release(
    /** Its version, without a leading `v` (`0.2.0`). */
    val version: String,
    /** Its description on GitHub (Markdown), shown as "What's new". */
    val notes: String,
    /** Its page on GitHub, for "See the release". */
    val page: String,
    /** The APK's file name in the release. */
    val apkName: String,
    /** Where the APK downloads from. */
    val apkUrl: String,
    /** The APK's size in bytes, as GitHub reports it. */
    val apkSize: Long,
    /** Where the release's `SHA256SUMS` downloads from. */
    val sumsUrl: String
) {
    /** @description The release as the updater stores it between runs. */
    fun toJson(): JSONObject = JSONObject()
        .put("version", version).put("notes", notes).put("page", page)
        .put("apkName", apkName).put("apkUrl", apkUrl).put("apkSize", apkSize).put("sumsUrl", sumsUrl)

    companion object {
        /** @description A stored release, or null when the JSON isn't one. */
        fun fromJson(json: JSONObject?): Release? {
            json ?: return null
            return Release(
                version = json.optString("version").ifEmpty { return null },
                notes = json.optString("notes"),
                page = json.optString("page"),
                apkName = json.optString("apkName").ifEmpty { return null },
                apkUrl = json.optString("apkUrl").ifEmpty { return null },
                apkSize = json.optLong("apkSize"),
                sumsUrl = json.optString("sumsUrl").ifEmpty { return null }
            )
        }
    }
}

object Updates {
    /** The checksum file every release carries, in `sha256sum`'s format. */
    const val SUMS_NAME = "SHA256SUMS"

    /**
     * @description Why a release may not be fetched: an asset outside the repository's own release downloads.
     * Checked on GitHub's answer and again before downloading, since the stored release is a file.
     */
    fun addressRefusal(release: Release, repo: String, downloads: String): Refusal? =
        if (trustedDownload(release.apkUrl, repo, downloads) && trustedDownload(release.sumsUrl, repo, downloads)) null else Refusal.UNTRUSTED_ADDRESS

    /**
     * @description Why a downloaded APK may not go to Android's installer, or null when it may.
     * @param expected - its SHA-256 as the release's SHA256SUMS lists it; null when it isn't listed
     * @param actual - the download's SHA-256
     * @param apkPackage - the package inside the APK; null when Android can't read it
     * @param appPackage - this app's package
     * @param sameSigner - whether the APK is signed with this app's certificate
     */
    fun refusal(expected: String?, actual: String, apkPackage: String?, appPackage: String, sameSigner: Boolean): Refusal? = when {
        expected == null -> Refusal.NO_CHECKSUM
        !expected.equals(actual, ignoreCase = true) -> Refusal.WRONG_CHECKSUM
        apkPackage != appPackage -> Refusal.OTHER_APP
        !sameSigner -> Refusal.OTHER_SIGNER
        else -> null
    }

    /**
     * @description The update a GitHub release offers (the answer of `GET /repos/{repo}/releases/latest`).
     * @param repo - `owner/name` of the releases repository
     * @param downloads - GitHub's address for downloads (`https://github.com`), which every asset must be under
     * @returns null when it's a draft or pre-release, or lacks an APK or its checksum file, or an asset
     *   points anywhere but the repository's own release downloads
     */
    fun parseRelease(json: JSONObject, repo: String, downloads: String): Release? {
        if (json.optBoolean("draft") || json.optBoolean("prerelease")) return null
        val version = json.optString("tag_name").removePrefix("v").trim().ifEmpty { return null }
        val assets = json.optJSONArray("assets") ?: return null
        var named: JSONObject? = null
        var anyApk: JSONObject? = null
        var sums: JSONObject? = null
        for (i in 0 until assets.length()) {
            val asset = assets.optJSONObject(i) ?: continue
            val name = asset.optString("name")
            // The release script's name for it; any other APK only when there is none so named.
            if (name == "oxidian-companion-$version.apk") named = asset
            if (name.endsWith(".apk", ignoreCase = true) && anyApk == null) anyApk = asset
            if (name == SUMS_NAME) sums = asset
        }
        val apk = named ?: anyApk ?: return null
        sums ?: return null
        val release = Release(
            version = version,
            notes = json.optString("body"),
            page = json.optString("html_url"),
            apkName = apk.optString("name"),
            apkUrl = apk.optString("browser_download_url"),
            apkSize = apk.optLong("size"),
            sumsUrl = sums.optString("browser_download_url")
        )
        return if (addressRefusal(release, repo, downloads) == null) release else null
    }

    /** @description Whether an address is one of the repository's own release downloads. */
    fun trustedDownload(url: String, repo: String, downloads: String): Boolean =
        repo.isNotBlank() && url.startsWith("${downloads.trimEnd('/')}/$repo/releases/download/", ignoreCase = true)

    /**
     * @description Whether `latest` is a later version than `current`, comparing the dotted numbers in turn
     * (`0.10.0` is after `0.9.3`). Anything after a `-` or `+` is ignored, and a missing part counts as 0.
     */
    fun isNewer(latest: String, current: String): Boolean {
        val a = numbers(latest)
        val b = numbers(current)
        for (i in 0 until maxOf(a.size, b.size)) {
            val x = a.getOrElse(i) { 0 }
            val y = b.getOrElse(i) { 0 }
            if (x != y) return x > y
        }
        return false
    }

    /** A version's dotted numbers; a part that isn't a number counts as 0. */
    private fun numbers(version: String): List<Int> =
        version.removePrefix("v").split('-', '+')[0].split('.').map { it.trim().toIntOrNull() ?: 0 }

    /**
     * @description A file's SHA-256 from a `SHA256SUMS` text (`<64 hex>  <name>` per line, `*<name>` in binary
     * mode), lower-case; null when the file isn't listed.
     */
    fun checksumFor(sums: String, name: String): String? {
        for (line in sums.lineSequence()) {
            val match = SUM_LINE.matchEntire(line.trim()) ?: continue
            if (match.groupValues[2] == name) return match.groupValues[1].lowercase()
        }
        return null
    }

    private val SUM_LINE = Regex("^([0-9a-fA-F]{64})\\s+\\*?(.+)$")
}
