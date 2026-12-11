import { fromBase64, toBase64 } from '@oxidian/protocol';
import type { Keys } from './ports';

export interface StoredKeys {
	publicKey: string;
	privateKey: JsonWebKey;
}

/** A new Ed25519 key pair for this device. The private key never leaves the device. */
export async function generateKeys(): Promise<StoredKeys> {
	const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
	const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
	return { publicKey: toBase64(raw), privateKey: await crypto.subtle.exportKey('jwk', pair.privateKey) };
}

export function keysFrom(stored: StoredKeys): Keys {
	let key: Promise<CryptoKey> | null = null;
	return {
		publicKey: async () => stored.publicKey,
		async sign(message) {
			key ??= crypto.subtle.importKey('jwk', stored.privateKey, { name: 'Ed25519' }, false, ['sign']);
			const sig = await crypto.subtle.sign({ name: 'Ed25519' }, await key, message as Uint8Array<ArrayBuffer>);
			return toBase64(new Uint8Array(sig));
		}
	};
}

export const publicKeyBytes = (stored: StoredKeys) => fromBase64(stored.publicKey);
