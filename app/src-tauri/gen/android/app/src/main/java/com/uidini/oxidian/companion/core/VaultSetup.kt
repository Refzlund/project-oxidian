package com.uidini.oxidian.companion.core

import com.uidini.oxidian.companion.vault.VaultGone
import org.json.JSONObject

/*
	──────────────────────────────
	   Joining, and the phone's vault
	──────────────────────────────
	Redeeming a join link gives the app its own limited key AND a second, single-use 'device' code for an
	Obsidian vault on the same phone (Docs/Easy setup (design).md, section 5). The code is kept here, sealed,
	until the vault is installed; then the start screen offers Obsidian instead. Pure (no Android), so the
	decisions are checked in JVM tests (`VaultSetupTest`).

	→ KEY: the kept code is a bearer secret: it is stored sealed with the Keystore key (`KeyVault.seal`), never
	  crosses the bridge, and is dropped once it is inside the installed vault's `.oxidian/join.json`.
	→ KEY: forgetting the pairing drops the code too, but keeps where the vault was installed: that vault is the
	  phone's own, whatever the app is paired with. The linked folder (`linked`, VaultLink.kt) goes: it was trusted
	  for the pairing being forgotten.
*/

/** What a join code is for, as `<server>/join/<vault>/<code>/info` answers (protocol `JoinInfo`); it never uses the code. */
data class JoinInfo(
    /** `person` (someone new joins the vault) or `device` (another device of an existing person). */
    val kind: String,
    /** The person a device joins as; null for a new person. */
    val personName: String?,
    /** That person's id; null for a new person, and from a server before e8c401f, which didn't send it. */
    val personId: String?,
    /** Who made the link. */
    val by: String,
    /** The vault's folder name on the device that made the link: the suggested folder name here. */
    val vaultName: String,
    /** When the code stops working, ms since epoch. */
    val expires: Long,
) {
    /** @description The contract's `JoinInfo`. */
    fun toJson(): JSONObject = JSONObject()
        .put("kind", kind)
        .put("by", by)
        .put("vaultName", vaultName)
        .put("expires", expires)
        .also { json ->
            personName?.let { json.put("personName", it) }
            personId?.let { json.put("personId", it) }
        }

    companion object {
        /** @description Reads the server's answer; null when it isn't a person or device code's info. */
        fun fromJson(json: JSONObject): JoinInfo? {
            val kind = json.str("kind")?.takeIf { it == "person" || it == "device" } ?: return null
            return JoinInfo(
                kind = kind,
                personName = json.str("personName"),
                personId = json.str("personId")?.takeIf { it.isNotEmpty() },
                by = json.str("by").orEmpty(),
                vaultName = json.str("vaultName")?.takeIf { it.isNotBlank() } ?: "Vault",
                expires = json.long("expires") ?: return null,
            )
        }
    }
}

/** What redeeming a join link does to the app's pairing (`joinPlan`). */
enum class JoinPlan(
    /** The word the contract's `JoinPreview.plan` uses. */
    val word: String,
) {
    /** Not paired yet: the app claims the code and pairs. */
    PAIR("pair"),

    /** Already paired as this person in this vault: the pairing stays, and the code is kept for the phone's vault. */
    KEEP("keep"),

    /** Paired with another vault, or as someone else: claiming replaces that pairing (asked first). */
    REPLACE("replace"),
}

/**
 * @description Decides what a join link does to the app's pairing.
 *
 * → WHY keep the pairing for a link to the same person: the link is a 'device' code for this person, which is
 *   exactly the code the phone's vault needs. Claiming it as the app would only make a second app device for the
 *   person (and spend the code on it); keeping it costs nothing and the vault joins with it.
 * → KEY: "the same person" is judged by the person's id, which `/info` sends for a device link: two people of
 *   one vault may share a name, and a renamed person is still the same one.
 * → GOTCHA: a server from before e8c401f sends no id. Only then is the name compared, so two people sharing a
 *   name could be mistaken for each other there; the vault would join as the person the link names (the admin's
 *   choice), and the app stays as it was.
 * @param pairing - the current pairing, or null
 * @param link - the join link
 * @param info - what the server says the code is for
 */
fun joinPlan(pairing: Pairing?, link: JoinLink, info: JoinInfo): JoinPlan {
    if (pairing == null) return JoinPlan.PAIR
    val sameVault = serverOrigin(pairing.server) == link.server && pairing.vaultId == link.vault
    val samePerson = info.kind == "device" && when (val id = info.personId) {
        null -> pairing.personName.isNotEmpty() && info.personName == pairing.personName
        else -> id == pairing.personId
    }
    return if (sameVault && samePerson) JoinPlan.KEEP else JoinPlan.REPLACE
}

/** A vault code kept until the phone's vault is installed. */
data class PendingVault(
    /** The server's origin, where the vault is downloaded from. */
    val server: String,
    /** The vault's id on that server. */
    val vault: String,
    /** The suggested folder name (the inviting device's vault name). */
    val vaultName: String,
    /** Who made the link, for "ask … for a new link". */
    val by: String,
    /** When the code stops working, ms since epoch. */
    val expires: Long,
    /** The code, sealed by `KeyVault.seal` (`{iv, data}`); opened only to download the vault. */
    val sealedCode: JSONObject,
)

/** Where the phone's vault was installed. */
data class InstalledVault(
    /** The vault's folder name, which is also its name in Obsidian. */
    val folder: String,
    /** Where it is, for people (`Documents/Family`). */
    val location: String,
    /** Its absolute path (`/storage/emulated/0/Documents/Family`), or null when the picked folder isn't on the phone's own storage. */
    val path: String?,
    /** The server and vault it joins, so the pairing's vault name can follow it. */
    val server: String,
    val vault: String,
    /** When it was installed, ms since epoch. */
    val at: Long,
)

/**
 * The phone's vault: a kept code, and where a vault was installed. `Store.VAULT` holds it.
 *
 * → State, in order: a code still valid → `ready` (Install the vault on this phone); else an installed vault →
 *   `installed` (Open Obsidian); else a code that ran out → `expired`; else `none`. A new join link's code wins
 *   over an installed vault, because the person just asked for one.
 */
data class VaultSetup(
    /** The kept code; null when there's none. */
    val pending: PendingVault? = null,
    /** Where the vault was installed; null before. */
    val installed: InstalledVault? = null,
    /** The vault folder note texts are read from (VaultLink.kt); null when none is linked. */
    val linked: LinkedVault? = null,
    /**
     * The folder the person unlinked last, until another is installed or linked: Obsidian still knows it, and a link to
     * it would open an empty vault there once it is deleted (vault/KnownVault.kt).
     */
    val forgotten: InstalledVault? = null,
) {
    /** @description `ready`, `installed`, `expired` or `none` (see the class note). */
    fun state(now: Long): String = when {
        pending != null && now < pending.expires -> "ready"
        installed != null -> "installed"
        pending != null -> "expired"
        else -> "none"
    }

    /** @description With a newly kept code (a join link redeemed). */
    fun keeping(code: PendingVault): VaultSetup = copy(pending = code)

    /** @description After installing: the code is inside the vault now, so it's dropped here. */
    fun installedAt(vault: InstalledVault): VaultSetup = copy(pending = null, installed = vault, forgotten = null)

    /**
     * @description Without the folders the vault is gone from (a new install starts, or it was found in another).
     * @param gone - which those are
     * @param linkedPlace - the linked folder as `forgotten` keeps it
     */
    fun withoutGone(gone: VaultGone, linkedPlace: InstalledVault? = null): VaultSetup = copy(
        installed = installed?.takeIf { !gone.installed },
        linked = linked?.takeIf { !gone.linked },
        forgotten = installed?.takeIf { gone.installed } ?: linkedPlace?.takeIf { linked != null && gone.linked } ?: forgotten,
    )

    /** @description With note texts read from this folder (or none, `null`). */
    fun linking(folder: LinkedVault?): VaultSetup = copy(linked = folder, forgotten = forgotten.takeIf { folder == null })

    /** @description The code can't be used any more (the server said so): shown as expired from now on. */
    fun codeSpent(now: Long): VaultSetup = copy(pending = pending?.copy(expires = minOf(pending.expires, now)))

    /** @description Without the code (the person hid the expired notice). */
    fun withoutCode(): VaultSetup = copy(pending = null)

    /**
     * @description After unlinking: no vault is known on this phone, installed or linked. A kept code stays.
     * @param linkedPlace - the linked folder as `forgotten` keeps it, for a vault that was only linked
     */
    fun withoutVault(linkedPlace: InstalledVault? = null): VaultSetup =
        copy(installed = null, linked = null, forgotten = installed ?: linkedPlace?.takeIf { linked != null } ?: forgotten)

    /** @description The folder unlinked last, when it held the vault the phone is paired with now; null for another vault's. */
    fun forgottenOf(server: String?, vault: String?): InstalledVault? = forgotten?.takeIf { it.server == server && it.vault == vault }

    /**
     * @description The vault's name in Obsidian on this phone, which is its folder's.
     * @param gone - the folders it isn't in any more
     * @param paired - the vault's name as the pairing has it, when no folder was ever known here
     * @param unlinked - the folder of this vault unlinked last (`forgottenOf`)
     */
    fun nameInObsidian(gone: VaultGone, paired: String?, unlinked: InstalledVault? = null): String? =
        installed?.takeIf { !gone.installed }?.folder ?: linked?.takeIf { !gone.linked }?.folder ?: unlinked?.folder ?: paired

    /** @description What survives forgetting the pairing: only where the vault is (see the file note). */
    fun afterForget(): VaultSetup = VaultSetup(pending = null, installed = installed, linked = null, forgotten = forgotten)

    /**
     * @description The contract's `VaultSetup`. The code itself is never in it.
     * @param now - ms since epoch, for the state
     * @param obsidian - whether Obsidian is installed on this phone
     * @param link - whether the linked folder can be read now; null when none is linked
     * @param gone - the folders the vault isn't in any more: the vault then doesn't count as installed, and can be
     *   installed again. The record stays, as the folder may come back (from a file manager's trash, say)
     */
    fun toJson(now: Long, obsidian: Boolean, link: LinkState? = null, gone: VaultGone = VaultGone()): JSONObject {
        val shown = if (gone.installed) copy(installed = null) else this
        return shown.json(now, obsidian, if (gone.linked) LinkState.LOST else link).put("gone", gone.from(installed, linked) ?: JSONObject.NULL)
    }

    private fun json(now: Long, obsidian: Boolean, link: LinkState?): JSONObject = JSONObject()
        .put("state", state(now))
        .put("vaultName", pending?.vaultName ?: JSONObject.NULL)
        .put("by", pending?.by ?: JSONObject.NULL)
        .put("expires", pending?.expires ?: JSONObject.NULL)
        .put("installed", installed?.let { JSONObject().put("folder", it.folder).put("location", it.location).put("path", it.path ?: JSONObject.NULL) } ?: JSONObject.NULL)
        .put("obsidian", obsidian)
        .put("link", linked?.let { JSONObject().put("state", (link ?: LinkState.WAITING).word).put("folder", it.folder).put("location", it.location) } ?: JSONObject.NULL)

    /** @description Everything, for the local file. */
    fun toStored(): JSONObject = JSONObject()
        .put("pending", pending?.let {
            JSONObject().put("server", it.server).put("vault", it.vault).put("vaultName", it.vaultName).put("by", it.by)
                .put("expires", it.expires).put("code", it.sealedCode)
        } ?: JSONObject.NULL)
        .put("installed", installed?.let(::storedPlace) ?: JSONObject.NULL)
        .put("linked", linked?.toStored() ?: JSONObject.NULL)
        .put("forgotten", forgotten?.let(::storedPlace) ?: JSONObject.NULL)

    private fun storedPlace(place: InstalledVault): JSONObject = JSONObject()
        .put("folder", place.folder).put("location", place.location).put("path", place.path ?: JSONObject.NULL)
        .put("server", place.server).put("vault", place.vault).put("at", place.at)

    companion object {
        /** @description Reads the local file; an incomplete part reads as absent. */
        fun fromStored(json: JSONObject?): VaultSetup {
            json ?: return VaultSetup()
            val pending = json.optJSONObject("pending")?.let { p ->
                PendingVault(
                    server = p.str("server") ?: return@let null,
                    vault = p.str("vault") ?: return@let null,
                    vaultName = p.str("vaultName") ?: "Vault",
                    by = p.str("by").orEmpty(),
                    expires = p.long("expires") ?: return@let null,
                    sealedCode = p.optJSONObject("code") ?: return@let null,
                )
            }
            return VaultSetup(pending, place(json.optJSONObject("installed")), LinkedVault.fromStored(json.optJSONObject("linked")), place(json.optJSONObject("forgotten")))
        }

        /** @description A stored folder; null when absent or incomplete. */
        private fun place(json: JSONObject?): InstalledVault? {
            val folder = json?.str("folder") ?: return null
            return InstalledVault(
                folder = folder,
                location = json.str("location") ?: folder,
                path = json.str("path"),
                server = json.str("server").orEmpty(),
                vault = json.str("vault").orEmpty(),
                at = json.long("at") ?: 0L,
            )
        }
    }
}
