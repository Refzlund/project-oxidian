package com.uidini.oxidian.companion.core

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONObject

/**
 * Keeps the device's Ed25519 seed (and other small secrets: `seal`) on disk encrypted with an AES key that never leaves Android's Keystore.
 *
 * → WHY not keep the Ed25519 key in the Keystore itself: the Keystore only has Ed25519 from API 33 on some
 *   phones, and the server needs a raw 32-byte key. Wrapping the seed gives the same protection against
 *   reading the app's files (a backup, a rooted copy) on every supported version.
 * → GOTCHA: the wrapping key is excluded from backups by construction (Keystore keys are never backed
 *   up), so a restored backup can't decrypt the seed: the phone must pair again, which is correct.
 */
class KeyVault(private val store: Store) {
    private val alias = "oxidian-companion-device-key-wrap"

    /** @description The wrapping key, created on first use. */
    private fun wrappingKey(): SecretKey {
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (keyStore.getKey(alias, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return generator.generateKey()
    }

    /**
     * @description Stores a new device key, replacing any old one.
     * @param key - the key made for this pairing
     */
    fun save(key: DeviceKey) {
        val seed = key.seedBytes()
        val sealed = seal(seed)
        seed.fill(0)
        store.writeJson(Store.KEY, sealed)
    }

    /**
     * @description The stored device key, or null when there is none (never paired, or forgotten).
     * @throws java.security.GeneralSecurityException when the stored key can't be decrypted (a restored
     *   backup on another phone): the caller treats the phone as unpaired.
     */
    fun load(): DeviceKey? {
        val json = store.readJson(Store.KEY) ?: return null
        return DeviceKey(open(json))
    }

    /**
     * @description Encrypts a small secret (the device key's seed, a kept join code) with the wrapping key.
     * @param secret - the bytes to seal; the caller clears its own copy
     * @returns `{iv, data}`, base64, for a local file
     */
    fun seal(secret: ByteArray): JSONObject {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, wrappingKey())
        val sealed = cipher.doFinal(secret)
        val enc = Base64.getEncoder()
        return JSONObject().put("iv", enc.encodeToString(cipher.iv)).put("data", enc.encodeToString(sealed))
    }

    /**
     * @description Decrypts what `seal` made.
     * @throws java.security.GeneralSecurityException when it can't be decrypted (a restored backup on another phone)
     * @throws org.json.JSONException when `sealed` isn't `{iv, data}`
     */
    fun open(sealed: JSONObject): ByteArray {
        val dec = Base64.getDecoder()
        val iv = dec.decode(sealed.getString("iv"))
        val data = dec.decode(sealed.getString("data"))
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, wrappingKey(), GCMParameterSpec(128, iv))
        return cipher.doFinal(data)
    }

    /** @description Forgets the device key (unpairing). */
    fun delete() {
        store.delete(Store.KEY)
    }
}
