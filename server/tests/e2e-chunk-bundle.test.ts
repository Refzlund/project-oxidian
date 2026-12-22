import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { contentHash, sha256 } from '@oxidian/content';
import { LIMITS, type Principal } from '@oxidian/protocol';
import { Api, claimInvite, generateKeys, keysFrom, type DeviceInfo } from '@oxidian/sync-client';
import { readFrames } from './bundle-frames';
import { randomBytes, World, type TestDevice } from './harness';

/**
 * `POST chunks/bundle` (a full device) and `POST presync/<code>/chunks/bundle` (a phone with an unused device code of
 * its person's), through the real router and vault: frames in request order, absent for what the caller may not read
 * or the vault lacks, the 16 MiB cut, and the presync gate. The writer's own rules (reads open, a broken body) are
 * chunk-bundle.test.ts.
 */
let world: World;
let laptop: TestDevice;
let basia: TestDevice;
/** Arthur's phone and Basia's, each a widget key. */
let phone: { api: Api; info: DeviceInfo };
let basiaPhone: { api: Api; info: DeviceInfo };

const principal = (d: TestDevice): Principal => ({ vault: world.vault, person: d.info.personId, device: d.info.deviceId });
const core = () => world.server.core(world.vault);

/** Stores a file of these chunks as `d`'s, as an upload would: each chunk in the store, then the commit. */
async function put(d: TestDevice, path: string, chunks: Uint8Array[]): Promise<string[]> {
	const refs = [];
	for (const bytes of chunks) {
		const hash = await sha256(bytes);
		world.server.blobs.set(`${world.vault}/${hash}`, bytes);
		core().chunkPresent(principal(d), hash, bytes.length);
		refs.push({ hash, size: bytes.length });
	}
	const size = refs.reduce((n, r) => n + r.size, 0);
	const [result] = core().commit(principal(d), [{ op: 'put', path, base: null, hash: await contentHash(refs), size, mtime: 1, chunks: refs }]);
	expect(result.ok).toBe(true);
	return refs.map((r) => r.hash);
}

/** A bundle as `who` asks for it: the status, and the frames when it answered. */
async function bundle(who: { api: Api; info: DeviceInfo }, route: string, hashes: unknown) {
	const token = await (who.api as unknown as { session(): Promise<string> }).session();
	const res = await fetch(`${world.server.url}/api/vaults/${world.vault}/${route}`, {
		method: 'POST',
		headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
		body: JSON.stringify({ hashes })
	});
	const bytes = new Uint8Array(await res.arrayBuffer());
	return { status: res.status, type: res.headers.get('content-type'), frames: res.status === 200 ? readFrames(bytes) : [], text: res.status === 200 ? '' : new TextDecoder().decode(bytes) };
}

const asDevice = (d: TestDevice) => ({ api: d.engine.api, info: d.info });
const pair = async (code: string, name: string) => {
	const keys = keysFrom(await generateKeys());
	const info = await claimInvite(fetch, world.server.url, world.vault, { code, deviceName: name }, keys);
	return { api: new Api(fetch, info, keys, Date.now), info };
};

const A = randomBytes(3000, 1);
const B = randomBytes(5000, 2);
const SECRET = randomBytes(4000, 3);
let a = '';
let b = '';
let secret = '';
const unknown = 'f'.repeat(64);

beforeAll(async () => {
	// No engine runs: files are stored straight through the vault, so nothing downloads what the tests store.
	world = new World();
	laptop = await world.setup('Arthur');
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	phone = await pair(await laptop.engine.api.invite('widget'), "Arthur's phone");
	basiaPhone = await pair(await basia.engine.api.invite('widget'), "Basia's phone");
	[a] = await put(laptop, 'Pics/a.png', [A]);
	[b] = await put(laptop, 'Pics/b.png', [B]);
	[secret] = await put(laptop, 'Secret/s.png', [SECRET]);
	await laptop.engine.api.setRules([{ id: 's', filter: 'file.inFolder("Secret")', who: [basia.info.personId], level: 'hidden' }]);
	world.server.advance(LIMITS.holdMs + 1000);
});
afterAll(() => world.stop());

describe('a full device', () => {
	test('one frame per hash in request order: bytes for each it may read, absent for one the vault lacks, a repeat answered again', async () => {
		const answer = await bundle(asDevice(laptop), 'chunks/bundle', [a, unknown, b, a]);
		expect([answer.status, answer.type]).toEqual([200, 'application/octet-stream']);
		expect(answer.frames.map((f) => [f.hash, f.present])).toEqual([
			[a, true],
			[unknown, false],
			[b, true],
			[a, true]
		]);
		expect(answer.frames.map((f) => f.bytes)).toEqual([A, new Uint8Array(0), B, A]);
	});

	test("what the caller may not read is absent: Basia's answer leaves out the chunk hidden from her", async () => {
		const hers = await bundle(asDevice(basia), 'chunks/bundle', [a, secret, b]);
		expect(hers.frames.map((f) => [f.present, f.bytes.length])).toEqual([
			[true, A.length],
			[false, 0],
			[true, B.length]
		]);
		expect((await bundle(asDevice(laptop), 'chunks/bundle', [secret])).frames[0].bytes).toEqual(SECRET);
	});

	test('a phone may not use it, and a request outside 1 to 32 well-formed hashes is refused', async () => {
		expect((await bundle(phone, 'chunks/bundle', [a])).status).toBe(403);
		expect((await bundle(asDevice(laptop), 'chunks/bundle', [])).status).toBe(400);
		expect((await bundle(asDevice(laptop), 'chunks/bundle', Array(LIMITS.chunkBundleMax + 1).fill(a))).status).toBe(400);
		expect((await bundle(asDevice(laptop), 'chunks/bundle', Array(LIMITS.chunkBundleMax).fill(a))).frames).toHaveLength(LIMITS.chunkBundleMax);
		expect((await bundle(asDevice(laptop), 'chunks/bundle', ['A'.repeat(64)])).status).toBe(400);
	});

	test('an answer carries at most 16 MiB of chunks: the rest are absent, and asking again gets them', async () => {
		const sixMiB = (n: number) => new Uint8Array(6 * 1024 * 1024).fill(n);
		const big = await put(laptop, 'Big/huge.bin', [sixMiB(1), sixMiB(2), sixMiB(3)]);
		const first = await bundle(asDevice(laptop), 'chunks/bundle', [...big, a]);
		// 12 MiB sent; the third would make 18, so it and everything after it wait for the next answer.
		expect(first.frames.map((f) => [f.present, f.bytes.length])).toEqual([
			[true, 6 * 1024 * 1024],
			[true, 6 * 1024 * 1024],
			[false, 0],
			[false, 0]
		]);
		const again = await bundle(asDevice(laptop), 'chunks/bundle', [big[2], a]);
		expect(again.frames.map((f) => f.present)).toEqual([true, true]);
		expect(again.frames[0].bytes).toEqual(sixMiB(3));
	});
});

describe('a phone with an unused device code (presync)', () => {
	test("reads as its person's full device would, and the code stays unused", async () => {
		const code = await laptop.engine.api.invite('device');
		const route = `presync/${code}/chunks/bundle`;
		expect((await bundle(phone, route, [a, secret])).frames.map((f) => f.bytes)).toEqual([A, SECRET]);
		// Basia's phone with her own code: what Basia may read.
		const hers = await basia.engine.api.invite('device');
		expect((await bundle(basiaPhone, `presync/${hers}/chunks/bundle`, [a, secret])).frames.map((f) => f.present)).toEqual([true, false]);

		// Refused: another person's code, and a full device (which uses `chunks/bundle`).
		expect(await bundle(basiaPhone, route, [a])).toMatchObject({ status: 409, text: '{"error":"invite-used"}' });
		expect(await bundle(asDevice(laptop), route, [a])).toMatchObject({ status: 403, text: '{"error":"forbidden"}' });
		// Still unused: the vault's Obsidian joins with it, and then it is spent for presync too.
		await claimInvite(fetch, world.server.url, world.vault, { code, deviceName: 'Phone vault' }, keysFrom(await generateKeys()));
		expect(await bundle(phone, route, [a])).toMatchObject({ status: 409, text: '{"error":"invite-used"}' });
	});
});
