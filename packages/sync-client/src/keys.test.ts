import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { fromBase64, sessionChallenge, utf8, verifyEd25519 } from '@oxidian/protocol';
import { generateKeys, keysFrom, keysFromSeed, resetEd25519Probe } from './keys';

/**
 * Device keys on runtimes with and without WebCrypto's Ed25519 (Obsidian on an old Electron has none). The server
 * checks every signature with `verifyEd25519`, so that is the oracle here.
 */
const message = utf8.encode('session challenge');

/**
 * @description Makes WebCrypto refuse Ed25519 the way Chromium before 137 does, until the returned function is called.
 * @param refusal - the error the runtime throws (Chromium's by default)
 * @returns a function that undoes the refusal and forgets the probe's answer
 */
function withoutNativeEd25519(refusal: () => Error = () => new DOMException('Algorithm: Unrecognized name', 'NotSupportedError')) {
	resetEd25519Probe();
	const refuse = (algorithm: unknown) => {
		const name = typeof algorithm === 'string' ? algorithm : (algorithm as { name?: string }).name;
		if (name === 'Ed25519') return Promise.reject(refusal());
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

/**
 * @description Signs `message` with `stored`'s keys and reports whether WebCrypto did the signing, so a test can
 *   tell which path ran (both produce signatures the server accepts, so verifying alone can't).
 */
async function signWatched(stored: Awaited<ReturnType<typeof generateKeys>>) {
	const sign = spyOn(crypto.subtle, 'sign');
	try {
		const sig = await keysFrom(stored).sign(message);
		return { sig, native: sign.mock.calls.length > 0 };
	} finally {
		sign.mockRestore();
	}
}

afterEach(() => resetEd25519Probe());

describe('device keys', () => {
	test('with WebCrypto Ed25519, WebCrypto signs, and the server accepts it', async () => {
		const stored = await generateKeys();
		const { sig, native } = await signWatched(stored);
		expect(native).toBe(true);
		expect(await verifyEd25519(stored.publicKey, message, sig)).toBe(true);
	});

	test('without it (old Obsidian), keys still come out and sign what the server accepts', async () => {
		const restore = withoutNativeEd25519();
		try {
			const stored = await generateKeys();
			expect(stored.privateKey).toMatchObject({ kty: 'OKP', crv: 'Ed25519' });
			// Bun ignores a JWK's `x` on import, so nothing else would notice a wrong one; Chromium may check it.
			expect(fromBase64(stored.privateKey.x!)).toEqual(fromBase64(stored.publicKey));
			const { sig, native } = await signWatched(stored);
			expect(native).toBe(false);
			restore();
			expect(await verifyEd25519(stored.publicKey, message, sig)).toBe(true);
		} finally {
			restore();
		}
	});

	test('a key made without WebCrypto works on a runtime that has it, and the other way round', async () => {
		const restore = withoutNativeEd25519();
		let fallbackMade: Awaited<ReturnType<typeof generateKeys>>;
		try {
			fallbackMade = await generateKeys();
		} finally {
			restore();
		}
		const nativeMade = await generateKeys();
		// Obsidian reinstalled with a newer installer after joining: the fallback's JWK imports into WebCrypto.
		const updated = await signWatched(fallbackMade);
		expect(updated.native).toBe(true);
		expect(await verifyEd25519(fallbackMade.publicKey, message, updated.sig)).toBe(true);
		// A profile reinstalled with an older installer: WebCrypto's JWK signs through the fallback.
		const again = withoutNativeEd25519();
		try {
			const { sig, native } = await signWatched(nativeMade);
			expect(native).toBe(false);
			again();
			expect(await verifyEd25519(nativeMade.publicKey, message, sig)).toBe(true);
		} finally {
			again();
		}
	});

	// Each half of the "unsupported" check on its own: the error's name, or only its message.
	const refusals: [string, () => Error][] = [
		['named NotSupportedError, with an unfamiliar message', () => new DOMException('Ed25519 is unavailable', 'NotSupportedError')],
		['a plain error that says so only in its message', () => new Error('Algorithm: Unrecognized name')]
	];
	for (const [what, refusal] of refusals)
		test(`a refusal ${what} also falls back`, async () => {
			const restore = withoutNativeEd25519(refusal);
			try {
				const stored = await generateKeys();
				expect((await signWatched(stored)).native).toBe(false);
			} finally {
				restore();
			}
		});

	test('a failure that is not "unsupported" is not hidden by the fallback, and the next call asks again', async () => {
		resetEd25519Probe();
		const g = spyOn(crypto.subtle, 'generateKey').mockImplementation((() => Promise.reject(new Error('disk on fire'))) as typeof crypto.subtle.generateKey);
		try {
			await expect(generateKeys()).rejects.toThrow('disk on fire');
		} finally {
			g.mockRestore();
		}
		// No reset here: the failed probe must not be remembered, so WebCrypto is asked (and answers) again.
		const stored = await generateKeys();
		expect((await signWatched(stored)).native).toBe(true);
	});
});

/**
 * The key fixture the Windows setup program's tests assert too (`installer/tests/fixtures/device-keys.json`, made
 * with these keys): a seed, the stored keys it makes, and a session signature. Setup signs in and stores the pairing
 * with its own Ed25519 code, so these bytes are where the two must agree.
 * → NOTE: a copy, until the installer's file is on the same branch; the test below then holds the two equal.
 */
const FIXTURE = 'device-keys.fixture.json';
const fixture = (await Bun.file(new URL(FIXTURE, import.meta.url)).json()) as {
	seedHex: string;
	publicKey: string;
	privateKey: JsonWebKey;
	privateKeyJson: string;
	challenge: { vault: string; device: string; at: number; text: string };
	signature: string;
};

describe("the setup program's key fixture", () => {
	const seed = Uint8Array.from(fixture.seedHex.match(/../g)!.map((h) => parseInt(h, 16)));
	const stored = { publicKey: fixture.publicKey, privateKey: fixture.privateKey };
	const { vault, device, at, text } = fixture.challenge;

	test('the seed makes exactly the stored keys, the JWK in the same field order', () => {
		const made = keysFromSeed(seed);
		expect(made.publicKey).toBe(fixture.publicKey);
		expect(JSON.stringify(made.privateKey)).toBe(fixture.privateKeyJson);
		expect(JSON.stringify(fixture.privateKey)).toBe(fixture.privateKeyJson);
	});

	test('the session signature is the one the setup program makes, through WebCrypto and without it', async () => {
		expect(new TextDecoder().decode(sessionChallenge(vault, device, at))).toBe(text);
		expect(await keysFrom(stored).sign(sessionChallenge(vault, device, at))).toBe(fixture.signature);
		const restore = withoutNativeEd25519();
		try {
			expect(await keysFrom(stored).sign(sessionChallenge(vault, device, at))).toBe(fixture.signature);
		} finally {
			restore();
		}
		expect(await verifyEd25519(fixture.publicKey, sessionChallenge(vault, device, at), fixture.signature)).toBe(true);
	});

	test("the copy equals the installer's fixture, once that is on this branch", async () => {
		const installer = Bun.file(new URL('../../../installer/tests/fixtures/device-keys.json', import.meta.url));
		if (!(await installer.exists())) return;
		expect(await Bun.file(new URL(FIXTURE, import.meta.url)).json()).toEqual(await installer.json());
	});
});
