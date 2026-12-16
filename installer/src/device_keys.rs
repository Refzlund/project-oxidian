/*
    ──────────────────────────────
           This computer's key
    ──────────────────────────────
    The Ed25519 key pair a device signs in with (packages/sync-client/src/keys.ts). Setup makes it, claims the
    invite with its public half, signs in with it, and stores both halves in Obsidian's localStorage exactly as
    the plugin keeps them (src/pairing.rs), so the plugin starts paired.

    → KEY: the stored shape is keys.ts's @noble/curves one, byte for byte: `publicKey` is the raw 32-byte public
      key in standard base64 with padding; the private key is the JWK `{"kty":"OKP","crv":"Ed25519","d":<seed,
      base64url, no padding>,"x":<public key, base64url>,"ext":true,"key_ops":["sign"]}`, which WebCrypto also
      imports (`keysFrom`). tests/fixtures/device-keys.json holds one seed and what the plugin makes of it
      (scripts/device-keys-fixture.ts); the tests below assert the same bytes.
    → KEY: the private key lives only in memory here, wiped when dropped (`ed25519-dalek`'s `zeroize`); the strings
      this file makes of it are `Zeroizing<String>`, and `Debug` prints "<redacted>".
    → NOTE: only setup's own copies are wiped: copies serde, the allocator or Windows make on the way are not.
*/

use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use ed25519_dalek::{Signer, SigningKey};
use zeroize::Zeroizing;

/** A device's Ed25519 key pair. */
pub struct DeviceKeys {
    /** The private key (its 32-byte seed); wiped on drop. */
    signing: SigningKey,
}

impl std::fmt::Debug for DeviceKeys {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "DeviceKeys(<redacted>)")
    }
}

impl DeviceKeys {
    /** @description A new key pair from the system's cryptographic random number generator. */
    pub fn generate() -> DeviceKeys {
        let seed = Zeroizing::new(crate::win::random_bytes::<32>());
        DeviceKeys::from_seed(&seed)
    }

    /**
     * @description The key pair a 32-byte seed makes (RFC 8032: the seed IS the private key).
     * @param seed - the private key; the caller wipes its own copy
     */
    pub fn from_seed(seed: &[u8; 32]) -> DeviceKeys {
        DeviceKeys { signing: SigningKey::from_bytes(seed) }
    }

    /**
     * @description The key pair a stored seed makes: the journal's `keys.seed` (base64url without padding, as the
     *   JWK's `d`).
     * @returns None when it isn't 32 bytes of base64url
     */
    pub fn from_seed_b64url(seed: &str) -> Option<DeviceKeys> {
        let bytes = Zeroizing::new(URL_SAFE_NO_PAD.decode(seed).ok()?);
        let seed: Zeroizing<[u8; 32]> = Zeroizing::new(bytes.as_slice().try_into().ok()?);
        Some(DeviceKeys::from_seed(&seed))
    }

    /** @description The seed as the JWK's `d` carries it (base64url, no padding): a secret. */
    pub fn seed_b64url(&self) -> Zeroizing<String> {
        let seed = Zeroizing::new(self.signing.to_bytes());
        Zeroizing::new(URL_SAFE_NO_PAD.encode(*seed))
    }

    /** @description The raw public key in standard base64 with padding: `StoredKeys.publicKey`, the claim's `publicKey`. */
    pub fn public_key(&self) -> String {
        STANDARD.encode(self.signing.verifying_key().to_bytes())
    }

    /**
     * @description The private key as the plugin stores it: keys.ts's JWK, as `JSON.stringify` writes it (these
     *   fields, in this order, no spaces).
     */
    pub fn jwk_json(&self) -> Zeroizing<String> {
        let x = URL_SAFE_NO_PAD.encode(self.signing.verifying_key().to_bytes());
        // Base64url and fixed words only: nothing here needs JSON escaping.
        Zeroizing::new(format!(r#"{{"kty":"OKP","crv":"Ed25519","d":"{}","x":"{x}","ext":true,"key_ops":["sign"]}}"#, self.seed_b64url().as_str()))
    }

    /** @description An Ed25519 signature of `message`, in standard base64 with padding (as keys.ts's `sign`). */
    pub fn sign(&self, message: &[u8]) -> String {
        STANDARD.encode(self.signing.sign(message).to_bytes())
    }

    /**
     * @description The signature a session request carries: over `oxidian/session/v1/<vault>/<device>/<at>`
     *   (packages/protocol/src/auth.ts `sessionChallenge`).
     * @param at - the time signed, in milliseconds since 1970, as the server's clock should read it
     */
    pub fn session_signature(&self, vault: &str, device: &str, at: u64) -> String {
        self.sign(session_challenge(vault, device, at).as_bytes())
    }
}

/** @description The exact text a device signs to get a session (auth.ts `sessionChallenge`). */
pub fn session_challenge(vault: &str, device: &str, at: u64) -> String {
    format!("oxidian/session/v1/{vault}/{device}/{at}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signature, Verifier, VerifyingKey};

    /** @description Decodes hex, for test vectors. */
    fn hex(text: &str) -> Vec<u8> {
        (0..text.len()).step_by(2).map(|i| u8::from_str_radix(&text[i..i + 2], 16).unwrap()).collect()
    }

    #[test]
    fn rfc_8032_test_1() {
        // RFC 8032 section 7.1, TEST 1: the empty message.
        let seed: [u8; 32] = hex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60").try_into().unwrap();
        let keys = DeviceKeys::from_seed(&seed);
        assert_eq!(STANDARD.decode(keys.public_key()).unwrap(), hex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a"));
        let signature = STANDARD.decode(keys.sign(b"")).unwrap();
        assert_eq!(
            signature,
            hex("e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b")
        );
    }

    /**
     * The plugin's own keys for one seed (tests/fixtures/device-keys.json, written by
     * scripts/device-keys-fixture.ts from keys.ts's code with @noble/curves, and checked there against WebCrypto's
     * `keysFrom`). Kills: a padded or non-url `d`/`x`, a missing `=` on `publicKey`, the JWK's fields reordered or
     * spaced, the challenge's words or separators changed, and a signature in base64url.
     */
    #[test]
    fn the_keys_are_the_plugins_byte_for_byte() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!("../tests/fixtures/device-keys.json")).unwrap();
        let text = |key: &str| fixture[key].as_str().unwrap().to_string();
        let seed: [u8; 32] = hex(&text("seedHex")).try_into().unwrap();
        let keys = DeviceKeys::from_seed(&seed);

        assert_eq!(keys.public_key(), text("publicKey"));
        assert_eq!(keys.jwk_json().as_str(), text("privateKeyJson"));
        assert_eq!(serde_json::from_str::<serde_json::Value>(&keys.jwk_json()).unwrap(), fixture["privateKey"]);

        let challenge = &fixture["challenge"];
        let (vault, device, at) = (challenge["vault"].as_str().unwrap(), challenge["device"].as_str().unwrap(), challenge["at"].as_u64().unwrap());
        assert_eq!(session_challenge(vault, device, at), challenge["text"].as_str().unwrap());
        assert_eq!(keys.session_signature(vault, device, at), text("signature"));

        // The server's check, done here with dalek's own verifier.
        let public = VerifyingKey::from_bytes(&STANDARD.decode(keys.public_key()).unwrap().try_into().unwrap()).unwrap();
        let signature = Signature::from_slice(&STANDARD.decode(text("signature")).unwrap()).unwrap();
        assert!(public.verify(session_challenge(vault, device, at).as_bytes(), &signature).is_ok());
    }

    #[test]
    fn the_stored_seed_makes_the_same_keys_and_nothing_else_does() {
        let keys = DeviceKeys::generate();
        let again = DeviceKeys::from_seed_b64url(&keys.seed_b64url()).unwrap();
        assert_eq!(again.public_key(), keys.public_key());
        assert_eq!(again.jwk_json().as_str(), keys.jwk_json().as_str());
        assert_ne!(DeviceKeys::generate().public_key(), keys.public_key(), "a new seed each time");
        for bad in ["", "AAAA", "not base64!", &format!("{}AA", keys.seed_b64url().as_str())] {
            assert!(DeviceKeys::from_seed_b64url(bad).is_none(), "{bad:?}");
        }
    }

    #[test]
    fn debug_never_prints_the_key() {
        let keys = DeviceKeys::from_seed(&[7; 32]);
        let printed = format!("{keys:?}");
        assert_eq!(printed, "DeviceKeys(<redacted>)");
        assert!(!printed.contains(keys.seed_b64url().as_str()));
    }
}
