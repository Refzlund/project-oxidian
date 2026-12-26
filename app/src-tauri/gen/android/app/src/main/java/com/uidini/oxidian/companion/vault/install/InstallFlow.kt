package com.uidini.oxidian.companion.vault.install

import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.provider.DocumentsContract
import android.util.Log
import com.uidini.oxidian.companion.core.ApiError
import com.uidini.oxidian.companion.core.CompanionException
import com.uidini.oxidian.companion.core.Core
import com.uidini.oxidian.companion.core.IdentityCheck
import com.uidini.oxidian.companion.core.LinkState
import com.uidini.oxidian.companion.core.Pairing
import com.uidini.oxidian.companion.core.StepUpKey
import com.uidini.oxidian.companion.core.serverOrigin
import com.uidini.oxidian.companion.core.vaultFolderName
import com.uidini.oxidian.companion.mobiledata.MobileData
import com.uidini.oxidian.companion.mobiledata.installFitsMobileData
import com.uidini.oxidian.companion.vault.VaultInstaller
import com.uidini.oxidian.companion.vault.PhoneVault
import com.uidini.oxidian.companion.vault.DocumentTree
import com.uidini.oxidian.companion.vault.KnownVault
import com.uidini.oxidian.companion.vault.Obsidian
import com.uidini.oxidian.companion.vault.folderLocation
import com.uidini.oxidian.companion.vault.freeFolderName
import com.uidini.oxidian.companion.vault.primaryStoragePath
import com.uidini.oxidian.companion.vault.vaultLocation
import org.json.JSONObject
import java.security.GeneralSecurityException

/*
	──────────────────────────────
	   Install your vault: the flow
	──────────────────────────────
	What the screens ask the native side for (the plugin's `install…` commands), around the stored state
	(InstallState.kt): the folder picked, its size worked out, the start (after the identity check), and the
	state as it changes (`install` events).

	  1. The person picks a folder (Documents first). The app keeps the permission to write it (the job resumes after a
	     restart) and names the vault folder in it (`Family`, or `Family 2` when that is taken); nothing is made yet.
	  2. The size, for "about N MB", when a join link left a code to read the file list with (else at step 3).
	  3. Install, after "Confirm it's you", which also signs the invite with the step-up key (core/StepUpKey.kt): a fresh
	     code is made right away (the server takes the signature within 2 minutes), the size worked out, and the job
	     scheduled, waiting for Wi-Fi unless mobile data was chosen.
	  4. The job (InstallRun.kt) makes the folder, writes Oxidian, downloads the files and writes the join file.

	→ KEY: every change goes through `update`, which reads the stored state afresh under one lock: the screen's
	  commands and the job run on different threads and must not write back each other's stale copies.
	→ KEY: the code stays sealed on the phone, and the job can't make another (that needs a check): a code that runs out
	  while the job waits (24 hours) fails the install with "tap Try again", which checks and makes a new one.
*/
object InstallFlow {
    private const val TAG = "OxidianCompanion"

    private val lock = Any()

    /** @description The stored state. */
    fun load(): InstallState = InstallState.fromStored(Core.store.readJson(INSTALL_STORE))

    /**
     * @description Changes the stored state under the lock, then tells the screens.
     * @param change - gets the state as stored now
     * @returns the state as written
     */
    fun update(context: Context, change: (InstallState) -> InstallState): InstallState {
        val next = synchronized(lock) {
            change(load()).also { Core.store.writeJson(INSTALL_STORE, it.toStored()) }
        }
        Core.installChanged(json(context, next))
        return next
    }

    /**
     * @description Whether a run may still make its last writes (`mayFinish`), read under the lock with the pairing, so
     * a cancel or an unpair that wrote before is seen.
     * → NOTE: only the check is under the lock, never the writes after it: the vault's recording takes Core's `sync`,
     *   which an unpair holds while it stops the install, so holding this lock across it could deadlock. A cancel in the
     *   last moment can still miss: the vault is then recorded and its folder given back, and installing again asks for
     *   the folder again. Rare and harmless (nothing is lost), so it is left.
     */
    fun mayFinish(runDevice: String): Boolean = synchronized(lock) { mayFinish(load().phase, runDevice, Core.pairing()?.deviceId) }

    /** @description Tells the screens the state as it is now (Obsidian may have arrived, the network changed). */
    fun publish(context: Context) {
        Core.installChanged(json(context, load()))
    }

    /**
     * @description The contract's `InstallState`, with what is true of the phone now (Obsidian, the network, the screen
     * lock). On a metered network "Use mobile data" is the default when the download fits the mobile-data limits for
     * where the phone is (the Store's copy, read without vault I/O; roaming's abroad).
     */
    fun json(context: Context, state: InstallState = load()): JSONObject {
        // Finished, but its vault isn't there any more: the screens offer to install again, from the start.
        if (state.phase == InstallPhase.DONE && KnownVault.gone(context).installed) return json(context, InstallState(keep = state.keep, quietDays = state.quietDays))
        if (state.guideSeen && !guideDone(context, state)) return json(context, state.copy(guideSeen = false))
        val roaming = MobileData.network(context)?.roaming == true
        val fits = installFitsMobileData(MobileData.stored().limitsFor(roaming), state.estimate, state.estimateFiles)
        return state.toJson(Obsidian.installed(context), metered(context), Core.pairing()?.vaultName ?: "Vault", StepUpKey.support(), fits)
            .put("screenLock", IdentityCheck.hasLock(context))
            .put("nameWarning", inPlaceNameWarning(state.folder, state.inPlace) ?: JSONObject.NULL)
    }

    /**
     * @description Whether the guide to opening the vault in Obsidian needn't be shown (again): it was shown, and in a new
     * install Oxidian has started since, so Obsidian knows the folder. A moved vault's folder doesn't tell (Oxidian had
     * started in it before it moved), nor does one the app can't look into: showing the guide once is enough there.
     */
    fun guideDone(context: Context, state: InstallState): Boolean {
        if (!state.guideSeen) return false
        if (state.phase != InstallPhase.DONE || PhoneVault.state(context) != LinkState.WAITING) return true
        return PhoneVault.state(context, fresh = true) != LinkState.WAITING
    }

    /**
     * @description Whether Obsidian still has to be shown the vault's folder, so that asked for it, it would open another
     * vault: the guide wasn't shown for a vault that was moved, or for one Oxidian never started in.
     */
    fun guideDue(context: Context): Boolean {
        val state = load()
        if (state.phase != InstallPhase.DONE || state.guideSeen) return false
        return state.moved || PhoneVault.state(context, fresh = true) == LinkState.WAITING
    }

    /**
     * @description Whether opening the vault could open it half filled: an install is under way, or one stopped before its
     * end in the very folder Obsidian knows from before. One that stopped anywhere else is in nobody's way.
     * @param known - the path of the folder unlinked or replaced last; null when there is none
     */
    fun halfThere(known: String?): Boolean {
        val state = load()
        val stopped = (state.phase == InstallPhase.CONFIRM || state.phase == InstallPhase.FAILED) && (state.folderDone || state.folderId != null)
        return busy(state) || stopped && state.path != null && state.path == known
    }

    /**
     * @description Whether the phone's network now costs by the byte, or there is none: not NET_CAPABILITY_NOT_METERED
     * (a Wi-Fi hotspot from another phone is metered; a cable isn't).
     */
    fun metered(context: Context): Boolean {
        val manager = context.getSystemService(ConnectivityManager::class.java) ?: return true
        val capabilities = manager.getNetworkCapabilities(manager.activeNetwork) ?: return true
        return !capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
    }

    /** @description The pairing an install is for, or a refusal saying the phone must be paired first. */
    private fun pairing(): Pairing = Core.pairing() ?: throw CompanionException("not-paired", "Pair the app with your vault first.")

    /** @description Whether an install is running, or waiting for its network. */
    fun installing(): Boolean = busy(load())

    /** @description Whether an install is running or waiting, so the folder can't change under it. */
    private fun busy(state: InstallState): Boolean = state.phase == InstallPhase.WAITING || state.phase == InstallPhase.RUNNING

    /**
     * @description A folder was picked: keeps the permission to read and write it, names the vault folder in it, and
     * starts working out the size (`prepare`, in the background; the screen hears it as `install` events).
     * @param tree - ACTION_OPEN_DOCUMENT_TREE's answer
     * @returns the contract's `InstallState`
     * @throws CompanionException `busy` (an install is running), `not-paired`, `vault-write` (the folder can't be
     *   kept or read), `no-room` (every free name taken), `is-vault` (the folder is an Obsidian vault already: a vault
     *   isn't put inside another)
     */
    fun folderPicked(context: Context, tree: Uri): JSONObject {
        if (busy(load())) throw CompanionException("busy", "Your vault is already being installed.")
        val pairing = pairing()
        val before = load()
        val sameInstall = before.server == serverOrigin(pairing.server) && before.vault == pairing.vaultId
        // The vault folder an earlier run of this install made or used: picking it (or its folder) again goes on with it.
        val earlierId = before.folderId.takeIf { sameInstall && before.phase != InstallPhase.DONE }
        // Before the permission is kept: the picker's own is enough to look.
        if (DocumentsContract.getTreeDocumentId(tree) != earlierId) refuseVault(context, tree)
        try {
            context.contentResolver.takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        } catch (e: SecurityException) {
            throw CompanionException("vault-write", "Android didn’t let the app keep writing to that folder. Pick another one, in Documents say.", e)
        }
        val rootId = DocumentsContract.getTreeDocumentId(tree)
        val base = vaultFolderName(pairing.vaultName ?: "Vault")
        val oldGone = KnownVault.gone(context, fresh = true).installed
        val choice = try {
            chooseFolder(DocumentTree(context.contentResolver, tree), tree, rootId, base, earlierId)
        } catch (e: SecurityException) {
            throw CompanionException("vault-write", "The app may not write into that folder. Pick another one, in Documents say.", e)
        } ?: throw CompanionException("no-room", "Every name like “$base” is taken in that folder. Pick another folder.")
        // Another vault's file list is not this one's.
        if (!sameInstall) listing = null
        // Going on with the earlier folder keeps what its run did; another folder starts afresh.
        val goesOn = choice.folderId != null && choice.folderId == earlierId
        val state = update(context) {
            InstallState(
                phase = InstallPhase.CONFIRM,
                tree = tree.toString(),
                folder = choice.name,
                folderId = choice.folderId,
                inPlace = choice.inPlace,
                location = choice.location,
                path = choice.path,
                server = serverOrigin(pairing.server),
                vault = pairing.vaultId,
                // A code made for an earlier pick is still good for this one.
                sealedCode = it.sealedCode.takeIf { _ -> sameInstall },
                codeHash = it.codeHash.takeIf { _ -> sameInstall },
                seedMade = it.seedMade.takeIf { _ -> goesOn },
                folderDone = goesOn && it.folderDone,
                freshFolder = goesOn && it.freshFolder,
                // The choice of what to keep, and a code made for it, are the vault's, not the folder's.
                keep = if (sameInstall) it.keep else emptyList(),
                quietDays = it.quietDays.takeIf { _ -> sameInstall },
                codeMadeAt = it.codeMadeAt.takeIf { _ -> sameInstall },
                // Obsidian has never opened a new folder: the guide to that is due again.
                guideSeen = goesOn && it.guideSeen,
            )
        }
        // The folder picked before gives back its write permission, unless it holds the phone's installed or linked vault,
        // whose own files (`.oxidian/network.json`) the app keeps writing.
        KnownVault.forget()
        if (before.tree != null && before.tree != tree.toString() && (oldGone || !holdsPhoneVault(before))) {
            // The link's own folder keeps its reading, which is the link's.
            if (Core.vaultSetup().linked?.tree == before.tree) releaseWrite(context, before.tree) else PhoneVault.release(context, before.tree)
        }
        return json(context, state)
    }

    /**
     * @description Refuses a folder that is an Obsidian vault, or is inside one: a vault in a vault would be synced as part
     * of the outer one, all over again.
     * @throws CompanionException `is-vault` or `vault-write`
     */
    private fun refuseVault(context: Context, tree: Uri) {
        val rootId = DocumentsContract.getTreeDocumentId(tree)
        val itself = try {
            DocumentTree(context.contentResolver, tree).children(rootId).any { it.isFolder && it.name == ".obsidian" }
        } catch (e: SecurityException) {
            throw CompanionException("vault-write", "The app may not write into that folder. Pick another one, in Documents say.", e)
        }
        if (itself || KnownVault.insideVault(primaryStoragePath(tree.authority, rootId))) {
            throw CompanionException("is-vault", "That folder is in an Obsidian vault already, and yours can’t go inside it. Pick a new, empty folder outside it.")
        }
    }

    /**
     * @description Whether a folder picked as the vault is an empty one, for the vault to be put in: the person made it
     * in the folder picker, meaning to start there.
     * @throws CompanionException `empty-folder` when the vault is in another folder on this phone; `vault-read`
     */
    fun emptyPicked(context: Context, tree: Uri): Boolean {
        val rootId = DocumentsContract.getTreeDocumentId(tree)
        val empty = try {
            !isVolumeRoot(rootId) && DocumentTree(context.contentResolver, tree).children(rootId).isEmpty()
        } catch (e: SecurityException) {
            throw CompanionException("vault-read", "The app can’t read that folder. Pick the vault’s folder again.", e)
        }
        if (!empty) return false
        val setup = Core.vaultSetup()
        val there = setup.installed?.location ?: setup.linked?.location
        if (there != null && KnownVault.goneFrom(context, fresh = true) == null) {
            throw CompanionException("empty-folder", "That folder is empty. Your vault is in $there: pick that folder. To start over in a new one, unlink the vault first.")
        }
        return true
    }

    /** Where the vault goes in a picked folder: its name, its folder when it is there already, and where that is. */
    private class FolderChosen(
        val name: String,
        /** The vault folder's id when it exists already (in place, or an earlier run's); null when it is made later. */
        val folderId: String?,
        val inPlace: Boolean,
        val location: String,
        val path: String?,
    )

    /**
     * @description Decides where the vault goes in the picked folder (`placement`): the folder itself when it is empty
     * (or is an earlier run's vault folder), else a vault-named folder in it (an earlier run's, or a free name).
     * @returns null when every name like `base` is taken
     */
    private fun chooseFolder(docs: DocumentTree, tree: Uri, rootId: String, base: String, earlierId: String?): FolderChosen? {
        val children = docs.children(rootId)
        if (placement(rootId, children.size, earlierId, isVolumeRoot(rootId)) == Placement.IN_PLACE) {
            val name = docs.displayName(rootId) ?: rootId.substringAfterLast('/').substringAfterLast(':')
            return FolderChosen(name, rootId.takeIf { it == earlierId }, true, folderLocation(tree.authority, rootId, name), primaryStoragePath(tree.authority, rootId))
        }
        val earlier = children.firstOrNull { it.isFolder && it.id == earlierId }
        val here = children.associateBy { it.name.lowercase() }
        val name = earlier?.name ?: freeFolderName(base, { n ->
            val existing = here[n.lowercase()]
            nameSlot(existing, existing?.isFolder == true && docs.children(existing.id).isEmpty(), earlierId) == NameSlot.TAKEN
        }) ?: return null
        return FolderChosen(name, earlier?.id, false, vaultLocation(tree.authority, rootId, name), primaryStoragePath(tree.authority, rootId)?.let { "$it/$name" })
    }

    /**
     * @description Names the vault folder inside the picked one (the confirm screen's field). An earlier run's folder
     * is renamed with it. In place the name is the picked folder's own and can't change here (FolderChoice.kt's GOTCHA).
     * @param typed - the name as typed
     * @returns the contract's `InstallState`
     * @throws CompanionException `busy` (installing: the name is fixed), `no-folder`, `in-place`, `bad-name` (not a
     *   name every system takes), `name-taken` (a file, or a folder with something in it), `vault-write`
     */
    fun rename(context: Context, typed: String): JSONObject {
        val state = load()
        if (busy(state)) throw CompanionException("busy", "The folder’s name can’t change while your vault is being installed.")
        val treeText = state.tree ?: throw CompanionException("no-folder", "Choose where to put the vault first.")
        if (state.phase != InstallPhase.CONFIRM && state.phase != InstallPhase.FAILED) throw CompanionException("no-folder", "Choose where to put the vault first.")
        if (state.inPlace) {
            throw CompanionException("in-place", "The vault is the folder you chose, so it keeps that folder’s name. To use another name, make a new empty folder in the folder picker. If you rename this folder outside the app, choose it again here.")
        }
        val check = folderNameCheck(typed)
        val name = check.name ?: throw CompanionException("bad-name", check.problem ?: "Type a name for the folder.")
        if (name == state.folder) return json(context, state)
        val tree = Uri.parse(treeText)
        val rootId = DocumentsContract.getTreeDocumentId(tree)
        val docs = DocumentTree(context.contentResolver, tree)
        var stored = name
        val renamedId = try {
            val existing = docs.children(rootId).firstOrNull { it.name.equals(name, ignoreCase = true) }
            val slot = nameSlot(existing, existing?.isFolder == true && docs.children(existing.id).isEmpty(), state.folderId)
            if (slot == NameSlot.TAKEN) {
                throw CompanionException("name-taken", if (existing?.isFolder == true) "“$name” is already a folder with things in it here. Choose another name." else "There’s already a file called “$name” here. Choose another name.")
            }
            // An earlier run's folder (not one standing in the way: that was TAKEN or EMPTY above) takes the name too.
            val own = state.folderId?.takeIf { slot != NameSlot.EMPTY_FOLDER && docs.stat(it)?.isFolder == true }
            own?.let { id ->
                val (newId, given) = docs.rename(id, name)
                when {
                    given == name -> Unit
                    // Only capitals changed and the storage kept them as they were (it ignores case): that name it is.
                    given.equals(name, ignoreCase = true) -> stored = given
                    else -> {
                        // The storage gave another name (it never overwrites): put the old one back and say so.
                        docs.rename(newId, state.folder ?: name)
                        throw CompanionException("name-taken", "The phone wouldn’t name the folder “$name”. Choose another name.")
                    }
                }
                newId
            }
        } catch (e: SecurityException) {
            throw CompanionException("vault-write", "The app may no longer write to the folder you chose. Choose it again.", e)
        } catch (e: java.io.IOException) {
            throw CompanionException("vault-write", "The phone wouldn’t rename the folder. Choose another name.", e)
        }
        val next = update(context) {
            // Started, cancelled or picked again while the folder was renamed: this rename is not for that state.
            if (busy(it) || it.folderId != state.folderId || it.tree != state.tree) {
                throw CompanionException("busy", "The install changed while the folder was being renamed. Check its name and try again.")
            }
            // A rename keeps the earlier run's folder; an empty folder standing at the new name is used instead.
            renamedState(it, stored, renamedId, vaultLocation(tree.authority, rootId, stored), primaryStoragePath(tree.authority, rootId)?.let { p -> "$p/$stored" })
        }
        return json(context, next)
    }

    /** @description Whether an install's folder holds the phone's vault: the install finished there, or it is the linked one. */
    private fun holdsPhoneVault(state: InstallState): Boolean = state.phase == InstallPhase.DONE || Core.vaultSetup().linked?.tree == state.tree

    /**
     * @description The vault a finished install made is forgotten (the person unlinked it): so is the install, but for
     * what the person chose to keep, which is about the vault and not the folder.
     * @returns the tree it was in, whose permissions the caller gives back; null when no install is finished
     */
    fun forgetFinished(context: Context): String? {
        var tree: String? = null
        update(context) { state ->
            if (state.phase != InstallPhase.DONE) return@update state
            tree = state.tree
            InstallState(server = state.server, vault = state.vault, keep = state.keep, quietDays = state.quietDays)
        }
        return tree
    }

    /**
     * @description The installed vault was found in another folder (the person moved it): the finished install is there
     * now, and the guide to opening it in Obsidian is due again, as Obsidian only knows the old folder.
     * @param written - where it is
     * @returns the tree it was in before, whose permissions the caller gives back; null when there was none
     */
    fun moved(context: Context, tree: Uri, written: VaultInstaller.Written, server: String, vault: String): String? {
        var old: String? = null
        update(context) { state ->
            if (busy(state)) return@update state
            old = state.tree
            InstallState(
                phase = InstallPhase.DONE, tree = tree.toString(), folder = written.folder, folderId = written.folderId, inPlace = true,
                location = written.location, path = written.path, server = server, vault = vault, keep = state.keep, quietDays = state.quietDays,
                folderDone = true, filesDone = true, linkDone = true, moved = true,
            )
        }
        return old
    }

    /**
     * @description Lets go of a folder picked but not installed into (the vault turned out to be on the phone already),
     * keeping what the person chose to keep. A finished, waiting or running install stays.
     */
    fun setAside(context: Context) {
        var tree: String? = null
        update(context) { state ->
            if (state.phase != InstallPhase.CONFIRM && state.phase != InstallPhase.FAILED) return@update state
            tree = state.tree
            InstallState(server = state.server, vault = state.vault, keep = state.keep, quietDays = state.quietDays)
        }
        tree?.takeIf { it != Core.vaultSetup().linked?.tree }?.let { PhoneVault.release(context, it) }
    }

    /** @description Gives back the permission to write a folder the install no longer needs (reading it may still be the link's). */
    fun releaseWrite(context: Context, tree: String) {
        try {
            context.contentResolver.releasePersistableUriPermission(Uri.parse(tree), Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        } catch (e: SecurityException) {
            // RECOVER: it was gone already, which is all this wanted.
            Log.w(TAG, "[oxidian-companion] the permission to write an earlier install folder was already gone", e)
        }
    }

    /**
     * @description Works out the download's size for the confirm screen, when a code is at hand before the identity
     * check: the one a join link left for the phone's vault (`VaultSetup.pending`). Without one the size is worked out
     * once Install is tapped (a new code needs the check's signature, core/StepUpKey.kt). Never throws: without a size
     * the screen simply doesn't show one.
     */
    fun prepare(context: Context) {
        val state = load()
        if (state.phase != InstallPhase.CONFIRM || state.estimate != null) return
        val pending = pendingCode() ?: return
        try {
            val files = PresyncApi(pairing()).snapshot(pending)
            update(context) { if (it.phase == InstallPhase.CONFIRM) it.withEstimate(keptPlan(files, it.keep)) else it }
        } catch (e: Exception) {
            // REPORT: the confirm screen shows no size (an older server, a used code, offline); Install works it out.
            Log.w(TAG, "[oxidian-companion] working out the vault's size with the join link's code failed", e)
        }
    }

    /** @description The code a join link left for the phone's vault, while it is good; null otherwise. */
    internal fun pendingCode(): String? {
        val pending = Core.vaultSetup().pending?.takeIf { System.currentTimeMillis() < it.expires } ?: return null
        return try {
            String(Core.unseal(pending.sealedCode), Charsets.UTF_8)
        } catch (e: GeneralSecurityException) {
            // RECOVER: no such code here (a restored backup): the install makes its own.
            Log.w(TAG, "[oxidian-companion] the kept vault code can't be opened", e)
            null
        }
    }

    /**
     * @description The install's own code, kept sealed; null when there is none (or it can't be opened here).
     */
    internal fun keptCode(): String? {
        val kept = load().sealedCode ?: return null
        return try {
            String(Core.unseal(kept), Charsets.UTF_8)
        } catch (e: GeneralSecurityException) {
            // RECOVER: read as none: the run asks for Install to be tapped again, which makes a new one.
            Log.w(TAG, "[oxidian-companion] the install's kept code can't be opened", e)
            null
        }
    }

    /**
     * @description Starts the install after a passed identity check: registers the step-up key the first time, makes
     * the vault's code with the check's signature, works out the size, and schedules the job (it waits for Wi-Fi, or
     * uses any network when the person chose mobile data, and resumes after the app is closed).
     * → KEY: a server without step-up keys (404, `forbidden` or 400 to the registration, or 400 to the invite while
     *   a deploy is half done) is an older one: the job then
     *   installs only the ready vault, with the join link's code, as before.
     * @param mobile - the person chose "Use mobile data"
     * @returns the contract's `InstallState`
     * @throws CompanionException `identity` (no check passed just before), `no-folder`, `busy`, `forbidden` (the
     *   server refused the signature), `offline`, `no-job`
     */
    fun start(context: Context, mobile: Boolean): JSONObject {
        val before = load()
        val now = System.currentTimeMillis()
        // The person is checked as the install starts: a check that passed within RECHECK_MS (for "Choose what to
        // keep") counts; else a check now. A code still good is used as it is (a local check only, no new invite).
        val pass = if (before.codeReady(now) && before.checkFresh(now)) null else IdentityCheck.takePass("device") ?: throw CompanionException("identity", "Confirm it’s you first.")
        val stepUp = pass?.takeIf { !before.codeReady(now) }
        if (busy(before)) throw CompanionException("busy", "Your vault is already being installed.")
        if (before.tree == null || before.phase == InstallPhase.IDLE || before.phase == InstallPhase.DONE) {
            throw CompanionException("no-folder", "Choose where to put the vault first.")
        }
        if (stepUp != null) makeCode(context, stepUp, sizeIt = true)
        Core.dropGoneVault(before.tree)
        val state = update(context) { it.copy(phase = InstallPhase.WAITING, network = if (mobile) NetworkChoice.MOBILE else NetworkChoice.WIFI, error = null) }
        if (!InstallJobs.schedule(context, state)) {
            update(context) { it.copy(phase = InstallPhase.FAILED, error = "Android didn’t let the app start the install. Try again.") }
            throw CompanionException("no-job", "Android didn’t let the app start the install. Try again.")
        }
        return json(context, state)
    }

    /**
     * @description Makes the install's code with a passed check's signature (registering the step-up key the first
     * time), and keeps it sealed. A server without step-up keys or presync is an older one (`olderServer`).
     * @param sizeIt - also work out the download's size with it
     * @returns the code; null for an older server
     */
    private fun makeCode(context: Context, stepUp: JSONObject, sizeIt: Boolean): String? {
        val pairing = pairing()
        val api = PresyncApi(pairing)
        try {
            if (!StepUpKey.ensureRegistered()) {
                update(context) { it.copy(olderServer = true, sealedCode = null, codeHash = null, codeMadeAt = null) }
                return null
            }
            val code = api.makeCode(pairing.vaultName, stepUp)
            val sealed = Core.seal(code.toByteArray(Charsets.UTF_8))
            val hash = sha256Hex(code.toByteArray(Charsets.UTF_8))
            // A new code: whatever an earlier run's seed named, its header is rewritten with this one.
            update(context) { it.copy(sealedCode = sealed, codeHash = hash, codeMadeAt = System.currentTimeMillis(), olderServer = false) }
            if (sizeIt) sizeFor(context, api, code)
            return code
        } catch (e: OlderServer) {
            // A server half-way through a deploy (400 to the invite): today's install, with the join link's code.
            update(context) { it.copy(olderServer = true, sealedCode = null, codeHash = null, codeMadeAt = null) }
            return null
        } catch (e: ApiError) {
            throw CompanionException(e.code, if (e.retryable) "Couldn’t reach the server. Check the connection and try again." else "The server refused the install (${e.code}). Try again later.", e)
        }
    }

    // ── Choose what to keep ──

    /** The vault's file list for "Choose what to keep", read with the install's code; null until read (this process). */
    @Volatile
    private var listing: List<FileMeta>? = null

    /**
     * @description Opens "Choose what to keep": the vault's file list, read with the install's code. Without a code yet,
     * one is made now (so right after "Confirm it's you" for `device`), and Install then uses it without asking again.
     * @returns the contract's `InstallState`
     * @throws CompanionException `identity` (no check just passed and no code kept), `older-server` (only the plugin can
     *   choose there: it asks when Obsidian opens the vault), `offline` or the server's refusal
     */
    fun openChoices(context: Context): JSONObject {
        val state = load()
        if (busy(state)) throw CompanionException("busy", "Your vault is already being installed.")
        files(context)
        return json(context)
    }

    /** @description The listing, read now when this process hasn't yet (with the kept code, or a new one after a check). */
    private fun files(context: Context): List<FileMeta> {
        listing?.let { return it }
        val state = load()
        val code = if (state.codeReady(System.currentTimeMillis())) keptCode() else null
        val usable = code ?: run {
            val stepUp = IdentityCheck.takePass("device") ?: throw CompanionException("identity", "Confirm it’s you first.")
            update(context) { it.copy(checkedAt = System.currentTimeMillis()) }
            makeCode(context, stepUp, sizeIt = false)
        } ?: throw CompanionException("older-server", "This server can’t list the vault for the phone yet. Oxidian asks what to keep once Obsidian opens the vault.")
        val files = try {
            PresyncApi(pairing()).snapshot(usable)
        } catch (e: OlderServer) {
            throw CompanionException("older-server", "This server can’t list the vault for the phone yet. Oxidian asks what to keep once Obsidian opens the vault.", e)
        } catch (e: ApiError) {
            throw CompanionException(e.code, if (e.retryable) "Couldn’t reach the server. Check the connection and try again." else "The server refused to list the vault (${e.code}).", e)
        }
        listing = files
        update(context) { it.withEstimate(keptPlan(files, it.keep)) }
        return files
    }

    /** @description The bytes the install downloads with a choice: what is kept of the attachments. */
    private fun keptPlan(files: List<FileMeta>, keep: List<ModeSetting>): InstallPlan = planInstall(files.filter { installKeeps(it.path, keep) }, PathContext())

    /** @description The state with the download size and attachment count of the files the choice keeps (what the confirm screen and the mobile-data default read). */
    private fun InstallState.withEstimate(plan: InstallPlan): InstallState = copy(estimate = plan.blobBytes, estimateFiles = plan.blobs.size)

    /**
     * @description One level of the vault's tree (`folder`, "" for the top), or the entries matching `query`.
     * @returns `{entries: [...], more: boolean}` (KeepTree.kt)
     */
    fun tree(context: Context, folder: String, query: String?): JSONObject {
        val files = files(context)
        val keep = load().keep
        val choosable = choosableFiles(files)
        val entries = if (query.isNullOrBlank()) treeLevel(choosable, folder, keep) else treeSearch(choosable, query, keep, TREE_SEARCH_MAX + 1)
        val more = !query.isNullOrBlank() && entries.size > TREE_SEARCH_MAX
        return JSONObject().put("entries", org.json.JSONArray(entries.take(TREE_SEARCH_MAX).map { it.json() })).put("more", more)
    }

    /**
     * @description Chooses what this phone keeps of a file or folder (null: follow its folder). Only real exceptions
     * are kept (`withMode`); the size is worked out again.
     * @throws CompanionException `busy`, `too-many` (more than join.json carries)
     */
    fun setKeep(context: Context, path: String, mode: DeviceMode?): JSONObject {
        if (busy(load())) throw CompanionException("busy", "What to keep can’t change while your vault is being installed.")
        val files = listing
        val next = update(context) { state ->
            if (busy(state)) throw CompanionException("busy", "What to keep can’t change while your vault is being installed.")
            val keep = withMode(state.keep, path, mode)
            if (keep.size > KEEP_CHOICES_MAX) throw CompanionException("too-many", "That’s more choices than the vault can take. Choose for a folder instead of each file.")
            // Without the file list (the app restarted since it was read) the size is unknown rather than stale.
            files?.let { state.copy(keep = keep).withEstimate(keptPlan(it, keep)) } ?: state.copy(keep = keep, estimate = null, estimateFiles = null)
        }
        return json(context, next)
    }

    /** @description Days unused before "On demand" files go back to placeholders (null: Oxidian's default). */
    fun setQuietDays(context: Context, days: Int?): JSONObject {
        require(days == null || days in 0..QUIET_DAYS_MAX) { "quiet days out of range" }
        return json(context, update(context) { it.copy(quietDays = days) })
    }

    /** @description Works out the size with the new code (the job's estimated bytes); an older server or a failure leaves it unknown. */
    private fun sizeFor(context: Context, api: PresyncApi, code: String) {
        try {
            val files = api.snapshot(code)
            listing = files
            update(context) { it.withEstimate(keptPlan(files, it.keep)) }
        } catch (e: OlderServer) {
            update(context) { it.copy(olderServer = true) }
        } catch (e: ApiError) {
            // RECOVER: the job reads the list itself; only the notification's estimate goes without.
            Log.w(TAG, "[oxidian-companion] working out the vault's size failed", e)
        }
    }

    /**
     * @description "Cancel install": stops the job (a run going on stops at its next step, see InstallRun's `set`; one
     * already past its last check still finishes recording the vault) and goes back to the confirm screen, the folder kept. What was written stays: installing again
     * resumes from it.
     * @returns the contract's `InstallState`
     */
    fun cancel(context: Context): JSONObject {
        InstallJobs.cancel(context)
        val state = update(context) { if (busy(it)) it.copy(phase = InstallPhase.CONFIRM, error = null, progress = null) else it }
        return json(context, state)
    }

    /**
     * @description An unpair: stops the install's job and gives back the permission to write its folder (Core then
     * clears the stored state), a finished install's too (kept after it for the app's own files in the vault, InstallRun.kt);
     * reading a finished install's folder is the link's, which the unpair handles itself.
     */
    fun forget(context: Context) {
        InstallJobs.cancel(context)
        listing = null
        // Ended at once, under the lock, so a run's last-write check (`mayFinish`) sees it before Core clears the store.
        val state = synchronized(lock) {
            load().also { if (busy(it)) Core.store.writeJson(INSTALL_STORE, it.copy(phase = InstallPhase.CONFIRM).toStored()) }
        }
        state.tree?.let { releaseWrite(context, it) }
    }

    /** @description Records that the person read the guide to Obsidian's first-run taps (Open Obsidian then opens the vault itself). */
    fun guideSeen(context: Context): InstallState = update(context) { it.copy(guideSeen = true) }
}
