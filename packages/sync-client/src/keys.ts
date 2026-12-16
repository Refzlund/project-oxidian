/*
	──────────────────────────────
	        Device keys
	──────────────────────────────
	Each device signs in with its own Ed25519 key pair. The private key never leaves the device.

	→ GOTCHA: WebCrypto's Ed25519 is only on by default since Chromium 137 (mid-2025). Obsidian updates its own
	  app by itself but not its Electron runtime, so a computer that installed Obsidian before then can't make or
	  use these keys ("Algorithm: Unrecognized name"). There the keys come from @noble/curves instead: the same
	  algorithm and the same stored JWK, so the server can't tell them apart and a device can move between the two.
*/
import { ed25519 } from '@noble/curves/ed25519.js';
import { fromBase64, toBase64, toBase64Url } from '@oxidian/protocol';
import type { Keys } from './ports';

export interface StoredKeys {
	/** Raw public key, base64. */
	publicKey: string;
	/** The private key as an Ed25519 JWK (`kty: 'OKP'`, `crv: 'Ed25519'`, `d` the 32-byte seed, `x` the public key). */
	privateKey: JsonWebKey;
}

/** Whether this runtime's WebCrypto does Ed25519; asked once. */
let native: Promise<boolean> | null = null;

/**
 * @description Whether WebCrypto supports Ed25519 here. Only "not supported" counts as no: any other failure is a
 *   real error and propagates.
 */
function webCryptoEd25519(): Promise<boolean> {
	native ??= crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']).then(
		() => true,
		(e: unknown) => {
			if (isUnsupported(e)) return false;
			native = null;
			throw e;
		}
	);
	return native;
}

/** @description Whether an error means "this runtime has no Ed25519" (old Chromium: NotSupportedError). */
function isUnsupported(e: unknown): boolean {
	return e instanceof Error && (e.name === 'NotSupportedError' || /unrecognized name|not supported/i.test(e.message));
}

/** A new Ed25519 key pair for this device. The private key never leaves the device. */
export async function generateKeys(): Promise<StoredKeys> {
	if (await webCryptoEd25519()) {
		const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
		const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
		return { publicKey: toBase64(raw), privateKey: await crypto.subtle.exportKey('jwk', pair.privateKey) };
	}
	return keysFromSeed(ed25519.utils.randomSecretKey());
}

/**
 * @description The stored form of the key pair a 32-byte Ed25519 seed makes, without WebCrypto: the JWK's fields in
 *   this order. The Windows setup program writes the same JSON for the pairing it stores (its tests and
 *   `keys.test.ts` share `device-keys.fixture.json`).
 * @param seed - the private key's 32 bytes
 */
export function keysFromSeed(seed: Uint8Array): StoredKeys {
	const pub = ed25519.getPublicKey(seed);
	return {
		publicKey: toBase64(pub),
		privateKey: { kty: 'OKP', crv: 'Ed25519', d: toBase64Url(seed), x: toBase64Url(pub), ext: true, key_ops: ['sign'] }
	};
}

/**
 * @description Signs with stored keys, through WebCrypto where the runtime has Ed25519 and @noble/curves where it
 *   doesn't; either way the signature is the same Ed25519 one.
 */
export function keysFrom(stored: StoredKeys): Keys {
	let key: Promise<CryptoKey> | null = null;
	return {
		publicKey: async () => stored.publicKey,
		async sign(message) {
			if (!(await webCryptoEd25519())) {
				if (!stored.privateKey.d) throw new Error('This device key has no private part to sign with.');
				return toBase64(ed25519.sign(message, fromBase64(stored.privateKey.d)));
			}
			key ??= crypto.subtle.importKey('jwk', stored.privateKey, { name: 'Ed25519' }, false, ['sign']);
			const sig = await crypto.subtle.sign({ name: 'Ed25519' }, await key, message as Uint8Array<ArrayBuffer>);
			return toBase64(new Uint8Array(sig));
		}
	};
}

export const publicKeyBytes = (stored: StoredKeys) => fromBase64(stored.publicKey);

/** For tests: forget whether WebCrypto has Ed25519, so the next call asks again. */
export function resetEd25519Probe(): void {
	native = null;
}
