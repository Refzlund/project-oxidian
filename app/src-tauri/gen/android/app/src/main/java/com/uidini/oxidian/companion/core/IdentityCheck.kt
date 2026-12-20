package com.uidini.oxidian.companion.core

import android.app.KeyguardManager
import android.app.admin.DevicePolicyManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.provider.Settings
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.UserNotAuthenticatedException
import android.util.Log
import androidx.annotation.RequiresApi
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import org.json.JSONObject
import java.io.IOException
import java.security.GeneralSecurityException
import java.security.ProviderException
import java.security.Signature

/*
	──────────────────────────────
	   "Is it you?": the phone's own lock
	──────────────────────────────
	Before the app does something that hands out the vault (installing it on this phone; making join links), the
	person proves it is them with the phone's own lock: a strong biometric or the PIN, pattern or password. For an
	invite the check also SIGNS it with the step-up key (StepUpKey.kt), so the server sees the check happened.

	→ KEY: Android 11+ asks with BiometricPrompt, BIOMETRIC_STRONG | DEVICE_CREDENTIAL, unlocking the step-up key's
	  signature through its CryptoObject; that pair isn't supported below 11, so there KeyguardManager's own confirm
	  screen asks (the caller starts `keyguardIntent`, then calls `confirmed`), and the key signs for 30 s after it.
	→ KEY: with DEVICE_CREDENTIAL the prompt has no negative button (the system draws "Use PIN" itself; setting one
	  throws).
	→ KEY: no screen lock, no install: the screen says so and offers the system's screen-lock settings (`lockSettings`).
	→ KEY: a key that died (the screen lock was removed: invalidated, or gone, `StepUpKey.keyState`) is deleted at once (`StepUpKey.forget`): the check says to pair
	  again, and the new pairing registers a fresh one.
	→ KEY: a pass (with its signature) is remembered for `PASS_MS`, in this process only, and is used up by the action
	  it was for (`takePass`), so the native side never trusts the webview's word that a check happened.
*/
object IdentityCheck {
    private const val TAG = "OxidianCompanion"

    /** How long a passed check stays good for the action it was asked for (the server takes `at` within 2 minutes). */
    private const val PASS_MS = 60_000L

    /** How a check ended. */
    enum class Outcome(
        /** The word the contract uses. */
        val word: String,
    ) {
        PASSED("passed"),

        /** The person backed out, or the prompt was closed. */
        CANCELLED("cancelled"),

        /** The phone has no screen lock to check with. */
        NO_LOCK("no-lock"),

        /** The step-up key stopped working (the screen lock was removed since): the app must be paired again. */
        KEY_LOST("key-lost"),

        /** Locked out (too many tries) or an error the prompt couldn't get past. */
        FAILED("failed"),
    }

    /** What a check is for: an invite of a kind (signed with the step-up key), or nothing to sign. */
    data class Purpose(
        /** The invite's kind (`device`, `person`, `widget`); null for a check that signs nothing. */
        val kind: String?,
        /** The pairing's vault and device, which the signed message names. */
        val vault: String,
        val device: String,
    )

    /** A passed check: when, for what, and the invite's `stepUp` it signed. */
    private class Pass(val at: Long, val kind: String?, val stepUp: JSONObject?)

    @Volatile
    private var pass: Pass? = null

    /** @description Whether the phone has a screen lock (a PIN, pattern or password; a biometric needs one too). */
    fun hasLock(context: Context): Boolean = context.getSystemService(KeyguardManager::class.java)?.isDeviceSecure == true

    /**
     * @description Uses up a recent pass for an invite of `kind`.
     * @returns its `stepUp` (`{at, signature}`); null when no check for that kind passed within `PASS_MS`
     */
    fun takePass(kind: String): JSONObject? {
        val last = pass
        pass = null
        return last?.takeIf { it.kind == kind && System.currentTimeMillis() - it.at < PASS_MS }?.stepUp
    }

    /**
     * @description The signer for a check, ready for the prompt's CryptoObject; null when the check signs nothing, or
     * the key needs the lock first (a key made below Android 11: it signs after the check, `confirmed`).
     * @throws KeyPermanentlyInvalidatedException when the key stopped working; StepUpKeyLost when it is gone
     */
    private fun signerBefore(purpose: Purpose): Signature? {
        if (purpose.kind == null) return null
        return try {
            StepUpKey.signer()
        } catch (e: UserNotAuthenticatedException) {
            // RECOVER: a key that signs for a while after the lock (made below Android 11): signed after the check.
            null
        }
    }

    /**
     * @description Signs and records a passed check.
     * @param signer - the signer the prompt unlocked, or null to make one now (unlocked by the check just passed)
     * @returns the outcome: PASSED, or KEY_LOST / FAILED when the key wouldn't sign
     */
    private fun record(purpose: Purpose, signer: Signature?): Outcome {
        val kind = purpose.kind
        if (kind == null) {
            pass = Pass(System.currentTimeMillis(), null, null)
            return Outcome.PASSED
        }
        return withKey {
            val at = System.currentTimeMillis()
            val stepUp = StepUpKey.sign(signer ?: StepUpKey.signer(), stepUpMessage(purpose.vault, purpose.device, kind, at), at)
            pass = Pass(at, kind, stepUp)
            Outcome.PASSED
        }
    }

    /**
     * @description Runs a step with the step-up key, turning every way the Keystore can fail into an outcome (never a
     * crash: the prompt's part runs on the main thread).
     * @returns the step's outcome; KEY_LOST when the key died (it is deleted: pair again); FAILED for any other failure
     */
    private inline fun withKey(step: () -> Outcome): Outcome = try {
        step()
    } catch (e: KeyPermanentlyInvalidatedException) {
        Log.e(TAG, "[oxidian-companion] the step-up key stopped working; deleting it", e)
        // The server keeps the old public key, so only pairing again helps; a dead key would fail that new pairing too.
        StepUpKey.forget()
        Outcome.KEY_LOST
    } catch (e: StepUpKeyLost) {
        // `StepUpKey` already deleted what was left (the key was gone, or another one stood in its place).
        Log.e(TAG, "[oxidian-companion] the registered step-up key is gone", e)
        Outcome.KEY_LOST
    } catch (e: GeneralSecurityException) {
        // REPORT: the screen says the check failed; the log keeps why (KeyStoreException, a key that can't be made
        // without a lock: InvalidAlgorithmParameterException, …).
        Log.e(TAG, "[oxidian-companion] the step-up key failed", e)
        Outcome.FAILED
    } catch (e: ProviderException) {
        // REPORT: as above; the Keystore's own failures (key generation, a keystore daemon error) are unchecked.
        Log.e(TAG, "[oxidian-companion] the step-up key failed", e)
        Outcome.FAILED
    } catch (e: IOException) {
        // REPORT: as above (`KeyStore.load`).
        Log.e(TAG, "[oxidian-companion] the step-up key failed", e)
        Outcome.FAILED
    }

    /**
     * @description Asks with BiometricPrompt (Android 11+), signing for `purpose` with the step-up key unlocked by it.
     * Call on the main thread; `done` runs there once.
     * @param title - what the check is for, in the person's words ("Install your vault")
     */
    @RequiresApi(30)
    fun prompt(activity: FragmentActivity, title: String, purpose: Purpose, done: (Outcome) -> Unit) {
        var made: Signature? = null
        val ready = withKey {
            made = signerBefore(purpose)
            Outcome.PASSED
        }
        if (ready != Outcome.PASSED) return done(ready)
        val signer = made
        val callback = object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                done(record(purpose, result.cryptoObject?.signature ?: signer))
            }

            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                done(
                    when (errorCode) {
                        BiometricPrompt.ERROR_NO_DEVICE_CREDENTIAL -> Outcome.NO_LOCK
                        BiometricPrompt.ERROR_USER_CANCELED, BiometricPrompt.ERROR_CANCELED, BiometricPrompt.ERROR_NEGATIVE_BUTTON -> Outcome.CANCELLED
                        else -> Outcome.FAILED
                    },
                )
            }
            // onAuthenticationFailed (a finger not recognised) is left out: the prompt stays up and asks again.
        }
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle(title)
            .setSubtitle("Confirm it’s you")
            .setAllowedAuthenticators(BIOMETRIC_STRONG or DEVICE_CREDENTIAL)
            .build()
        val prompt = BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), callback)
        if (signer != null) prompt.authenticate(info, BiometricPrompt.CryptoObject(signer)) else prompt.authenticate(info)
    }

    /**
     * @description The confirm screen for the screen lock (below Android 11); the caller starts it for a result and
     * calls `confirmed` on RESULT_OK. Null when the phone has no lock.
     */
    @Suppress("DEPRECATION")
    fun keyguardIntent(context: Context, title: String): Intent? =
        context.getSystemService(KeyguardManager::class.java)?.createConfirmDeviceCredentialIntent(title, "Confirm it’s you")

    /** @description The lock's confirm screen was passed (below Android 11): signs for `purpose` now, while the key allows. */
    fun confirmed(purpose: Purpose): Outcome = record(purpose, null)

    /**
     * @description The system's screens to set a screen lock, to try in order: the screen-lock setup itself, then the
     * security settings (a phone whose maker removed the first).
     */
    val lockSettings: List<Intent> get() = listOf(Intent(DevicePolicyManager.ACTION_SET_NEW_PASSWORD), Intent(Settings.ACTION_SECURITY_SETTINGS))
}
