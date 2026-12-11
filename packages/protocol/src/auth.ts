import { fromBase64 } from './encoding';

/** The exact bytes a device signs to get a session. Both ends build it here, so they can't disagree. */
export function sessionChallenge(vault: string, device: string, at: number): Uint8Array {
	return new TextEncoder().encode(`oxidian/session/v1/${vault}/${device}/${at}`);
}

export async function verifyEd25519(publicKeyB64: string, message: Uint8Array, signatureB64: string): Promise<boolean> {
	try {
		const key = await crypto.subtle.importKey('raw', fromBase64(publicKeyB64) as BufferSource, { name: 'Ed25519' }, false, ['verify']);
		return await crypto.subtle.verify({ name: 'Ed25519' }, key, fromBase64(signatureB64) as BufferSource, message as BufferSource);
	} catch {
		return false;
	}
}
