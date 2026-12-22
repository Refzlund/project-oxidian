package com.uidini.oxidian.companion.vault.guard

import com.uidini.oxidian.companion.core.CompanionException
import com.uidini.oxidian.companion.core.Updates
import org.json.JSONObject
import java.io.File
import java.io.IOException

/*
	──────────────────────────────
	   Oxidian's release on GitHub
	──────────────────────────────
	Where Oxidian comes from when the app has no good copy of its own: the latest release's `main.js`, `manifest.json`
	and `styles.css`, each checked against the SHA-256 GitHub's API gives for it. Pure: `PluginReleaseTest`.

	→ KEY: a file without a digest, or at an address outside the repository's own release downloads, refuses the whole
	  release: this is code Obsidian will run.
	→ GOTCHA: the repository also publishes releases without the plugin (`ocr-assets-…`); one read as the latest has no
	  `main.js` and is refused, never half used.
*/

/** Where Oxidian's releases are published (the plugin's own updater reads the same, plugin/src/features/updates/updater.ts). */
const val PLUGIN_REPO = "Refzlund/project-oxidian"

/**
 * The first release of Oxidian the app puts in a vault. Older ones have the fault that took Oxidian out of the owner's
 * vault on 2026-12-20 (its sync could rename its own code away on a phone and stop there); put back by the app, one of
 * those could be gone again by the next day.
 * → TODO(owner, at the plugin release): this must be the plugin release that ships that fix. 0.8.2 is what is expected:
 *   0.8.1 went out without it. It is set nowhere else.
 * → The number alone isn't trusted: a build's main.js must have the fix too (`MainFile.fixed`).
 */
const val FIRST_SAFE_OXIDIAN = "0.8.2"

/** The newest release is older than `FIRST_SAFE_OXIDIAN`, or lacks its fix: nothing is installed until a newer one is out. */
class OldReleaseException(
    /** The newest release's version. */
    val version: String,
) : Exception("The newest release of Oxidian ($version) is too old to put in a vault.")

/** Where Oxidian comes from when the app has no good copy (OxidianGuard.kt: GitHub). */
interface ReleaseSource {
    /**
     * @description The newest release, not downloaded yet.
     * @throws CompanionException when it can't be had now, or can't be used
     */
    fun newest(): PluginRelease

    /**
     * @description A release's files by name, downloaded and checked.
     * @param asked - the person waits for it: mobile data is then used whatever the limits say
     * @throws CompanionException when it can't be had now, or doesn't match the vault's server
     */
    fun fetch(release: PluginRelease, asked: Boolean): Map<String, File>
}

/** One file of a release. */
data class ReleaseFile(
    val name: String,
    val url: String,
    /** Its size in bytes, as GitHub lists it. */
    val size: Long,
    /** Its SHA-256, lower-case hex. */
    val sha256: String,
)

/** A release of Oxidian that can be used. */
data class PluginRelease(
    /** Without a leading `v`. */
    val version: String,
    val files: List<ReleaseFile>,
) {
    /** What the whole download weighs. */
    val bytes: Long get() = files.sumOf { it.size }
}

private val DIGEST = Regex("^sha256:([0-9a-f]{64})$", RegexOption.IGNORE_CASE)

/**
 * @description Reads GitHub's answer to `GET /repos/{repo}/releases/latest`.
 * @param downloads - GitHub's address for downloads (`https://github.com`), which every file must be under
 * @returns null when it can't be used: a draft or pre-release, no `main.js` or `manifest.json`, or any of the three
 *   without a digest or somewhere else
 */
fun parsePluginRelease(json: JSONObject, downloads: String): PluginRelease? {
    if (json.optBoolean("draft") || json.optBoolean("prerelease")) return null
    val version = json.optString("tag_name").removePrefix("v").trim().ifEmpty { return null }
    val assets = json.optJSONArray("assets") ?: return null
    val files = (0 until assets.length()).mapNotNull { assets.optJSONObject(it) }
        .filter { it.optString("name") in CODE_FILES }
        .map { asset ->
            val url = asset.optString("browser_download_url").takeIf { Updates.trustedDownload(it, PLUGIN_REPO, downloads) } ?: return null
            val digest = DIGEST.matchEntire(asset.optString("digest"))?.groupValues?.get(1) ?: return null
            ReleaseFile(asset.optString("name"), url, asset.optLong("size"), digest.lowercase())
        }
    val names = files.map { it.name }.toSet()
    // Every release so far has its styles; one without is still whole.
    if (MAIN_FILE !in names || MANIFEST_FILE !in names || names.size != files.size) return null
    return PluginRelease(version, files)
}

/**
 * @description Downloads a release's files into a folder, each checked against its digest.
 * @param fetch - downloads an address into a file; returns the SHA-256 of what came, lower-case hex
 * @returns the files by name
 * @throws IOException when a file can't be fetched, or isn't the one GitHub has
 */
fun fetchRelease(release: PluginRelease, dir: File, fetch: (url: String, into: File) -> String): Map<String, File> = release.files.associate { file ->
    val into = File(dir, file.name)
    if (fetch(file.url, into) != file.sha256) throw IOException("${file.name} of Oxidian ${release.version} doesn't match its digest.")
    file.name to into
}

/**
 * @description Why a downloaded release may not go into the vault, in words for the screen; null when it may.
 * @param manifestText - its `manifest.json`
 * @param version - the release's version, which the manifest must repeat
 * @param serverProtocol - the protocol the vault's server speaks: it refuses a client of any other
 */
fun releaseRefusal(manifestText: String, version: String, serverProtocol: Long): String? {
    val manifest = parseManifest(manifestText) ?: return "The newest release on GitHub isn’t a whole Oxidian. Try again later."
    if (manifest.version != version) return "The newest release on GitHub isn’t a whole Oxidian. Try again later."
    if (manifest.protocol != serverProtocol) {
        return "The newest Oxidian (${manifest.version}) doesn’t match your vault’s server, so it wasn’t installed. Whoever runs the server can update it."
    }
    return null
}
