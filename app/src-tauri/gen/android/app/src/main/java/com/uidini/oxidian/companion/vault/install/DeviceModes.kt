package com.uidini.oxidian.companion.vault.install

/*
	──────────────────────────────
	   What this phone keeps
	──────────────────────────────
	A port of packages/sync-client/src/device-modes.ts (`within` as `modeWithin`: PathRules has its own case-sensitive `within`, `settingFor`, `modeFor`, `withMode`), so the install's
	"Choose what to keep" decides exactly as the plugin will once it joins with the same `folders` (join.json):
	everything is kept by default, and the NEAREST setting wins (a file's own, else its nearest folder's).

	→ KEY: paths match in any letter case, as on Windows and macOS; a setting's path is a folder or a FILE.
	→ KEY: only real exceptions are kept: a setting that says what its path would inherit is dropped (`withMode`), so
	  join.json's `folders` lists only settings that differ.
	→ NOTE: DeviceModesTest copies device-modes.test.ts's vectors; change the two together.
*/

/** What a device keeps of a part of the vault (protocol `DeviceMode`). */
enum class DeviceMode(
    /** The protocol's word. */
    val word: String,
) {
    /** On this device (the default). */
    KEEP("keep"),

    /** A placeholder that downloads when used ("On demand"). */
    DEMAND("demand"),

    /** Not on this device ("Don't keep"). */
    SKIP("skip"),
    ;

    companion object {
        /** @description The mode a protocol word names, or null. */
        fun of(word: String?): DeviceMode? = entries.firstOrNull { it.word == word }
    }
}

/** One choice: a file or folder path (no trailing slash) and its mode. */
data class ModeSetting(
    val path: String,
    val mode: DeviceMode,
)

/** @description Whether `path` is `folder` itself or inside it, in any letter case. */
fun modeWithin(path: String, folder: String): Boolean {
    val p = path.lowercase()
    val f = folder.lowercase()
    return p == f || p.startsWith("$f/")
}

/** @description The setting that decides a path: its own, else its nearest folder's, else null (kept by default). */
fun settingFor(path: String, settings: List<ModeSetting>): ModeSetting? {
    var best: ModeSetting? = null
    for (s in settings) {
        if (!modeWithin(path, s.path)) continue
        if (best == null || s.path.length > best.path.length) best = s
    }
    return best
}

/** @description The mode for a path: its own setting, else its nearest folder's, else `KEEP`. */
fun modeFor(path: String, settings: List<ModeSetting>): DeviceMode = settingFor(path, settings)?.mode ?: DeviceMode.KEEP

/**
 * @description The settings after choosing `mode` for `path` (null: no own setting, so it follows its folder). A
 * setting that says the same as what it would inherit is dropped, so the list holds only real exceptions.
 */
fun withMode(settings: List<ModeSetting>, path: String, mode: DeviceMode?): List<ModeSetting> {
    val clean = path.trimEnd('/')
    val others = settings.filter { it.path.lowercase() != clean.lowercase() }
    if (mode == null || modeFor(clean, others) == mode) return others
    return others + ModeSetting(clean, mode)
}

/**
 * @description Whether the install downloads a file: only what this phone keeps. Oxidian's own folder and the
 * config folder (a path starting with `.`) are never the person's to choose (join.json refuses such a path), so they
 * always come down.
 */
fun installKeeps(path: String, settings: List<ModeSetting>): Boolean = path.startsWith(".") || modeFor(path, settings) == DeviceMode.KEEP
