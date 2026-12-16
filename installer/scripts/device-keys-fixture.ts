/*
	──────────────────────────────
	  The shared device-key fixture
	──────────────────────────────
	Writes installer/tests/fixtures/device-keys.json: one Ed25519 seed and what the plugin makes of it — the stored
	keys exactly as keys.ts's @noble/curves path builds them (`publicKey`, the JWK) and the session signature over
	`sessionChallenge` — so setup's Rust (src/device_keys.rs) and the plugin's TypeScript assert the same bytes.

	Run from the repository root, after `bun install`: `bun installer/scripts/device-keys-fixture.ts`. It refuses
	to write unless WebCrypto's own Ed25519 (what Obsidian on a new Electron uses, through `keysFrom`) signs the
	same challenge to the same signature, so the JWK is one WebCrypto imports.

	→ NOTE: Ed25519 signatures are deterministic (RFC 8032), so the fixture never changes for the same seed.
*/
import { ed25519 } from '../../packages/sync-client/node_modules/@noble/curves/ed25519.js';
import { sessionChallenge, toBase64, toBase64Url, verifyEd25519 } from '../../packages/protocol/src/index';
import { keysFrom, type StoredKeys } from '../../packages/sync-client/src/keys';

const seed = Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 3) & 0xff);
const pub = ed25519.getPublicKey(seed);
// keys.ts `generateKeys`, the @noble/curves branch, field for field.
const stored: StoredKeys = {
	publicKey: toBase64(pub),
	privateKey: { kty: 'OKP', crv: 'Ed25519', d: toBase64Url(seed), x: toBase64Url(pub), ext: true, key_ops: ['sign'] }
};
const challenge = { vault: 'family-vault', device: 'dQw4w9WgXcQ_device', at: 1765584000123 };
const message = sessionChallenge(challenge.vault, challenge.device, challenge.at);
const signature = toBase64(ed25519.sign(message, seed));

const webCrypto = await keysFrom(stored).sign(message);
if (webCrypto !== signature) throw new Error(`WebCrypto signed ${webCrypto}, noble ${signature}`);
if (!(await verifyEd25519(stored.publicKey, message, signature))) throw new Error("the server's check refuses the signature");

const fixture = {
	seedHex: Buffer.from(seed).toString('hex'),
	publicKey: stored.publicKey,
	privateKey: stored.privateKey,
	/** `JSON.stringify(stored.privateKey)`: the JWK's exact text inside the pairing. */
	privateKeyJson: JSON.stringify(stored.privateKey),
	challenge: { ...challenge, text: new TextDecoder().decode(message) },
	signature
};
await Bun.write(new URL('../tests/fixtures/device-keys.json', import.meta.url), JSON.stringify(fixture, null, '\t') + '\n');
console.log('wrote installer/tests/fixtures/device-keys.json');
