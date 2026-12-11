package com.uidini.oxidian.companion.core

import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer
import java.security.SecureRandom
import java.util.Base64

/*
	──────────────────────────────
	   The device key and sign-in
	──────────────────────────────
	The server knows this phone by an Ed25519 public key sent when pairing; each session is opened by
	signing `sessionChallenge`. This file is pure (no Android), so it is checked in JVM tests against
	bytes and a signature made by `packages/protocol` itself.
*/

/**
 * @description The exact bytes a device signs to open a session. A port of `sessionChallenge` in
 * `packages/protocol/src/auth.ts`; both ends must build the same bytes or sign-in fails.
 * @param vault - the vault id
 * @param device - this device's id, as `claim` returned it
 * @param at - the signing time, ms since epoch (the server allows 5 minutes of clock skew)
 */
fun sessionChallenge(vault: String, device: String, at: Long): ByteArray =
    "oxidian/session/v1/$vault/$device/$at".toByteArray(Charsets.UTF_8)

/** An Ed25519 key pair held as its 32-byte seed (the private key) and 32-byte raw public key. */
class DeviceKey(private val seed: ByteArray) {
    init {
        require(seed.size == 32) { "an Ed25519 seed is 32 bytes" }
    }

    private val private = Ed25519PrivateKeyParameters(seed, 0)

    /** The raw public key, base64 (standard alphabet, padded), as `claim` and the server's `verifyEd25519` take it. */
    val publicKeyBase64: String = Base64.getEncoder().encodeToString(private.generatePublicKey().encoded)

    /**
     * @description Signs a message (Ed25519 is deterministic: the same seed and message always give the same signature).
     * @param message - the bytes to sign, such as `sessionChallenge(...)`
     * @returns the 64-byte signature, base64
     */
    fun sign(message: ByteArray): String {
        val signer = Ed25519Signer()
        signer.init(true, private)
        signer.update(message, 0, message.size)
        return Base64.getEncoder().encodeToString(signer.generateSignature())
    }

    /** @description A copy of the seed, for storing it (encrypted) on disk. */
    fun seedBytes(): ByteArray = seed.copyOf()

    companion object {
        /** @description A new random key, for a new pairing. */
        fun generate(random: SecureRandom = SecureRandom()): DeviceKey = DeviceKey(ByteArray(32).also(random::nextBytes))
    }
}
