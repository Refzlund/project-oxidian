import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { utf8, verifyEd25519 } from '@oxidian/protocol';
import { generateKeys, keysFrom, resetEd25519Probe } from './keys';

/**
 * Device keys on runtimes with and without WebCrypto's Ed25519 (Obsidian on an old Electron has none). The server
 * checks every signature with `verifyEd25519`, so that is the oracle here.
 */
const message = utf8.encode('session challenge');

/** Makes WebCrypto refuse Ed25519 the way Chromium before 137 does. */
function withoutNativeEd25519() {
	resetEd25519Probe();
	const refuse = (algorithm: unknown) => {
		const name = typeof algorithm === 'string' ? algorithm : (algorithm as { name?: string }).name;
		if (name === 'Ed25519') return Promise.reject(new DOMException("Algorithm: Unrecognized name", 'NotSupportedError'));
		return null;
	};
	const generate = crypto.subtle.generateKey.bind(crypto.subtle);
	const importKey = crypto.subtle.importKey.bind(crypto.subtle);
	const g = spyOn(crypto.subtle, 'generateKey').mockImplementation(((a: AlgorithmIdentifier, ...rest: unknown[]) =>
		refuse(a) ?? (generate as (...x: unknown[]) => unknown)(a, ...rest)) as typeof crypto.subtle.generateKey);
	const i = spyOn(crypto.subtle, 'importKey').mockImplementation(((f: string, k: unknown, a: AlgorithmIdentifier, ...rest: unknown[]) =>
		refuse(a) ?? (importKey as (...x: unknown[]) => unknown)(f, k, a, ...rest)) as typeof crypto.subtle.importKey);
	return () => {
		g.mockRestore();
		i.mockRestore();
		resetEd25519Probe();
	};
}

afterEach(() => resetEd25519Probe());

describe('device keys', () => {
	test('with WebCrypto Ed25519, keys sign what the server accepts', async () => {
		const stored = await generateKeys();
		const sig = await keysFrom(stored).sign(message);
		expect(await verifyEd25519(stored.publicKey, message, sig)).toBe(true);
	});

	test('without it (old Obsidian), keys still come out and sign what the server accepts', async () => {
		const restore = withoutNativeEd25519();
		try {
			const stored = await generateKeys();
			expect(stored.privateKey).toMatchObject({ kty: 'OKP', crv: 'Ed25519' });
			const sig = await keysFrom(stored).sign(message);
			restore();
			expect(await verifyEd25519(stored.publicKey, message, sig)).toBe(true);
		} finally {
			restore();
		}
	});

	test('a key made without WebCrypto works on a runtime that has it, and the other way round', async () => {
		const restore = withoutNativeEd25519();
		const fallbackMade = await generateKeys();
		restore();
		const nativeMade = await generateKeys();
		// Obsidian updated after joining: the fallback's JWK imports into WebCrypto.
		expect(await verifyEd25519(fallbackMade.publicKey, message, await keysFrom(fallbackMade).sign(message))).toBe(true);
		// A vault's settings copied to an old computer: WebCrypto's JWK signs through the fallback.
		const again = withoutNativeEd25519();
		try {
			const sig = await keysFrom(nativeMade).sign(message);
			again();
			expect(await verifyEd25519(nativeMade.publicKey, message, sig)).toBe(true);
		} finally {
			again();
		}
	});

	test('a failure that is not "unsupported" is not hidden by the fallback', async () => {
		resetEd25519Probe();
		const g = spyOn(crypto.subtle, 'generateKey').mockImplementation((() => Promise.reject(new Error('disk on fire'))) as typeof crypto.subtle.generateKey);
		try {
			await expect(generateKeys()).rejects.toThrow('disk on fire');
		} finally {
			g.mockRestore();
			resetEd25519Probe();
		}
	});
});
