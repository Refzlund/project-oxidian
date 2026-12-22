package com.uidini.oxidian.companion.vault.guard

import com.uidini.oxidian.companion.core.CompanionException
import com.uidini.oxidian.companion.vault.install.versionAtLeast
import java.io.File
import java.io.IOException

/*
	──────────────────────────────
	   Looking after one vault folder
	──────────────────────────────
	Carries out what GuardDecisions.kt decides: look, keep a copy, put Oxidian back. No Android here, so
	`FolderGuardTest` runs it on real folders; OxidianGuard.kt gives it the phone's storage, network and clock.
*/

/** What a check did to a folder. */
data class Checked(
    /** What to keep of it; null when nothing can be said of the folder. */
    val record: FolderRecord?,
    /** Oxidian was put back. */
    val repaired: Boolean = false,
    /** Something waits for a second look. */
    val again: Boolean = false,
)

/** What a repair the person asked for came to. */
enum class Asked(val word: String) {
    REPAIRED("repaired"),

    /** Oxidian was whole and switched on already. */
    FINE("fine"),

    /** Nothing was put back: the newest release is too old (`FIRST_SAFE_OXIDIAN`), so a newer one is waited for. */
    WAITING("waiting"),

    /** Its files are back, but the plugin list can't be read: the person switches Oxidian on in Obsidian. */
    SWITCH_ON("switch-on"),
}

/**
 * @param copy - the last good copy
 * @param releases - where Oxidian comes from when there is no good copy
 * @param lists - keeps a plugin list's old text while a new one is written
 * @param clock - ms since epoch
 * @param report - logs a failure this recovers from
 * @param oldest - the oldest version that is put back, from a release or from the copy alike
 */
class FolderGuard(
    private val copy: KeptCopy,
    private val releases: ReleaseSource,
    private val lists: ListJournal,
    private val clock: () -> Long,
    private val report: (String, Exception) -> Unit,
    private val oldest: String = FIRST_SAFE_OXIDIAN,
) {
    /**
     * @description Looks at a folder and does what the look leads to.
     * @param key - the folder's key
     * @param before - what was kept of it
     * @param writable - the app may write into it
     * @param inFront - the person is in the app
     * @throws IOException or SecurityException when the folder can't be read
     */
    fun check(folder: PluginFolder, key: String, before: FolderRecord?, writable: Boolean, inFront: Boolean): Checked {
        if (writable) mended(folder, key)
        val look = folder.look(before?.look) ?: return Checked(null)
        val record = recorded(before, look, clock())
        return when (stepFor(record, writable, clock(), inFront)) {
            Step.NOTHING -> Checked(record)
            Step.WAIT -> Checked(record, again = true)
            Step.COPY -> Checked(copied(folder, key, record))
            Step.ASK -> Checked(record.copy(help = true))
            Step.REPAIR -> repaired(folder, record)
        }
    }

    /** @description Finishes a write of the plugin list that was cut short, if there is one. */
    private fun mended(folder: PluginFolder, key: String) = try {
        folder.mendList(lists, key)
    } catch (e: IOException) {
        // RECOVER: the old text is still kept, and the next check tries again.
        report("couldn't put a vault's plugin list back", e)
    }

    /**
     * @description Oxidian's files to put back: the copy first, which is what ran here and needs no network; else the
     * newest release.
     * → KEY: neither when it is older than `oldest`, or its main.js lacks the fix (`MainFile.fixed`): the number is only
     *   what a manifest or a release says of the code beside it. An old copy isn't used offline either: with the fault it has, it could
     *   be gone again by the next day, behind a card saying it was repaired. Waiting loses nothing: the card stays, and the
     *   app tries again.
     * @param tooOld - the release the last try found too old, which isn't downloaded again to find the same; null to look anew
     * @throws OldReleaseException when the newest release can't be used either
     */
    private fun source(asked: Boolean, tooOld: String? = null): Map<String, File> {
        if (versionAtLeast(copy.version, oldest)) copy.intact()?.takeIf(::hasFix)?.let { return it }
        val release = releases.newest()
        if (!versionAtLeast(release.version, oldest) || release.version == tooOld) throw OldReleaseException(release.version)
        return releases.fetch(release, asked).also { if (!hasFix(it)) throw OldReleaseException(release.version) }
    }

    /** @description Whether these files are a build with the fix. */
    private fun hasFix(files: Map<String, File>): Boolean = files.getValue(MAIN_FILE).inputStream().use(::readMain).fixed

    /** @description Keeps the folder's Oxidian; a failure keeps the copy before, and the next check tries again. */
    private fun copied(folder: PluginFolder, key: String, record: FolderRecord): FolderRecord {
        val version = record.look.version ?: return record
        // One that would never be put back isn't worth its room, nor that of the good copy it would replace.
        if (!record.look.fixed || !versionAtLeast(version, oldest) || !copyWanted(copy.from, copy.version, key, version)) return record.copy(copied = record.look.files)
        return try {
            if (copy.keep(folder, record.look, key)) record.copy(copied = record.look.files) else record
        } catch (e: IOException) {
            // RECOVER: Oxidian itself is fine; only the spare copy is missing (no room, say).
            report("couldn't keep a copy of Oxidian", e)
            record
        }
    }

    /** @description Puts Oxidian back by itself; a failure asks the person, and is tried again after a while. */
    private fun repaired(folder: PluginFolder, record: FolderRecord): Checked {
        val failure = try {
            val files = source(asked = false, record.tooOld)
            val now = folder.look()
            // Changed while it was fetched: an update or the person got there first. The next check sees what they did.
            if (now == null || !mayRepair(now, record.look)) return Checked(now?.let { recorded(record, it, clock()) }, again = true)
            return Checked(put(folder, now.folder, files, record), repaired = true)
        } catch (e: IOException) {
            e
        } catch (e: SecurityException) {
            e
        } catch (e: CompanionException) {
            e
        } catch (e: OldReleaseException) {
            e
        }
        // RECOVER: the card asks the person meanwhile.
        report("couldn't put Oxidian back", failure)
        return Checked(record.copy(help = true, notBefore = clock() + RETRY_MS, tooOld = (failure as? OldReleaseException)?.version))
    }

    /**
     * @description Writes the files and looks that they are whole there.
     * @param name - the plugin folder they go into, as just looked at
     * @throws IOException when they aren't
     */
    private fun put(folder: PluginFolder, name: String, files: Map<String, File>, before: FolderRecord?): FolderRecord {
        folder.putBack(files, name)
        val look = folder.look()
        if (look == null || look.problem != null) throw IOException("Oxidian is still broken after writing it: ${look?.problem}")
        return recorded(before, look, clock()).copy(notBefore = clock() + AGAIN_MS)
    }

    /**
     * @description The person tapped Repair: puts Oxidian back where it is broken, and switches it on in the vault's
     * plugin list.
     * @param key - the folder's key
     * @returns what it came to, and what to keep of the folder
     * @throws CompanionException `no-obsidian-folder`, or why there was nothing to put back
     * @throws IOException or SecurityException when the folder can't be read or written
     */
    fun repairAsked(folder: PluginFolder, key: String, before: FolderRecord?): Pair<Asked, FolderRecord?> {
        folder.mendList(lists, key)
        val first = folder.look() ?: throw CompanionException("no-obsidian-folder", "Obsidian hasn’t opened that folder as a vault yet. Open it in Obsidian first, then try again.")
        val files = try {
            if (first.problem == null) null else source(asked = true)
        } catch (e: OldReleaseException) {
            // RECOVER: the card says that a newer release is waited for.
            report("Oxidian wasn't put back", e)
            return Asked.WAITING to recorded(before, first, clock()).copy(help = true, hidden = false, notBefore = clock() + RETRY_MS, tooOld = e.version)
        }
        // Whole again meanwhile (an update finished): left as it is.
        val broken = if (files == null) null else folder.look()?.takeIf { it.problem != null }
        val put = if (files != null && broken != null) put(folder, broken.folder, files, before) else null

        val wasOn = first.listed == Listed.YES
        val on = folder.switchOn(lists, key)
        val look = folder.look()
        // Read back: the list decides whether Obsidian starts Oxidian at all.
        if (on && look?.listed != Listed.YES) throw IOException("The plugin list doesn't name Oxidian after writing it.")
        val record = look?.let { recorded(put ?: before, it, clock()) }
        return when {
            !on -> Asked.SWITCH_ON to record
            put == null && wasOn -> Asked.FINE to record
            else -> Asked.REPAIRED to record
        }
    }
}
