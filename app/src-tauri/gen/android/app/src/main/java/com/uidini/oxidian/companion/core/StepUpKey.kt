package com.uidini.oxidian.companion.core

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Log
import java.math.BigInteger
import java.security.GeneralSecurityException
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.Base64
import org.json.JSONObject

/*
	──────────────────────────────
	   The step-up key: the identity check, proven to the server
	──────────────────────────────
	The phone app's own key is limited (its subscriptions, widget commands). Making a join link or a code for the vault
	is more: so every invite from the phone carries `stepUp: {at, signature}`, signed by a SECOND key that can only sign
	right after the person passed the phone's lock (interface "1a+"). A leaked limited key alone can't make a link.

	  • The key: Android Keystore EC P-256, non-exportable, `setUserAuthenticationParameters(0, AUTH_BIOMETRIC_STRONG |
	    AUTH_DEVICE_CREDENTIAL)`: one signature per successful BiometricPrompt (its CryptoObject), so the identity check
	    IS the signing. Below Android 11 (no such pair there) it signs for `LEGACY_SECONDS` after ANY unlock of the
	    phone, the lock's confirm screen included.
	  • The message: `oxidian/step-up/v1/<vault>/<device>/<kind>/<at>`, ECDSA-SHA256, sent as the raw `r || s` (64 bytes)
	    in base64url, which the server requires; the server takes `at` within 2 minutes of its clock.
	  • Registered once per device, RIGHT AFTER PAIRING (`registerQuietly`, from Core's `afterPairing`), and at app start
	    for a phone paired before this: `POST device/step-up-key {publicKey}` (SPKI, base64url). Making the key asks
	    nobody anything (only using it does), BUT it needs a screen lock: a phone without one can't make it, so it
	    registers nothing until the person sets a lock (the start screen says so once, VaultBar.svelte). The server takes
	    a key only while the device has none, so the sooner the phone registers, the shorter the window in which a leaked
	    limited key could register its own.
	  • A server from before step-up keys answers 404, `forbidden`, or 400 while a deploy is half done: remembered as
	    "not supported" for this device (`support`), never as a broken key. A 409 (the server holds another key) is
	    remembered too, so it isn't sent again at every start; only pairing again (a new device id) clears it.

	→ GOTCHA: the key can die when the person removes the screen lock, in either of two ways: Android invalidates it
	  (`KeyPermanentlyInvalidatedException`), or deletes it outright (keystore2, Android 12+, most likely; not measured
	  here). So the record keeps the registered public key, and `keyState` reads a missing key, or one whose public key
	  differs, as LOST too. A lost key is never silently replaced while a registration is recorded: the server keeps the
	  old public key and changing it needs the old key's signature, so the phone must pair again. `forget` deletes the
	  dead key and the record (at once, and on every unpair), so pairing again makes and registers a fresh one.
*/

/** @description The text a step-up signature signs (interface "1a+"). */
fun stepUpMessage(vault: String, device: String, kind: String, at: Long): String = "oxidian/step-up/v1/$vault/$device/$kind/$at"

/** @description Bytes as base64url without padding (the step-up key's public key and signatures). */
fun base64Url(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

/**
 * @description A DER ECDSA signature (`SEQUENCE { INTEGER r, INTEGER s }`, as Java's `SHA256withECDSA` gives it) as
 * IEEE P1363 `r || s`, each left-padded to 32 bytes for P-256.
 * @throws IllegalArgumentException when it isn't such a DER signature
 */
fun p1363(der: ByteArray): ByteArray {
    var at = 0
    /** @description Reads one DER length at `at`. */
    fun length(): Int {
        val first = der[at++].toInt() and 0xff
        if (first < 0x80) return first
        var n = 0
        repeat(first and 0x7f) { n = (n shl 8) or (der[at++].toInt() and 0xff) }
        return n
    }
    /** @description Reads one DER INTEGER as 32 unsigned bytes. */
    fun integer(): ByteArray {
        require(der[at++] == 0x02.toByte()) { "not a DER integer" }
        val size = length()
        val value = BigInteger(1, der.copyOfRange(at, at + size)).toByteArray().let { if (it.size > 32 && it[0] == 0.toByte()) it.copyOfRange(1, it.size) else it }
        at += size
        require(value.size <= 32) { "an integer too large for P-256" }
        return ByteArray(32 - value.size) + value
    }
    require(der.isNotEmpty() && der[at++] == 0x30.toByte()) { "not a DER sequence" }
    length()
    return integer() + integer()
}

/**
 * @description Whether a stored registration record says the key was registered for this device (another device id,
 * from a pairing since replaced, needs registering again).
 */
fun registeredIn(record: JSONObject?, deviceId: String): Boolean = record != null && record.str("deviceId") == deviceId && record.optBoolean("registered")

/**
 * @description What a stored registration record says the server does for this device: true it holds the key, false a
 * server from before step-up keys, null not known yet (never asked, or asked for another device).
 */
fun supportIn(record: JSONObject?, deviceId: String): Boolean? {
    if (record == null || record.str("deviceId") != deviceId) return null
    return when {
        record.optBoolean("registered") || record.optBoolean("conflict") -> true
        record.optBoolean("unsupported") -> false
        else -> null
    }
}

/**
 * @description Whether a registration is due without anyone waiting (app start, after pairing): not when the key is
 * registered for this device, nor within a day of the server saying it can't take one (every process start would ask).
 * @param now - ms since 1970
 */
fun registrationDue(record: JSONObject?, deviceId: String, now: Long): Boolean {
    if (registeredIn(record, deviceId) || conflictIn(record, deviceId)) return false
    if (supportIn(record, deviceId) != false) return true
    return now - (record?.optLong("at") ?: 0L) >= 24 * 3600_000L
}

/**
 * @description Whether the server answered this device's registration with a conflict (it holds another key): only
 * pairing again, under a new device id, helps, so the key isn't sent again.
 */
fun conflictIn(record: JSONObject?, deviceId: String): Boolean = record != null && record.str("deviceId") == deviceId && record.optBoolean("conflict")

/** What the phone's step-up key is, against what was registered. */
enum class KeyState {
    /** There is a key to use: the registered one, or one not registered yet. */
    READY,

    /** No key and nothing registered for this device: one may be made now. */
    MAKE,

    /** A key was registered for this device, and the Keystore no longer holds it (gone, or another key): pair again. */
    LOST,
}

/**
 * @description The step-up key's state, so a key is never made silently while a registration is recorded (the server
 * would refuse its signatures, and only pairing again gives it a new key).
 * @param record - the step-up store's record
 * @param keySpki - the Keystore key's public key now (SPKI, base64url); null when the Keystore holds none
 * → NOTE: a record without `publicKey` (written before it was kept) accepts the key present; a missing key is LOST
 *   either way.
 */
fun keyState(record: JSONObject?, deviceId: String, keySpki: String?): KeyState {
    if (!registeredIn(record, deviceId)) return if (keySpki == null) KeyState.MAKE else KeyState.READY
    if (keySpki == null) return KeyState.LOST
    val registered = record?.str("publicKey") ?: return KeyState.READY
    return if (registered == keySpki) KeyState.READY else KeyState.LOST
}

/** The step-up key registered for this device is gone or replaced (`KeyState.LOST`): the phone must pair again. */
class StepUpKeyLost : java.security.GeneralSecurityException("the registered step-up key is gone")

/** The phone's step-up key in Android's Keystore. */
object StepUpKey {
    private const val TAG = "OxidianCompanion"

    private const val ALIAS = "oxidian-companion-step-up"

    /** Below Android 11: how long the key signs after the phone was unlocked. */
    private const val LEGACY_SECONDS = 30

    /** The `Store` file recording, for one device id, whether the key was registered or the server can't take one. */
    private const val STORE = "step-up"

    /** @description The Keystore, loaded. */
    private fun keyStore(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    /** @description The Keystore key's public key (SPKI, base64url); null when the Keystore holds no key. */
    private fun keySpki(store: KeyStore): String? =
        if (store.getKey(ALIAS, null) is PrivateKey) store.getCertificate(ALIAS)?.publicKey?.encoded?.let(::base64Url) else null

    /**
     * @description The private key, made first when there is none and nothing is registered for this device (making it
     * asks nobody, but needs a screen lock). Synchronized: the app start's registration and a check can both find none.
     * @throws StepUpKeyLost when a key was registered for this device and is gone or replaced (`keyState`): the record
     *   and whatever key is left are deleted (`forget`), and the phone must pair again
     */
    @Synchronized
    private fun privateKey(): PrivateKey {
        val store = keyStore()
        val record = Core.store.readJson(STORE)
        val deviceId = Core.pairing()?.deviceId.orEmpty()
        when (keyState(record, deviceId, keySpki(store))) {
            KeyState.READY -> return store.getKey(ALIAS, null) as PrivateKey
            KeyState.LOST -> {
                Log.e(TAG, "[oxidian-companion] the registered step-up key is gone or replaced; deleting what is left")
                forget()
                throw StepUpKeyLost()
            }
            KeyState.MAKE -> Unit
        }
        val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256)
            .setUserAuthenticationRequired(true)
            // A new fingerprint mustn't strand the key (the server can't be told a new one without the old's signature).
            .setInvalidatedByBiometricEnrollment(false)
        if (Build.VERSION.SDK_INT >= 30) {
            spec.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
        } else {
            @Suppress("DEPRECATION")
            spec.setUserAuthenticationValidityDurationSeconds(LEGACY_SECONDS)
        }
        KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore").apply { initialize(spec.build()) }.generateKeyPair()
        return keyStore().getKey(ALIAS, null) as PrivateKey
    }

    /**
     * @description The public key as SPKI (X.509 SubjectPublicKeyInfo), base64url: what the server registers.
     * @throws StepUpKeyLost as `privateKey`
     */
    fun publicKey(): String {
        privateKey()
        return base64Url(keyStore().getCertificate(ALIAS).publicKey.encoded)
    }

    /**
     * @description A signature ready to sign once the person passes the check: for BiometricPrompt's CryptoObject
     * (Android 11+), or used right after the lock's confirm screen (below).
     * @throws android.security.keystore.KeyPermanentlyInvalidatedException when the screen lock was removed since the
     *   key was made (the caller then `forget`s it)
     * @throws StepUpKeyLost when the registered key is gone or replaced (already forgotten)
     * @throws android.security.keystore.UserNotAuthenticatedException below Android 11, before the confirm screen
     */
    fun signer(): Signature = Signature.getInstance("SHA256withECDSA").apply { initSign(privateKey()) }

    /**
     * @description Signs a step-up message with a signer the check unlocked.
     * @returns `{at, signature}` for an invite's `stepUp`
     */
    fun sign(signer: Signature, message: String, at: Long): JSONObject {
        signer.update(message.toByteArray(Charsets.UTF_8))
        return JSONObject().put("at", at).put("signature", base64Url(p1363(signer.sign())))
    }

    /** @description What the server does for this pairing's device (`supportIn`); null when unpaired or not known. */
    fun support(): Boolean? = Core.pairing()?.let { supportIn(Core.store.readJson(STORE), it.deviceId) }

    /**
     * @description Deletes the key and what was recorded about it: a dead key (the screen lock was removed), or an
     * unpair. The next registration makes a fresh one. Never throws: a Keystore that can't be asked keeps its entry,
     * which the next use reports again.
     */
    @Synchronized
    fun forget() {
        Core.store.delete(STORE)
        try {
            keyStore().deleteEntry(ALIAS)
        } catch (e: GeneralSecurityException) {
            // REPORT: the dead key stays; the next check finds it dead again and asks for this once more.
            Log.e(TAG, "[oxidian-companion] couldn't delete the step-up key", e)
        } catch (e: java.io.IOException) {
            Log.e(TAG, "[oxidian-companion] couldn't delete the step-up key", e)
        }
    }

    /**
     * @description Registers the key for this device when it isn't yet (`POST device/step-up-key`). The same key again
     * is answered ok, so a registration whose answer was lost is simply made again.
     * @returns false for a server from before step-up keys: 404, `forbidden`, or `bad-request` (400, what a server
     *   half-way through a deploy answers): never read as a broken key, and remembered (`support`)
     * @throws CompanionException `key-conflict` (409: the server holds another key for this device; only pairing again
     *   gives it a new one; remembered, so it is not sent again), `key-lost` (the registered key is gone: pair again)
     * @throws ApiError for anything else (offline, refused)
     */
    fun ensureRegistered(): Boolean {
        val deviceId = Core.pairing()?.deviceId ?: throw ApiError("not-paired", 0)
        val record = Core.store.readJson(STORE)
        if (conflictIn(record, deviceId)) throw keyConflict(null)
        val spki = try {
            publicKey()
        } catch (e: StepUpKeyLost) {
            throw CompanionException("key-lost", KEY_LOST_WORDS, e)
        }
        // Registered, and `publicKey` found that very key (else it threw): nothing to send.
        if (registeredIn(record, deviceId)) return true
        val body = JSONObject().put("publicKey", spki)
        try {
            Core.signedIn { api, token -> api.call("POST", "device/step-up-key", body, token) }
        } catch (e: ApiError) {
            if (e.status == 404 || e.status == 400 || e.code == "forbidden") {
                Core.store.writeJson(STORE, JSONObject().put("deviceId", deviceId).put("unsupported", true).put("at", System.currentTimeMillis()))
                return false
            }
            if (e.status == 409 || e.code == "conflict") {
                // Remembered: every process start would send it again, and only pairing again (a new device id) helps.
                Core.store.writeJson(STORE, JSONObject().put("deviceId", deviceId).put("conflict", true).put("at", System.currentTimeMillis()))
                throw keyConflict(e)
            }
            throw e
        }
        Core.store.writeJson(STORE, JSONObject().put("deviceId", deviceId).put("registered", true).put("publicKey", spki))
        return true
    }

    /**
     * @description Refuses at once when the server answered this device's key with a conflict (`conflictIn`): only
     * pairing again helps, so the person isn't asked for a fingerprint or PIN first.
     * @throws CompanionException `key-conflict`
     */
    fun refuseConflict() {
        val deviceId = Core.pairing()?.deviceId ?: return
        if (conflictIn(Core.store.readJson(STORE), deviceId)) throw keyConflict(null)
    }

    /** What the person reads when the registered key is gone (the screen lock was removed since). */
    const val KEY_LOST_WORDS = "The phone’s screen lock changed since the app was paired, so the server can’t be shown it’s you. Unpair the app (Settings → Vault and sync), then pair it again."

    /** @description The refusal for a key the server holds another of. */
    private fun keyConflict(cause: Throwable?) = CompanionException(
        "key-conflict",
        "The server knows another confirmation key for this phone. Unpair the app (Settings → Vault and sync), then pair it again.",
        cause,
    )

    /**
     * @description `ensureRegistered` with nobody waiting: right after pairing, and at app start. Never throws: a
     * phone offline now registers at the next start, or at its first identity check.
     */
    fun registerQuietly() {
        val deviceId = Core.pairing()?.deviceId ?: return
        if (!registrationDue(Core.store.readJson(STORE), deviceId, System.currentTimeMillis())) return
        try {
            ensureRegistered()
        } catch (e: Exception) {
            // REPORT: the next start (or the first check) tries again; a conflict is shown when the person makes a link.
            Log.w(TAG, "[oxidian-companion] registering the step-up key didn't work now", e)
        }
    }
}
