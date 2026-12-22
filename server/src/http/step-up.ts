import { fromBase64, toBase64Url, utf8, type InviteKind } from '@oxidian/protocol';

/*
	──────────────────────────────
	      Step-up signatures
	──────────────────────────────
	A phone's (widget key's) proof that its person just passed the phone's identity check: a signature by a second
	key, an Android Keystore EC P-256 key that can only sign right after that check, registered once
	(`POST device/step-up-key`). Every join link the phone makes carries one (`InviteRequest.stepUp`). Checked here,
	in the Worker, as session signatures are: a vault call is synchronous and WebCrypto isn't, so the vault is told
	only whether it passed (phone-links.ts `checkPhoneInvite`).

	→ KEY: the signature is raw r||s (64 bytes, IEEE P1363), which WebCrypto verifies as it is, NOT the DER that
	  Android's Signature("SHA256withECDSA") returns: the phone app converts it (agreed with the app, 2026-12-20).
	→ NOTE: a signature checked here could be sent again within its window. The vault stops that: each phone's
	  step-up `at` must be newer than the last it accepted (phone-links.ts `checkPhoneInvite`), so one works once.
*/

/** How far a step-up's `at` may be from the server's clock, either way. */
export const STEP_UP_WINDOW_MS = 2 * 60_000;

/**
 * The first 27 bytes of every EC P-256 public key as SPKI DER with its point uncompressed: the outer SEQUENCE, the
 * algorithm (id-ecPublicKey, prime256v1), the BIT STRING's header and the point's 0x04. The 64 bytes after are the
 * point's x and y.
 */
const P256_SPKI_HEAD = [
	0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03,
	0x42, 0x00, 0x04
];
const P256_SPKI_LENGTH = P256_SPKI_HEAD.length + 64;
const ECDSA_P256 = { name: 'ECDSA', namedCurve: 'P-256' } as const;

/**
 * @description The bytes a step-up signs: `oxidian/step-up/v1/<vault>/<device>/<kind>/<at>` as UTF-8, `at` in
 *   whole ms as decimal digits. Naming the vault, the device and the invite's kind keeps a signature from being
 *   used for another of them.
 * @param vault - the vault's id, as in the route
 * @param device - the signing phone's device id
 * @param kind - the invite's kind
 * @param at - when the phone signed, ms since the epoch
 */
export function stepUpChallenge(vault: string, device: string, kind: InviteKind, at: number): Uint8Array {
	return utf8.encode(`oxidian/step-up/v1/${vault}/${device}/${kind}/${at}`);
}

/**
 * @description Checks a step-up key a phone registers and writes it the one way it is stored.
 * @param text - the request's `publicKey`, base64url (the request schema checked its letters)
 * @returns the key as base64url without padding; null unless it is an EC P-256 key in SPKI DER with its point
 *   uncompressed (91 bytes, as Android's `PublicKey.getEncoded()` gives it) and on the curve
 * @throws whatever WebCrypto throws besides a `DataError` (a key it can't read is a null answer, not an error)
 */
export async function stepUpPublicKey(text: string): Promise<string | null> {
	const bytes = fromBase64(text);
	// The one form is required, not whatever WebCrypto takes, so every platform the server runs on reads it alike.
	if (bytes.length !== P256_SPKI_LENGTH || P256_SPKI_HEAD.some((b, i) => bytes[i] !== b)) return null;
	try {
		// Only a point on the curve imports; checked now, so a stored key always imports when an invite is signed.
		await crypto.subtle.importKey('spki', bytes as BufferSource, ECDSA_P256, false, ['verify']);
	} catch (e) {
		// RECOVER: a point off the curve is the phone's mistake: the route answers `bad-request`.
		if (e instanceof DOMException && e.name === 'DataError') return null;
		throw e;
	}
	return toBase64Url(bytes);
}

/**
 * @description Whether a phone's invite carries a valid step-up: `at` within `STEP_UP_WINDOW_MS` of `now`, signed
 *   over `stepUpChallenge` by the phone's registered key.
 * @param publicKey - the caller's registered key (`stepUpPublicKey`'s answer), or null when it has none
 * @param vault - the vault's id, as in the route
 * @param device - the calling device, from its session
 * @param kind - the invite's kind, as the request asks for it
 * @param stepUp - the request's `InviteRequest.stepUp`
 * @param now - the server's clock, ms
 * @returns false for no key, a stale or future `at`, or a signature that isn't the key's over these values
 */
export async function stepUpPassed(
	publicKey: string | null,
	vault: string,
	device: string,
	kind: InviteKind,
	stepUp: { at: number; signature: string },
	now: number
): Promise<boolean> {
	if (!publicKey || Math.abs(now - stepUp.at) > STEP_UP_WINDOW_MS) return false;
	const signature = fromBase64(stepUp.signature);
	// A signature of any other length (a DER one, say) is refused here alike on every platform, rather than left to
	// whether that platform's WebCrypto answers false or throws.
	if (signature.length !== 64) return false;
	const key = await crypto.subtle.importKey('spki', fromBase64(publicKey) as BufferSource, ECDSA_P256, false, ['verify']);
	return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, signature as BufferSource, stepUpChallenge(vault, device, kind, stepUp.at) as BufferSource);
}
